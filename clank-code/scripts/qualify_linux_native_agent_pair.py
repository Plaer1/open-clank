#!/usr/bin/env python3
"""Run the opt-in Linux Host and Engine from a relocated portable bundle."""

from __future__ import annotations

import argparse
import asyncio
from contextlib import asynccontextmanager
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
from time import monotonic

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.linux_package import (NATIVE_SUPERVISOR, NATIVE_SUPERVISOR_PROTO, child,
                                   digest, native_supervisor_health, verify_bundle)


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


async def qualify(bundle, work, provider, *, warm=False):
    internal = bundle / '_internal'
    host = internal / 'bin' / NATIVE_SUPERVISOR
    engine_root = internal / 'libexec/openclank/engine'
    pointer = json.loads((engine_root / 'current.json').read_text())
    artifact = child(engine_root, pointer['artifact'])
    engine_provenance = json.loads((artifact / 'provenance.json').read_text())
    engine = child(artifact, engine_provenance['binary']['name'])
    host_health = native_supervisor_health(host, digest(internal / NATIVE_SUPERVISOR_PROTO))
    inventory = json.loads((host.parent / 'helper-artifacts.json').read_text())
    host_record = next(item for item in inventory['artifacts'] if item['name'] == NATIVE_SUPERVISOR)
    require(host_health['build_id'] == host_record['build_id'], 'Host build ID differs from package receipt')

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from core import database
    from src.openclank.native_agent_startup import start_native_agent_process

    owner, subject, chat_id = 'fixture-user', 'fixture-account', 'fixture-chat'
    workspace_id = 'fixture-workspace'
    workspace = work / 'workspace'
    workspace.mkdir()
    profiles = work / 'native-agent-profiles'
    profiles.mkdir(mode=0o700)
    profile = profiles / hashlib.sha256(subject.encode()).hexdigest()
    profile.mkdir(mode=0o700)
    (profile / 'config').mkdir(mode=0o700)
    fixture_model = {'npm': '@ai-sdk/openai-compatible', 'name': 'Fixture',
                     'options': {'baseURL': f'http://127.0.0.1:{provider.server_port}/v1', 'apiKey': 'fixture'},
                     'models': {'fixture': {'name': 'Fixture', 'limit': {'context': 65536, 'output': 4096}}}}
    config = {'enabled_providers': ['fixture'], 'model': 'fixture/fixture', 'provider': {'fixture': fixture_model}}
    (profile / 'config/openclank.json').write_text(json.dumps(config))
    db_engine = create_engine(f'sqlite:///{work / "fixture.db"}')
    database.Session.__table__.create(db_engine)
    database.ChatMessage.__table__.create(db_engine)
    database.SessionLocal = sessionmaker(bind=db_engine)
    with database.SessionLocal() as db:
        db.add(database.Session(id=chat_id, owner=owner, name='Fixture', endpoint_url='', model='fixture',
                                workspace_id=workspace_id))
        db.commit()

    drivers = []

    @asynccontextmanager
    async def start():
        native = await start_native_agent_process(data_dir=work, engine=engine,
            owner_identity=lambda username: (subject, 1) if username == owner else None)
        try:
            require(native.supervisor.readiness()['build_id'] == host_record['build_id'], 'Negotiated the wrong Host build')
            lease = await native.supervisor.admit_agent(owner, 'fixture', 'fixture')
            runtime = lease.runtime
            driver_exe = Path(f'/proc/{runtime.registration.driver_pid}/exe').resolve(strict=True)
            require(driver_exe == engine and Path(runtime.registration.callback_endpoint).is_socket(),
                    'Native callback was not registered for the packaged Engine')
            drivers.append(runtime.registration.driver_pid)
            yield runtime
        finally:
            await native.stop()

    async def run(runtime, turn_id, prompt):
        messages = [{'role': 'user', 'content': prompt}]
        envelope = {'root_operation_id': turn_id, 'allowed_tools': [], 'authority_workspace_id': workspace_id}
        async for event in runtime.run_turn(chat_id, messages, model='fixture/fixture',
                                           cwd=str(workspace), owner=owner, turn_envelope=envelope):
            yield event

    async def check_turn(runtime, turn_id, prompt):
        events = [event async for event in run(runtime, turn_id, prompt)]
        require(bool(events) and events[-1] == 'data: [DONE]\n\n', 'Native turn lacked terminal event')
        reply = ''.join(json.loads(event.removeprefix('data: '))['delta'] for event in events[:-1])
        require(reply == 'packaged reply', 'Native provider reply did not reach Host')

    async with start() as runtime:
        await check_turn(runtime, 'first-turn', 'remember alpha fixture')
    async with start() as runtime:
        before_duplicate = len(provider.calls)
        try:
            await anext(run(runtime, 'first-turn', 'remember alpha fixture'))
        except Exception as error:
            require(getattr(error, 'code', None) == 'NATIVE_TURN_ALREADY_ADMITTED', 'Native duplicate fence changed')
        else:
            raise RuntimeError('Native duplicate turn was admitted after restart')
        require(len(provider.calls) == before_duplicate, 'Duplicate turn reached the provider')
        await check_turn(runtime, 'second-turn', 'restore alpha fixture')
    require(len(set(drivers)) == 2, 'Packaged Engine was not restarted')
    async with asyncio.timeout(5):
        while any(Path(f'/proc/{pid}/exe').resolve() == engine for pid in drivers):
            await asyncio.sleep(0.05)

    def matches_turn(call, prompt):
        content = call['messages'][-1]['content']
        if isinstance(content, list):
            return any(part.get('text') == prompt for part in content)
        return content == prompt

    first = [call for call in provider.calls if matches_turn(call, 'remember alpha fixture')]
    second = [call for call in provider.calls if matches_turn(call, 'restore alpha fixture')]
    require(len(first) == len(second) == 1, 'Native pair duplicated or skipped a chat dispatch')
    resumed = json.dumps(second[0]['messages'])
    require('remember alpha fixture' in resumed and 'packaged reply' in resumed,
            'Native Engine did not restore the conversation after restart')
    with database.SessionLocal() as db:
        state = db.query(database.Session).filter_by(id=chat_id).one().mimo_state['native_text_v1']
    result = {'host_build_id': host_record['build_id'], 'host_sha256': digest(host),
            'host_bus_schema_sha256': host_health['schema_sha256'], 'engine_sha256': digest(engine),
            'engine_source_sha256': engine_provenance['inputs']['source_sha256'],
            'engine_session_id': state['binding']['engine_session_id'],
            'chat_dispatches': len(first) + len(second), 'provider_dispatches': len(provider.calls),
            'callback_registered': True, 'durable_restart': True}
    if warm:
        from core.provider_models import ProviderBase

        ProviderBase.metadata.create_all(db_engine)
        result.update(await qualify_managed_warm(engine, work, provider))
    return result


