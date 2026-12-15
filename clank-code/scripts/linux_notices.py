#!/usr/bin/env python3
"""Collect declared Python/Rust/Engine notices for the local Linux bundle."""
from __future__ import annotations
import argparse
import importlib.metadata
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import urllib.request
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.linux_package import (NATIVE_SUPERVISOR_CRATE, PYTHON_FULL_SHA256, PYTHON_VERSION,
                                   child, digest, native_supervisor_notice, write_json)


def native_metadata_command(manifest):
    command = ['cargo', 'metadata', '--locked', '--format-version', '1', '--filter-platform', 'x86_64-unknown-linux-gnu', '--manifest-path', str(ROOT / manifest)]
    if manifest == 'native/capture/Cargo.toml': command += ['--features', 'frames,audio-foundation']
    return command


def capture_feature_records():
    return [
        {'kind':'rust-feature', 'manifest':'native/capture/Cargo.toml', 'features':['frames'],
         'lock_sha256':digest(ROOT / 'native/capture/Cargo.lock')},
        {'kind':'rust-feature', 'manifest':'native/capture/Cargo.toml', 'features':['frames','audio-foundation'],
         'lock_sha256':digest(ROOT / 'native/capture/Cargo.lock')},
        {'kind':'system-runtime', 'name':'libpipewire', 'license':'MIT', 'provision':'system'},
        {'kind':'system-runtime', 'name':'gstreamer-base-audio-opus', 'license':'LGPL-2.1-or-later', 'provision':'system'},
        {'kind':'system-runtime', 'name':'libopus', 'license':'BSD-3-Clause', 'provision':'system',
         'additional_notice_url':'https://github.com/xiph/opus/blob/main/COPYING'},
        {'kind':'system-runtime', 'name':'gstreamer', 'license':'LGPL-2.1-or-later', 'provision':'system'},
        {'kind':'system-runtime', 'name':'pipewire-gstreamer-plugin', 'license':'MIT', 'provision':'system'},
        {'kind':'system-runtime', 'name':'gstreamer-core-elements', 'license':'LGPL-2.1-or-later', 'provision':'system'},
        {'kind':'system-runtime', 'name':'gstreamer-good-matroska', 'license':'LGPL-2.1-or-later', 'provision':'system'},
        {'kind':'system-runtime', 'name':'gstreamer-good-vpx', 'license':'LGPL-2.1-or-later', 'provision':'system'},
        {'kind':'system-runtime', 'name':'libvpx', 'license':'BSD-3-Clause', 'provision':'system',
         'additional_notice_url':'https://chromium.googlesource.com/webm/libvpx/+/master/PATENTS'},
    ]


