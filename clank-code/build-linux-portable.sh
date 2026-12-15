#!/bin/sh
set -eu
# Supply a task-owned standalone Python 3.14.10 with requirements and
# PyInstaller 6.22.3 installed. This script performs no global installation.
exec "${OPENCLANK_BUILD_PYTHON:-python3}" -B "$(dirname "$0")/scripts/linux_package.py" build "$@"
