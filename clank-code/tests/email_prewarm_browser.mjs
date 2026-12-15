import assert from 'node:assert/strict';
import test from 'node:test';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

test('inbox intent warms bounded local rows and yields to visibility and foreground open', async () => {
  const page = `<!doctype html><body><button id="email-section-title">Inbox</button>
    <script type="module">
      const modulePath = '/static/js/emailLibrary.js?v=20260722emailfastindex1';
      window.mail = await import(modulePath);
      const inbox = await import('/static/js/emailInbox.js?v=20260722emailfastindex1');
      window.calls = [];
      window.fetch = async (input, options = {}) => {
        const u = new URL(input, location.href);
        const endpoint = u.pathname.split('/').pop();
        if (!u.pathname.startsWith('/api/email/')) return Response.json({});
        const row = { endpoint, limit: +u.searchParams.get('limit'), cached: u.searchParams.has('cached_only'),
                      filter: u.searchParams.get('filter'), aborted: false };
        calls.push(row);
        if (window.holdNext && row.cached) {
          window.holdNext = false;
          await new Promise((_, reject) => options.signal.addEventListener('abort', () => {
            row.aborted = true;
            reject(options.signal.reason);
          }, { once: true }));
        }
        if (endpoint === 'accounts') return Response.json({ accounts: [
          { id: 'fixture', name: 'Fixture', enabled: true, imap_host: 'fixture.invalid', is_default: true }
        ] });
        if (endpoint === 'list') return Response.json({
          total: 50000, emails: Array.from({ length: row.limit }, (_, i) =>
            ({ uid: String(i + 1), subject: 'Fixture ' + (i + 1), from: 'fixture@example.test' }))
        });
        return Response.json({ folders: ['INBOX'] });
      };
      inbox.init({});
      window.ready = true;
    </script></body>`;
  await withCopalBrowser({ page }, async ({ evaluate, until }) => {
    await until('window.ready');
    await evaluate(`window.calls.length = 0;
      document.querySelector('#email-section-title').focus();
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));`);
    await evaluate('new Promise(resolve => setTimeout(resolve, 350))');
    assert.equal(await evaluate("calls.filter(r => r.endpoint === 'list').length"), 0);

    await evaluate(`delete document.hidden;
      window.__odysseusChatBusy = true;
      window.busyWarm = mail.prewarmEmailLibrary({delay: 0});`);
    await evaluate('window.busyWarm');
    assert.equal(await evaluate("calls.filter(r => r.endpoint === 'list').length"), 0);
    await evaluate(`delete window.__odysseusChatBusy;
      document.querySelector('#email-section-title').blur();
      document.querySelector('#email-section-title').focus();`);
    await until("sessionStorage.getItem('openclank.email.list.fixture%7CINBOX%7Call%7C0')");
    const previews = await evaluate("calls.filter(r => r.endpoint === 'list')");
    assert.deepEqual(previews.map(r => [r.limit, r.cached, r.filter]), [[20, true, 'all']]);

    await evaluate('window.holdNext = true; void mail.prewarmUnreadEmails({ limit: 50000 })');
    await until("calls.some(r => r.filter === 'unread')");
    await evaluate("document.querySelector('#email-section-title').click()");
    await until("calls.some(r => r.filter === 'unread' && r.aborted)");
    await until("document.querySelectorAll('#email-lib-grid .doclib-card[data-uid]').length === 100", 'foreground inbox');
    assert.equal(await evaluate("document.getElementById('email-lib-stats').textContent"), '50000 emails');
    assert.equal(await evaluate("calls.find(r => r.filter === 'unread').limit"), 20);
  });
});