def collect(output, archive):
    if output.exists(): raise RuntimeError('Notice output exists; preserve it')
    output.mkdir(parents=True)
    records = []
    def copy(source, relative):
        target = child(output, relative)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
        return {'path': relative, 'sha256': digest(target)}
    for distribution in sorted(importlib.metadata.distributions(), key=lambda d: d.metadata['Name'].lower()):
        record = {'kind': 'python', 'name': distribution.metadata['Name'], 'version': distribution.version,
                  'license': distribution.metadata.get('License-Expression') or distribution.metadata.get('License'), 'notices': []}
        for file in distribution.files or []:
            name = str(file)
            if any(part.lower().startswith(('license', 'copying', 'copyright', 'notice')) for part in Path(name).parts):
                source = Path(distribution.locate_file(file))
                if source.is_file():
                    record['notices'].append(copy(source, 'python-packages/' + record['name'] + '/' + Path(name).name + '-' + digest(source)[:12]))
        records.append(record)
    crates = ['native/memery/Cargo.toml', 'packages/openclank-history/Cargo.toml', 'packages/odysseus-files/Cargo.toml', 'native/capture/Cargo.toml']
    marker = native_supervisor_notice(ROOT / NATIVE_SUPERVISOR_CRATE)
    crates.append(marker['manifest'])
    records.append(marker)
    packages = {}
    for manifest in crates:
        metadata = json.loads(subprocess.check_output(native_metadata_command(manifest)))
        resolved = {node['id'] for node in metadata['resolve']['nodes']}
        for package in metadata['packages']:
            if package['id'] in resolved: packages[(package['name'], package['version'])] = package
    expressions = set()
    for (name, version), package in sorted(packages.items()):
        base = Path(package['manifest_path']).parent
        notices = [p for p in base.iterdir() if p.is_file() and p.name.upper().startswith(('LICENSE', 'COPYING', 'COPYRIGHT', 'NOTICE'))]
        if package.get('license_file'): notices.append(base / package['license_file'])
        if not notices and base.is_relative_to(ROOT):
            for parent in base.parents:
                if not parent.is_relative_to(ROOT): break
                notices = [p for p in parent.iterdir() if p.is_file() and p.name.upper().startswith(('LICENSE', 'COPYING', 'COPYRIGHT', 'NOTICE'))]
                if notices: break
        if not notices and (base == ROOT / 'packages/openclank-history' or base.parent == ROOT / 'native/memery/crates'):
            notices = [ROOT.parent / 'LICENSE']
        expression = package.get('license')
        if not expression and not notices: raise RuntimeError('Missing native notice/declaration: ' + name)
        if expression: expressions.update(re.findall(r'[A-Za-z0-9.+-]+', expression))
        records.append({'kind': 'rust', 'name': name, 'version': version, 'license': expression,
                        'notices': [copy(p, 'rust/' + name + '-' + version + '/' + str(i) + '-' + p.name) for i, p in enumerate(sorted(set(notices)))]})
    records.extend(capture_feature_records())
    expressions.update({'LGPL-2.1-or-later', 'MIT', 'BSD-3-Clause'})
    # Copy source-distributed notice texts for the exact Engine dependency tree.
    engine = ROOT / 'packages/mimo-code'
    from src.openclank.engine_build import _source_directory_excluded
    for directory, children, files in os.walk(engine):
        parent = Path(directory)
        # Keep installed dependency notices, but exclude development profiles,
        # transient test fixtures and worktrees as the engine builder does.
        children[:] = [name for name in children if not (parent / name).is_symlink()
                       and (name == 'node_modules' or not _source_directory_excluded((parent / name).relative_to(engine)))]
        for name in files:
            source = Path(directory) / name
            if source.is_file() and not source.is_symlink() and name.upper().startswith(('LICENSE', 'COPYING', 'COPYRIGHT', 'NOTICE')):
                relative = source.relative_to(engine).as_posix()
                records.append({'kind': 'engine-notice', 'source': relative, 'notice': copy(source, 'engine/' + relative)})
    spdx_commit = '31ba1a50e5397e00a304dbadc76531740e89ee48'
    for identifier in sorted(expressions - {'AND', 'OR', 'WITH'}):
        url = f'https://raw.githubusercontent.com/spdx/license-list-data/{spdx_commit}/text/{identifier}.txt'
        with urllib.request.urlopen(url, timeout=30) as response: data = response.read(1024 * 1024)
        target = output / 'spdx' / (identifier + '.txt'); target.parent.mkdir(exist_ok=True); target.write_bytes(data)
        records.append({'kind': 'spdx', 'id': identifier, 'url': url, 'sha256': digest(target)})
    if digest(archive) != PYTHON_FULL_SHA256: raise RuntimeError('Python notice archive checksum differs')
    from compression import zstd
    destination = output / 'python-distribution'
    with zstd.open(archive, 'rb') as stream:
        with tarfile.open(fileobj=stream, mode='r|') as tar:
            for member in tar:
                if not member.isfile() or not member.name.startswith('python/'): continue
                relative = member.name[len('python/'):]
                if relative != 'PYTHON.json' and '/licenses/' not in member.name and not Path(relative).name.upper().startswith(('LICENSE', 'COPYING', 'COPYRIGHT', 'NOTICE')): continue
                target = child(destination, relative); target.parent.mkdir(parents=True, exist_ok=True)
                with tar.extractfile(member) as source, target.open('xb') as result: shutil.copyfileobj(source, result)
    metadata = json.loads((destination / 'PYTHON.json').read_text())
    if metadata['python_version'] != PYTHON_VERSION or metadata['target_triple'] != 'x86_64-unknown-linux-gnu': raise RuntimeError('Python notice identity differs')
    required = set()
    def visit(value):
        if isinstance(value, dict):
            for key, item in value.items():
                if key == 'license_path': required.update([item] if isinstance(item, str) else item)
                else: visit(item)
        elif isinstance(value, list):
            for item in value: visit(item)
    visit(metadata)
    if not required or not all(child(destination, name).is_file() for name in required):
        raise RuntimeError('Python declared component license texts incomplete')
    records.append({'kind': 'python-distribution', 'archive_sha256': PYTHON_FULL_SHA256, 'metadata': 'python-distribution/PYTHON.json'})
    write_json(output / 'inventory.json', {'components': records})


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True); parser.add_argument('--python-archive', type=Path, required=True)
    parser.add_argument('--include-native-agent-supervisor', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args(); collect(args.output, args.python_archive)
