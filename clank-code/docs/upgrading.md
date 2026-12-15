# Existing installations: upgrade preflight

Fresh installation commands in [setup](setup.md) do not define an upgrade or
migration for old data. Setup and the validated bootstrap create current empty
stores and validate existing ones. They do not silently convert every retired
provider table, auth document, native store or browser preference.

## Before changing an installation

1. Record the installed version/revision, OS/architecture, source or packaged
   deployment, active launch command/profile, port and data-root environment.
   Keep private environment values out of issues and screenshots.
2. Inventory the actual stores using [backup coverage](backup-restore.md): app
   database/auth/encryption key, provider data, Memery, the complete Copal
   loose vault (document files, `.copal` metadata and associated media), any
   retained Redb database/assets, History/Lore, mail attachments, integration
   state and host workspaces. Record the installed build's selected Copal backend;
   current hosted source uses only Files at `COPAL_LOOSE_ROOT` or
   `DATA_DIR/copal-vaults`. Back up an independent loose-root override separately,
   along with the actual Redb database/assets of any retained older installation. Resolve all
   overrides and mounted directories. Do not assume `data/` is complete or change
   vault paths merely to match a source default.
3. Stop the actual deployment's writers before conversion/restore. CLI-managed
   service: `openclank server stop`; foreground launcher/bootstrap: Ctrl+C in its
   terminal. Account for independent workers
   sharing those stores. A flag asserting the app is stopped does not stop it.
4. Preserve exact recoverable copies and verify them. Keep the matching
   encryption keys and independent roots together in the recovery inventory.
   Retain the old source/build and deployment settings needed for rollback.
5. Read the target revision's conversion requirements and each selected tool's
   current `--help`. Inspect exact paths/schema/status first; apply only the
   conversions required for this installation. Keep each tool's receipts and
   recovery archives. Do not substitute startup or a normal constructor for an
   explicit migration.
6. Update the selected source/build/dependencies and restart through its
   validated entrypoint. Check status/readiness, app login, model inventory and
   a small save/reopen workflow with disposable material. Retain rollback copies
   until the converted stores and important workflows have been checked.

## Updating an existing source checkout

Current source commands run inside `clank-code/`. An existing checkout keeps its local profile at the old location, including `.env`, `data/`, backups and the virtual environment. Run `python src/source_layout.py profile` from `clank-code/` to inspect the selected profile. If both directories contain independent profiles, stop the old writers, back up both, and move the unused profile aside before continuing. Keep independent data-root overrides pointing to the same stores. Once the writers are stopped and the backup is verified, activate the existing environment, change into `clank-code/`, and rerun `python setup.py` to refresh the CLI wrapper. Update any service or scheduled command that names the old launcher or script path.

## Explicit conversion is an operator action

Before restarting an existing installation, preview the rename using the actual configuration file. Run from `clank-code/`; for a legacy checkout-root configuration, use `../.env`.

```sh
python scripts/migrate_openclank_config.py .env
```

Pass any systemd drop-in `.conf` paths alongside `.env`. Review the preview, then repeat the command with `--apply`.

Current source initializes fresh current stores and validates existing ones.
Historical provider/core/auth/native/browser formats can need reviewed,
installation-specific conversion. Conversion tools and receipts are private
operator recovery material and are not shipped by a normal source clone or
image. Obtain the tool matched to the source format and installed revision,
inspect its help and exact targets, and keep verified backups before applying.
There is no public universal command sequence and runtime does not discover
or execute private conversion tools automatically.

Use [backup coverage](backup-restore.md) to inventory independent stores.
Browser preferences belong to an exact browser origin: export before offline
conversion and review changed keys before importing. Preserve historic material
when a matching reviewed conversion is unavailable; an empty replacement is not
recovery. Keep credentials and conversion receipts out of source control and
release artifacts.

A frozen build refuses a legacy `~/.odysseus` home when the current
`~/.open-clank` home is absent. Use the reviewed home-root conversion rather than
creating an empty replacement and abandoning old data. Preserve historical
Chroma payloads for explicit conversion; Chroma is not an optional live backend.

