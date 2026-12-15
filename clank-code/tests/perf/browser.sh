#!/bin/sh
# The fixture's browser with extra flags. Used only when PERF_BROWSER_ARGS is
# set (for example "--use-angle=gl-egl --ignore-gpu-blocklist" together with
# --gpu for a hardware-GPU run); harness.mjs then points OPENCLANK_CHROMIUM_BIN
# here and names the real browser in PERF_BROWSER_BIN.
exec "$PERF_BROWSER_BIN" $PERF_BROWSER_ARGS "$@"
