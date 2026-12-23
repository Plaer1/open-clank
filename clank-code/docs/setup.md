# Open Clank Setup Guide

For a fresh installation, find **Beta 4.20** on the [releases page](https://github.com/Plaer1/open-clank/releases). Choose [macOS](#macos) or [Linux](#linux). If you already use Open Clank, follow [Upgrading](upgrading.md) first.

**Windows 11 x64** users should stay on [Beta 4](https://github.com/Plaer1/open-clank/releases/tag/v0.1.4). Both 4.20 installers opened, but the native agent failed on the first chat. This release omits the Windows installers.

Each desktop download comes in two editions. `with-emoji` includes the offline Kitchen pack. `no-emoji` uses regular emoji by default. Download just one installer and its matching `.sha256` file. Check the file before opening it. On Linux run `sha256sum -c <filename>.sha256`. On macOS use `shasum -a 256 -c <filename>.sha256`. On Windows compare `Get-FileHash .\<filename> -Algorithm SHA256` with the digest in the checksum file. Replace `<filename>` with the downloaded name, including its extension.

## Find the handbook

Open **Tools → Instruction Manual**. In **Settings → Help**, choose **Instruction Manual** or **Wiki documentation** to read the same official pages in Editor or Wiki mode. To try an example, open **Copal → Journal** and create a journal page.

Start document work in Files with **File → New file…**;
choose destination/name and continue in Editor. Wiki handles linked pages,
rich authoring and section embeds. The inherited Odysseus document editor is no longer
an improvement target; existing document data and email compatibility remain.

Media in the Instruction Manual describes the visible scene. Setup or empty
screens do not attest to provider access, OS privileges or completed external
actions.

## Recommended: native installation

### macOS

On Apple Silicon with macOS 15 or later, mount the downloaded `.dmg`, open **Open Clank Setup** and review the terms and credits. Follow the wizard to install OpenClank.app in your Applications folder. Eject the disk image and launch the installed app. Quit the running app from its menu bar icon before updating.

The beta uses an ad hoc signature and has no Apple notarization. Gatekeeper may block it. The source installation below is another option.

#### macOS source alternative

The Apple Silicon source installation has passed fresh-install qualification.
Install Homebrew, ARM-native Python 3.11 or later, [Rust/Cargo](https://rustup.rs/)
and Xcode Command Line Tools (`xcode-select --install`). This alternative builds
locally; Intel Macs remain unqualified.

From the root of the matching Beta 4.20 source checkout, run the following commands. For optional artwork, see [Offline emoji artwork](#offline-emoji-artwork).

```sh
cd clank-code
./start-macos.sh
```

The launcher prepares the venv, runs setup and starts the validated bootstrap.
On Apple Silicon, use ARM-native Python rather than a Rosetta interpreter.
Setup builds/verifies the managed engine and may download pinned Bun/build
dependencies. It also runs locked Cargo release builds for the native memory,
History, Files and QuickLook workers; these artifacts are required for the
workspace features. Keep Cargo and the platform compiler available when rerunning
setup. The first build may take several minutes and needs additional disk space
for dependency and compiler outputs. Python requirements alone are insufficient.

The default address is `http://127.0.0.1:7777`. The launcher loads missing values
from `.env`; exported shell values win. `OPEN_CLANK_PORT` / `OPEN_CLANK_HOST`
then take precedence over `APP_PORT` / `APP_BIND`. Keep loopback until a trusted
network path and HTTPS are configured.

### Linux

Use an x86_64 GNU/Linux system with glibc and AVX2. From the download directory, run the following commands for the smaller edition. For the full edition substitute `with-emoji` in both commands.

```sh
chmod u+x Open-Clank-Beta-4.20-linux-x86_64-no-emoji.AppImage
./Open-Clank-Beta-4.20-linux-x86_64-no-emoji.AppImage
```

Choose the integrated installation for a desktop entry or use portable mode to run the AppImage directly. Setup can open in your browser when the GTK interface is unavailable. First launch can take several minutes.

#### Run in a Minimal box

For an isolated server on Linux x86_64 with AVX2, follow [Open Clank with Minimal](minimal.md). The guide covers startup, browser access and keeping your data between sessions.

#### Linux from source

From the root of a fresh Beta 4.20 source checkout, create a virtual environment, install the
dependencies and run setup.

```bash
cd clank-code
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
python setup.py
openclank server start
openclank server status
```

Python 3.11 or later, Rust/Cargo and a C/C++ compiler are required. Setup builds
the memory and History workers. Setup verifies the managed engine and may
fetch the pinned Bun toolchain if that engine needs rebuilding. Local model
serving is optional; GPU, runtime, model and memory requirements depend on the
selected model. Cookbook background downloads and serves use `tmux`.

### Windows release package

These instructions apply to Beta 4.

Run the downloaded `-Setup.exe` on Windows 11 x64. The beta installer is unsigned. Review the terms and choose an installation directory. Setup defaults to `%LOCALAPPDATA%\Programs\Open Clank Beta\windows-x64`. If a previous beta occupies that folder, follow [Upgrading](upgrading.md) before replacing it.

Setup includes a private Python runtime, the engine and native helpers. The full edition embeds the emoji pack. Start **Open Clank** from the Start menu to open the local setup page. **Stop Open Clank** stops the server. Uninstalling removes the application and shortcuts and keeps your personal data.

### Windows

For development on Windows, use the repository's [one-command launcher](#native-windows), which prepares
the environment and starts the service. The manual Windows setup is also
documented there.

## First sign-in and model access

Interactive setup asks you to create the first Open Clank administrator. A
non-interactive setup can use `OPEN_CLANK_ADMIN_USER` and
`OPEN_CLANK_ADMIN_PASSWORD`, or it generates a temporary password and prints
it in local setup output. Keep the credential private
and change it after the first login.

The Open Clank administrator account is separate from a model provider
account. In **Settings → Provider/Model Management → Add provider**, choose the **Local**, **API**, or
**Subscription** setup card, then select a model in Chat. **Connected models** is
the inventory of connections already added to the account. A subscription
login and API key may have different billing and quota rules; check the
provider's account controls before sending requests.

Open **TreeHouse** to search Open Clank, AI, Programming and Games topics.
**Copal → Achievements** tracks first launch, first chat reply, first theme
saved and first file saved in the Orb.

To bring over conversations from another harness, open **Settings → Integrations → Import work**. For memory notes, open **Settings → Memery → Import memory**. [Supported export formats](harness-import.md).

## Start, stop and inspect

After setup installs the command into the virtual environment, activate that
environment and use the local service profile:

```bash
openclank server start
openclank server status
openclank server stop
```

These commands manage the service started through the CLI. Stop a foreground
launcher/bootstrap with Ctrl+C in its terminal. Stop the actual deployment's writers and any other
workers sharing its stores before restore or conversion.

The CLI uses the selected client profile's address, initially
`http://127.0.0.1:7777`, rather than `.env` bind settings. For a different
loopback port:

```bash
openclank profile add local-7900 http://127.0.0.1:7900 --auto-start --use
openclank server start --profile local-7900
```

For a foreground source run with an explicit address:

```bash
python scripts/openclank_bootstrap.py serve --host 127.0.0.1 --port 7777
```

Bootstrap verifies managed-engine provenance and current provider-store state
before importing the app. Pass `--data-dir /absolute/data` **before** `serve`
to select an explicit store. Direct `python -m uvicorn app:app` skips this
contract and is not the normal startup recipe.

## Updates and data

Use [the upgrade preflight](upgrading.md) for existing data: record the installed
revision/deployment and actual stores, stop relevant writers, preserve verified
recovery copies, and apply only the conversions that installation needs.
Setup refuses certain legacy stores/settings; changing a path does not move
data. After changing builds, follow the migration steps for your installed version.

Review [backup coverage](backup-restore.md), including Copal, History and host
workspaces.

<details>
<summary>Cookbook and local models</summary>

**Remote servers.** In **Cookbook -> Settings -> Servers**, generate the
Open Clank SSH key and add the public key to the remote server's
`~/.ssh/authorized_keys`. From the host you can also run:

```bash
ssh-copy-id -i data/ssh/id_ed25519.pub user@server
```

**macOS details.** The launcher attempts optional Homebrew installs for `tmux`,
`llama.cpp` and Apfel. On Apple Silicon, when Apfel is available, it starts an
Apfel endpoint on port `11435`. Metal/Apple-native and GGUF serving depend on
the backend and model format. Apfel availability does not promise every
MLX/Apple model works. vLLM/SGLang GPU workflows need their supported Linux
CUDA/ROCm environment. Connect compatible endpoints through **Provider/Model Management → Add provider**.

</details>

### Native Windows

For the packaged edition, see [Windows release package](#windows-release-package).

**Launcher for a fresh installation** (creates the venv, installs
dependencies, runs setup and starts the validated bootstrap). Start at the root of the Beta 4.20 source checkout. See [offline emoji artwork](#offline-emoji-artwork) for the optional pack.

```powershell
cd clank-code
powershell -ExecutionPolicy Bypass -File .\launch-windows.ps1
```

Or do it by hand:

```powershell
cd clank-code
py -3.14 -m venv venv
venv\Scripts\Activate.ps1
pip install -r requirements.txt
python setup.py
python scripts/openclank_bootstrap.py serve --host 127.0.0.1 --port 7777
```

If `python` points at an older interpreter, use `py -3.12` (or another installed
3.11–3.14 version) for the venv step.

**Exposing on a LAN/Tailscale (Windows):** the launcher binds to `127.0.0.1` and
does **not** read `APP_BIND` / `OPEN_CLANK_HOST` from `.env`, so editing `.env`
alone leaves the native Windows server on loopback. Pass the launcher's
`-BindHost` flag instead:

```powershell
powershell -ExecutionPolicy Bypass -File .\launch-windows.ps1 -BindHost 0.0.0.0
```

The foreground bootstrap takes the same address as `--host 0.0.0.0`. Bind
outside loopback only for a trusted LAN/VPN such as Tailscale; authenticate
with a real account and do not expose the port directly to the public internet.

**Requirements:** Python 3.11–3.14, [Rust/Cargo](https://rustup.rs/) and the Visual
Studio C++ Build Tools/Windows SDK for your Python/host architecture. Setup
builds the native memory, History, Files and Windows thumbnail workers from
source and may fetch pinned Bun/build dependencies for the managed engine.
This source build wiring does not qualify frozen ARM64 or x64 packages. For Cookbook background commands and the agent shell tool,
also install
[Git for Windows](https://git-scm.com/download/win) (provides `bash.exe`).
Local GPU *serving* of vLLM/SGLang needs Linux/WSL2; for a local model on Windows,
[Ollama](https://ollama.com/download) is one endpoint option — connect it under **Provider/Model Management → Add provider** at
`http://localhost:11434/v1` in Settings.

Open the address printed by the launcher, normally `http://127.0.0.1:7777`,
and sign in with the administrator created during setup. Configure model
connections in **Settings → Provider/Model Management → Add provider**.

## Troubleshooting & Advanced Setup

### Legacy Chroma data

Chroma is retired as a live vector/RAG authority. An environment switch cannot
enable a second Chroma backend. Preserve old payloads as historical data for
reviewed explicit conversion matched to the installation; tools and receipts
are kept privately by the operator and are not included in a source clone.
Memery is the default intended memory/RAG authority.
`NativeMemoryProvider` compatibility selection remains in source; it does not
restore Chroma and is not a second recommended deployment path.

### HTTPS + LAN/Tailscale exposure

Keep the app on loopback when the proxy shares its host, terminate HTTPS at a
trusted reverse proxy/private gateway, and forward to the selected app port.
Set `SECURE_COOKIES=true` for that HTTPS entrypoint. Remote CLI profiles require
verified HTTPS. See [private deployments](#private-or-proxied-deployments) and
[SECURITY.md](../../.github/SECURITY.md).

When a proxy must reach the app across a private network, choose the bind with
the actual interface: macOS `APP_BIND` (or `OPEN_CLANK_HOST`), Windows `-BindHost`,
or foreground bootstrap `--host`. `openclank server` lifecycle management uses
loopback profiles. Changing `.env` does not change a running process or override
an explicit launcher flag.

### Common self-host traps (30-second fixes)
A grab-bag of small gotchas that otherwise turn into long debugging sessions.

- **Copy buttons do nothing over a plain-HTTP Tailscale/LAN URL.** Browsers only expose the clipboard API (`navigator.clipboard`) on **secure origins** — HTTPS, or `localhost`. Over `http://100.x.y.z:7777` it is blocked. Serve over HTTPS (see *HTTPS + LAN/Tailscale exposure* above); `localhost` is exempt, so copy still works on the host itself.
- **Self-hosted ntfy reminders.** Configure an ntfy server URL reachable from Open Clank and the phone. In the Android ntfy app, subscribe to the topic and enable **Instant delivery**.
- **Local mail (Dovecot) login fails: "Plaintext authentication disallowed on non-encrypted connections."** Your IMAP/SMTP server is refusing cleartext auth over an unencrypted link. Prefer enabling TLS on the mail server; on a trusted LAN only, you can allow cleartext (Dovecot: `disable_plaintext_auth = no`).
- **Calendar/contacts (Radicale) won't sync.** Point Open Clank at the **full collection URL** with its trailing slash — e.g. `http://host:5232/<user>/<collection-id>/` — not just the server root. Radicale shows this address for each calendar/address book in its web UI.

### Optional Dependencies
`requirements-optional.txt` contains packages that unlock extra features. It is not installed by default.

| Package | Feature unlocked |
|---------|-----------------|
| `faster-whisper` | Local speech-to-text (microphone -> text) via the "local" STT provider. |
| `ddgs` | DuckDuckGo as a search provider option. |
| `PyMuPDF` | PDF page rendering in the side viewer panel and form-filling. (Note: AGPL-3.0) |
| `markitdown` | Office/EPUB document text extraction (converts .docx/.xlsx/.pptx/.xls/.epub to Markdown). |

### Faster, reproducible installs with uv (optional)

[uv](https://docs.astral.sh/uv/) can replace the venv/pip steps. A requirements
install does not create a lockfile. For a fresh macOS/Linux source environment:

```bash
uv venv venv --python 3.14
uv pip install --python venv/bin/python -r requirements.txt
source venv/bin/activate
python setup.py
openclank server start
```

On Windows, select `venv\Scripts\python.exe` instead and activate the Windows
venv. `requirements.txt` is not a complete lock: it mixes unpinned requirements,
exact pins and version ranges. Resolve a lock separately for your target OS:

```bash
uv pip compile requirements.txt -o requirements.lock
uv pip sync --python venv/bin/python requirements.lock
```

Compile resolves the declared requirements; it does not snapshot currently
installed packages. The ignored lock is platform-specific. Regenerate it
deliberately for dependency updates, and keep the existing-data preflight
separate from dependency installation.

### Email: Google and Outlook / Office 365

Mail supports configured IMAP/SMTP accounts and Google OAuth. Google Workspace /
.edu setup uses **Connect with Google** after the administrator configures the
OAuth client/callback. Microsoft OAuth and Graph Mail are not implemented;
Microsoft accounts requiring OAuth cannot use the password form. See
[mail setup and Microsoft limits](email-outlook.md). App login, model-provider
login and mailbox authorization are separate.

## Security Notes
Open Clank is a self-hosted workspace with powerful local tools: shell access, file uploads, model downloads, web research, email/calendar integrations, and API tokens. Treat it like an admin console.

- In Agent mode, the selected workspace is the starting folder for relative paths. Personal chats can use absolute paths. Both use the Agent file permissions configured for the account. A grant limited to a workspace or chat applies only in that workspace or chat. Shell access has its own permission.
- Application access always requires an authenticated account, including local development.
- Use `SECURE_COOKIES=true` when Open Clank is served through HTTPS by a trusted reverse proxy or private access gateway.
- Do not expose it directly to the public internet without HTTPS and a trusted reverse proxy or private access layer.
- Keep `.env`, `data/`, `logs/`, databases, uploads, generated media, backups, auth/session files, API keys, and model/provider tokens out of Git and private shares. They are ignored by default.
- Review `data/auth.json` after first boot: disable open signup unless you intentionally want it, make only your own account admin, and keep demo/test accounts non-admin.
- Non-admin users do not get shell/Python/file read/write by default, and admin-only routes/tools such as MCP management, API tokens, webhooks, model/cookbook serving, backup/vault, and app settings are admin-gated. Other features are controlled by per-user privileges, so review each user's privileges before exposing a deployment.
- Rotate any API keys or tokens that were ever pasted into a shared chat, demo, screenshot, or log.
- If you enable API tokens or webhooks, create separate tokens per integration and delete unused ones.
- Prefer binding manual development runs to `127.0.0.1`; bind to `0.0.0.0` only when you intentionally want LAN/reverse-proxy access.
- Keep SearXNG, ntfy, Ollama, vLLM, llama.cpp, databases, and raw model/provider APIs internal-only. Expose only the authenticated Open Clank web/API entrypoint through your trusted proxy or private access layer.
- Before publishing a fork, run `git status --short` and confirm no private files from `.env`, `data/`, `logs/`, uploads, backups, or local databases are staged.

### Private or proxied deployments
Open Clank serves plain HTTP on its app port. For a native/source installation, a typical private setup is:

1. Keep Open Clank on localhost, for example `127.0.0.1:7777`.
2. Terminate HTTPS at a trusted reverse proxy or private access gateway.
3. Put the authenticated Open Clank web/API entrypoint behind that layer.
4. Keep raw service and model ports internal-only.

Cloudflare Access, Tailscale, Caddy, nginx, and Traefik can all fit this pattern; none are required by Open Clank. If your access layer reaches Open Clank on the same host, proxy to `http://127.0.0.1:7777` and use `SECURE_COOKIES=true` for the HTTPS entrypoint.

For Cloudflare Tunnel and Access, native Google sign-in, or both, see [Sign-in for a self-hosted Open Clank](authentication.md).

`ALLOWED_ORIGINS` lists exact permitted origins for cross-origin browser/API clients; ordinary same-origin reverse-proxy access usually does not need a special CORS entry.

Common private service ports

| Port | Service |
|---|---|
| `7777` | Open Clank raw app port |
| `8080` | SearXNG |
| `8091` | ntfy |
| `11434` | Ollama |
| `8000-8020` | Common local model/provider APIs |

## Configuration
Most model setup is done in **Settings**. Open **Provider/Model Management → Add provider** to choose the
**Local**, **API**, or **Subscription** setup card, then choose the model in
Chat. **Connected models** is the inventory of connections already added to the
account. Provider credentials belong in the supported connection form, not in
chat prompts or source control. Use `.env` for application and non-model
integration settings needed before first boot. Some older provider environment
variables are rejected during setup; use the current Settings flow instead.
Key settings:

| Variable | Default | Description |
|---|---|---|
| `SEARXNG_INSTANCE` | `http://localhost:8080` | SearXNG URL. |
| `APP_BIND` | `127.0.0.1` | macOS and foreground bootstrap default. Windows uses `-BindHost`; CLI uses its profile. |
| `APP_PORT` | `7777` | macOS and foreground bootstrap default. Windows uses `-Port`; CLI uses its profile. |
| `ALLOWED_ORIGINS` | `http://localhost,http://127.0.0.1` | Comma-separated exact permitted origins for cross-origin browser/API clients. |
| `SECURE_COOKIES` | request scheme | When unset, HTTPS ASGI requests receive Secure cookies and HTTP requests do not. Set `true` behind a trusted proxy or private access gateway unless its configured proxy middleware establishes the HTTPS ASGI scheme; a caller-supplied `X-Forwarded-Proto` header is never trusted directly. |
| `OPEN_CLANK_DATA_DIR` | source `data/`; frozen `~/.open-clank/data` | Native data root. Does not move existing data. |
| `DATABASE_URL` | SQLite `app.db` under resolved data root | Validated startup requires that installation SQLite URL. External/historical stores need separate backup/migration review. |
| `OPEN_CLANK_MEMERY_DB_PATH` | `memery.db` under the resolved data root | Existing installations reuse `frankenmemory.db` in place. Back up externally configured stores separately. |
| `OPENCLANK_HISTORY_ROOT` | `history/` beside History settings | History root override; preserve separately if outside live `data/`. |
| `COPAL_LOOSE_ROOT` | `copal-vaults/` under resolved data root | Loose vault root; preserve the entire vault, including `.copal` metadata and associated media. Back up separately when outside the source profile’s `data/`. |
| `FM_CODE_INDEX_LEASE_SECONDS` | `99999` | Code-index stale-run recovery lease in seconds (60–99999). This is not an indexing timeout; lower it only when faster abandoned-run recovery is preferred. |
| `OPEN_CLANK_CHAT_UPLOAD_MAX_BYTES` | `10485760` | Chat/agent attachment cap in bytes. Raise for larger local PDFs or text documents. |
| `OPEN_CLANK_GALLERY_UPLOAD_MAX_BYTES` | `104857600` | Files/Imps image upload cap in bytes (100 MB). |
| `OPEN_CLANK_GALLERY_TRANSFORM_UPLOAD_MAX_BYTES` | `26214400` | Imps transform input cap in bytes (25 MB). |
| `OPEN_CLANK_MEMORY_IMPORT_MAX_BYTES` | `10485760` | Memory import file cap in bytes (10 MB). |
| `OPEN_CLANK_PERSONAL_UPLOAD_MAX_BYTES` | `26214400` | Personal document upload cap in bytes (25 MB). |
| `OPEN_CLANK_EMAIL_COMPOSE_UPLOAD_MAX_BYTES` | `26214400` | Email compose attachment cap in bytes (25 MB). |
| `OPEN_CLANK_STT_MAX_AUDIO_BYTES` | `26214400` | Speech-to-text audio cap in bytes (25 MB). |
| `OPEN_CLANK_ICS_MAX_BYTES` | `10485760` | Calendar `.ics` import cap in bytes (10 MB). |

Setup/app dotenv loading preserves exported environment values. Bootstrap resolves
data/host/port before app import: export critical native path settings or pass
`--data-dir` explicitly, rather than assuming a file-only change is sufficient.
macOS loads `.env` in the launcher; Windows bind/port flags and CLI profiles use
the separate precedence above.

All upload-limit vars are validated (must be a positive integer) and optional; an invalid value fails fast at startup.

### Built-in MCP servers (optional setup)

Open Clank registers a few built-in MCP servers at startup. The npx-based ones (currently the browser server, `@playwright/mcp`) only start when their npm package is already in the local npx cache. If a package isn't cached, that server is skipped with a startup log message explaining what to do, so a fresh install does not block on a multi-minute npm download or hang if Playwright system dependencies are missing.

To enable the browser MCP (page navigation, screenshots, vision), run once:

```bash
npx -y @playwright/mcp@latest --version
```

That installs `@playwright/mcp` plus Playwright (~300 MB total). Restart Open Clank and the server will register it at startup.

## Architecture
```
app.py                   # FastAPI entry point
core/      auth, database, middleware, constants
src/       llm_core, agent_loop, agent_tools, chat_processor, search/
routes/    chat, session, document, memory, model … endpoints
services/  docs, memory, search, hwfit (Cookbook) …
static/    index.html + app.js + style.css + js/ (modular front-end)
static/docs/media/       reusable media for the Instruction Manual
docs/      operator setup, upgrade and reference guides
```

## Data

Fresh source checkouts default to `clank-code/data/` (Git-ignored). Existing source installations can keep their checkout-root profile. See [updating an existing source checkout](upgrading.md#updating-an-existing-source-checkout).
Frozen builds default to `~/.open-clank/data`; native overrides use
`OPEN_CLANK_DATA_DIR`. Current hosted source uses one Files-backed backend:
Editor/Wiki uses the loose vault at `COPAL_LOOSE_ROOT` or `DATA_DIR/copal-vaults`.
Preserve that entire root, including document files, `.copal` identity/revision/
history/trash metadata and associated media. An independent loose-root override
needs independent backup. Older installed revisions may retain a Redb database
and assets under their configured root; preserve that complete store and its
matching installed revision independently. The current hosted source does not
select that backend. Standalone Copal’s native store is separate.

Inventory the installed build's selected backend and actual configured root;
do not infer active storage from a source default or switch backends to match
these docs. History, Memery, mail attachments and approved host workspaces
may also live separately. Preserve every actual path, database and encryption
key. Historical Chroma data is migration input, not an optional live backend.

To back up or restore the configured data paths, see the
[Backup & Restore guide](backup-restore.md).

## Offline emoji artwork

Emoji Drift and Emoji Rain use the local Notomoji Kitchen Lean pack when it
is installed. Regular emoji are available as a fallback.

The offline pack includes 148,218 Kitchen combinations and regular Noto emoji. [Artwork credits](../licenses/GOOGLE-EMOJI-NOTICE.md)

For manual setup, stop Open Clank and place the matching `emoji-assets.pack`
under `static/vendor/google-emoji/` in a source installation, or under
`assets/google-emoji/` in a packaged app’s data directory. Move any existing
pack aside so you can restore it if needed. Then verify and restart.

```bash
python3 scripts/emoji_asset_bundle.py verify
```

Packaged apps use `openclank assets verify`. The indexed edition is 395,116,544
bytes, SHA-256 `445a3af27d2ca2c4c5ffb113b4005932d1d72623957b9898f5ea15fcc7debc1e`.
It reduces the color palette of 111,754 sprites while retaining transparency,
dimensions and every SVG. Existing profiles can keep the original Beta 4 pack.

To rebuild from the original 453,985,280-byte Beta 4 release asset, use Pillow
13.0.0 with libwebp 1.6.0 and SQLite 3.55.0. Choose a new output directory.

```bash
python3 scripts/compact_emoji_artwork.py --pack /path/to/original/emoji-assets.pack --manifest static/vendor/google-emoji/bundle-manifest.json --output compact
python3 scripts/emoji_asset_bundle.py verify --pack compact/emoji-assets.pack
```

For release builds, supply the release tag containing the verified
`emoji-assets.pack`. The pack stays outside Git.
