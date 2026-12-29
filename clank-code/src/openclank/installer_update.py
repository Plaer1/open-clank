"""Discover matching published Open Clank Windows installers."""

from dataclasses import dataclass
from pathlib import Path
import json
import re
import sys

import httpx

from src.constants import APP_VERSION


REPOSITORY = 'https://github.com/Plaer1/open-clank'
RELEASE_PAGE = REPOSITORY + '/releases'
RELEASE_LIST = 'https://api.github.com/repos/Plaer1/open-clank/releases?per_page=100'
MAX_METADATA_BYTES = 4 * 1024 * 1024
MAX_INSTALLER_BYTES = 2 * 1024 * 1024 * 1024
EDITIONS = {'no-emoji', 'with-emoji'}
NUMERIC_VERSION = r'(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})'
BETA_NUMBER = r'([1-9][0-9]{0,4})(?:\.(0|[1-9][0-9]{0,4})(?:\.(0|[1-9][0-9]{0,4}))?)?'
RELEASE_TAG = re.compile(r'v' + NUMERIC_VERSION + r'-beta\.' + BETA_NUMBER + r'\Z')
INSTALLER_ID = r'Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenClank.Beta1.windows-x64_is1'
INSTALLER_EDITION_KEY = r'Software\OpenClank\Installer\windows-x64'


class UpdateUnavailable(RuntimeError):
    pass


@dataclass(frozen=True, order=True)
class Version:
    major: int
    minor: int
    patch: int
    beta: int
    revision: int = -1
    subrevision: int = -1

    @property
    def beta_label(self):
        if self.subrevision >= 0:
            return f'{self.beta}.{self.revision}.{self.subrevision}'
        return self.beta if self.revision < 0 else f'{self.beta}.{self.revision}'

    @property
    def app_version(self):
        return f'{self.major}.{self.minor}.{self.patch}'

    @property
    def tag(self):
        return f'v{self.app_version}-beta.{self.beta_label}'


@dataclass(frozen=True)
class Installation:
    version: Version
    edition: str | None


@dataclass(frozen=True)
class Candidate:
    version: Version
    name: str
    size: int
    edition: str

    def public_view(self):
        return {
            'version': self.version.app_version,
            'beta': self.version.beta_label,
            'name': self.name,
            'size_bytes': self.size,
            'edition': self.edition,
            'source': 'Plaer1/open-clank',
            'release_url': RELEASE_PAGE + '/tag/' + self.version.tag,
        }


def _native_windows_x64():
    if sys.platform != 'win32' or sys.getwindowsversion().build < 22000:
        return False

    import ctypes
    from ctypes import wintypes

    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    kernel.IsWow64Process2.argtypes = (wintypes.HANDLE, ctypes.POINTER(wintypes.USHORT), ctypes.POINTER(wintypes.USHORT))
    kernel.IsWow64Process2.restype = wintypes.BOOL
    process, native = wintypes.USHORT(), wintypes.USHORT()
    return (bool(kernel.IsWow64Process2(kernel.GetCurrentProcess(), ctypes.byref(process), ctypes.byref(native)))
            and process.value == 0 and native.value == 0x8664)


def installed_windows_update():
    """Use the Inno setup record associated with this running executable."""
    if not getattr(sys, 'frozen', False):
        return None
    try:
        if not _native_windows_x64():
            return None
        import winreg

        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, INSTALLER_ID, 0,
                            winreg.KEY_READ | winreg.KEY_WOW64_64KEY) as key:
            def read(name):
                value, kind = winreg.QueryValueEx(key, name)
                if kind != winreg.REG_SZ or not isinstance(value, str):
                    raise ValueError('Invalid installer metadata')
                return value

            if Path(read('InstallLocation')).resolve() != Path(sys.executable).resolve().parent:
                return None
            installed_version = read('DisplayVersion')
            beta = re.search(r'\bBeta (\S+)', read('DisplayName'), flags=re.IGNORECASE)
            if installed_version != APP_VERSION or beta is None:
                return None
            parsed = RELEASE_TAG.fullmatch(f'v{installed_version}-beta.{beta[1]}')
            if parsed is None:
                return None
    except (OSError, AttributeError, RuntimeError, ValueError):
        return None
    version = Version(*map(int, parsed.groups('-1')))
    return Installation(version, _recorded_edition(winreg, version))


