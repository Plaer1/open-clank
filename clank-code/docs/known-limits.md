# Beta 4.20 known limits

[Beta 4.20](beta4.md) targets Linux x86_64 and Apple Silicon on macOS 15 or later. Check the [release page](https://github.com/Plaer1/open-clank/releases) for the available builds.

- **Linux** requires glibc and AVX2. On a busy system the first launch can exceed the setup timeout. Try the installed desktop entry after startup completes.
- **Windows 11 x64** users should stay on [Beta 4](https://github.com/Plaer1/open-clank/releases/tag/v0.1.4). Both 4.20 installers opened, but the native agent failed on the first chat. This release omits the Windows installers.
- **macOS** uses an ad hoc signature. Gatekeeper may block the unnotarized Setup app.
- **Local models** depend on the runtime, drivers and model format. You can also connect to a compatible model server.

Files uses cross-platform framed transport. Opt-in Tonic transport is
macOS-specific. Native previews depend on installed handlers; an unavailable
handler can produce a fallback rather than document-content pixels.

For current container requirements and verified platforms, see [Open Clank with Minimal](minimal.md).

## Code Graph

Grammar-backed symbols and static relationship
rules cover supported syntax; this is not a language server, complete type
system, runtime execution trace or full framework detector. Unresolved or
inferred relationships keep their evidence state. Large or unsupported inputs
can have explicit unavailable coverage rather than fabricated facts.

Metadata search indexes declaration metadata. **Source contents** is bounded,
case-sensitive literal search through current policy-admitted code-index files;
it is not repository-wide full-text search of arbitrary files. New paths need
ordinary index refresh. Source reads and actions still require current workspace,
policy and source authority.

Initial indexing can be expensive. Resource settings take effect through the
existing drain/revision boundary and do not remove native hard limits. Generation
storage defaults to 2 GiB with a supported ceiling of 8 GiB; a larger setting is
not a guarantee every repository fits. A failed generation does not publish
incomplete resolution data as a complete replacement. Check partial coverage and
artifact-specific provenance; these notes do not qualify every OS or package.

## Connections and execution

App login, model connections/subscription login and mailbox authorization are
separate. Subscription quotas and API billing depend on the provider; a model
name or connected card does not prove every modality/tool is supported. Provider
statistics links open the provider's account page. Optional browser, speech,
document extraction and local-serving tools require their own dependencies.

Google OAuth is available for mail when configured. Microsoft OAuth and Graph
Mail are not implemented; Microsoft accounts requiring OAuth cannot use the
password form. See [mail setup](email-outlook.md).

Agent processes inherit the server account's OS access. Account privileges,
agent scopes and typed approvals are application controls, not a process
sandbox. [SECURITY.md](../../.github/SECURITY.md) explains deployment boundaries.

Executable Hex checks require separate trust. Enabling declarative rules grants no permission to run custom checks.

## Treehouse learning

TreeHouse is a searchable topic list. Previously saved courses, drafts and
progress remain in the installation data. This view cannot open them.
[Back up those records](backup-restore.md) before upgrading.

Only four account milestones appear in Achievements. Older awards stay
out of the count and notifications.

## Data and evidence

- Fresh setup is not a universal migration. Use [upgrading](upgrading.md) for
  existing installations; do not bypass startup validation to admit old stores.
- The backup helper snapshots the source profile’s `data/` only. Configured stores,
  Copal's full loose vault/metadata/media (or retained Redb database/assets),
  host workspaces and default-excluded material may need independent copies.
  The default loose vault is within the snapshot only when its resolved root
  is inside the source profile’s `data/`; independent `COPAL_LOOSE_ROOT` overrides need
  separate preservation. See [backup coverage](backup-restore.md).
- Memory recall, Timeline/Graph, History and Lore are distinct from complete
  installation backup. Recovery depends on captured versions, supported stores
  and retention; it cannot recover everything the process can access.
- Source highlighting/language selection does not imply an LSP, debugger,
  language engine or execution support. Wiki native `.memes` material and
  Markdown/export have different fidelity boundaries.
- Usage can include known, estimated or unknown token/cost fields. Basic logging
  is always on; advanced logging/proxy capture is optional and off by default,
  scoped to Open Clank's supported traffic. Missing evidence is not zero usage.
- Screenshots show visible UI states. Empty/setup views are not evidence of
  completed provider responses, exports, restore or OS integration.

## Current bounded Editor evidence — October 5, 2026

A disposable signed-in candidate exercised manual Save/reopen, click-in rich
syntax comments, safe local edit without an implicit disk save, shared Undo/Redo,
close/Discard, native-document save and nested managed-folder pagination.
Files creation replaces the removed Library-plus launcher. These checks qualify
those candidate journeys; they do not establish every backend, platform,
production login, language dialect or provider workflow. Wiki and Copal Help
still open the shared read-only handbook; personal pages remain personal.

Windows Files, Editor and native image/video thumbnails are implemented and
tested. Native release coverage is recorded in the corresponding artifact
provenance.

## Fresh source-install evidence — October 6, 2026

A fresh macOS arm64 source install passed normal onboarding and authenticated
Copal New file creation/opening, Editor manual Save/reopen and Discard, native
PNG/SVG display, one real provider Chat and Usage observation, and both read-only
Help destinations. A native note with `type=template` appeared in the picker;
creating a note from it and closing/reopening preserved the exact saved body.
Authenticated Hexes contexts, General entries and preview reads returned 200
after current native-schema alignment.
These bounded checks supersede the older New file, save and native-note template
failures and Hexes server error below for this fresh install. They do not qualify every template source,
configured folder, provider or platform. The executable Hexes trust-workflow gap
above remains open.

## Historical documentation preview

During documentation capture on October 4, 2026, the isolated, signed-in Testing
preview (port `7794`) showed the following results. These have not been
established as production-wide or universal failures:

- Library **+** → Files **New file**, using the default Copal destination,
  reported that the import destination was unavailable. Host Home file creation
  and opening worked, but saving in Editor failed and reopening showed a
  zero-byte file.
- A demo page saved with the template type did not appear in the template picker.
- **Settings → Hexes** showed “Server error.”
- **Go → Document revision history** for the demo Beta 1 handbook copy settled
  on “Copal operation failed.”

In the same preview, a saved synthetic Wiki page and a personal editable
handbook copy persisted and reopened successfully. These observations cover
specific workflows; they do not establish complete product or delivery
acceptance. Record the installed revision, selected backend and reproduction
steps when reporting a similar result.

See [Beta 4.20 notes](beta4.md) for the current release label and package names.
