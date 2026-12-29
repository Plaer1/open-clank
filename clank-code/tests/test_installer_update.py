import asyncio
import json

import httpx
import pytest
from fastapi import FastAPI

from routes import installer_update_routes
from src.openclank import installer_update as updates


def release(version, *, edition='with-emoji', platform='windows-x64', state='uploaded'):
    name = f'Open-Clank-Beta-{version.beta_label}-{platform}-{edition}-Setup.exe'
    return {
        'tag_name': version.tag, 'draft': False, 'prerelease': True,
        'assets': [{
            'name': name, 'size': 12345, 'state': state,
            'browser_download_url': updates.RELEASE_PAGE + f'/download/{version.tag}/{name}',
        }],
    }


@pytest.fixture
def installed():
    return updates.Installation(updates.Version(1, 0, 3, 4), 'with-emoji')


def test_matching_release_compares_application_version_and_beta(installed):
    same = release(updates.Version(1, 0, 3, 4))
    older_application = release(updates.Version(1, 0, 2, 99))
    next_beta = release(updates.Version(1, 0, 3, 5))
    later_app = release(updates.Version(1, 1, 0, 1))
    assert updates.choose_release([same, older_application], installed, 'with-emoji') is None
    assert updates.choose_release([later_app, same, next_beta], installed, 'with-emoji').version == updates.Version(1, 1, 0, 1)


def test_dotted_beta_preserves_release_label_and_orders_revisions_numerically():
    old = updates.Installation(updates.Version(1, 4, 20, 4, 9), 'with-emoji')
    published = {**release(updates.Version(1, 4, 20, 4, 20)), 'prerelease': False}
    candidate = updates.choose_release([published], old, 'with-emoji')
    assert candidate.version.tag == 'v1.4.20-beta.4.20'
    assert candidate.name == 'Open-Clank-Beta-4.20-windows-x64-with-emoji-Setup.exe'
    assert candidate.public_view()['beta'] == '4.20'
    assert not updates.choose_release([published], updates.Installation(candidate.version, 'with-emoji'), 'with-emoji')


def test_never_accepts_changed_asset_wrong_target_edition_or_draft(installed):
    version = updates.Version(1, 0, 3, 5)
    changed = release(version)
    changed['assets'][0]['browser_download_url'] += '?new=asset'
    attacker = release(version)
    attacker['assets'][0]['browser_download_url'] = 'https://example.com/setup.exe'
    swapped_name = release(version)
    swapped_name['assets'][0]['name'] = swapped_name['assets'][0]['name'].replace('.exe', '.zip')
    wrong_size = release(version)
    wrong_size['assets'][0]['size'] = True
    wrong_edition = release(version, edition='no-emoji')
    wrong_platform = release(version, platform='windows-arm64')
    draft = {**release(version), 'draft': True}
    duplicate = release(version)
    duplicate['assets'] *= 2
    assert updates.choose_release([
        changed, attacker, wrong_edition, wrong_platform, draft, swapped_name, wrong_size,
        duplicate, release(version, state='starter'),
    ], installed, 'with-emoji') is None
    with pytest.raises(ValueError, match='Choose the edition'):
        updates.choose_release([], installed, 'no-emoji')


def test_legacy_installer_requires_explicit_edition_and_never_downloads(installed):
    legacy = updates.Installation(installed.version, None)

    async def fetch():
        return [release(updates.Version(1, 0, 3, 5))]

    async def unsolicited():
        pytest.fail('Release metadata fetched before choosing a package')

    with pytest.raises(ValueError):
        asyncio.run(updates.check_update(legacy, None, fetch=unsolicited))
    result = asyncio.run(updates.check_update(legacy, 'with-emoji', fetch=fetch))
    assert result['status'] == 'release_page_only'
    assert result['reason'] == 'trusted_release_signer_unavailable'
    assert result['candidate']['release_url'] == updates.RELEASE_PAGE + '/tag/v1.0.3-beta.5'
    assert result['candidate']['size_bytes'] == 12345
    assert '/download/' not in json.dumps(result)
    assert asyncio.run(updates.check_update(None, None, fetch=unsolicited))['status'] == 'unsupported_installation'


def test_explicit_check_uses_fixed_github_endpoint_and_bounds_metadata(monkeypatch):
    seen = []
    replies = iter([
        httpx.Response(200, stream=httpx.ByteStream(b'[]')),
        httpx.Response(302, headers={'location': 'https://example.com/releases'}),
        httpx.Response(200, stream=httpx.ByteStream(b'x' * 128)),
        httpx.ReadError('interrupted response'),
    ])
    client = httpx.AsyncClient

    def send(request):
        seen.append(request)
        reply = next(replies)
        if isinstance(reply, Exception):
            raise reply
        return reply

    def fake_client(**kwargs):
        assert not kwargs['trust_env'] and not kwargs['follow_redirects']
        return client(transport=httpx.MockTransport(send), **kwargs)

    monkeypatch.setattr(updates.httpx, 'AsyncClient', fake_client)
    monkeypatch.setattr(updates, 'MAX_METADATA_BYTES', 64)
    assert asyncio.run(updates.fetch_releases()) == []
    for _ in range(3):
        with pytest.raises(updates.UpdateUnavailable):
            asyncio.run(updates.fetch_releases())
    assert all(str(request.url) == updates.RELEASE_LIST and 'authorization' not in request.headers for request in seen)


