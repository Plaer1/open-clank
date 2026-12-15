// node --test tests/data_shell_boot.mjs
// The real shell (index.html with stubbed /api answers, from the fixture in
// clanker_light_surfaces.mjs) boots on the data-plumbing modules: the account
// context arrives through the request layer, every module loads once, and
// every key the booted shell holds in browser storage is in the registry.
import assert from 'node:assert/strict';
import test from 'node:test';
import { withShell } from './clanker_light_surfaces.mjs';

test('the shell boots on the request layer and holds only registered storage keys', async () => {
  await withShell({ theme: 'clanker-dark' }, async ctx => {
    const state = await ctx.evaluate(`(async () => {
      const context = await Promise.race([window.__odysseusAuthContextPromise, new Promise(resolve => setTimeout(() => resolve('timeout'), 8000))]);
      const storage = await import('/static/js/storage.js');
      const { requestClient } = await import('/static/js/util/request.js');
      const { subscriptions } = await import('/static/js/util/subscriptions.js');
      const resources = performance.getEntriesByType('resource').map(entry => ({ path: new URL(entry.name).pathname, status: entry.responseStatus }));
      const count = path => resources.filter(entry => entry.path === path).length;
      return {
        context: context === 'timeout' ? 'timeout' : typeof context,
        account: document.body.dataset.accountId || '',
        user: localStorage.getItem('openclank-auth-user'),
        locale: window.openClankI18n?.locale || null,
        loads: { request: count('/static/js/util/request.js'), subscriptions: count('/static/js/util/subscriptions.js'), storageKeys: count('/static/js/storageKeys.js'), platform: count('/static/js/platform.js') },
        failedStatic: resources.filter(entry => entry.path.startsWith('/static/') && entry.status >= 400).map(entry => entry.path),
        unregistered: storage.inventory().filter(row => !row.declared).map(row => row.area + ' ' + row.key),
        held: storage.inventory().length,
        idle: [requestClient.stats(), subscriptions.stats()],
      };
    })()`);
    if (process.env.DATA_SHOW) console.log(JSON.stringify(state));
    assert.notEqual(state.context, 'timeout', 'the boot auth lookup never settled');
    assert.ok(state.account, `no account id on <body> after boot: ${JSON.stringify(state)}`);
    assert.ok(state.user, 'the signed-in user was not remembered');
    // subscriptions.js is not part of the boot graph (its one caller, the shared text stream, is loaded on demand).
    assert.deepEqual(state.loads, { request: 1, subscriptions: 0, storageKeys: 1, platform: 1 }, 'a data module was fetched more than once, not at all, or the stream layer joined the boot graph');
    assert.deepEqual(state.failedStatic, [], 'static files failed to load');
    assert.ok(state.held >= 3, `the shell holds only ${state.held} storage keys: inventory() is not reading storage`);
    assert.deepEqual(state.unregistered, [], 'keys held by the booted shell that static/js/storageKeys.js does not declare');
    assert.deepEqual(state.idle[0], { pending: 0, waiting: 0, lanes: 0, latest: 0 }, 'requests still pending after the shell settled');
  });
});