Current bootstrap validates the installation's SQLite `app.db` under the
resolved data root. Core code still parses other `DATABASE_URL` values, but that
is not permission to deploy an external SQL database through the validated
startup path. Inventory any such historical stores before migrating.

## Browser send receipts

A current fresh install includes browser send receipts. When an existing installation reports that this table is missing, stop its writers and run the matching release’s command from the application directory. Supply the actual SQLite database and a new private backup filename.

```sh
python scripts/prepare_browser_turn_receipts.py /path/to/app.db /path/to/app-before-browser-receipts.db
```

The command locks out concurrent writes, captures and checks the backup, and adds the receipt table. Then restart Open Clank. Earlier browser sends retain their existing transcript markers.

## Queued chat messages

Fresh SQLite profiles include the server queue. To add it to an older installation, stop its writers and take a settled, verified copy of its database. From the matching release's application directory, run:

```sh
python scripts/prepare_browser_followups.py /private/backup/app-before-queue.db /private/backup/app-with-queue.db
```

The command creates a separate private database and checks its integrity and foreign keys. Install the prepared copy with the original owner and permissions while the server is stopped. Keep the previous database and its SQLite companions together for rollback. Start with no companions from the previous database at the new database path.

## Chat homework

Fresh SQLite profiles include homework storage. If Homework reports that storage needs preparation, stop all writers and keep a verified, settled SQLite backup of the active `app.db`. A settled backup contains all committed changes in the database file itself. Run the matching source revision’s preparation command from `clank-code/` with that backup and a new output filename.

```sh
python scripts/prepare_workflow_homework.py /private/backup/app-before-homework.db /private/backup/app-with-homework.db
```

The command adds the chat-owned questions table to the output copy and checks database integrity and foreign keys. With writers still stopped, preserve the prior database and any SQLite companions together for rollback. Install the verified copy at the same active database path with the deployment’s existing owner and access mode. The prepared database must open without WAL, SHM or journal files from the prior database. Restart and verify that a question and its answer survive reopening the chat’s Homework section.

## Calendar time zones

Fresh databases include `calendar_events.tzid`. For an existing SQLite database missing this column, stop Open Clank and take a settled backup. From `clank-code/`, copy the backup to a new private file and run the migration there.

```sh
(umask 077 && set -C && cat /private/backup/app.db > /private/backup/app-calendar.db)
sqlite3 -bail /private/backup/app-calendar.db < scripts/prepare_calendar_timezone.sql
sqlite3 /private/backup/app-calendar.db 'PRAGMA integrity_check; PRAGMA foreign_key_check;'
```

Proceed after the copy and migration succeed and the checks print only `ok`. Install the prepared file with the original owner and permissions while the server is stopped. Keep the previous database and its SQLite companions together for rollback. Existing events keep their recorded times. CalDAV sync and new calendar imports record the source time zone when supplied.

## TreeHouse catalogue and old defaults

Programming, Games, AI and Open Clank ship as one read-only first-party curriculum
package.
Personal progress and per-subject resume live separately in the TreeHouse
repository, across workspaces. Back up that database and any path override before
upgrading; retain the matching package revision and recovery archives.

Product subjects move from AI to Open Clank without changing their identities.
A parent move alone does not reset personal work or private copies. Equivalent
responses can still count; new or changed requirements can leave current work
pending. Historical completions retain the membership and requirements under
which they were earned. Do not reset all progress just to adopt a new catalogue.

Reload an old task before saving after a package or reset change. Review any
recovered answer against the current task; previous text is not a submission.
Saved drafts and unsent in-tab text have different recovery limits, so copy
important unsaved work before closing or reloading the page.

### Activate shared learning storage without retiring courses

Fresh stores initialize shared learning tables at creation. An existing store
missing them needs explicit **schema-only activation**, even when no default
courses should be retired. A new account, Retry or Recheck does not migrate it.
The availability notice keeps safe private learning accessible; incompatible
storage requires operator inspection rather than forced activation.

Use this revision's `python3 scripts/activate_treehouse_storage.py --help`.
Back up the installation and retain the matching source/package. Rehearse the
operation on a private copy of the actual older store, not just a fresh database.
Stop **all writers** before apply or restore; `--writers-stopped` confirms that
operator action and does not stop processes. Substitute real paths and a unique
operation ID; output and backup paths must be new and remain private.

