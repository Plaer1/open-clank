# Open Clank Linux package

This local Linux x86_64 GNU/glibc package targets the recorded Garuda Linux
KDE Wayland host. See its accompanying verification report for completed checks. Run `./openclank --version`, `./openclank engine verify --json`, then
`./openclank server start --open-browser`. Use `server status` and `server stop` for the
server owned by this installation. Open the loopback URL printed by start.
Persistent data belongs in `~/.open-clank/data` or the configured data root,
not inside the extracted directory. Keep the complete directory together.

To run this package in an isolated environment, follow [Open Clank with Minimal](minimal.md).

The host supplies glibc and ordinary system libraries. The optional native
KDE adapter requires compatible Qt6 and KF6 KIO libraries. Without those,
the native thumbnail backend is unavailable. Ordinary Files operations and
eligible direct image previews remain available. KDE is the required desktop qualification; GNOME/COSMIC are deferred.
No universal distribution, ARM64, musl, older glibc or old CPU support is claimed.
The managed Engine uses Bun's Linux x64 AVX2 target. `build-provenance.json`
records actual ELF dependencies, symbol versions and build host; a measured
symbol floor does not prove compatibility with an older distribution.

The manifest detects accidental payload changes; it is not a signature or
an independent authenticity proof. Check the separately delivered archive
SHA256 before extraction. Preserve relative internal symbolic links and modes.
No system installation, provider credentials or model download is required.

Build from `clank-code/` in a matching source checkout using Rust 1.100.1, Bun 1.4.5, standalone CPython
3.14.10, PyInstaller 6.22.3 and patchelf 0.19.3.0. Install requirements in that private Python;
run `pip check`. Build locked release binaries `memery-worker`, `memery-migrate`,
`openclank-history-service`, `openclank-history-prepare-copy`,
`openclank-history-index-copy`, `odysseus-files-service`,
`odysseus-linux-thumbnail-helper`, and `openclank-agent-supervisor`. Build the
Supervisor from this checkout's `packages/openclank-agent-supervisor/Cargo.toml`.
Build `odysseus-kde-thumbnail-adapter` and `openclank-tray` together from `native/linux` in a Debian 13 build environment with CMake, `qt6-base-dev` and `libkf6kio-dev`. The AppImage builder checks both binaries against the Qt 6.8 baseline. They load the target desktop’s Qt and KIO libraries and preview plugins.
Put all nine binaries in the `--native-bin` staging directory. Build and verify the Engine using
`scripts/openclank_engine.py --install-root ENGINE build --target linux-x64`.
Collect component notices with `scripts/linux_notices.py`, then run the builder.

```sh
OPENCLANK_BUILD_PYTHON=/private/python/bin/python3 ./build-linux-portable.sh \
  --output /fresh/output --python-root /private/python \
  --engine-root /verified/engine --native-bin /staged/native \
  --notices /verified/component-notices
python3 scripts/linux_package.py verify --bundle /extracted/openclank
```

The Supervisor defaults to `<native-bin>/openclank-agent-supervisor`. Use
`--native-agent-supervisor PATH` to override its location. The notice collector
includes the Supervisor's locked dependency closure by default. The builder
checks the executable, bus schema and matching notices before assembling the
package and records the Supervisor's build ID. Qualify the relocated archive
from a fresh directory with its bundled interpreter.

```sh
env -i PATH=/usr/bin:/bin HOME=/tmp \
  ./openclank/_internal/python/bin/python3 -I \
  ./openclank/_internal/scripts/qualify_linux_native_agent_pair.py
```

The check runs an isolated local text turn, restarts both processes, verifies
persisted engine history and rejects a duplicate submit. It uses a local
synthetic provider. Managed account and tool parity require separate qualification.

AppImage payload staging takes the same prepared notice directory as its final
positional argument `NOTICES`. It takes the Supervisor from
`<native>/openclank-agent-supervisor` and accepts the same path override.

```sh
python3 scripts/appimage/stage_payload.py OUT PYTHON ENGINE NATIVE VENDOR NOTICES
```

Add `--warm` to check the optional managed Linux warm slot. It compares
foreground admission for a cold owner and a prewarmed owner, verifies that
each gets its own Engine process, and checks that the warm intent creates no
account profile, callback socket or provider request. Set
`OPEN_CLANK_AGENT_SUPERVISOR_WARM_DRIVER=1` on an explicitly selected native
Linux lane to enable the feature. The default is off.

The signed-in composer starts in Agent mode. Choose Chat for read-only answers,
or use `/plan` to start planning in Agent mode. Chat status shows when planning
is active. These turns use the Rust supervisor and the bundled MiMo Engine for managed models. The Host sends the effective tool permissions, handles approval and
records the turn. Reopening a saved chat uses its existing session. A failed
native admission surfaces in Chat. The regular chat path has no ACP fallback.

The archive check above covers packaging and process recovery. To qualify a
deployment, send from the default Agent composer with a tool-capable model,
approve a tool call, restart the Host, and continue the saved chat. Verify that both replies belong
to the original session while ACP process creation is disabled in the fixture.

