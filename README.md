# Open Clank · Beta 4.2.1

![Open Clank Beta 4.2.1 banner with a golden robot overlooking snowy mountains beneath a celestial eye.](clank-code/docs/assets/beta421-mountain-eye.png)

Open Clank is a self-hosted workspace for chat, notes, files and code. Keep a journal page beside the source it describes, ask an agent to edit a file, then review the changes in chat.

[What’s new in Beta 4.2.1](#whats-new-in-beta-421) · [Get started](#get-started) · [Explore the workspace](#journal-source-and-graph) · [See the backgrounds](#make-the-workspace-yours)

## What's new in Beta 4.2.1

- **French joins the language picker.** Choose **Settings → Appearance → Interface language**. All 34 handbook chapters are available in the 11 supported languages.
- **Learn from a conversation.** Open [Learn](clank-code/docs/learning.md) in a saved chat to ask about a passage, practice a difficult topic or review cards.
- **Meet the Clanker in Den.** Open [Clankshop](clank-code/docs/clankshop.md) and choose **View → Den** to watch a single Clanker go about its day.

## Journal, source, and graph

Open **Copal → Editor** to use **the orb**. Split the view to keep two files open side by side. In Journal, connect pages with `[[page names]]` and follow backlinks. The editor can render Markdown and pictures inside supported code comments.

![Open Clank Editor displaying agent_loop.py, with a portrait of Rick Astley in the Python docstring.](clank-code/docs/assets/agent-loop-editor.webp)

*The image is part of [agent_loop.py](clank-code/src/agent_loop.py). Open the file in Editor and its docstring renders in place.*

![Journal open in Editor, with the page list on the left and links on the welcome page.](clank-code/docs/assets/journal.webp)

**Graph** lets you follow connections. Choose Journal for your notes or Wiki for wiki pages. Use Open folder… to open a project, expand a file into symbols, and follow a call to its definition.

![Graph showing links between pages of the Open Clank guide.](clank-code/docs/assets/code-graph.webp)

**Files** opens the same workspace as a directory. Here you can open agent_loop.py or constants.py in the editor.

![Files displaying two Python modules in a shared folder in Details view.](clank-code/docs/assets/files.webp)

## Learn, plan, and pick up where you left off

In a saved chat, choose [**Learn**](clank-code/docs/learning.md) to work through prerequisites, try a coding challenge or review due cards. Select a passage and choose **Ask about selection** to explore it in a side chat.

TreeHouse groups topics by category. Search by name and expand a topic to follow related links.

- **Tasks, Calendar, and Timeline** separate your next steps from scheduled agent work. Sync your calendar and revisit project milestones.
- **Memery** brings approved facts and preferences into later chats. **History** lets you inspect a file change and restore an earlier version.
- **Model Comparison** runs one prompt across several models. Compare answers side by side or hide their identities while you choose.

## Make the workspace yours

Choose **Settings → Appearance → Window manager** to set desktop and mobile layouts independently in this browser. Desktop defaults to **ClankerOS** and mobile to **ClankerMobile**. Choose **Fullscreen** on either to show one applet at a time. Developers can [register a window manager](clank-code/docs/window-managers.md).

Tile chat beside your editor. Point **Buddy** at a control or select a word to ask what it means. Choose **Clanker Starfield** in Appearance for animated streaks with dots, emoji or ASCII characters. Open [**Clankshop**](clank-code/docs/clankshop.md) to follow a worker in Workshop, wave to the resident in Den, steer through pickups in Drift or unlock machine parts in Idle. **Review** opens pending decisions from any view.

Use [daily summary playback](clank-code/docs/clankshop.md#review-daily-summaries) to compare a worker’s completed and failed calls over time. Completed tool calls unlock parts automatically. [Human activity tracking](clank-code/docs/clankshop.md#see-what-counts) is optional and starts off for each account. You can pause tracking or clear its counts while keeping earned upgrades.

![Six Open Clank backgrounds: Signal Routes, Kene-inspired Signal Weave, Signal Loom, Emoji Drift, Matrix Rain, and Emoji Rain.](clank-code/docs/assets/backgrounds.webp)

## Edit images in the Orb

Drop an image into any Orb view. Choose tools on the left and manage layers, colors and adjustments on the right. Save a PSD to keep layers editable or export a PNG to share. The editor runs locally and needs WebGL2 or WebGPU.

![The Orb image editor with a picture open, tools on the left and layers on the right.](clank-code/docs/assets/orb-image-editor.webp)

[Image editor guide](clank-code/docs/image-editor.md) · In the editor, choose **Help → Image editor guide**.

## Pair an Android phone

Use **Settings → Devices → Pair a device** to connect [Android Companion](clank-code/docs/android-companion.md). Choose what to share on the phone. Ask Buddy about selected text, set alarms or browse a shared folder. The Journal manual includes **Android Companion**.

## Find things fast

Press **F2** or **Ctrl+K** for Magic Box. Launch tools, switch windows or type @ to search chats. In Files, select audio and press Space to preview it. Graph opens the guide on first use. Usage separates estimates from reported costs.

## Get started

Beta 4.2.1 is a source preview. The downloads below are earlier releases. See the [Beta 4.20 release notes](clank-code/docs/beta4.md) for installer details.

**Windows 11 x64**. Stay on [Beta 4](https://github.com/Plaer1/open-clank/releases/tag/v0.1.4). Both 4.20 installers failed the first chat during testing.

1. Download [Beta 4.20](https://github.com/Plaer1/open-clank/releases/tag/v1.4.20-beta.4.20) for Linux x86_64 or Apple Silicon Macs. Choose **with-emoji** for the offline Kitchen artwork or **no-emoji** for a smaller download. Follow the [setup guide](clank-code/docs/setup.md).
2. Open the local address printed by the launcher and create the first administrator account. In **Settings → Provider/Model Management**, add a local model server, API provider, or supported subscription. Usage and billing depend on the provider.
3. Start a chat and choose a working folder, or open **Copal → Journal** to write your first page. **Tools → Instruction Manual** opens the illustrated guides in Editor.

For an isolated Linux x86_64 server, use [Open Clank with Minimal](clank-code/docs/minimal.md).

Building from source? Start in [clank-code/](clank-code/) and follow the [source setup guide](clank-code/docs/setup.md).

Agents use the server account’s OS permissions. Read the [security guide](.github/SECURITY.md) before granting access to personal files.

[Upgrade](clank-code/docs/upgrading.md) · [Backup and restore](clank-code/docs/backup-restore.md) · [Known limits](clank-code/docs/known-limits.md) · [Contribute](.github/CONTRIBUTING.md)

## Credits and license

Thank you to [@quackadoodlegpt](https://github.com/quackadoodlegpt) for the full French edition, including the expanded handbook and interface, and for the Workshop, Idle, Drift and mobile overhaul in [Clankshop PR #19](https://github.com/Plaer1/open-clank/pull/19).

Open Clank is licensed under [AGPL-3.0-or-later](LICENSE). See the [acknowledgments](clank-code/ACKNOWLEDGMENTS.md), [bundled component notices](clank-code/licenses/BUNDLED-COMPONENTS.md) and [reference credits](clank-code/licenses/REFERENCE-CREDITS.md).
