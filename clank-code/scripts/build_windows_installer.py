#!/usr/bin/env python3
"""Compile a per-user installer from an actually qualified native portable payload."""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
import shutil
import sys
import time
import urllib.request

TOOL_VERSION = '7.1.1'
TOOL_SHA256 = '8a5a6711c3766a6e5fb74f280ba0e3551e719ce94538d901fdbd1f8f9920b3f0'
TOOL_FILENAME = f'innosetup-{TOOL_VERSION}-x64.exe'
TOOL_URL = f'https://github.com/jrsoftware/issrc/releases/download/is-{TOOL_VERSION.replace(".", "_")}/{TOOL_FILENAME}'
SOURCE = Path(__file__).with_name('windows-installer.iss')


# Full seal/start allowance plus both sequential Engine smoke deadlines.
PAYLOAD_VERIFY_TIMEOUT = 180 + 2 * 120


def run_payload_verifier(command, output_path, **kwargs):
    event = {'event': 'payload-verifier', 'command': command,
             'output_path': str(output_path), 'timeout_seconds': PAYLOAD_VERIFY_TIMEOUT}
    print(json.dumps(dict(event, phase='start')), file=sys.stderr, flush=True)
    started = time.monotonic()
    failure = None
    try:
        return subprocess.run(command, check=True, timeout=PAYLOAD_VERIFY_TIMEOUT, **kwargs)
    except BaseException as error:
        failure = type(error).__name__
        raise
    finally:
        print(json.dumps(dict(event, phase='end', elapsed_seconds=round(time.monotonic() - started, 3),
                              outcome='failed' if failure else 'passed', error_type=failure)),
              file=sys.stderr, flush=True)


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def windows_powershell_environment(environment=None):
    # Python inherits pwsh7 module paths; Windows PowerShell 5.1 cannot load
    # those same-named modules. Isolate only this child's builtin modules.
    child = dict(os.environ if environment is None else environment)
    for key in tuple(child):
        if key.casefold() == 'psmodulepath':
            del child[key]
    child['PSModulePath'] = str(Path(os.environ['SystemRoot']) / 'System32' /
                               'WindowsPowerShell' / 'v1.0' / 'Modules')
    return child


def install_compiler(tools):
    if os.name != 'nt' or tools.exists():
        raise RuntimeError('Compiler installation requires Windows and a fresh task directory')
    tools.mkdir(parents=True)
    vendor = tools / TOOL_FILENAME
    with urllib.request.urlopen(TOOL_URL, timeout=120) as response, vendor.open('xb') as stream:
        while data := response.read(1024 * 1024):
            stream.write(data)
    if digest(vendor) != TOOL_SHA256:
        raise RuntimeError('Official installer compiler download failed its pinned SHA256')
    script = "$s=Get-AuthenticodeSignature -LiteralPath $args[0]; if($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch '(^|, )CN=Pyrsys B\\.V\\.(,|$)'){exit 1}"
    command = "$args=@('" + str(vendor).replace("'", "''") + "');\n" + script
    encoded = base64.b64encode(command.encode('utf-16-le')).decode('ascii')
    subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
                   env=windows_powershell_environment(), check=True, timeout=60)
    compiler_root = tools / 'inno'
    subprocess.run([str(vendor), '/CURRENTUSER', '/VERYSILENT', '/SUPPRESSMSGBOXES', '/SP-', '/NORESTART',
                    '/NOICONS', '/DIR=' + str(compiler_root), '/LOG=' + str(tools / 'compiler-install-private.log')],
                   check=True, timeout=180)
    compiler = compiler_root / 'ISCC.exe'
    version = subprocess.run([str(compiler), '--version'], check=True, capture_output=True, text=True, timeout=30).stdout.strip()
    if TOOL_VERSION not in version:
        raise RuntimeError('Installed compiler does not report the pinned release version')
    return compiler


