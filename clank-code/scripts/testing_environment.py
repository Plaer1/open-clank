"""Resolve and install the private environment before the testing server imports the app."""
from __future__ import annotations

import os
from pathlib import Path
import tempfile


def configure_testing_environment(test_root: Path, testing_data: Path, app_root: Path) -> None:
    """Use only this instance's config, native helpers, home, caches and callbacks."""
    root = test_root.absolute()
    data = testing_data.absolute()
    app = app_root.absolute()
    if root.resolve() != root or data != root / "data" or data.resolve() != data or not data.is_dir():
        raise ValueError("Testing requires a prepared private data directory under the testing profile")
    if app.resolve() != app or app == data or app.is_relative_to(data):
        raise ValueError("Testing app directory must be separate from the profile data")

    # Only locale comes from the launch session. Even innocuous-looking inherited
    # variables (DATA_SESSIONS_FILE, DATABASE_URL, a D-Bus/keyring socket) can
    # point an otherwise isolated app back to a live file or process.
    env = {k: v for k, v in os.environ.items() if k in {"LANG", "LANGUAGE"} or k.startswith("LC_")}
    home = root / "home"
    directories = {
        "HOME": home,
        "XDG_CONFIG_HOME": home / ".config",
        "XDG_CACHE_HOME": home / ".cache",
        "XDG_DATA_HOME": home / ".local" / "share",
        "XDG_STATE_HOME": home / ".local" / "state",
        "XDG_RUNTIME_DIR": root / "run",
        "TMPDIR": root / "tmp",
        "OPEN_CLANK_GLOBAL_CWD": root / "workspace",
    }
    for name, path in directories.items():
        if path.resolve() != path:
            raise ValueError(f"Testing directory {name} must be private")
        path.mkdir(mode=0o700, parents=True, exist_ok=True)
        env[name] = str(path)

    bind = "127.0.0.2"
    port = "7787"
    origin = f"http://{bind}:{port}"
    env.update(
        OPEN_CLANK_TESTING="1",
        OPEN_CLANK_DATA_DIR=str(data),
        OPEN_CLANK_SAFE_DIRS=str(root / "workspace"),
        APP_BIND=bind, APP_PORT=port, APP_PUBLIC_URL=origin,
        OPEN_CLANK_INTERNAL_BASE=origin, OPEN_CLANK_INTERNAL_BASE_URL=origin,
        ALLOWED_ORIGINS=origin, NO_PROXY="127.0.0.1,127.0.0.2,localhost,::1",
        OPEN_CLANK_INPROCESS_POLLERS="0", OPEN_CLANK_INPROCESS_TASKS="0",
        FM_GROOM_INTERVAL_HOURS="0", PYTHONNOUSERSITE="1", PYTHONDONTWRITEBYTECODE="1",
        PATH=os.pathsep.join((str(app / "bin"), str(app / "python/bin"), os.defpath)),
    )
    helpers = {
        "OPEN_CLANK_MEMERY_WORKER": "memery-worker",
        "OPEN_CLANK_MEMERY_MIGRATOR": "memery-migrate",
        "OPEN_CLANK_FILES_SERVICE_BIN": "odysseus-files-service",
        "OPENCLANK_HISTORY_SERVICE_BIN": "openclank-history-service",
    }
    for name, filename in helpers.items():
        helper = app / "bin" / filename
        if helper.is_file():
            env[name] = str(helper)

    # Keep the instance's own legacy or current DB filename. Memery reads the
    # copied database's schema to determine the store profile. Its canonical
    # resolver also detects ambiguous copies or detached journals.
    os.environ.clear()
    os.environ.update(env)
    tempfile.tempdir = None

    # Pin the store profile before any module can select its legacy default.
    # The cloned DB schema is authoritative even if shell or service settings
    # describe a different store. Empty installs follow normal initialization.
    from src.constants import FM_DB_PATH
    from src.memery_database import _detect_existing_profile
    if Path(FM_DB_PATH).is_file():
        os.environ["OPENCLANK_MEMORY_STORE_PROFILE"] = _detect_existing_profile(FM_DB_PATH)
