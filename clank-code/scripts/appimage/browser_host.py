"""Run the offline wizard in the default browser when GTK WebKit is unavailable."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
import secrets
import shutil
import subprocess
import sys
import threading
import time
import webbrowser

from install import BASE
from setup_workflow import SetupWorkflow


def run(*, launch):
    prefix = "/" + secrets.token_urlsafe(32) + "/"
    ui = BASE / "ui"
    assets = {prefix + path.relative_to(ui).as_posix(): path for path in ui.rglob("*") if path.is_file()}
    finished = threading.Event()
    action_lock = threading.Lock()
    workflow = SetupWorkflow(lambda _state: None, finished.set)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass  # The private, single-use URL must stay out of logs.

        def reply(self, status, body=b"", kind="text/plain"):
            self.send_response(status)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Referrer-Policy", "no-referrer")
            self.end_headers()
            self.wfile.write(body)

        def setup(self):
            self.request.settimeout(5)
            super().setup()

        def do_GET(self):
            if self.headers.get("Host") != host:
                return self.reply(403)
            if self.path == prefix + "state":
                self.server.last_used = time.monotonic()
                return self.reply(200, json.dumps(workflow.state).encode(), "application/json")
            path = assets.get(self.path)
            if path is None:
                return self.reply(404)
            self.reply(200, path.read_bytes(), mimetypes.guess_type(path.name)[0] or "application/octet-stream")

        def do_POST(self):
            if (self.headers.get("Host") != host or self.path != prefix + "intent"
                    or self.headers.get("Origin") != origin or self.headers.get("Content-Type") != "application/json"):
                return self.reply(403)
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 4096:
                    return self.reply(400)
                value = json.loads(self.rfile.read(length))
                if not isinstance(value, dict) or not isinstance(value.get("type"), str):
                    return self.reply(400)
                with action_lock:
                    workflow.intent(value)
            except (ValueError, UnicodeError):
                return self.reply(400)
            self.reply(200, json.dumps(workflow.state).encode(), "application/json")

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        host = f"127.0.0.1:{server.server_port}"
        origin = "http://" + host
        page = origin + prefix + "static/brand/open-clank/installer/index.html"
        failed = threading.Event()

        def open_browser():
            try:
                gio = shutil.which("gio")
                if not os.environ.get("BROWSER") and gio:
                    result = subprocess.run([gio, "open", page], stdout=subprocess.DEVNULL,
                                            stderr=subprocess.DEVNULL, timeout=10)
                    if result.returncode == 0:
                        return
                if webbrowser.open(page):
                    return
            except (OSError, subprocess.TimeoutExpired):
                pass
            failed.set()
            finished.set()
            sys.stderr.write("Open Clank Setup could not open your default web browser.\n")

        # A default browser may keep its launch process attached while its tab is open.
        threading.Thread(target=open_browser, daemon=True).start()
        if launch:
            workflow.work(True)
        server.timeout = 2
        # Give the browser time to connect and expire abandoned setup sessions.
        server.last_used = time.monotonic()
        while not finished.is_set():
            server.handle_request()
            if workflow.state["phase"] != "working" and time.monotonic() - server.last_used > 300:
                break
    return int(failed.is_set())