def build(bundle, target, output, tools, qualification, emoji_pack=None):
    if os.name != 'nt':
        raise RuntimeError('Installer compilation requires actual Windows')
    if tools.exists() or output.exists():
        raise RuntimeError('Installer tool/output directory already exists; preserve it')
    payload = json.loads((bundle / 'portable-provenance.json').read_text())
    payload_bytes = sum(p.stat().st_size for p in bundle.rglob('*') if p.is_file())
    receipt = json.loads(qualification.read_text())
    if payload['target'] != target or receipt.get('target') != target or receipt.get('qualification') != 'packaged-startup-auth-files-editor-passed':
        raise RuntimeError('Native portable qualification is required before installer compilation')
    payload_checksums = bundle / 'SHA256SUMS'
    payload_checksums_sha256 = digest(payload_checksums)
    if receipt.get('payload_checksums_sha256') != payload_checksums_sha256:
        raise RuntimeError('Portable qualification receipt does not match this payload')
    for path in bundle.rglob('*'):
        if path.is_symlink() or path.name == 'emoji-assets.pack' or path.name.startswith('emoji-assets.pack.part-'):
            raise RuntimeError('Installer refuses symlinks or bundled external artwork')
    run_payload_verifier([str(bundle / 'openclank.exe'), 'engine', 'verify', '--json'],
                         os.devnull, stdout=subprocess.DEVNULL)
    edition = 'with-emoji' if emoji_pack else 'no-emoji'
    defines = ['/DEdition=' + edition]
    if emoji_pack:
        manifest = json.loads((bundle / '_internal/static/vendor/google-emoji/bundle-manifest.json').read_text())
        if emoji_pack.stat().st_size != manifest['pack_bytes'] or digest(emoji_pack) != manifest['pack_sha256']:
            raise RuntimeError('The supplied emoji pack differs from the runtime manifest')
        defines.append('/DEmojiPack=' + str(emoji_pack.resolve()))
    output.mkdir(parents=True)
    compiler = install_compiler(tools)
    credits = tools / "credits"
    subprocess.run([sys.executable, str(SOURCE.with_name("installer_notices.py")), "--windows", str(bundle), str(credits)], check=True)
    subprocess.run([str(compiler), '--no-signing', '--no-ide-signtools', '/DTarget=' + target,
                    '/DSetupCredits=' + str(credits), '/DBundleRoot=' + str(bundle), '/DAppVersion=' + payload['version'], *defines, '/DOutputRoot=' + str(output), str(SOURCE)], check=True, timeout=1800)
    if digest(payload_checksums) != payload_checksums_sha256:
        raise RuntimeError('Portable payload checksum manifest changed during compilation')
    installer = output / f'Open-Clank-Beta-4.2.1-{target}-{edition}-Setup.exe'
    if not installer.is_file() or installer.stat().st_size >= 2 * 1024**3:
        raise RuntimeError('Installer is missing or exceeds the release asset limit; preserve outputs')
    checksum = digest(installer)
    installer.with_suffix('.exe.sha256').write_text(checksum + '  ' + installer.name + '\n', encoding='ascii')
    safe = {'schema_version': 1, 'target': target, 'unsigned_beta': True, 'installer_sha256': checksum,
            'installer_bootstrap_architecture': 'x64', 'payload_architecture': target.removeprefix('windows-'),
            'payload_bytes': payload_bytes,
            'compiler_version': TOOL_VERSION, 'compiler_sha256': TOOL_SHA256, 'compiler_source': TOOL_URL,
            'installer_source_sha256': digest(SOURCE), 'payload_checksums_sha256': payload_checksums_sha256,
            'portable_qualification_sha256': digest(qualification), 'external_artwork_embedded': bool(emoji_pack), 'edition': edition}
    installer.with_suffix('.provenance.json').write_text(json.dumps(safe, indent=2) + '\n', encoding='utf-8')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bundle', type=Path, required=True)
    parser.add_argument('--target', choices=('windows-x64', 'windows-arm64'), required=True)
    parser.add_argument('--output-root', type=Path, required=True)
    parser.add_argument('--tool-root', type=Path, required=True)
    parser.add_argument('--qualification-receipt', type=Path, required=True)
    parser.add_argument('--emoji-pack', type=Path, help='Include the complete offline artwork verified by the packaged manifest')
    args = parser.parse_args()
    build(args.bundle.resolve(), args.target, args.output_root.resolve(), args.tool_root.resolve(), args.qualification_receipt.resolve(), args.emoji_pack)
    print('installer-compiled-from-qualified-native-payload')


if __name__ == '__main__':
    main()
