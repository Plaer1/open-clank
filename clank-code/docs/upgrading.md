# Existing installations: upgrade preflight

**Windows 11 x64** users should stay on [Beta 4](https://github.com/Plaer1/open-clank/releases/tag/v0.1.4). Both 4.20 installers opened, but the native agent failed on the first chat. This release omits the Windows installers.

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

## Chat channel receipts

Fresh SQLite profiles include durable channel receipts. On an existing installation, disable channel intake and stop the server before preparing a settled copy of its database. From the matching release’s application directory, run:

```sh
python scripts/prepare_channel_journal.py /private/backup/app-before-channels.db /private/backup/app-with-channels.db
```

Install the verified copy with the original file ownership and permissions while the server is stopped. Keep the previous database and its companions together. Open Settings → Channels after restarting to associate legacy settings with the current account. If the channel is off, switch it back on from that panel. Existing channel chats remain in Open Clank and new external messages establish bindings with the verified service account. Review unsettled parts before enabling channels or rolling back. An older server cannot reconcile these receipts.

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

TreeHouse now lists topics. Existing courses, drafts and progress stay on
disk. Keep a copy of your previous build and its matching data if you need
the course editor or submission history.

Back up `TREEHOUSE_REPOSITORY_PATH` (default `DATA_DIR/treehouse.sqlite3`),
user course files and any previous recovery archives. Opening the list
requires no course migration, activation or retirement command.

Achievements keeps equivalent launch, chat and theme awards. The first
confirmed file save in the Orb earns the new milestone. Retired awards
stay out of the count and notifications.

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
