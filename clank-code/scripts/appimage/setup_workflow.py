"""Shared Linux setup state and installation operations."""
import os
import subprocess
import sys
import tempfile
import threading

from install import BASE, IMAGE, integrate, prepare_runtime


class SetupWorkflow:
    def __init__(self, changed, finished):
        self.state = dict(platform="linux", phase="welcome", mode="integrated", destination=str(IMAGE))
        self.changed = changed
        self.finished = finished

    def show(self, phase, **extra):
        self.state = {**self.state, **extra, "phase": phase}
        self.changed(self.state)

    def work(self, launch):
        integrated = self.state["phase"] == "complete"
        self.show("working", message="Opening Open Clank…" if launch else "Installing application files…", canCancel=False)

        def run():
            try:
                prepare_runtime()
                if launch:
                    env = os.environ.copy()
                    if integrated:
                        env["APPIMAGE"] = str(IMAGE)
                    # A desktop opener can leave its standard streams open in
                    # the browser. Waiting on captured pipes then stalls setup.
                    with tempfile.TemporaryFile() as log:
                        result = subprocess.run(
                            [sys.executable, str(BASE / "install.py"), "server", "start", "--open-browser"],
                            stdout=log, stderr=subprocess.STDOUT, env=env,
                        )
                        if result.returncode:
                            log.seek(max(0, log.tell() - 1400))
                            raise RuntimeError(log.read().decode(errors="replace").strip())
                    self.finished()
                else:
                    integrate()
                    self.show("complete", message="Find Open Clank (AppImage) under Education.")
            except Exception as error:
                self.show("error", message="Setup could not finish.", details=str(error), canRetry=True)

        threading.Thread(target=run, daemon=True).start()

    def intent(self, value):
        action, phase = value.get("type"), self.state["phase"]
        if action == "close" and phase != "working":
            self.finished()
        elif action == "mode" and phase == "welcome" and value.get("id") in ("integrated", "portable"):
            self.show("welcome", mode=value["id"])
        elif (action, phase) in (("terms", "welcome"), ("credits", "terms")):
            self.show(action)
        elif action == "review" and phase == "credits":
            self.show("review", existing=IMAGE.exists())
        elif action == "back" and phase in ("terms", "credits", "review"):
            self.show({"terms": "welcome", "credits": "terms", "review": "credits"}[phase])
        elif action == "retry" and phase == "error":
            self.show("review", existing=IMAGE.exists())
        elif (action, phase) in (("launch", "complete"), ("portable", "review"), ("install", "review")):
            self.work(action != "install")