class FixtureProvider(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        if self.path != '/v1/chat/completions':
            self.send_error(404)
            return
        self.server.calls.append(json.loads(self.rfile.read(int(self.headers['Content-Length']))))
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        for delta, reason in [({'content': 'packaged '}, None), ({'content': 'reply'}, None), ({}, 'stop')]:
            event = {'id': 'fixture', 'object': 'chat.completion.chunk', 'created': 0, 'model': 'fixture',
                     'choices': [{'index': 0, 'delta': delta, 'finish_reason': reason}]}
            self.wfile.write(f'data: {json.dumps(event)}\n\n'.encode())
            self.wfile.flush()
        self.wfile.write(b'data: [DONE]\n\n')


async def qualify_managed_warm(engine, work, provider):
    from src.openclank.native_agent_startup import start_native_agent_process

    calls_before = len(provider.calls)
    profiles = work / 'native-managed-agent-profiles'
    identities = {'warm-a': ('warm-subject-a', 1), 'warm-b': ('warm-subject-b', 1)}
    os.environ.update(OPEN_CLANK_AGENT_NATIVE_MANAGED='1', OPEN_CLANK_AGENT_SUPERVISOR_WARM_DRIVER='1')
    native = await start_native_agent_process(data_dir=work, engine=engine, owner_identity=identities.get)

    def children():
        tasks = Path(f'/proc/{native._process.pid}/task')
        return {int(pid) for task in tasks.glob('*/children') for pid in task.read_text().split()}

    def process_is_engine(pid):
        return Path(f'/proc/{pid}/exe').resolve() == engine

    def cpu_ticks(pid):
        fields = Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()
        return int(fields[11]) + int(fields[12])

    try:
        supervisor = native.supervisor
        require(supervisor.supports_new_chat_intent, 'Packaged managed lane did not advertise warmup')
        prepared = monotonic()
        await supervisor.prepare_chat_intent('warm-a', identities['warm-a'][0])
        async with asyncio.timeout(8):
            while not (warm := {pid for pid in children() if process_is_engine(pid)}):
                await asyncio.sleep(0.025)
        require(len(warm) == 1, 'Managed intent reserved more than one Engine')
        warm_pid = warm.pop()
        await supervisor.prepare_chat_intent('warm-b', identities['warm-b'][0])
        await supervisor.retire_chat_intent('warm-b')
        # The slot spends up to eight seconds completing hello before it can be claimed.
        await asyncio.sleep(max(0, prepared + 8.1 - monotonic()))
        require(children() == {warm_pid} and not any(profiles.iterdir())
                and not list(Path(native._runtime.name).glob('driver-callback-*.sock'))
                and len(provider.calls) == calls_before, 'Managed prewarm crossed the admission boundary')
        pss = next(line.split()[1] for line in Path(f'/proc/{warm_pid}/smaps_rollup').read_text().splitlines()
                   if line.startswith('Pss_Anon:'))
        ticks_before = cpu_ticks(warm_pid)
        await asyncio.sleep(1)
        idle_ticks = cpu_ticks(warm_pid) - ticks_before

        start = monotonic()
        second = (await supervisor.admit_agent('warm-b', 'fixture', 'fixture')).runtime
        cold_ms = round((monotonic() - start) * 1000, 1)
        require(second.registration.driver_pid != warm_pid and process_is_engine(warm_pid)
                and not (profiles / hashlib.sha256(identities['warm-a'][0].encode()).hexdigest()).exists(),
                'Foreign managed admission crossed warm ownership')
        start = monotonic()
        first = (await supervisor.admit_agent('warm-a', 'fixture', 'fixture')).runtime
        warm_ms = round((monotonic() - start) * 1000, 1)
        require(first.registration.driver_pid == warm_pid and first.identity['subject_id'] != second.identity['subject_id'],
                'Managed foreground admission did not claim its own Engine')
        require(len(provider.calls) == calls_before, 'Managed warm admission contacted the provider')
    finally:
        await native.stop()
        os.environ.pop('OPEN_CLANK_AGENT_NATIVE_MANAGED', None)
        os.environ.pop('OPEN_CLANK_AGENT_SUPERVISOR_WARM_DRIVER', None)
    async with asyncio.timeout(5):
        while process_is_engine(warm_pid) or process_is_engine(second.registration.driver_pid):
            await asyncio.sleep(0.05)
    return {'managed_warm_claimed': True, 'foreign_runtime_isolated': True, 'warm_pss_anon_kib': int(pss),
            'warm_idle_cpu_ticks_per_second': idle_ticks, 'clock_ticks_per_second': os.sysconf('SC_CLK_TCK'),
            'warm_admission_ms': warm_ms, 'cold_admission_ms': cold_ms, 'warm_provider_dispatches': 0}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--warm', action='store_true', help='also check managed Linux warm admission')
    args = parser.parse_args()
    bundle = ROOT.parent
    verify_bundle(bundle)
    with tempfile.TemporaryDirectory(prefix='openclank-pair-') as temporary:
        work = Path(temporary).resolve()
        for name in ('OPEN_CLANK_AGENT_SUPERVISOR_BIN', 'OPEN_CLANK_AGENT_SUPERVISOR_WARM_DRIVER',
                     'OPEN_CLANK_AGENT_NATIVE_MANAGED', 'DATABASE_URL'):
            os.environ.pop(name, None)
        os.environ.update(OPEN_CLANK_DATA_DIR=str(work / 'data'),
                          OPEN_CLANK_AGENT_SUPERVISOR_ENABLE_RUST='1',
                          OPEN_CLANK_AGENT_NATIVE_TEXT_MODELS='{"fixture/fixture":"fixture/fixture"}')
        with ThreadingHTTPServer(('127.0.0.1', 0), FixtureProvider) as server:
            server.calls = []
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                result = asyncio.run(asyncio.wait_for(qualify(bundle, work, server, warm=args.warm), 150))
            finally:
                server.shutdown()
        verify_bundle(bundle)
        print(json.dumps(result, sort_keys=True))
