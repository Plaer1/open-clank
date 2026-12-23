import asyncio
import os
from types import SimpleNamespace

import httpx
import pytest

from src.openclank import change_notices as handlers
from src.openclank import web_notice
from src.openclank.account_request_barrier import AccountRequestBarrier
from src.openclank.notice_store import NoticeStore


class Clock:
    time = 1_700_000_000.0

    def __call__(self):
        return self.time


@pytest.fixture
def storage(tmp_path):
    clock = Clock()
    return NoticeStore(tmp_path / 'notices.db', clock=clock), clock


def next_watch(store, clock, key, account='owner'):
    clock.time = max(clock.time, store.get(account, key)['due'] + 1)
    return store.claim_due()


def test_notice_commit_restart_owner_scope_and_stop(storage):
    store, clock = storage
    key = store.create('owner', {'kind': 'file', 'cooldown': 120})

    def observe(value):
        watch = next_watch(store, clock, key)
        handlers.settle_content(store, watch, value, due=clock() + 60)
        return watch

    initial = observe('A')
    assert not store.notices('owner')
    assert not handlers.settle_content(store, initial, 'B', due=clock() + 60)
    store = NoticeStore(store.path, clock=clock)
    observe('A')
    observe('B')
    first = store.notices('owner')[0]
    observe('C')
    assert store.get('owner', key)['pending'] == 'C'
    observe('A')
    observe('B')
    observe('B')
    assert [note['sequence'] for note in store.notices('owner')] == [3, 2, 1]
    assert not store.notices('another')
    assert not store.acknowledge('another', key, first['generation'], first['sequence'])
    assert store.acknowledge('owner', key, first['generation'], first['sequence'])

    inflight = next_watch(store, clock, key)
    assert not store.change('another', key, 'pause')
    assert store.change('owner', key, 'pause')
    assert not handlers.settle_content(store, inflight, 'D', due=clock() + 60)
    assert store.change('owner', key, 'resume')
    assert not store.claim_due()
    observe('D')
    assert [note['sequence'] for note in store.notices('owner')] == [3, 2]
    inflight = next_watch(store, clock, key)
    assert store.change('owner', key, 'remove')
    assert not handlers.settle_content(store, inflight, 'E', due=clock() + 60)
    assert not store.notices('owner')


@pytest.mark.skipif(os.open not in os.supports_dir_fd, reason='descriptor traversal unavailable')
def test_file_replacement_and_bounded_regular_read(tmp_path):
    private = tmp_path / 'private'
    private.write_text('outside')
    root = tmp_path / 'workspace'
    root.mkdir()
    file = root / 'note.md'
    file.write_text('A')
    first, identity = handlers.file_fingerprint(root, 'note.md')
    file.write_text('A')
    assert handlers.file_fingerprint(root, 'note.md', expected_root=identity)[0] == first
    replacement = root / 'replacement'
    replacement.write_text('B')
    replacement.replace(file)
    assert handlers.file_fingerprint(root, 'note.md', expected_root=identity)[0] != first
    file.unlink()
    with pytest.raises(FileNotFoundError):
        handlers.file_fingerprint(root, 'note.md')
    file.symlink_to(private)
    with pytest.raises(ValueError):
        handlers.file_fingerprint(root, 'note.md')
    file.unlink()
    os.link(private, file)
    with pytest.raises(ValueError):
        handlers.file_fingerprint(root, 'note.md')
    file.unlink()
    os.mkfifo(file)
    with pytest.raises(ValueError):
        handlers.file_fingerprint(root, 'note.md')
    file.unlink()
    file.touch()
    with file.open('r+b') as handle:
        handle.truncate(handlers.MAX_FILE_BYTES + 1)
    with pytest.raises(ValueError):
        handlers.file_fingerprint(root, 'note.md')
    with pytest.raises(ValueError):
        handlers.file_fingerprint(root, '../private')


def test_revoked_file_policy_and_account_disable_ticks(storage, monkeypatch):
    store, _ = storage
    auth = SimpleNamespace(username_for_account_id=lambda key: 'alice', account_id=lambda owner: 'owner')
    state = SimpleNamespace(auth_manager=auth, account_request_barrier=AccountRequestBarrier(lambda _: False),
                            files_policy_repository=object())
    key = store.create('owner', {'kind': 'file', 'interval': 60})

    def denied(*args):
        raise handlers.WatchRevoked('File access changed')

    monkeypatch.setattr(handlers, 'file_scope', denied)
    monkeypatch.setattr(handlers, 'file_fingerprint', lambda *args, **kwargs: pytest.fail('file read after revocation'))
    asyncio.run(handlers.tick_notices(store, state))
    assert store.get('owner', key)['status'] == 'revoked'
    auth.username_for_account_id = lambda key: None
    sensor = store.create('owner', handlers.sensor_config('battery', 'below', 15, 1800))
    asyncio.run(handlers.tick_notices(store, state))
    assert store.get('owner', sensor)['status'] == 'revoked'
    assert not store.notices('owner')


