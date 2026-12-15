# Open Clank · Beta 4

![Open Clank Beta 4 banner with a gold robot in a Santa hat and a giant eye rising over snowy mountains.](clank-code/docs/assets/beta4-celestial-eye.png)

Open Clank is a self-hosted workspace for chat, notes, files and code. Keep a journal page beside the source it describes, ask an agent to edit a file, then review the changes in chat.

[What's new in Beta 4](clank-code/docs/beta4.md) · [Get started](#get-started) · [Explore the workspace](#journal-source-and-graph) · [See the backgrounds](#make-the-workspace-yours)

## Journal, source, and graph

Open **Copal → Editor** to use **the orb**. Split the view to keep two files open side by side. In Journal, connect pages with `[[page names]]` and follow backlinks. The editor can render Markdown and pictures inside supported code comments.

![Open Clank Editor displaying agent_loop.py, with Rick Astley at the microphone inside its rendered Python docstring.](clank-code/docs/assets/agent-loop-editor.webp)

*The image is part of [agent_loop.py](clank-code/src/agent_loop.py). Open the file in Editor and its docstring renders in place.*

![Journal open in Editor, with project notes in the sidebar and links on the welcome page.](clank-code/docs/assets/journal.webp)

**Graph** lets you follow connections. Choose Journal for your notes or Wiki for wiki pages. In Code, open a project folder, expand a file into symbols, and follow a call to its definition.

![Code Graph in Editor showing the agent loop and its indexed Python symbols.](clank-code/docs/assets/code-graph.webp)

**Files** opens the same workspace as a directory. Here the agent loop sits alongside its settings, run tracking, and accounting modules.

![Files displaying the workspace’s src folder and four Python modules in Details view.](clank-code/docs/assets/files.webp)

## Learn, plan, and pick up where you left off

**TreeHouse**, the pre-alpha learning suite, connects lessons with hands-on practice. A lesson on recursive calls leads straight to induction and recursive data. Follow the connection now or resume it later.

![The Recursive calls lesson shows related topics and the prerequisite for practice.](clank-code/static/docs/media/manual-treehouse-linked-lesson/preview.webp)

- **Tasks, Calendar, and Timeline** separate your next steps from scheduled agent work. Sync your calendar and revisit project milestones.
- **Memery** brings approved facts and preferences into later chats. **History** lets you inspect a file change and restore an earlier version.
- **Model Comparison** runs one prompt across several models. Compare answers side by side or hide their identities while you choose.

## Make the workspace yours

Tile chat beside your editor. Point **Buddy** at a control or select a word to ask what it means. Choose **Clanker Starfield** in Appearance for animated streaks with dots, emoji or ASCII characters. Open **Clankshop** to watch tool activity move a factory or drive a car in Drift.

![Six Open Clank backgrounds: Signal Routes, Kene-inspired Signal Weave, Signal Loom, Emoji Drift, Matrix Rain, and Emoji Rain.](clank-code/docs/assets/backgrounds.webp)

## Image tools

Image mode is in alpha. Open a file to edit its layers, paint on the canvas, or mark a region for feedback in chat.

![The Rickroll frame open in Editor’s Alpha image mode, with tools on the left and Layers on the right.](clank-code/docs/assets/image-editor-alpha.webp)

## Get started

1. Find the [published releases](https://github.com/Plaer1/open-clank/releases) and check the version on the download. Beta 4 targets Windows x64, Linux x86_64 and Apple Silicon Macs. Choose **with-emoji** for the offline Kitchen artwork or **no-emoji** for a smaller download. Follow the [setup guide](clank-code/docs/setup.md).
2. Open the local address printed by the launcher and create the first administrator account. In **Settings → Provider/Model Management**, add a local model server, API provider, or supported subscription. Usage and billing depend on the provider.
3. Start a chat and choose a working folder, or open **Copal → Journal** to write your first page. **Tools → Instruction Manual** opens the illustrated guides in Editor.

For an isolated Linux x86_64 server, use [Open Clank with Minimal](clank-code/docs/minimal.md).

Building from source? Start in [clank-code/](clank-code/) and follow the [source setup guide](clank-code/docs/setup.md).

Agents use the server account’s OS permissions. Read the [security guide](.github/SECURITY.md) before granting access to personal files.

[Upgrade](clank-code/docs/upgrading.md) · [Backup and restore](clank-code/docs/backup-restore.md) · [Known limits](clank-code/docs/known-limits.md) · [Contribute](.github/CONTRIBUTING.md)

## Credits and license

Open Clank is licensed under [AGPL-3.0-or-later](LICENSE). See the [acknowledgments](clank-code/ACKNOWLEDGMENTS.md), [bundled component notices](clank-code/licenses/BUNDLED-COMPONENTS.md) and [reference credits](clank-code/licenses/REFERENCE-CREDITS.md).
