"""Browser smoke test. Run python tests/check_clankshop_cache_upgrade.py OLD_GIT_REF.

Requires Python Playwright and local Chrome. Uses a disposable origin and profile.
The previous worker runs unchanged against the current asset tree. A stale CSS
response simulates an earlier install independently of its asset manifest.
"""

import hashlib
import os
import re
import subprocess
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ASSET = "/static/css/clankshop.css"


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def __init__(self, *args):
        super().__init__(*args, directory=str(ROOT))

    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.server.offline:
            self.close_connection = True
            return
        path = urlsplit(self.path).path
        if path == "/static/probe":
            body, mime = b"<!doctype html><title>Upgrade</title>", "text/html"
        elif path == "/static/sw.js":
            body, mime = self.server.worker, "application/javascript"
        elif path == ASSET and self.server.stale:
            body, mime = b"/* previous install */", "text/css"
        elif path.startswith("/static/"):
            return super().do_GET()
        else:
            return self.send_error(404)
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def cache_name(script):
    return re.search(rb"const CACHE_NAME = '([^']+)'", script)[1].decode()


def check(ref):
    previous = subprocess.check_output(
        ["git", "show", "--end-of-options", f"{ref}:clank-code/static/sw.js"], cwd=ROOT
    )
    current = (ROOT / "static/sw.js").read_bytes()
    old, new = cache_name(previous), cache_name(current)
    assert old != new, "Bump the cache name before testing the upgrade"
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server, sync_playwright() as pw:
        server.worker, server.stale, server.offline = previous, True, False
        Thread(target=server.serve_forever, daemon=True).start()
        executable = os.environ.get("OPENCLANK_TEST_BROWSER")
        browser = pw.chromium.launch(executable_path=executable) if executable else pw.chromium.launch(channel="chrome")
        try:
            page = browser.new_page()
            page.goto(f"http://127.0.0.1:{server.server_port}/static/probe")
            page.evaluate("navigator.serviceWorker.register('/static/sw.js')")
            page.wait_for_function("!!navigator.serviceWorker.controller", timeout=90000)
            assert page.evaluate("caches.keys()") == [old]
            print(f"Installed {old}", flush=True)
            assert page.evaluate("fetch('/static/css/clankshop.css').then(r => r.text())") == "/* previous install */"
            page.evaluate("""async old => {
                await (await caches.open(old)).put('/api/private', new Response('private'));
                await (await caches.open('unrelated')).put('/static/css/clankshop.css', new Response('other app'));
                navigator.serviceWorker.oncontrollerchange = () => window.upgraded = true;
            }""", old)
            server.worker, server.stale = current, False
            page.evaluate("navigator.serviceWorker.ready.then(reg => reg.update())")
            page.wait_for_function(
                "window.upgraded && navigator.serviceWorker.controller.state === 'activated'", timeout=180000
            )
            assert set(page.evaluate("caches.keys()")) == {new, "unrelated"}
            assert not page.evaluate("caches.match('/api/private').then(Boolean)")
            assets = page.evaluate("""async name => (await (await caches.open(name)).keys())
                .map(request => new URL(request.url).pathname)""", new)
            for suffix in ("", "Idle", "Workshop", "WorkshopArt", "Drift", "Rollup", "Den"):
                assert f"/static/css/clankshop{suffix}.css" in assets
            for module in ("humanActivity", "copal/clankshop", "copal/clankshopDen",
                           "copal/clankshopDrift", "sideChat", "learningDock",
                           "learningRoles", "learningArtifacts", "learningDemo",
                           "copal/learningExtensions", "answerMedia", "answerDictation",
                           "answerNotation", "voiceRecorder"):
                assert f"/static/js/{module}.js" in assets, module
            server.offline = True
            digest = page.evaluate("""async path => {
                const bytes = await (await fetch(path, {cache:'no-store'})).arrayBuffer();
                const hash = await crypto.subtle.digest('SHA-256', bytes);
                return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,'0')).join('');
            }""", ASSET)
            assert digest == hashlib.sha256((ROOT / ASSET[1:]).read_bytes()).hexdigest()
            print(f"Chrome {browser.version} {old} -> {new}, {len(assets)} assets, offline CSS verified")
        finally:
            browser.close()
            server.shutdown()


if __name__ == "__main__":
    for revision in sys.argv[1:] or ["HEAD^"]:
        check(revision)