def test_sensor_hysteresis_disconnect_cooldown_and_sleep(storage):
    store, clock = storage
    key = store.create('owner', handlers.sensor_config('battery', 'below', 20, 1200))

    def sample(value):
        watch = next_watch(store, clock, key)
        assert handlers.settle_sensor(store, watch, value, due=clock() + 300)

    for value in (19, 21, None, 19):
        sample(value)
    assert not store.notices('owner')
    sample(23)
    sample(18)
    assert len(store.notices('owner')) == 1
    store = NoticeStore(store.path, clock=clock)
    sample(23)
    sample(19)
    clock.time += 86400
    sample(18)
    assert len(store.notices('owner')) == 1
    sample(25)
    sample(20)
    assert len(store.notices('owner')) == 2


class Transport:
    def __init__(self, *replies):
        self.replies = iter(replies)
        self.calls = []

    def __call__(self, url, headers, cap):
        self.calls.append((url, headers, cap))
        response = next(self.replies)
        if isinstance(response, Exception):
            raise response
        status, body, headers = response
        return SimpleNamespace(status_code=status, content=body, headers=headers, encoding='utf-8', truncated=False)


def test_web_reuses_origin_slot_validators_and_public_sample(storage):
    store, clock = storage
    config = web_notice.web_config('https://example.com/feed', 21600)
    owner = store.create('owner', config)
    another = store.create('another', config)
    transport = Transport(
        (404, b'', {}),
        (200, b'<feed><entry>hello</entry></feed>', {'content-type': 'application/atom+xml', 'etag': '"v1"'}),
        (304, b'', {}),
        (200, b'<feed><entry>changed</entry></feed>', {'content-type': 'application/atom+xml', 'etag': '"v2"'}),
        (429, b'', {'retry-after': '90000'}),
    )

    def check():
        due = min(store.get('owner', owner)['due'], store.get('another', another)['due'])
        clock.time = max(due + 1, clock.time)
        assert asyncio.run(web_notice.observe_web(store, store.claim_due(), transport=transport))()

    check()
    check()
    assert len(transport.calls) == 1 and transport.calls[0][0].endswith('/robots.txt')
    store = NoticeStore(store.path, clock=clock)
    check()
    check()
    assert len(transport.calls) == 2
    assert not store.notices('owner') and not store.notices('another')
    check()
    check()
    assert transport.calls[2][1] == {'If-None-Match': '"v1"'}
    assert not store.notices('owner') and not store.notices('another')
    check()
    check()
    assert len(transport.calls) == 4
    assert len(store.notices('owner')) == len(store.notices('another')) == 1
    next_request = min(store.get('owner', owner)['due'], store.get('another', another)['due'])
    check()
    check()
    assert len(transport.calls) == 5
    for account, key in [('owner', owner), ('another', another)]:
        assert store.get(account, key)['due'] >= next_request + 90000


def test_web_rejects_private_targets_and_honors_site_restrictions(storage):
    for url in ['http://example.com', 'https://localhost/file', 'https://127.0.0.1/file',
                'https://[::1]/feed', 'https://user:secret@example.com', 'https://example.com/?token=abc']:
        with pytest.raises(ValueError):
            web_notice.web_config(url)
    store, clock = storage
    key = store.create('owner', web_notice.web_config('https://example.com/restricted'))
    transport = Transport((200, b'User-agent: *\nDisallow: /restricted\n', {'content-type': 'text/plain'}))
    for _ in range(2):
        watch = next_watch(store, clock, key)
        assert asyncio.run(web_notice.observe_web(store, watch, transport=transport))()
    assert len(transport.calls) == 1
    assert store.get('owner', key)['status'] == 'paused'
    assert not store.notices('owner')


def test_web_blocked_destination_never_creates_notice(storage):
    store, clock = storage
    key = store.create('owner', web_notice.web_config('https://example.com/restricted'))
    transport = Transport(*[httpx.RequestError('Blocked non-public URL')] * 3)
    for _ in range(3):
        watch = next_watch(store, clock, key)
        assert asyncio.run(web_notice.observe_web(store, watch, transport=transport))()
    assert len(transport.calls) == 3
    assert store.get('owner', key)['status'] == 'paused'
    assert not store.notices('owner')


def test_public_pinned_transport_rejects_redirect_and_compression(monkeypatch):
    import ipaddress
    from services.search import content

    requests = []
    replies = iter([
        httpx.Response(302, headers={'location': 'https://127.0.0.1/unsafe'}),
        httpx.Response(200, headers={'content-encoding': 'gzip'}, stream=httpx.ByteStream(b'unread')),
        httpx.Response(200, headers={'content-type': 'text/plain'}, content=b'abcdefghij'),
        httpx.Response(429, headers={'content-encoding': 'gzip', 'retry-after': '90000'},
                       stream=httpx.ByteStream(b'unread')),
    ])

    def respond(request):
        requests.append(request)
        return next(replies)

    pinned = ipaddress.ip_address('93.184.216.34')
    monkeypatch.setattr(content, '_resolve_public_ips', lambda url: [pinned])

    def transport(ip):
        assert ip == pinned
        return httpx.MockTransport(respond)

    monkeypatch.setattr(content, '_PinnedTransport', transport)
    with pytest.raises(httpx.RequestError, match='Too many redirects'):
        web_notice.watch_get('https://example.com/feed', {}, 4)
    with pytest.raises(httpx.RequestError, match='Refusing compressed response'):
        web_notice.watch_get('https://example.com/feed', {}, 4)
    response = web_notice.watch_get('https://example.com/feed', {'If-None-Match': '"old"'}, 4)
    assert response.truncated and response.content == b'abcd'
    limited = web_notice.watch_get('https://example.com/feed', {}, 4)
    assert limited.status_code == 429 and limited.headers['retry-after'] == '90000'
    assert len(requests) == 4
    assert all(request.url.host == 'example.com' and request.headers['accept-encoding'] == 'identity'
               and 'cookie' not in request.headers and 'authorization' not in request.headers for request in requests)


