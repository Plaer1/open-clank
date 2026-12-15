"""Focused Linux archive integrity and relocation invariants."""
import json
import os
from pathlib import Path
import struct
import tarfile
import pytest
from scripts import linux_package as package


def elf(path):
    header = bytearray(64)
    header[:6] = b'\x7fELF\x02\x01'
    struct.pack_into('<H', header, 18, 62)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(header)
    path.chmod(0o755)


def stage_supervisor(internal):
    binary = internal / 'bin' / package.NATIVE_SUPERVISOR
    proto = internal / package.NATIVE_SUPERVISOR_PROTO
    elf(binary)
    proto.parent.mkdir(parents=True, exist_ok=True)
    proto.write_text('test bus schema')
    package.write_json(binary.parent / 'helper-artifacts.json', {'artifacts': [{
        'name': package.NATIVE_SUPERVISOR, 'build_id': 'test-build', 'sha256': package.digest(binary),
        'bytes': binary.stat().st_size,
        'source_inputs': [{'path': package.NATIVE_SUPERVISOR_PROTO, 'sha256': package.digest(proto)}],
    }]})


@pytest.fixture
def bundle(tmp_path):
    from src.constants import APP_VERSION
    root = tmp_path / 'bundle with spaces'
    for name in package.HELPERS:
        elf(root / '_internal/bin' / name)
    stage_supervisor(root / '_internal')
    elf(root / 'openclank')
    elf(root / '_internal/python/bin/python3.14')
    (root / '_internal/python/bin/python3').symlink_to('python3.14')
    engine = root / '_internal/libexec/openclank/engine'
    artifact = engine / '1.0.3/linux-x64/identity'
    elf(artifact / 'openclank-engine')
    (engine / 'current.json').write_text(json.dumps({'artifact': '1.0.3/linux-x64/identity'}))
    (artifact / 'provenance.json').write_text(json.dumps({'target': package.TARGET,
        'open_clank_version': APP_VERSION, 'binary': {'name': 'openclank-engine',
        'sha256': package.digest(artifact / 'openclank-engine')}}))
    package.seal(root)
    return root


def test_safe_links_survive_archive_relocation(bundle, tmp_path):
    output = tmp_path / 'app.tar.gz'
    package.archive(bundle, output)
    extracted = tmp_path / 'relocated app'
    with tarfile.open(output) as archive:
        archive.extractall(extracted, filter='data')
    moved = extracted / 'openclank'
    assert (moved / '_internal/python/bin/python3').is_symlink()
    package.verify_bundle(moved)


def test_agent_pair_requires_matching_binary_and_schema(bundle):
    internal = bundle / '_internal'
    binary = internal / 'bin' / package.NATIVE_SUPERVISOR
    inventory = binary.parent / 'helper-artifacts.json'
    proto = internal / package.NATIVE_SUPERVISOR_PROTO
    inventory.unlink()
    binary.unlink()
    with pytest.raises(RuntimeError, match='metadata and binary'):
        package.seal(bundle)
    proto.unlink()
    stage_supervisor(internal)
    package.seal(bundle)
    package.verify_bundle(bundle)
    proto.write_text('different bus schema')
    with pytest.raises(RuntimeError, match='schema provenance'):
        package.seal(bundle)
    proto.unlink()
    with pytest.raises(RuntimeError, match='bus schema missing'):
        package.seal(bundle)


def test_native_supervisor_build_preflight_defaults_to_native_bin(tmp_path, monkeypatch):
    native = tmp_path / 'native'
    default = native / package.NATIVE_SUPERVISOR
    notices = tmp_path / 'notices'
    notices.mkdir()
    with pytest.raises(RuntimeError, match=r'executable missing.*--native-bin'):
        package.require_native_supervisor(native, None, notices)
    elf(default)
    observed = []
    def probe(args, **kwargs):
        observed.append(Path(args[0]))
        return json.dumps({'protocol_major': '1', 'build_id': 'test-build', 'schema_sha256': schema})
    monkeypatch.setattr(package.subprocess, 'check_output', probe)
    schema = 'stale'
    with pytest.raises(RuntimeError, match=r'does not match the staged bus schema.*cargo build'):
        package.require_native_supervisor(native, None, notices)
    schema = package.digest(package.ROOT / package.NATIVE_SUPERVISOR_PROTO)
    inventory = notices / 'inventory.json'
    package.write_json(inventory, {'components': []})
    with pytest.raises(RuntimeError, match=r'notices.*Regenerate.*linux_notices.py'):
        package.require_native_supervisor(native, None, notices)
    marker = package.native_supervisor_notice(package.ROOT / package.NATIVE_SUPERVISOR_CRATE)
    package.write_json(inventory, {'components': [marker]})
    assert package.require_native_supervisor(native, None, notices) == default
    override = tmp_path / 'override'
    elf(override)
    assert package.require_native_supervisor(native, override, notices) == override
    assert observed == [default, default, default, override]


