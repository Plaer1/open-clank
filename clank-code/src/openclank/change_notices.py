"""Read-only watch handlers invoked by the task scheduler."""

import asyncio
import hashlib
import math
import os
import stat
from contextlib import ExitStack
from pathlib import Path, PurePosixPath

from src.openclank.file_policy import FilePolicyError
from src.openclank.workspace_policy_service import WorkspacePolicyServiceError, resolve_owned_workspace

MAX_FILE_BYTES = 1024 * 1024
FILE_INTERVAL = 60
FILE_COOLDOWN = 120
SENSOR_INTERVAL = 300


class WatchRevoked(ValueError):
    pass


def current_owner(auth, account):
    owner = auth.username_for_account_id(account) if auth is not None else None
    if not owner or auth.account_id(owner) != account:
        return None
    return owner


def file_scope(repository, auth, account, owner, config):
    if not repository or current_owner(auth, account) != owner:
        raise WatchRevoked("Account or Files access changed")
    try:
        generation = repository.generation()
        binding = resolve_owned_workspace(repository, workspace_id=config['workspace'], owner_username=owner,
                                          auth_manager=auth, purpose="app_folder", observation_only=True)
        workspace = binding.workspace
        if workspace.location_id != config['location'] or workspace.relative_folder != config['folder']:
            raise WatchRevoked("Workspace folder changed")
        broad = (auth.filesystem_access_eligible(owner, account)
                 and repository.full_filesystem_access(account).get('human') is True)
        relative = '/'.join(filter(None, (workspace.relative_folder, config['relative'])))
        decision = repository.resolve(subject_id=account, is_admin=broad, origin="app",
                                      location_id=workspace.location_id, capability="read", workspace_id=workspace.id,
                                      relative_resource=relative, observation_only=True)
        if not decision.allowed or generation != repository.generation():
            raise WatchRevoked("File access changed")
    except (FilePolicyError, WorkspacePolicyServiceError) as exc:
        raise WatchRevoked("File access changed") from exc
    return binding, generation


def file_fingerprint(root, relative, *, expected_root=None):
    """Open each component without traversing links, then hash a stable regular file."""
    if os.open not in os.supports_dir_fd or not getattr(os, 'O_NOFOLLOW', 0):
        raise ValueError("Secure file watching is unavailable on this host")
    path = PurePosixPath(relative)
    if path.is_absolute() or not path.parts or len(path.parts) > 64 or '..' in path.parts:
        raise ValueError("Choose a file inside the workspace")
    root = Path(root)
    directory_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    with ExitStack() as opened:
        def own(fd):
            opened.callback(os.close, fd)
            return fd

        def parent():
            directory = own(os.open(root.anchor, directory_flags))
            for part in root.parts[1:]:
                directory = own(os.open(part, directory_flags, dir_fd=directory))
            root_info = os.fstat(directory)
            root_identity = [root_info.st_dev, root_info.st_ino]
            if expected_root is not None and root_identity != expected_root:
                raise WatchRevoked("Workspace directory changed")
            for part in path.parts[:-1]:
                directory = own(os.open(part, directory_flags, dir_fd=directory))
            return directory, root_identity

        directory, root_identity = parent()
        name = path.name
        before = os.stat(name, dir_fd=directory, follow_symlinks=False)
        if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or before.st_size > MAX_FILE_BYTES:
            raise ValueError("Choose a regular, unlinked file of 1 MiB or less")

        def identity(info):
            return (info.st_dev, info.st_ino, info.st_mode, info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_nlink)

        fd = own(os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory))
        if identity(os.fstat(fd)) != identity(before):
            raise ValueError("File changed during observation")
        digest = hashlib.sha256()
        read = 0
        while chunk := os.read(fd, min(65536, MAX_FILE_BYTES + 1 - read)):
            read += len(chunk)
            if read > MAX_FILE_BYTES:
                raise ValueError("File exceeds 1 MiB")
            digest.update(chunk)
        current_directory, current_root = parent()
        after = os.stat(name, dir_fd=current_directory, follow_symlinks=False)
        if current_root != root_identity or identity(os.fstat(fd)) != identity(before) or identity(after) != identity(before):
            raise ValueError("File changed during observation")
    return digest.hexdigest(), root_identity


