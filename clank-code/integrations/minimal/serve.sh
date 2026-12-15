#!/bin/sh
set -eu
umask 077
cd /workbench
action=${1:-start}
case "$action" in start|stop|status) ;; *) echo "Usage: sh serve.sh [start|stop|status] [port]" >&2; exit 2 ;; esac
port=${2:-7777}
case "$port" in *[!0-9]*|0*|'') echo "Port must be an integer from 1 to 65535." >&2; exit 2 ;; esac
if [ "${#port}" -gt 5 ] || [ "$port" -gt 65535 ]; then
    echo "Port must be an integer from 1 to 65535." >&2
    exit 2
fi

if [ "$action" = start ] && [ ! -d openclank ]; then
    stage=$(mktemp -d .openclank.XXXXXX)
    trap 'rm -rf "$stage"' EXIT
    tar -xzf open-clank.tar.gz -C "$stage"
    test -x "$stage/openclank/python/bin/python3"
    mv -T "$stage/openclank" openclank
    rmdir "$stage"
    trap - EXIT
fi

export OPEN_CLANK_DATA_DIR=/workbench/profile
export HOME="$OPEN_CLANK_DATA_DIR/home"
export XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share"
export XDG_STATE_HOME="$HOME/.local/state" XDG_CACHE_HOME="$HOME/.cache"
mkdir -p "$HOME"
cd openclank
export OPEN_CLANK_FILES_SERVICE_BIN="$PWD/bin/odysseus-files-service"
export OPENCLANK_HISTORY_SERVICE_BIN="$PWD/bin/openclank-history-service"
export OPEN_CLANK_MEMERY_WORKER="$PWD/bin/memery-worker"
exec ./python/bin/python3 -B - "$action" "$port" <<'PY'
import sys
from pathlib import Path

from src.openclank.client_profiles import ClientProfile
from src.openclank.server_manager import LocalServerManager, ServerManagerError

profile = ClientProfile.create("minimal", f"http://127.0.0.1:{sys.argv[2]}")
manager = LocalServerManager(repo_root=Path.cwd(), state_dir=Path("/workbench/runtime"))
try:
    if sys.argv[1] == "start":
        result = manager.start(profile, wait_seconds=120, allow_auth_setup=True)
    elif sys.argv[1] == "stop":
        if not manager.pid_path.exists() and not manager.status(profile).running:
            print(f"{profile.url} stopped")
            sys.exit(0)
        result = manager.stop(profile, wait_seconds=45)
    else:
        result = manager.status(profile)
except ServerManagerError as error:
    sys.exit(str(error))
print(f"{result.url} {result.detail}")
PY
