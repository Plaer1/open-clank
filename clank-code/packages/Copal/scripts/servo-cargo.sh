#!/bin/sh
set -eu

# Servo's rusqlite release bundles an older SQLite amalgamation.
if ! pkg-config --atleast-version=3.54.0 sqlite3; then
    printf '%s\n' 'The Servo renderer needs SQLite 3.54.0 or newer and its pkg-config metadata.' >&2
    exit 1
fi
export LIBSQLITE3_SYS_USE_PKG_CONFIG=1
exec cargo "$@"