def file_config(repository, auth, account, owner, workspace_id, target):
    binding = resolve_owned_workspace(repository, workspace_id=workspace_id, owner_username=owner,
                                      auth_manager=auth, purpose="app_folder", observation_only=True)
    if not target.open_relative:
        raise ValueError("Choose a regular workspace file")
    root = Path(binding.path)
    if root != root.resolve(strict=True):
        raise ValueError("Choose a workspace path without symbolic links")
    selected = Path(target.directory_path, target.open_relative)
    try:
        relative = selected.relative_to(root).as_posix()
    except ValueError:
        raise ValueError("Choose a file inside the selected workspace") from None
    config = {'kind': 'file', 'workspace': binding.workspace.id, 'workspace_name': binding.workspace.name,
              'location': binding.workspace.location_id, 'folder': binding.workspace.relative_folder,
              'relative': relative, 'root': str(root), 'interval': FILE_INTERVAL, 'cooldown': FILE_COOLDOWN}
    current, _ = file_scope(repository, auth, account, owner, config)
    if Path(current.path).resolve(strict=True) != root:
        raise WatchRevoked("Workspace directory changed")
    config['root_identity'] = file_fingerprint(root, relative)[1]
    return config


def settle_content(store, watch, value, *, due, state=None):
    baseline = watch['baseline']
    if baseline is None or baseline == value:
        return store.settle(watch, status='active', due=due, state=state, baseline=value)
    now = store.clock()
    emit = now >= watch['next_notice']
    return store.settle(watch, status='active', due=due, state=state, baseline=value if emit else baseline,
                        pending=None if emit else value, emit=emit,
                        next_notice=now + watch['config']['cooldown'] if emit else None)


def settle_unavailable(store, watch, *, due, revoked=False, state=None):
    return store.settle(watch, status='revoked' if revoked else 'unavailable', due=due,
                        state=state, baseline=watch['baseline'], pending=watch['pending'])


async def tick_notices(store, app_state, *, owner_fenced=lambda _: False):
    watch = store.claim_due()
    if watch is None:
        return
    auth = getattr(app_state, 'auth_manager', None)
    account = watch['account']
    owner = current_owner(auth, account)
    barrier = getattr(app_state, 'account_request_barrier', None)
    config = watch['config']
    due = store.clock() + config['interval']
    if not owner or barrier is None or owner_fenced(owner):
        settle_unavailable(store, watch, due=due, revoked=not owner)
        return
    from src.openclank.account_request_barrier import _current_admission
    async with barrier.admitted(owner):
        admission = _current_admission.get()
        if current_owner(auth, account) != owner or owner_fenced(owner):
            settle_unavailable(store, watch, due=due, revoked=True)
            return

        def apply(result):
            barrier.assert_live_admission(owner, admission)
            if current_owner(auth, account) != owner or owner_fenced(owner):
                settle_unavailable(store, watch, due=due, revoked=True)
                return
            result()

        if config['kind'] == 'file':
            repository = getattr(app_state, 'files_policy_repository', None)
            try:
                binding, generation = file_scope(repository, auth, account, owner, config)
                if str(Path(binding.path).resolve(strict=True)) != config['root']:
                    raise WatchRevoked("Workspace directory changed")
                digest, _ = await asyncio.to_thread(file_fingerprint, config['root'], config['relative'],
                                                    expected_root=config['root_identity'])
                if file_scope(repository, auth, account, owner, config) != (binding, generation):
                    raise WatchRevoked("File access changed")
            except WatchRevoked:
                settle_unavailable(store, watch, due=due, revoked=True)
            except (OSError, ValueError):
                settle_unavailable(store, watch, due=due)
            else:
                apply(lambda: settle_content(store, watch, digest, due=due))
        elif config['kind'] == 'sensor':
            value = await asyncio.to_thread(sensor_reading, config['source']) if auth.is_admin(owner) else None
            if auth.is_admin(owner):
                apply(lambda: settle_sensor(store, watch, value, due=due))
            else:
                settle_unavailable(store, watch, due=due, revoked=True)
        elif config['kind'] == 'web':
            from src.openclank.web_notice import observe_web
            result = await observe_web(store, watch)
            apply(result)