```bash
python3 scripts/activate_treehouse_storage.py preview --db /actual/treehouse.sqlite3 --operation-id learning-schema-upgrade --output /private/recovery/activation-preview.json
python3 scripts/activate_treehouse_storage.py apply --db /actual/treehouse.sqlite3 --preview /private/recovery/activation-preview.json --backup /private/recovery/treehouse-before-activation.sqlite3 --writers-stopped --output /private/recovery/activation-receipt.json
python3 scripts/activate_treehouse_storage.py verify --db /actual/treehouse.sqlite3 --output /private/recovery/activation-verify.json
```

Review preview diagnostics before apply. Missing compatible tables are added;
incompatible shapes are refused. This operation never archives courses, revokes
grants, resets progress or awards new learning credit. Before restarting, require
verify `integrity: ok`, `availability.status: ready` and `logicalDigest` equal to
the receipt's `outputDigest`. Inspect the retained data and then recheck shared
quests. A ready store is a no-op without a new backup; the same reviewed operation
can replay. Changed input requires a fresh review, not reused authorization.

If recovery is necessary, keep writers stopped:

```bash
python3 scripts/activate_treehouse_storage.py restore --db /actual/treehouse.sqlite3 --backup /private/recovery/treehouse-before-activation.sqlite3 --receipt /private/recovery/activation-receipt.json --writers-stopped --output /private/recovery/activation-restore.json
```

Restore refuses changed backup bytes or newer database work. Do not force a
whole-store rollback over newer learner/private data. Retain preview, backup,
receipt and verification output; learning-store activation does not replace
installation backup or other store-specific conversions.

### Retire old defaults only as a separate decision

`python3 scripts/retire_treehouse_defaults.py --help` describes a different,
explicit archival operation. Its apply archives **both pristine and edited
recognized defaults** and revokes/deactivates their grants. Definition preimages
and historical progress are retained for recovery; archived edited courses are
not preserved as active courses. Custom and unknown courses are not retirement
targets. Do not use retirement merely to activate shared learning storage.

If retirement is actually wanted, stop writers, back up and rehearse on a copy.
Review the read-only preview's classifications and exact targets:

```bash
python3 scripts/retire_treehouse_defaults.py preview --db /actual/treehouse.sqlite3 --output /private/recovery/retirement-preview.json
python3 scripts/retire_treehouse_defaults.py apply --db /actual/treehouse.sqlite3 --preview /private/recovery/retirement-preview.json --backup /private/recovery/treehouse-before-retirement.sqlite3 --output /private/recovery/retirement-receipt.json
python3 scripts/retire_treehouse_defaults.py verify --db /actual/treehouse.sqlite3 --output /private/recovery/retirement-verify.json
```

Check integrity and compare verification `logicalDigest` with the receipt's
`outputDigest`. Keep those artifacts private. Retirement restore uses its own
backup and receipt, refuses newer writes and is not interchangeable with
schema-only activation recovery:

```bash
python3 scripts/retire_treehouse_defaults.py restore --db /actual/treehouse.sqlite3 --backup /private/recovery/treehouse-before-retirement.sqlite3 --receipt /private/recovery/retirement-receipt.json
```

## Deployment-specific boundaries and rollback

For a Minimal installation, export the stopped box’s profile and keep its matching release tarball before upgrading. [Minimal setup and recovery](minimal.md).

Updating the application leaves existing stores in place. Preserve the data directory and follow the migration instructions for the installed revision.

If checks fail, stop new writers and inspect the conversion receipt/recovery
archive. Restore the coherent set of stores and matching keys with the prior
build/configuration; do not point an old binary at a partially converted store.
The repository backup helper replaces the source profile’s `data/` only, on supported
atomic-exchange filesystems. Restoring its archive does not roll back independent
Copal loose vaults/metadata/media, retained Redb stores, History, workspace or
external database paths. See
[restore boundaries](backup-restore.md#restore-path---yes---app-stopped).
