# Copal

Local-first knowledge vault and planning workspace.

Open Clank’s current hosted Copal uses only its Files-backed vault. Older installed revisions may retain Redb stores; those require their matching revision and explicit recovery/conversion guidance. Hosted Copal and the standalone Servo shell use separate physical stores. The standalone shell appends `standalone/` to the configured data root; only an explicit `COPAL_DB=/path` override can make it use another location.

The standalone shell upgrades redb format 2 vaults with Copal schema 3 at the
existing location. Close older Copal processes before starting the new shell
and allow room for two additional copies of the database during conversion.
The original database is retained alongside the upgraded file as
`copal.redb.v2-backup`. The conversion leaves `assets/` in place. A later
asset purge requires a separate full backup of the vault and its assets if
you still need to roll back. To reopen the pre-upgrade vault with an older
release, close Copal, preserve the upgraded file separately, then copy the
backup to `copal.redb` and use its matching `assets/`. Writes made after
conversion belong to the upgraded file.
If a process stops during conversion, opening the vault again retries the
upgrade. Leftover `.copal-redb-upgrade-*` staging files can be removed while
Copal is closed.

## Open Clank Hexes

This repo uses Open Clank's first-party Hexes engine for repo-level agent
guardrails. Copal's contract is insular:
do not import, sync, or share rules with OpenClank/OpenClaw or any other repo.

Install/run through package scripts:

```bash
bun install
bun run hexes:check
```

The historical package-local plural Hex bundle and generated `AGENTS.md`
remain compatibility input pending a separate reviewed retirement. New private
contract work uses singular `.clanker/`; all such directories are Git-ignored
and excluded from publication, including contracts and local checks. Keep
Copal’s contract insular and do not import another repository’s rules. The evaluator is provided by
Open Clank and has no runtime dependency on the Henxels package.