SENSORS = {
    'battery': ('Battery charge', '%', 0, 100, 3),
    'temperature': ('Highest reported temperature', '°C', -40, 150, 2),
}


def _linux_sensors(source, system=Path('/sys/class')):
    def number(path):
        try:
            with path.open('rb') as stream:
                return float(stream.read(32).strip())
        except (OSError, ValueError):
            return None

    if source == 'temperature':
        for path in (system / 'thermal').glob('thermal_zone*/temp'):
            value = number(path)
            if value is not None:
                yield value / 1000
    elif source == 'battery':
        for device in (system / 'power_supply').glob('*'):
            try:
                with (device / 'type').open('rb') as stream:
                    if stream.read(32).strip() == b'Battery':
                        yield number(device / 'capacity')
            except OSError:
                continue


def _windows_battery():
    import ctypes
    from ctypes import wintypes

    class PowerStatus(ctypes.Structure):
        _fields_ = [('ac', wintypes.BYTE), ('flags', wintypes.BYTE),
                    ('percent', wintypes.BYTE), ('saver', wintypes.BYTE),
                    ('lifetime', wintypes.DWORD), ('full_lifetime', wintypes.DWORD)]

    status = PowerStatus()
    if ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(status)) and status.flags != 128:
        yield status.percent


def _optional_sensors(source):
    import psutil

    if source == 'battery':
        reading = psutil.sensors_battery()
        if reading is not None:
            yield reading.percent
    else:
        groups = getattr(psutil, 'sensors_temperatures', lambda: {})()
        for group in groups.values():
            yield from (sensor.current for sensor in group)


def sensor_reading(source):
    """Return one host metric from read-only operating system adapters."""
    import sys

    if source not in SENSORS:
        return None
    _, _, low, high, _ = SENSORS[source]
    try:
        if sys.platform.startswith('linux'):
            readings = _linux_sensors(source)
        elif sys.platform == 'win32' and source == 'battery':
            readings = _windows_battery()
        else:
            readings = _optional_sensors(source)
        valid = [value for value in readings if value is not None and math.isfinite(value) and low <= value <= high]
    except (ImportError, AttributeError, OSError, TypeError, ValueError):
        return None
    return (min(valid) if source == 'battery' else max(valid)) if valid else None


def sensor_config(source, comparison, threshold, cooldown):
    if source not in SENSORS or comparison not in {'above', 'below'} or threshold is None:
        raise ValueError("Choose a device sensor and threshold")
    _, _, low, high, hysteresis = SENSORS[source]
    if not low <= threshold <= high or not SENSOR_INTERVAL <= cooldown <= 86400:
        raise ValueError("Threshold or cooldown is out of range")
    if comparison == 'above' and threshold - hysteresis < low or comparison == 'below' and threshold + hysteresis > high:
        raise ValueError("Threshold leaves no room to recover")
    return {'kind': 'sensor', 'source': source, 'comparison': comparison, 'threshold': threshold,
            'interval': SENSOR_INTERVAL, 'cooldown': cooldown}


def settle_sensor(store, watch, value, *, due):
    if value is None:
        return settle_unavailable(store, watch, due=due)
    config = watch['config']
    hysteresis = SENSORS[config['source']][4]
    threshold = config['threshold']
    direction = 1 if config['comparison'] == 'above' else -1
    displacement = direction * (value - threshold)
    baseline = watch['baseline']
    if baseline is None:
        return store.settle(watch, status='active', due=due, baseline='tripped' if displacement >= 0 else 'armed')
    if baseline == 'tripped':
        return store.settle(watch, status='active', due=due, baseline='armed' if displacement <= -hysteresis else 'tripped')
    crossed = displacement >= 0
    emit = crossed and store.clock() >= watch['next_notice']
    return store.settle(watch, status='active', due=due, baseline='tripped' if crossed else 'armed', emit=emit,
                        next_notice=store.clock() + config['cooldown'] if emit else None)