def test_discovery_routes_are_admin_only_and_offer_no_executable_action(installed, monkeypatch):
    from types import SimpleNamespace

    app = FastAPI()
    app.state.auth_manager = SimpleNamespace(is_admin=lambda owner: owner == 'alice',
                                            account_id=lambda owner: 'id:' + owner,
                                            username_for_account_id=lambda account: account.split(':', 1)[1])

    def human(request):
        return request.headers.get('x-fixture-owner', 'alice')

    calls = []

    async def check(installation, edition):
        calls.append((installation, edition))
        return {'status': 'release_page_only', 'release_url': updates.RELEASE_PAGE}

    monkeypatch.setattr(installer_update_routes, 'require_user', human)
    monkeypatch.setattr(installer_update_routes, 'installed_windows_update', lambda: installed)
    monkeypatch.setattr(installer_update_routes, 'check_update', check)
    app.include_router(installer_update_routes.setup_installer_update_routes())

    async def exercise():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            url = '/api/installer-updates'
            cookie = {'cookie': 'open_clank_session=fixture'}
            assert (await client.get(url)).status_code == 403
            assert (await client.get(url, headers={**cookie, 'x-fixture-owner': 'bob'})).status_code == 403
            status = await client.get(url, headers=cookie)
            assert status.json()['edition'] == 'with-emoji'
            assert not calls
            arbitrary = await client.post(url + '/check', headers=cookie, json={'url': 'https://example.com/bad.exe'})
            assert arbitrary.status_code == 422
            assert not calls
            assert (await client.post(url + '/check', headers=cookie, json={'edition': 'with-emoji'})).status_code == 200
            assert calls == [(installed, 'with-emoji')]
            assert (await client.post(url + '/download', headers=cookie, json={})).status_code == 404
            assert (await client.post(url + '/launch', headers=cookie, json={})).status_code == 404

    asyncio.run(exercise())


def test_reads_current_windows_installer_and_only_matching_edition_marker(tmp_path, monkeypatch):
    from contextlib import nullcontext
    from types import SimpleNamespace

    records = {
        updates.INSTALLER_ID: {'InstallLocation': str(tmp_path), 'DisplayVersion': updates.APP_VERSION,
                               'DisplayName': 'Open Clank Beta 4 (windows-x64)'},
        updates.INSTALLER_EDITION_KEY: {'Edition': updates.APP_VERSION + '|4|no-emoji'},
    }
    winreg = SimpleNamespace(
        HKEY_CURRENT_USER=1, KEY_READ=2, KEY_WOW64_64KEY=4, REG_SZ=1,
        OpenKey=lambda _root, path, _zero, access: nullcontext(records[path]),
        QueryValueEx=lambda key, name: (key[name], 1),
    )
    monkeypatch.setattr(updates, '_native_windows_x64', lambda: True)
    monkeypatch.setattr(updates.sys, 'frozen', True, raising=False)
    monkeypatch.setattr(updates.sys, 'executable', str(tmp_path / 'openclank.exe'))
    monkeypatch.setitem(updates.sys.modules, 'winreg', winreg)
    assert updates.installed_windows_update().edition == 'no-emoji'
    records[updates.INSTALLER_ID]['DisplayName'] = 'Open Clank Beta 4.20 (windows-x64)'
    assert updates.installed_windows_update().edition is None
    records[updates.INSTALLER_EDITION_KEY]['Edition'] = updates.APP_VERSION + '|4.20|no-emoji'
    current = updates.installed_windows_update()
    assert current.edition == 'no-emoji'
    assert updates.installation_view(current)['beta'] == '4.20'
    records[updates.INSTALLER_EDITION_KEY]['Edition'] = updates.APP_VERSION + '|3|with-emoji'
    assert updates.installed_windows_update().edition is None
    records[updates.INSTALLER_ID]['InstallLocation'] = str(tmp_path / 'other')
    assert updates.installed_windows_update() is None


def test_three_part_beta_upgrade_from_420_preserves_edition():
    installed = updates.Installation(updates.Version(1, 4, 20, 4, 20), 'no-emoji')
    new = updates.Version(1, 4, 21, 4, 2, 1)
    candidate = updates.choose_release([release(new, edition='no-emoji')], installed, 'no-emoji')
    assert candidate.version.tag == 'v1.4.21-beta.4.2.1'
    assert candidate.name == 'Open-Clank-Beta-4.2.1-windows-x64-no-emoji-Setup.exe'
    assert candidate.public_view()['beta'] == '4.2.1'
    assert updates.Version(1, 4, 21, 4, 2, 10) > new
    assert not updates.RELEASE_TAG.fullmatch(new.tag + '.1')