The optional Linux Screenshot portal helper is built separately from the pinned
`native/capture/Cargo.lock` with `cargo build --locked --release --manifest-path
native/capture/Cargo.toml --bin openclank-native-capture`, then staged as
`openclank-native-capture` in `--native-bin` before a fresh package build. The
notice collector includes its locked dependency closure. Omit the binary to
leave screenshot capture unavailable without affecting startup. The artifact
inventory records its target, binary hash and declared source inputs; these do
not independently prove the binary was built from those inputs. Portal and
compositor behavior remains unqualified until deliberately tested. The native
refresh command refuses capture payloads; use a fresh package build so the
binary and notices are reviewed together.

The separate optional retained-frame helper is built from the same lock with
`cargo build --locked --release --manifest-path native/capture/Cargo.toml
--features frames --bin openclank-native-capture-frame` and staged as
`openclank-native-capture-frame` in `--native-bin`. It is independently optional;
missing it leaves retained frames unavailable and does not affect ordinary
startup or the Screenshot helper. The notice collector resolves the `frames`
feature and records the lock-bound feature closure. GStreamer and the PipeWire
GStreamer plugin are system-provided runtime dependencies (GStreamer is
LGPL-2.1-or-later; the PipeWire plugin declares MIT); this package does not
install them or claim they are bundled or qualified. A missing compatible
library, plugin, compositor or permission leaves frames unavailable. The optional
VP8/WebM trim profile additionally requires system GStreamer core `fdsrc`,
Good matroska (`matroskademux` and `webmmux`) and Good vpx (`vp8dec` and
`vp8enc`) elements, and system libvpx. These GStreamer elements are LGPL-2.1-or-later;
libvpx is BSD-3-Clause with an additional [upstream patent notice](https://chromium.googlesource.com/webm/libvpx/+/master/PATENTS).
These declarations do not install, bundle or qualify those system components.
A missing decoder or encoder leaves this optional profile unavailable. The native
refresh command refuses either optional capture binary, requiring a fresh build
with matching notices. Actual portal and frame behavior remains unqualified.

An optional human-selected audio recording profile can be compiled into that
same helper using `--features frames,audio-foundation`. Its explicit capability
probe requires PipeWire 1.0.5 or newer and the installed GStreamer factories for
the recording and audio pipelines. GStreamer base audio conversion, resampling
and Opus elements are LGPL-2.1-or-later; system libopus is BSD-3-Clause (see its
[license and patent notices](https://github.com/xiph/opus/blob/main/COPYING)).
These system components are not installed or bundled by the package. A frames-only
helper remains valid; absent audio support leaves the optional audio profile
unavailable. The current controller polls the PipeWire loop at 1 ms, with CPU and
real-device cadence limits. Discovery does not qualify portal, hardware, complete
loss detection or physical A/V synchronization. No device is opened by the probe.

The optional Copal native shell is outside this browser-app package. Builds,
local tests and packaging do not deploy or publish anything. Root LICENSE
and component notices under `_internal/licenses` accompany this AGPL source.

The builder records exact hashes of all public source inputs, including the
uncommitted Linux changes, in build provenance. The accompanying source
archive contains those corresponding files without checkout metadata or build
products. `scripts/linux_notices.py --output NOTICES --python-archive FULL`
collects notices using the same installed Python environment and native Cargo
cache. FULL is the standalone Python 3.14.10+20261201 x86_64 GNU full archive,
SHA256 `a302dcf98d9950dafdc2e724040f683957d776666d0a915e510b49d3809c607e`.
The install-only Python asset URL and SHA256 are pinned in the builder.
Engine dependencies require node-gyp 11.5.0 and Node in the build PATH;
keep their package manifest and caches in a separate build-tools directory.
Use `cargo build --locked --release --jobs 2 --manifest-path CRATE/Cargo.toml
--bin NAME` for each listed Rust binary and `cmake -S native/linux -B BUILD
-DCMAKE_BUILD_TYPE=Release; cmake --build BUILD --parallel 2` for KDE.
No Rust fixture/test features are allowed in the production FM executable.

The builder removes the verified standalone Tcl libraries' `/tools/deps/lib`
build-time RUNPATH using patchelf. Before/after SHA256 and removed paths are
recorded in provenance; unexpected absolute loader paths fail the build.
Run `scripts/qualify_linux_portable.py --archive ARCHIVE --output FRESH`
for isolated relocation, child Python, first-run auth, native Files/Editor,
KDE thumbnail, and public CLI start/status/stop/restart qualification. It uses
a disposable HOME/XDG/data root and `PATH=/usr/bin:/bin`; Qt/KDE desktop IPC
must be available in the execution environment.

KIO selects plugins through the adapter application's `PreviewSettings` and
the KDE configuration cascade. It does not automatically read Dolphin's
`dolphinrc` preferences. The tested empty configuration cold defaults selected
directory/image/JPEG plugins. SVG/PDF/video cold checks explicitly enabled
those already-installed plugins in an isolated adapter configuration. Validated
shared-cache passthrough is independent of that plugin list while the native
backend is admitted; no additional desktop/plugin installation is implied.

Known CLI limitation: after authentication is configured, bare `server start`
receives HTTP 401 from the protected readiness endpoint and tears down its
new process. Use `server start --open-browser` for initial launch and restart;
that supported browser-app path admits the owned authentication endpoint.
`server status` may report running with readiness unavailable without
authentication. Authenticated application routes remain protected.