def test_appimage_stages_required_supervisor_and_notices(tmp_path, monkeypatch):
    from scripts.appimage import stage_payload as appimage

    out, native, notices, python, engine = (tmp_path / name for name in ('out', 'bin', 'notices', 'python', 'engine'))
    proto = package.ROOT / package.NATIVE_SUPERVISOR_PROTO
    def stage_data(destination):
        staged_proto = destination / package.NATIVE_SUPERVISOR_PROTO
        staged_proto.parent.mkdir(parents=True)
        staged_proto.write_bytes(proto.read_bytes())
        (destination / 'app.py').touch()
        (destination / 'static').mkdir()
        (destination / 'static/style.css').touch()
    monkeypatch.setattr(appimage, 'stage_data', stage_data)
    monkeypatch.setattr(appimage, 'stage_vendor', lambda *_: None)
    monkeypatch.setattr(package, 'native_supervisor_health', lambda _binary, sha: {
        'build_id': 'test-build', 'schema_sha256': sha,
    })
    with pytest.raises(RuntimeError, match='Required native supervisor executable missing'):
        appimage.stage(out, python, engine, native, tmp_path, notices)
    assert not out.exists()
    for name in (*package.HELPERS[:-1], package.NATIVE_SUPERVISOR):
        elf(native / name)
    elf(python / 'bin/python3')
    staged_engine = engine / 'engine-id'
    elf(staged_engine / 'openclank-engine')
    manifest = appimage.REPO / 'packages/mimo-code/openclank-vendor.json'
    provenance = staged_engine / 'provenance.json'
    package.write_json(provenance, {'target': package.TARGET, 'inputs': {
        'source_sha256': json.loads(manifest.read_text())['build']['source_sha256'],
        'vendor_manifest_sha256': package.digest(manifest),
    }, 'binary': {'sha256': package.digest(staged_engine / 'openclank-engine')}})
    package.write_json(engine / 'current.json', {'artifact': 'engine-id',
        'provenance_sha256': package.digest(provenance)})
    notices.mkdir()
    package.write_json(notices / 'inventory.json', {'components': [
        package.native_supervisor_notice(package.ROOT / package.NATIVE_SUPERVISOR_CRATE),
    ]})
    (notices / 'LICENSE').write_text('Fixture notice')
    appimage.stage(out, python, engine, native, tmp_path, notices)
    package.verify_native_supervisor(out)
    assert (out / 'licenses/build-components/LICENSE').read_text() == 'Fixture notice'


def test_native_pair_refuses_changed_corresponding_source(tmp_path, monkeypatch):
    path = tmp_path / 'source.txt'
    path.write_text('source')
    source = [{'path': path.name, 'sha256': package.digest(path)}]
    monkeypatch.setattr(package, 'REPO_ROOT', tmp_path)
    observed = iter((source, []))
    monkeypatch.setattr(package, 'source_inputs', lambda: next(observed))
    output = tmp_path / 'source.tar.gz'
    with pytest.raises(RuntimeError, match='changed during archival'):
        package.source_archive(output, expected_inputs=source)
    assert not output.with_suffix('.gz.sha256').exists()


@pytest.mark.parametrize('mutation', ['content', 'mode', 'missing', 'extra'])
def test_payload_changes_rejected(bundle, mutation):
    path = bundle / '_internal/bin/memery-worker'
    if mutation == 'content': path.write_bytes(b'tampered')
    elif mutation == 'mode': path.chmod(0o644)
    elif mutation == 'missing': path.unlink()
    else: (bundle / 'unlisted').write_text('extra')
    with pytest.raises(RuntimeError): package.verify_bundle(bundle)


@pytest.mark.parametrize('target', ['/etc/passwd', '../../outside', 'missing'])
def test_unsafe_or_broken_links_rejected(tmp_path, target):
    root = tmp_path / 'bundle'; root.mkdir()
    (root / 'link').symlink_to(target)
    with pytest.raises(RuntimeError): package.entries(root)


def test_foreign_elf_rejected(tmp_path):
    path = tmp_path / 'foreign'
    elf(path)
    value = bytearray(path.read_bytes()); struct.pack_into('<H', value, 18, 183); path.write_bytes(value)
    with pytest.raises(RuntimeError): package.verify_elf(path)