def _recorded_edition(winreg, version):
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, INSTALLER_EDITION_KEY, 0,
                            winreg.KEY_READ | winreg.KEY_WOW64_64KEY) as key:
            value, kind = winreg.QueryValueEx(key, 'Edition')
        app_version, beta, edition = value.split('|')
        if kind == winreg.REG_SZ and (app_version, beta) == (version.app_version, str(version.beta_label)) and edition in EDITIONS:
            return edition
    except (OSError, AttributeError, ValueError):
        pass
    return None


def installation_view(installation):
    if installation is None:
        return {'status': 'unsupported_installation', 'release_url': RELEASE_PAGE}
    return {'status': 'ready', 'version': installation.version.app_version, 'beta': installation.version.beta_label,
            'edition': installation.edition, 'release_url': RELEASE_PAGE}


def choose_release(releases, installed, edition):
    """Use strict release and asset filenames, including the edition."""
    if edition not in EDITIONS or installed.edition is not None and edition != installed.edition:
        raise ValueError('Choose the edition of this Windows installer.')
    if not isinstance(releases, list):
        raise UpdateUnavailable('GitHub returned an invalid release list.')
    candidates = {}
    for release in releases:
        if not isinstance(release, dict) or release.get('draft') is not False or type(release.get('prerelease')) is not bool:
            continue
        tag = release.get('tag_name')
        match = RELEASE_TAG.fullmatch(tag) if isinstance(tag, str) else None
        if not match:
            continue
        version = Version(*map(int, match.groups('-1')))
        if version <= installed.version:
            continue
        name = f'Open-Clank-Beta-{version.beta_label}-windows-x64-{edition}-Setup.exe'
        expected_url = RELEASE_PAGE + f'/download/{version.tag}/{name}'
        assets = release.get('assets')
        if not isinstance(assets, list):
            continue
        matches = [item for item in assets if isinstance(item, dict) and item.get('name') == name]
        if len(matches) != 1:
            continue
        asset = matches[0]
        size = asset.get('size')
        if (asset.get('state') != 'uploaded' or type(size) is not int or not 0 < size < MAX_INSTALLER_BYTES
                or asset.get('browser_download_url') != expected_url):
            continue
        # An ambiguous tag has no automatic candidate.
        candidates[version] = None if version in candidates else Candidate(version, name, size, edition)
    return next((candidates[v] for v in sorted(candidates, reverse=True) if candidates[v]), None)


async def fetch_releases():
    """Read release metadata on explicit request, using one fixed official endpoint."""
    try:
        async with httpx.AsyncClient(follow_redirects=False, trust_env=False, timeout=5.0) as client:
            async with client.stream('GET', RELEASE_LIST, headers={
                'Accept': 'application/vnd.github+json', 'Accept-Encoding': 'identity',
                'User-Agent': 'OpenClank-Installer-Discovery', 'X-GitHub-Api-Version': '2022-11-28',
            }) as response:
                if response.status_code != 200 or response.headers.get('content-encoding', 'identity').lower() != 'identity':
                    raise UpdateUnavailable('GitHub release metadata is unavailable.')
                data = bytearray()
                async for chunk in response.aiter_raw():
                    data.extend(chunk)
                    if len(data) > MAX_METADATA_BYTES:
                        raise UpdateUnavailable('GitHub release metadata exceeds the discovery limit.')
    except httpx.HTTPError as exc:
        raise UpdateUnavailable('GitHub release metadata is unavailable.') from exc
    try:
        return json.loads(data)
    except (ValueError, RecursionError) as exc:
        raise UpdateUnavailable('GitHub returned invalid release metadata.') from exc


async def check_update(installation, edition, *, fetch=fetch_releases):
    if installation is None:
        return installation_view(None)
    edition = edition or installation.edition
    if edition not in EDITIONS or installation.edition and edition != installation.edition:
        raise ValueError('Choose the edition of this Windows installer.')
    candidate = choose_release(await fetch(), installation, edition)
    view = installation_view(installation)
    view['status'] = 'release_page_only' if candidate else 'no_matching_update'
    if candidate:
        view['candidate'] = candidate.public_view()
        view['release_url'] = view['candidate']['release_url']
        # The shipped releases are unsigned, and the installed client does not
        # have a pinned Open Clank release signing identity. No download or
        # native launch route is available until that identity is provisioned.
        view['reason'] = 'trusted_release_signer_unavailable'
    return view