@pytest.mark.skipif(os.open not in os.supports_dir_fd, reason='descriptor traversal unavailable')
def test_notice_routes_enroll_open_edit_and_isolate_accounts(storage, tmp_path, monkeypatch):
    from fastapi import FastAPI
    from routes.task import task_routes
    from src.openclank import resource_refs
    from src.openclank.file_policy import FilePolicyRepository

    store, _ = storage
    barrier = AccountRequestBarrier(lambda _: False)
    app = FastAPI()
    repo = FilePolicyRepository(tmp_path / 'files.sqlite3')
    repo.sync_subjects({'alice': {'account_id': 'id-alice', 'is_admin': False},
                        'bob': {'account_id': 'id-bob', 'is_admin': False}})
    root = tmp_path / 'files'
    root.mkdir()
    (root / 'file.md').write_text('initial')
    location = repo.create_location(actor_subject_id='id-alice', path=str(root), kind='directory', capabilities=('read',))
    repo.create_binding(actor_subject_id='id-alice', binding_class='people', subject_id='id-alice',
                        location_id=location.id, capabilities=('read',))
    workspace = repo.create_workspace(actor_subject_id='id-alice', owner_subject_id='id-alice',
                                      location_id=location.id, name='My files')

    class Facade:
        async def workspace_target(self, context, *, resource_ref):
            assert context.owner_subject_id == 'id-alice'
            assert resource_ref == 'picked'
            return SimpleNamespace(directory_path=str(root), open_relative='file.md')

        async def host_resource_for_path(self, context, *, path):
            assert context.owner_subject_id == 'id-alice'
            assert path == str(root / 'file.md')
            return {'kind': 'file', 'ref': 'fresh-ref'}

    app.state.account_request_barrier = barrier
    app.state.files_policy_repository = repo
    app.state.files_facade_state_factory = lambda scope: Facade()
    app.state.auth_manager = SimpleNamespace(
        account_id=lambda owner: 'id-' + owner, username_for_account_id=lambda account: account.removeprefix('id-'),
        filesystem_access_eligible=lambda *_: False, is_admin=lambda owner: owner == 'alice',
    )
    monkeypatch.setattr(task_routes, 'require_user', lambda request: request.state.owner)
    monkeypatch.setattr(task_routes, 'effective_user', lambda request: request.state.owner)
    monkeypatch.setattr(resource_refs, 'resolve_resource_ref', lambda *a, **k: SimpleNamespace(workspace_id='default'))

    @app.middleware('http')
    async def admission(request, call_next):
        owner = request.headers.get('X-Test-User', 'alice')
        request.state.owner = owner
        request.state.authenticated = True
        async with barrier.admitted(owner):
            return await call_next(request)

    app.include_router(task_routes.setup_task_routes(SimpleNamespace(notice_store=store)))

    async def test():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            private = {'X-Test-User': 'bob'}
            route = '/api/tasks/notices'
            enroll = await client.post(route, json={'kind': 'file', 'workspace': workspace.id, 'resource_ref': 'picked'})
            assert enroll.status_code == 200, enroll.text
            watch = route + '/' + enroll.json()['id']
            listing = await client.get(route)
            assert listing.json()['watches'][0]['label'] == 'file.md'
            assert str(root) not in listing.text
            assert (await client.get(route, headers=private)).json()['watches'] == []
            assert (await client.post(watch + '/open-file', headers=private)).status_code == 404
            assert (await client.post(watch + '/open-file')).json() == {'ref': 'fresh-ref'}
            assert (await client.patch(watch + '/pause')).status_code == 200
            assert (await client.patch(watch + '/resume')).status_code == 200

            settings = {'kind': 'sensor', 'source': 'battery', 'comparison': 'below', 'threshold': 20}
            assert (await client.post(route, json=settings, headers=private)).status_code == 403
            sensor = await client.post(route, json=settings)
            assert sensor.status_code == 200
            amend = await client.put(route + '/' + sensor.json()['id'] + '/sensor', json={**settings, 'threshold': 15})
            assert amend.status_code == 200
            watches = (await client.get(route)).json()['watches']
            assert next(row for row in watches if row['kind'] == 'sensor')['threshold'] == 15

    asyncio.run(test())