def test_linux_bootstrap_reads_sealed_engine_inputs(bundle, monkeypatch):
    from scripts import openclank_bootstrap as bootstrap
    from src.openclank import engine_build
    engine = bundle / '_internal/libexec/openclank/engine'
    artifact = engine / '1.0.3/linux-x64/identity'
    provenance = json.loads((artifact / 'provenance.json').read_text())
    provenance['inputs'] = {'source_sha256': '1' * 64, 'vendor_manifest_sha256': '2' * 64}
    (artifact / 'provenance.json').write_text(json.dumps(provenance))
    package.seal(bundle)
    monkeypatch.setattr(bootstrap, 'verify_portable_payload', lambda: package.verify_bundle(bundle))
    monkeypatch.setattr(bootstrap.sys, 'platform', 'linux')
    monkeypatch.setattr(engine_build, 'default_install_root', lambda: engine)
    assert bootstrap.packaged_engine_expectations() == {
        'expected_target': 'linux-x64', 'expected_source_sha256': '1' * 64,
        'expected_vendor_manifest_sha256': '2' * 64}


def test_metadata_symlink_rejected(bundle, tmp_path):
    manifest = bundle / package.MANIFEST
    external = tmp_path / 'outside-manifest.json'
    manifest.rename(external)
    manifest.symlink_to(external)
    with pytest.raises(RuntimeError): package.verify_bundle(bundle)


@pytest.mark.parametrize('executable,arguments,accepted', [
    ('/test app/openclank', b'/test app/openclank\0__managed-server\0--port\07777\0', True),
    ('/another/openclank', b'/test app/openclank\0__managed-server\0', False),
    ('/test app/openclank', b'/test app/openclank\0engine\0', False),
    ('/test app/openclank', b'/test app/openclank other\0__managed-server\0', False),
])
def test_frozen_linux_process_identity(monkeypatch, executable, arguments, accepted):
    from src.openclank import server_manager as manager
    monkeypatch.setattr(manager.sys, 'frozen', True, raising=False)
    monkeypatch.setattr(manager.sys, 'platform', 'linux')
    monkeypatch.setattr(manager.sys, 'executable', '/test app/openclank')
    monkeypatch.setattr(manager.LocalServerManager, '_alive', staticmethod(lambda _: True))
    original = Path.resolve
    def resolve(path, *args, **kwargs):
        if str(path) == '/proc/4321/exe': return Path(executable)
        return original(path, *args, **kwargs)
    monkeypatch.setattr(Path, 'resolve', resolve)
    monkeypatch.setattr(Path, 'read_bytes', lambda _: arguments)
    assert manager.LocalServerManager._looks_like_server(4321) is accepted


def test_corresponding_source_preserves_internal_links(tmp_path, monkeypatch):
    repo = tmp_path / "source"
    app = repo / "clank-code"
    app.mkdir(parents=True)
    (repo / "LICENSE").write_text("fixture license")
    (app / "asset.txt").write_text("source asset")
    (app / "asset-link").symlink_to("asset.txt")
    monkeypatch.setattr(package, "REPO_ROOT", repo)
    monkeypatch.setattr(package, "source_inputs", lambda: [
        {"path": "LICENSE", "sha256": package.digest(repo / "LICENSE")},
        {"path": "clank-code/asset.txt", "sha256": package.digest(app / "asset.txt")},
        {"path": "clank-code/asset-link", "link": "asset.txt", "sha256": "unused"},
    ])
    archive = tmp_path / "source.tar.gz"
    package.source_archive(archive)
    with tarfile.open(archive) as tar:
        tar.extractall(tmp_path / "extracted", filter="data")
    extracted = tmp_path / "extracted/openclank-source"
    assert (extracted / "LICENSE").read_text() == "fixture license"
    link = extracted / "clank-code/asset-link"
    assert link.is_symlink() and link.read_text() == "source asset"


def test_corresponding_source_requires_link_target_included(tmp_path, monkeypatch):
    root=tmp_path / 'source';root.mkdir()
    (root / 'asset.txt').write_text('source asset')
    (root / 'asset-link').symlink_to('asset.txt')
    monkeypatch.setattr(package, 'REPO_ROOT', root)
    monkeypatch.setattr(package, 'source_inputs', lambda: [{'path':'asset-link','link':'asset.txt','sha256':'unused'}])
    with pytest.raises(RuntimeError): package.source_archive(tmp_path / 'source.tar.gz')
