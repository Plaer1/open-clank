# Acknowledgments and third-party notices

Open Clank brings together Copal’s document workspace, Epic Games’ Lore history technology, the MiMo Code/opencode agent engine, and the Odysseus application foundation. We thank the authors of included code and assets, and the projects that informed its design.

Open Clank is distributed under **AGPL-3.0-or-later**; see [LICENSE](../LICENSE). Included components keep their own copyright and license terms. This document does not relicense them or describe the core as MIT/permissive. Full path/pin/version qualifications and asset fingerprints are in [Included component provenance](licenses/BUNDLED-COMPONENTS.md). If a credit is missing or misattributed, please open an issue.

## French edition

French localization credit goes to **[@quackadoodlegpt](https://github.com/quackadoodlegpt)** across the interface, handbook, installers and expanded current-release catalog. This includes all 507 keys added during integration and the updated handbook chapters that followed his [original contribution](https://github.com/quackadoodlegpt/open-clank/commit/8c6c905d3d45718a7f3545373a72c09462c96fdf).

## Clankshop contribution

**[@quackadoodlegpt](https://github.com/quackadoodlegpt)** contributed the complete Workshop, Idle, Drift and mobile overhaul in [PR #19](https://github.com/Plaer1/open-clank/pull/19). The Den loft and shared factory landmark build on that work.

## Companion services and tools

Open Clank interoperates with or invokes these when configured; this credit does not claim their complete products are bundled:

- Configured model/API providers, including Anthropic, DuckDuckGo, Google and OpenAI.
- [Dovecot](https://www.dovecot.org/) — IMAP server.
- [isync / mbsync](https://isync.sourceforge.io/) — mailbox sync (GPL-2.0).
- [Poppler](https://poppler.freedesktop.org/) supplies the host PDF tools for learning figures.
- [Py-FSRS](https://github.com/open-spaced-repetition/py-fsrs) by Open Spaced Repetition (MIT) schedules review cards. [tzdata](https://github.com/python/tzdata) (Apache-2.0) supplies time zone data on Windows.
- [onnx-asr](https://github.com/istupakov/onnx-asr) and [ONNX Runtime](https://onnxruntime.ai/) enable optional host transcription. **NVIDIA** created [Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3). **istupakov** converted and quantized the [INT8 ONNX edition](https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/tree/96a516af41686ac16739edcdf3f3292d8cab5789). The model is an optional download under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- [Ollama](https://github.com/ollama/ollama) — local model serving (MIT).
- [OpenSSH](https://www.openssh.com/) — remote server/key-management tools (BSD-style terms).
- [Radicale](https://github.com/Kozea/Radicale) — CardDAV/CalDAV (GPL-3.0).
- [tmux](https://github.com/tmux/tmux) — terminal multiplexer (ISC).

## Editors, spelling, icons and fonts

- **CodeMirror / Lezer** — selected editor/parser packages and lazy language chunks; [versions and full MIT/dependency notices](licenses/CODEMIRROR-LICENSES.md).
- **D3 Force** powers graph layout. [D3 Force](https://github.com/d3/d3-force) · [ISC notices](static/js/vendor/d3-force-LICENSE.txt)
- **Fonts** — Comic Clank and Comic Clank Mono by the Comic Clank Project Authors, including Comic Clank Mono Bold for the wordmark, with upstream contributions from Comic Neue, Fira Code and OpenDyslexic. The installer uses Comic Clank and Comic Clank Mono. The application payload also retains the separate Comic Neue Regular font. Thanks to the authors of these families, Inter and Fredoka. Thanks to Liga Comic Mono, formerly bundled, and to Shannon Miwa, dtinth and Ilya Skriblovsky for the Comic Mono lineage and Fira Code ligatures. The file named GohuFont.ttf identifies internally as Untitled1/Unknown 2025, so the inherited Gohu/WTFPL claim is unverified for these bytes. [Font variants, copyright and notices](licenses/FONT-NOTICES.md)
- **Icons** — original shared Open Clank SVG geometry is separate from Lucide assets used in Copal React source; [Lucide ISC / Feather MIT texts](licenses/FRONTEND-LICENSES.md).
- **JetBrains Mono** is present in the MiMo source tree. [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) · [OFL notice](licenses/JetBrainsMono-OFL.txt)
- **Material Icon Theme** is present in the MiMo source tree. [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme) · [MIT notice](licenses/Material-Icon-Theme-MIT-LICENSE.txt)
- **Mermaid** and **Shiki** with its JavaScript regex and TextMate dependencies provide local diagrams and highlighting. [retained frontend notices](licenses/FRONTEND-LICENSES.md).
- **nspell 2.1.5**, Titus Wormer and contributors, with **dictionary-en 4.0.0 / SCOWL** — [complete spelling and compound dictionary notices](static/js/copal/SPELLING-LICENSES.md). The dictionary is not described as a single MIT work.
- **Pretext** prepares text for Matrix Rain. [Pretext](https://github.com/chenglou/pretext) · [MIT and dependency notices](static/js/vendor/pretext-LICENSE.txt)
- **shadcn/ui** supplied shared UI patterns in Copal. [shadcn/ui](https://github.com/shadcn-ui/ui) · [MIT notice](licenses/shadcn-ui-MIT-LICENSE.txt)

## Inspiration and studies

We thank the people whose work shaped our editor, graphs, memory and agent workflows. The project-by-project list includes the harnesses we studied for delegation, memory and desktop controls, the seven OpenCoven projects, Bitterbot Desktop and the desktop and research references behind these features. [Reference credits](licenses/REFERENCE-CREDITS.md)

- [**ShelterYourAgents**](https://github.com/kierandevv/ShelterYourAgents/tree/a35553d1814da62a128334b870672bf9da36a44e) by kierandevv (MIT) inspired grouping workers by status, keeping stations stable and suppressing repeated alerts.
- [**Flipper Zero firmware**](https://github.com/flipperdevices/flipperzero-firmware/tree/7185455fe47e09ecb45457dc4cf73f3dba1c129d) informed how Den chooses and interrupts quiet routines.
- [**LearnHarness**](https://github.com/amosblomqvist/learnharness/tree/60302c52a81f55b264c996d10a921969cb388fa5) by amosblomqvist (AGPL-3.0) inspired the side conversation, evidence, teaching and practice workflows described in [Learn](docs/learning.md).
- **AgentsView**, Kenn Software LLC, informed the Usage layout and workflows. [AgentsView](https://github.com/kenn-io/agentsview)
- **Anti-slop writing studies** by [Jalaal](https://github.com/jalaalrd/anti-ai-slop-writing), [Miqdad Badjuber](https://github.com/miqdadbadjuber/anti-slop) and the [Rossmann Group](https://github.com/realrossmanngroup/no_ai_slop_writing_rules) gave us the idea to do something simpler. Open Clank uses one short writing instruction.
- **Henxels** inspired Open Clank Hexes. [Henxels](https://github.com/benquemax/henxels) · [MIT notice](licenses/henxels-MIT-LICENSE.txt)
- **iii** informed automatic background job wakeups. [Engine](https://github.com/iii-hq/iii) · [Workers](https://github.com/iii-hq/workers) · [Harness](https://github.com/iii-hq/oh-my-harness) · [Scenarios](https://github.com/iii-hq/harness-e2e) · [CLI](https://github.com/iii-hq/iii-cli)
- **Jane Street** informed the questioning and teaching methods in Vibe Check and TreeHouse. [Agent skills](https://github.com/janestreet/agent_skills)
- **llm.log**, lanesket, informed logging design. [llm.log](https://github.com/lanesket/llm.log)
- **llm_intercept**, Mathias Lechner, informed logging design. [llm_intercept](https://github.com/mlech26l/llm_intercept)
- **Matt Pocock** inspired the interview approach in Vibe Check and the shorter writing defaults. [Skills](https://github.com/mattpocock/skills)
- **PLwC Personal**, Mirco Hoedt, informed how Memery reviews observations before they change lasting behavior. [PLwC Personal](https://github.com/mhoedt-ai/PLwC-Personal) · [Study and upstream license](licenses/BUNDLED-COMPONENTS.md#plwc-personal)
- **Snowfall.js**, Cople, inspired Winter Buddy’s drifting flakes. [Snowfall.js](https://cople.github.io/Snowfall.js/)

The [study record](licenses/BUNDLED-COMPONENTS.md#adapted-code-and-design-studies) documents the inspected pins and scope of reuse.

## Integrated roots and adapted code

- **Copal** — integrated document/knowledge workspace, Editor/Wiki and native storage/shell foundations. Its local source is packages/Copal/ and related Open Clank adapters. No verified public upstream/author or separate package-root license was found; the record retains that qualification rather than inventing a license.
- **[gcf-go](https://github.com/blackwell-systems/gcf-go)**, Dayna Blackwell — adapted format fixtures for the native GCF codec. [MIT notice](packages/mimo-code/packages/cli/native/gcf/NOTICE)
- **[llmfit](https://github.com/AlexsJones/llmfit)**, Alex Jones — Cookbook hardware/model fit adaptations; [MIT notice](licenses/llmfit-MIT-LICENSE.txt).
- **[Lore](https://github.com/EpicGames/lore)** — included storage technology under packages/openclank-history/vendor/lore/, used by the Open Clank History wrapper. MIT, copyright 2026 Epic Games Inc.; [license](packages/openclank-history/vendor/lore/LICENSE) and [nested notices](licenses/BUNDLED-COMPONENTS.md#integrated-source-roots).
- **[MiMo Code](https://github.com/XiaomiMiMo/mimo-code) / [opencode](https://github.com/anomalyco/opencode)** — included managed agent/model engine in packages/mimo-code/. MIT, copyright Xiaomi Corporation / MiMo Code 2026 and opencode 2025; [retained license](packages/mimo-code/LICENSE), [historical opencode notice](licenses/opencode-MIT-LICENSE.txt). See the installer’s **MiMo Code package and skill licenses** entry for declarations from the shipped manifests and links to component notices.
- **[Odysseus](https://github.com/odysseus-dev/odysseus)** — major inherited application/code lineage, AGPLv3; incorporated base and adaptation scope in the [source-root record](licenses/BUNDLED-COMPONENTS.md#integrated-source-roots).
- **[OpenIntelligentUI](https://github.com/CopilotKit/OpenIntelligentUI)**, Atai Barkai — adapted TreeHouse authoring workflow. [MIT license](licenses/OpenIntelligentUI-MIT-LICENSE.txt)
- **[Superpowers](https://github.com/obra/superpowers)**, Jesse Vincent — debugging material included in the MiMo skill bundle. [MIT license](licenses/Superpowers-MIT-LICENSE.txt)
- **[Tongyi DeepResearch](https://github.com/Alibaba-NLP/DeepResearch)**, Alibaba-NLP/Tongyi Lab — research/search pipeline adaptations; [Apache-2.0 notice](licenses/DeepResearch-Apache-2.0.txt).
- **[TOON](https://github.com/toon-format/toon)**, Johann Schopplich — the 4.4 specification and reference implementation guided the engine’s bounded codec and conformance work. [MIT license](licenses/TOON-MIT-LICENSE.txt)

## Noto Kitchen Emojis

Thanks to **Google**, Jennifer Daniel and the emoji design team for Noto Emoji and Emoji Kitchen artwork, and to **Xavier Salazar** for the combination catalogue. [Artwork attribution and license notices](licenses/GOOGLE-EMOJI-NOTICE.md)

The **Notomoji Kitchen Lean** pack fills 17 gaps and adds seven vector families. Thanks to the **Twemoji** contributors for artwork used in those families. [Twemoji notice](licenses/NOTOMOJI-TWEMOJI-CC-BY-4.0.txt)

The local pack has 146,983 available Kitchen combinations and 17 recorded upstream 404 exceptions (of 147,000 expected). Noto acquisition records and runtime/sample identities are different counts. See the [artwork record](licenses/BUNDLED-COMPONENTS.md#google-artwork-and-catalogue) for pins, exact counts and local delivery scope.

## Optional features and license scope

charset-normalizer and pypdf support extraction/encoding; PyMuPDF is optional for PDF forms and has its own AGPL/commercial terms. markitdown is optional for Office/EPUB extraction (MIT); the configured extras are declared in requirements-optional.txt. caldav is dual GPL-3.0-or-later/Apache-2.0. Installing or omitting these does not change Open Clank’s root AGPL license. Earlier prose about an MIT core or copyleft applying only to one feature was incorrect and is withdrawn. The manifests, lockfiles and dependency distributions determine installed versions and their full notices; this table preserves inherited credits, not a complete resolved dependency bill of materials.

## Other frontend and service dependencies

Bundled docx, html2pdf.js (including html2canvas and jsPDF), mammoth.js, node-qrcode and SheetJS/xlsx retain their component terms. KaTeX 0.19.1 and optional browser Python/Pyodide 314.0.8 load from CDNs. Mermaid 12.4.1 is local. Historical highlight.js/PDFObject credits are qualified separately; see the [actual load/version/license record and remaining acquisition gaps](licenses/BUNDLED-COMPONENTS.md#other-frontend-bundles-and-runtime-loads).

The optional ntfy and SearXNG services retain their own licenses. Chroma is credited for its use in earlier releases. [Service/dependency scope](licenses/BUNDLED-COMPONENTS.md#services-and-installation-dependencies) distinguishes those services from optional install/runtime dependencies.

## Python dependencies

Core (`requirements.txt`) and optional (`requirements-optional.txt`):

| Package | License |
|---|---|
| bcrypt | Apache-2.0 |
| BeautifulSoup4 | MIT |
| caldav | GPL-3.0-or-later OR Apache-2.0 (dual; used under Apache-2.0) |
| charset-normalizer | MIT |
| ChromaDB (historical compatibility; absent from current requirements) | Apache-2.0 |
| croniter | MIT |
| cryptography | Apache-2.0 / BSD-3-Clause |
| ddgs (optional, replaces the former duckduckgo-search package name) | MIT |
| FastAPI | MIT |
| fastembed | Apache-2.0 |
| HTTPX | BSD-3-Clause |
| icalendar | BSD-2-Clause |
| markdown | BSD-3-Clause |
| markitdown (optional — Office/EPUB text extraction) | MIT |
| MCP (Model Context Protocol SDK) | MIT |
| NumPy | BSD-3-Clause |
| Pydantic / pydantic-settings | MIT |
| **PyMuPDF** *(optional — form-filling only)* | **AGPL-3.0** — see [license scope](#optional-features-and-license-scope) |
| pyotp | MIT |
| pypdf | BSD-3-Clause |
| pytest / pytest-asyncio | MIT / Apache-2.0 |
| python-dotenv | BSD-3-Clause |
| python-multipart | Apache-2.0 |
| qrcode\[pil] | BSD-3-Clause |
| SQLAlchemy | MIT |
| Uvicorn | BSD-3-Clause |
| youtube-transcript-api | MIT |

## Thanks to

The [upstream credit record](https://github.com/Plaer1/open-clank/commit/a7cdbeb19bac4630aebfe8d2a5888c703867b447) acknowledges people, GitHub Apps, and service bots in the projects we studied. Its commit message lists their original roles and source commits.

The inherited Odysseus acknowledgments thanked these models and contributors.
We preserve that historical credit:

- **Claude** (Anthropic)
- **Codex** (OpenAI)
- **DeepSeek V3.1 · DeepSeek V4 Pro · DeepSeek V4 Flash**
- Friends, for helping me debug.
- **gpt-oss-120b** — the legend that kicked this project off.
- **Qwen3-235B**

## PhotoCraft

The Orb embeds [PhotoCraft v0.24.6](https://github.com/storytold/photocraft) for local image editing. See the [distribution notes](static/vendor/photocraft/README.md), [notice](static/vendor/photocraft/NOTICE), [attributions](static/vendor/photocraft/ATTRIBUTION.md), [MIT](static/vendor/photocraft/LICENSE-MIT) and [Apache 2.0](static/vendor/photocraft/LICENSE-APACHE) licenses.

## Android Companion

[@quackadoodlegpt](https://github.com/quackadoodlegpt) built a typed assistant and an Android controls menu in [PR #18](https://github.com/Plaer1/open-clank/pull/18) and reported testing them on an Android 15 emulator. His work covered the default assistant, Internet, volume, Data Saver, notifications, exact alarms, overlays and shared storage. Companion incorporates those ideas into its existing assistant and device tools.

## Bug fixes and testing

Thanks to [@quackadoodlegpt](https://github.com/quackadoodlegpt) for the Beta 4.20 bug reports, reproductions and fixes across search, contacts, calendar, chat, compaction and startup, including the work to make CSV imports and exports round-trip correctly.
