# Included component and asset provenance

Updated December 3, 2026. [Acknowledgments](../ACKNOWLEDGMENTS.md) is the reader entry point. This record maps included paths, pins and notices. Component licenses apply to their own material. The [reference credits](REFERENCE-CREDITS.md) cover design studies and evaluations.

## Adapted code and design studies

| Component | Verified use | Notice |
| --- | --- | --- |
| AWS Libcrypto and its Rust bindings | The History service uses AWS-LC through jsonwebtoken. The Cargo lock records both bindings and the native library. | [Redistributed notices](AWS-LC-NOTICES.txt) |
| gcf-go | Tests under `packages/mimo-code/packages/cli/native/gcf/tests/` adapt grammar fixtures from gcf-go v1.7.1, commit `7932542c36819f8dfd6e7eab33be093c08f46de5`. The finite-table decoder and fixtures also follow SPEC 7.4.7–8 in [v1.8.0](https://github.com/blackwell-systems/gcf-go/tree/60359da93a77656bb146b8824724725b7c571777), covering constant columns and keyed value groups. Open Clank implements the codec in Rust. The separate gcf-proxy and Codex plugin were studied. | [Dayna Blackwell, MIT](../packages/mimo-code/packages/cli/native/gcf/NOTICE) |
| JetBrains Mono | MiMo’s console mail templates include the Regular and Medium font files. The Regular file also occurs in the AgentsView website tree. | [JetBrains Mono Project Authors, OFL](JetBrainsMono-OFL.txt) |
| Material Icon Theme | The MiMo UI source tree’s `packages/ui/src/assets/icons/file-types/` includes SVGs shared with ZCode. Representative `abc.svg`, `angular.svg` and `adobe-illustrator.svg` match Material Icon Theme upstream. | [Material Extensions, MIT](Material-Icon-Theme-MIT-LICENSE.txt) |
| OpenIntelligentUI | `static/js/copal/treehouseLearningAssets.js` adapts the authoring workflow from `8391a94c1c3939c679e40ddd7bfc08a9ef690e70` and carries the full notice. The trial SVG template was removed during review. | [Atai Barkai, MIT](OpenIntelligentUI-MIT-LICENSE.txt) |
| shadcn/ui | Copal redistributes common components, including `packages/Copal/src/hooks/use-mobile.ts` and `packages/Copal/src/components/ui/label.tsx`. The same templates also occur in Logseq, mem0 and Zep examples. | [shadcn, MIT](shadcn-ui-MIT-LICENSE.txt) |
| Superpowers | MiMo’s Compose debugging skill includes a byte-identical `condition-based-waiting-example.ts` from upstream `2ce8aa15d05bd57213e6f746f953aafb7ded7a8b`. The active CLI and parallel opencode source contain copies. | [Jesse Vincent, MIT](Superpowers-MIT-LICENSE.txt) |
| TOON 4.4 | The bounded encoder and decoder in `packages/mimo-code/packages/cli/src/util/toon-subset.ts` implement a subset of the specification. The conformance work used the spec and reference implementation at `d09c3d33e37389345a74bd96981eb96dd9be6c5e` and `e247c423e0a38bca3477b17fecdf6ef4feeb5584` respectively. Their MIT texts are byte-identical. | [Johann Schopplich, MIT](TOON-MIT-LICENSE.txt) |

llmfit (Alex Jones, MIT): services/hwfit/, Cookbook routes/UI and scripts/odysseus-cookbook; [notice](llmfit-MIT-LICENSE.txt), [source](https://github.com/AlexsJones/llmfit). Tongyi DeepResearch (Alibaba-NLP/Tongyi Lab, Apache-2.0): research/search pipeline adaptations under services/research/, services/search/ and src/research_handler.py; [notice](DeepResearch-Apache-2.0.txt), [source](https://github.com/Alibaba-NLP/DeepResearch). These historical adaptation records do not establish a single exact acquisition pin for all current files.

Hexes was inspired by [Henxels](https://github.com/benquemax/henxels) v0.11.1; src/hex_contract.py identifies an Open Clank implementation, not a Henxels runtime dependency. [Existing MIT notice](henxels-MIT-LICENSE.txt) remains.

[AgentsView](https://github.com/kenn-io/agentsview/tree/94ddc2381c68ca39d8e02830385adc73c40dfacc), inspected pin `94ddc2381c68ca39d8e02830385adc73c40dfacc` (Kenn Software LLC 2026, MIT), informed Usage/activity interface layout and workflows. Native first-party Usage files are static/js/usage*.js and services/stats/. The available implementation/study ledger establishes inspiration, not a path-level copied-source ledger; no AgentsView telemetry service, session importer, fonts or kit-ui asset is claimed as included.

Logging design studies: [llm_intercept](https://github.com/mlech26l/llm_intercept/tree/f5c5a11aa3d257c94c42699f79803375c7140dc4), Mathias Lechner 2025 MIT; [llm.log](https://github.com/lanesket/llm.log/tree/9b292ebee2f613e8a0a61df9713bd0aebc645914), lanesket 2025 MIT. The current source/ledger does not establish substantial copied code from either. They are credited as study inputs, not distributed interception/CA tooling. If a future path-level copying record establishes incorporation, retain its exact applicable notice then.

### PLwC Personal

Mirco Hoedt’s PLwC Personal 1.0.0 was a design reference for Memery. The reference checkout stays outside the application and installer. The current PLwC-owned material carries the PolyForm Internal Use License 1.0.0, with additional permissions for personal use and redistribution of complete, unmodified official releases. Earlier Apache-2.0 material has its own terms. [Inspected source](https://github.com/mhoedt-ai/PLwC-Personal/tree/c8f21edfdfeda9b9dba71733a6ca066c8f95f531) · [Upstream licensing and permissions](https://github.com/mhoedt-ai/PLwC-Personal/blob/c8f21edfdfeda9b9dba71733a6ca066c8f95f531/LICENSING.md)

## Asset fingerprints

SHA256 values identify the inspected bytes, not a new license grant or a rebuild claim.

| Artifact | SHA256 |
| --- | --- |
| static/fonts/ComicClank-Bold.woff2 | `b3e7d5b53162f3370192fb8a6d57bbfa5c823ff60859abaaea6568e507f711c2` |
| static/fonts/ComicClank-BoldItalic.woff2 | `b9f86542b1eb57a5e5906c3d9ac880db8fb4dd1462e4da8a15b128c399e45564` |
| static/fonts/ComicClank-Italic.woff2 | `dd24062c080fbb8132aea2c13246243082540569a65bf86e14b7e73b3f531464` |
| static/fonts/ComicClank-Light.woff2 | `9562aaedaaaab156b6047c17551f499192eddf92f37f558243a7f5ab11125ca9` |
| static/fonts/ComicClank-LightItalic.woff2 | `a0ce9764990956ec15538d5b9e15062a4bae22011af858155127c82d1cd7d69a` |
| static/fonts/ComicClank-Medium.woff2 | `0097d13f404fc100739ec61a2f9ed9b19fc2ab3f169fc1a88ba766b477c1d1e0` |
| static/fonts/ComicClank-MediumItalic.woff2 | `fb568d20af05941b22e66a882f07fff5e79a6f3c6b76acbca9459880ee2aee87` |
| static/fonts/ComicClank-Regular.woff2 | `1abdf18c0e312917c1619b3583ff31636cedce7a70add58058522fa0a0e006c6` |
| static/fonts/ComicClank-SemiBold.woff2 | `3095699c1cc068da11df87fe7b5634760faf9b101fce903d45dc7dc70b11c724` |
| static/fonts/ComicClank-SemiBoldItalic.woff2 | `9e45882d25494c47b10e7ddedf7cfcba26c65e1142042535de7f2b0f4ade167f` |
| static/fonts/ComicClankMono-Bold-Wordmark.woff2 | `0a2ee83a6b916659f052b598e4dbc6646c0fc6ff5519c2d6769bf608b0d9ab2e` |
| static/fonts/ComicClankMono-Bold.woff2 | `73a4863ef41c912c18f6f29d1e9b027c45125333de8c202555d6dcd6e08ef487` |
| static/fonts/ComicClankMono-BoldItalic.woff2 | `8539f1ac97c83d720343e5aa210e3ed0384acd802ce0ce41d3f7ea0282b3d063` |
| static/fonts/ComicClankMono-Italic.woff2 | `c9422d541c2800e0f5959c54075ae8e74e03cb8b123c52317c0ec1fd0612b369` |
| static/fonts/ComicClankMono-Light.woff2 | `e19890a9a61a9d46403c10f71ce5db748c6de4fc2735b63b66c20d428fb3f635` |
| static/fonts/ComicClankMono-LightItalic.woff2 | `aa683b03765e94a8cf2a5f22dc59e14e6062df0855c245593b414dd3feaa44b5` |
| static/fonts/ComicClankMono-Medium.woff2 | `ee0d14d69299c6d3be1e5bed32dd2b5791185d923560f0e479dde2059cca9a55` |
| static/fonts/ComicClankMono-MediumItalic.woff2 | `a8174cf8792eb3cac8d6fe3b1d096db89c132b225d4b6f3e98c2c4f0eb3a1e45` |
| static/fonts/ComicClankMono-Regular.woff2 | `8477c7565cd3f7e749a35e1614666751120b8c9ed6f4067a5da512f110a34231` |
| static/fonts/ComicClankMono-SemiBold.woff2 | `4b83d255a6bf8457eae0063b23f91ca95bdb7546594a4f353cf9fc167969a030` |
| static/fonts/ComicClankMono-SemiBoldItalic.woff2 | `be634cded5ef9f84e167d5da68a982e7915ac5a3e770e73d1ce036aa85daa28b` |
| static/fonts/ComicNeue-Regular.woff2 | `dc603c8b97ea803cc1377f15a8cd952ca2fb7408e322b8025099ad1cbf6eaf4f` |
| static/fonts/custom/GohuFont.ttf | `db1c6de2a3c60e441948f10a5078b11952531850e7cb205b9be6037963ab660a` |
| static/fonts/FiraCode-Light.woff2 | `e3aa3db06cfb19dfc0b0f1f38355add3e8d1ef45d3af39ce95d9ca7d96114e6c` |
| static/fonts/FiraCode-Regular.woff2 | `a6ce59520b90e15d7062ffef214f94c8add5a4085c0bbb1683602ef227a4d1fe` |
| static/fonts/FiraCode-SemiBold.woff2 | `d16779aa6dfc7c4effe686ece5bdf4b1356a7352167e37fa256f596a9d428f11` |
| static/fonts/Fredoka-Variable.woff2 | `9e0bcbe720edcfdc16b33a4fe164cc4aba400f7b5b23755a725e6e333580ae9c` |
| static/fonts/Inter-Medium.woff2 | `7e80d9f65861ee6836a0081d4e75d88fb8789e5651d05edbc49640442a9610ee` |
| static/fonts/Inter-Regular.woff2 | `338239f6b590b8ced3bf857654d32da3fd3663294cd3003651ed57aa3abd7aa1` |
| static/fonts/Inter-SemiBold.woff2 | `5013f48d77ab627b1db7c2415914284ef09abc3f60a8e0d0d8f3cd1bfebefb5e` |
| static/fonts/OpenDyslexic-Bold.woff2 | `b534a0b84ef3cca941ebdb506ce3f4e0010aa4ef881271bac8b6959dbf694fbf` |
| static/fonts/OpenDyslexic-Regular.woff2 | `0441bc21071e42db57c217f93fbc48d3b55a2987c02814c94dc93621c42e8695` |
| static/lib/document-bundles/word.js | `6ab1d33f88d5cdc7f44e0b889e98932f81794440e2ee65b308bb846843cedb14` |
| static/lib/document-bundles/pdf.js | `d3f3a46e714caa477fad55fe3b5dad8d50320fe9ae9430425735227e42817699` |
| static/lib/document-bundles/diagrams.js | `e518d2510639ab86acc16e9a50f62540e43ca56f806351184e1dc7a18544dca8` |
| static/lib/mammoth.browser.min.js | `92914a3708cfdf1e62cb553d1856a7fedab21da83d8ee82845de2f897b368cab` |
| static/lib/qrcode.min.js | `8f6c4052d756bbc5307497b60ed8125a5da142302b50beaad7773ae9e68eea0b` |
| static/lib/shiki.bundle.js | `4c7d41990e5343c29041e28d2599b1a4ee55da9d8c54a765b02e5479487ea6ba` |
| static/lib/xlsx.full.min.js | `cc015130aa8521e7f088f88898eba949ccdcbfb38df0bd129b44b7273c3a6f41` |

## Editor, spelling and icons

[CodeMirror/Lezer notices](CODEMIRROR-LICENSES.md) enumerate selected source imports, installed closure versions and full copyright/license texts. [Frontend/icon notices](FRONTEND-LICENSES.md) retain Shiki/RegExp-engine dependency texts and Lucide ISC/Feather MIT notices. Spell worker: nspell 2.1.5 plus dictionary-en 4.0.0 en_US/SCOWL 2020.12.07; [complete compound notices](../static/js/copal/SPELLING-LICENSES.md) include Kevin Atkinson, Ispell/Geoff Kuenning, Princeton WordNet, UKACD/J Ross Beresford, VarCon/Benjamin Titze and public-domain sources. Do not flatten the dictionary to MIT. Original shared Open Clank SVGs are identified by static/js/uiIcons.js; separate Copal React sources import lucide-react 1.83.0. No Lucide inclusion is inferred in CodeMirror.

The repository's GitHub social card uses the [Open Clank Beta 3 PNG](../docs/assets/github-social-preview.png), rendered from the [editable SVG](../docs/assets/github-social-preview.svg).

## Google artwork and catalogue

[Local bundle manifest](../static/vendor/google-emoji/bundle-manifest.json) pins the Notomoji Kitchen Lean inputs and runtime pack. The local pack contains 146,983 Google Kitchen combinations, 17 restorations for missing upstream pairs, and 1,218 new SVG family combinations. Regular Noto emoji retain 1,924 resolvable identities and a 1,916-entry sampler. Packaged images are served from disk.

The [Noto Kitchen Emojis notice](GOOGLE-EMOJI-NOTICE.md) credits Google’s Noto and Emoji Kitchen artwork, Twemoji’s contribution to the new families, and Xavier Salazar’s combination catalogue. Noto SVG artwork carries [Apache-2.0](../static/vendor/google-emoji/noto-svg/SVG-LICENSE). The [Noto font OFL notice](../static/vendor/google-emoji/noto-svg/FONT-OFL-LICENSE) covers the separate font family. Kitchen sticker redistribution terms remain unverified.

## Integrated source roots

| Root | Source and acquisition | Included scope / modifications | Retained notice |
| --- | --- | --- | --- |
| Copal | Local integrated package; package version 0.2.0. No verified public upstream/author or separate package-root license in the inspected source/ledger. | packages/Copal/, src/openclank/copal_*.py, routes/copal_*.py, static/js/copal*; Editor/Wiki/database/native-shell integration. First-party root terms apply where appropriate; no inferred third-party Copal license is assigned. | Existing per-file/dependency notices preserved. Unknown public origin/package-license disposition is explicit. |
| Lore | [EpicGames/lore](https://github.com/EpicGames/lore/tree/317f48b918f0b4d43de104d99e80ac4a57b697df), `317f48b918f0b4d43de104d99e80ac4a57b697df`, v0.14.0 (workspace 0.13.1-nightly) | packages/openclank-history/vendor/lore/ storage dependency closure; Open Clank history service wrapper and explicit durability/compaction repairs. This is not the complete Lore desktop product. | [Epic Games Inc.2026 MIT](../packages/openclank-history/vendor/lore/LICENSE); nested [glob-match MIT](../packages/openclank-history/vendor/lore/vendor/glob-match/LICENSE), [quinn-proto MIT](../packages/openclank-history/vendor/lore/vendor/quinn-proto/LICENSE-MIT)/[Apache](../packages/openclank-history/vendor/lore/vendor/quinn-proto/LICENSE-APACHE), [rpmalloc](../packages/openclank-history/vendor/lore/lore-base/native/thirdparty/rpmalloc/LICENSE). |
| MiMo Code / opencode | [XiaomiMiMo/mimo-code](https://github.com/XiaomiMiMo/mimo-code), incorporated base [`f8b87f631277fc99f956740f7c83122132f87d3e`](https://github.com/XiaomiMiMo/mimo-code/commit/f8b87f631277fc99f956740f7c83122132f87d3e), original Open Clank import `f53c8a3e86f258164ff47eae00a03559a38895cf`. Selectively backported session-ID conflict handling (`832941ef`) and overflow recovery (`a2ad358a`). See the [vendor manifest](../packages/mimo-code/openclank-vendor.json). | Open Clank carries `packages/mimo-code/`, including `packages/opencode/`, with local adaptations for the managed engine, credentials, providers, IPC and History. | [MiMo/opencode MIT](../packages/mimo-code/LICENSE), Xiaomi Corporation / MiMo Code 2026 and opencode 2025. See the [historical opencode notice](opencode-MIT-LICENSE.txt). |
| Odysseus | [odysseus-dev/odysseus](https://github.com/odysseus-dev/odysseus), incorporated base `d96c7af3df769508de01900b2264520b649caa4c` per canonical upstream-sync receipt. Selective backports cover preset restore (`6e47bfd2`), document selection (`4bd1660d`), speech (`46d902fe`), mail parsing and prefetch (`052bd417`, `682662d3`, `96aca520`), calendar recurrence (`0096533c`) and chat printing (`1e34f938`). | Inherited Python/web workspace across app.py, src/, routes/, services/, static/; Open Clank branding, native/editor/agent integrations and later changes. Pin is an incorporated base, not a claim of full later upstream parity. | AGPLv3 root [LICENSE](../../LICENSE); original source notices preserved. No separate author name invented. |

## Open provenance items

Copal public origin/separate package license; file named GohuFont.ttf actual origin/license; per-grammar Shiki source closure. These are candid source limitations, not claims of permission and not feature-removal instructions. Existing notices and assets are preserved.

## Other frontend bundles and runtime loads

[Build source and locked npm versions](../scripts/browser-bundles/) · [Current browser dependency notices](BROWSER-BUNDLE-NOTICES.txt).

| Actual artifact / runtime load | Version authority / purpose | Component license and source |
| --- | --- | --- |
| KaTeX CDN tags in static/index.html |0.19.1; math | MIT [KaTeX](https://github.com/KaTeX/KaTeX) |
| Pyodide lazy CDN in static/js/codeRunner.js |314.0.8; Python in browser, optional invoked runtime | MPL-2.0 [Pyodide](https://github.com/pyodide/pyodide), with its separately licensed Python/packages |
| static/js/vendor/d3-force.js | D3 Force 3.0.1 and pinned dispatch, quadtree and timer 3.0.2 dependencies used by graph layout | [ISC notices](../static/js/vendor/d3-force-LICENSE.txt) · [Build provenance](../static/js/vendor/d3-force-PROVENANCE.md) |
| static/js/vendor/pretext-matrix.js | `@chenglou/pretext` 1.0.0, local browser bundle for Matrix Rain glyph preparation | MIT and upstream third-party notices. [Full notices](../static/js/vendor/pretext-LICENSE.txt) · [Build provenance](../static/js/vendor/pretext-PROVENANCE.md) |
| static/lib/document-bundles/word.js | DOCX 9.16.2, bundled from published ESM | MIT. Includes the upstream embedded fflate 0.8.3 and Nano ID 6.0.2 per the [DOCX release lock](https://github.com/dolanmiu/docx/blob/8fed97ef529a6e467fc23cf07d41c07f15823df7/package-lock.json). |
| static/lib/document-bundles/pdf.js | html2pdf.js 0.14.0 source, jsPDF 4.2.1 and html2canvas | MIT. Shares the DOMPurify 3.5.0 chunk with Mermaid. |
| static/lib/mammoth.browser.min.js | Mammoth 1.13.0, upstream browser build | BSD-2-Clause. [Project](https://github.com/mwilliamson/mammoth.js). |
| static/lib/document-bundles/diagrams.js | Mermaid 12.4.1 core ESM, lazy diagram modules | MIT. The [generated notices](BROWSER-BUNDLE-NOTICES.txt) include Mermaid’s retained third-party notices for its chart rendering code. |
| static/lib/qrcode.min.js | node-qrcode 1.5.4, browser entry | MIT. [Project](https://github.com/soldair/node-qrcode). |
| static/lib/shiki.bundle.js | Shiki 4.6.0, 39 selected grammars, JavaScript RegExp engine and Open Clank theme | MIT. [Build entry](../scripts/browser-bundles/shiki-entry.mjs). |
| static/lib/xlsx.full.min.js | SheetJS CE 0.20.3, spreadsheet input and export | Apache-2.0. [Upstream standalone releases](https://docs.sheetjs.com/docs/getting-started/installation/standalone/). |

The [browser build recipe](../scripts/browser-bundles/build.mjs) produces the three document entry points, their hashed local chunks and the [browser bundle notices](BROWSER-BUNDLE-NOTICES.txt) from the frozen lock.

There is no current static/lib/highlight.min.js; historical highlight.js credit is not evidence of current shipment. PDFObject 2.1.1 (MIT, https://github.com/pipwerks/PDFObject) is a retained historical credit; no current runtime load was established in this review. Fonts and exact unresolved variant chains are in [font notices](FONT-NOTICES.md).

## Native dependency notices

| Crate | Locked version | Included use | Upstream license choices |
| --- | --- | --- | --- |
| [BLAKE3](https://github.com/BLAKE3-team/BLAKE3) | 1.8.9 | Hashing in History, Memery and Copal | CC0-1.0, Apache-2.0, or Apache-2.0 with LLVM exception |
| [pin-project-lite](https://github.com/taiki-e/pin-project-lite) | 0.2.19 | Pin projection used by native asynchronous dependencies | Apache-2.0 or MIT |
| [rustls](https://github.com/rustls/rustls) | 0.23.47 | TLS in the History and Servo shell dependency graphs | Apache-2.0, ISC or MIT |
| [sha2](https://github.com/RustCrypto/hashes) | 0.11.3 | SHA-2 hashing in Capture, Memery, Files, desktop admission, the agent supervisor and History | MIT or Apache-2.0 |

The [native license texts](RUST-RUNTIME-NOTICES.txt) come from these four versioned crates. Each component’s Cargo lock records its selected dependency versions.

## Services and installation dependencies

The legacy deployment files reference SearXNG `2026.5.31-7159b8aed` (AGPL-3.0) and binwiederhier/ntfy (Apache-2.0 or GPL-2.0, unversioned image). Those licenses apply to the respective services. Chroma (Apache-2.0) is credited for its use in earlier releases. Current requirements and Cargo/Bun lockfiles select installed libraries; their own distributions carry full notices. Optional faster-whisper, ddgs, PyMuPDF and markitdown remain feature-dependent; PyMuPDF has its own AGPL/commercial terms. Open Clank root is already AGPL, so the old MIT-core/feature-only copyleft explanation is withdrawn.
