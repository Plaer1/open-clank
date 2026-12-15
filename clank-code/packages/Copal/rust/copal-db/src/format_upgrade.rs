//! Discardable redb 2→5 conversion. The redb crate version changes, but the
//! upgraded file uses redb format 3 and retains Copal's current schema.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Seek};
use std::path::{Path, PathBuf};

use redb::{Database, DatabaseError};
use tempfile::NamedTempFile;

use super::database_file::{open_read_only, open_writable};
use super::{admitted_schema, err, Result};

pub(super) fn open(path: &Path) -> Result<Database> {
    match open_read_only(path) {
        Ok(database) => {
            // redb 5 can update internal metadata on a writable open.
            // Reject unsupported Copal schemas before making changes.
            admitted_schema(&database)?;
            drop(database);
            Ok(open_writable(path, false)?)
        }
        // Preserve ordinary redb recovery for a vault that was interrupted
        // during a write. Read-only opens cannot perform that repair.
        Err(DatabaseError::RepairAborted) => Ok(open_writable(path, false)?),
        Err(DatabaseError::UpgradeRequired(2)) => {
            // Preserve a configured symlink to the database by publishing at
            // its target, on the same filesystem as the original.
            let path = path.canonicalize()?;
            upgrade(&path, || Ok(())).map_err(|error| {
                err(format!(
                    "could not upgrade Copal database {}: {error}",
                    path.display()
                ))
            })
        }
        Err(error) => Err(error.into()),
    }
}

fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

fn upgrade(path: &Path, before_cutover: impl FnOnce() -> Result<()>) -> Result<Database> {
    // The sibling lock serializes fallback entrants across replacement of
    // the database inode. Do not unlink it while another process could open it.
    let guard = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(sibling(path, ".upgrade-lock"))?;
    guard.try_lock().map_err(io::Error::from)?;
    match open_writable(path, false) {
        Ok(database) => return Ok(database),
        Err(DatabaseError::UpgradeRequired(2)) => {}
        Err(error) => return Err(error.into()),
    }

    // This is the same exclusive file lock used by redb 2.6. Copy from the
    // locked handle so no other writer can change the source during cutover.
    let mut source = OpenOptions::new().read(true).write(true).open(path)?;
    source.try_lock().map_err(io::Error::from)?;
    let directory = path.parent().expect("canonical database path has a parent");
    let mut candidate = staged_copy(&mut source, directory)?;
    let mut legacy = redb_v2::Database::open(candidate.path())?;
    if !legacy.upgrade()? {
        return Err(err("expected a redb format 2 file"));
    }
    drop(legacy);
    let mut database = open_writable(candidate.path(), false)?;
    if !database.check_integrity()? {
        return Err(err("converted file failed redb integrity verification"));
    }
    admitted_schema(&database)?;
    candidate.as_file_mut().sync_all()?;

    // The rollback copy is independent of the old inode and remains usable
    // by redb 2 even after replacement. A retry accepts only the same source.
    let backup_path = sibling(path, ".v2-backup");
    match fs::symlink_metadata(&backup_path) {
        Ok(metadata) if metadata.is_file() => {
            source.rewind()?;
            let source_hash = blake3::Hasher::new().update_reader(&mut source)?.finalize();
            let backup = OpenOptions::new()
                .read(true)
                .write(true)
                .open(&backup_path)?;
            if blake3::Hasher::new().update_reader(&backup)?.finalize() != source_hash {
                return Err(err("existing redb 2 backup differs from the source vault"));
            }
            backup.sync_all()?;
        }
        Ok(_) => return Err(err("redb 2 backup path is not a regular file")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            let backup = staged_copy(&mut source, directory)?;
            publish(backup, &backup_path, false)?;
        }
        Err(error) => return Err(error.into()),
    }
    sync_directory(directory)?;
    before_cutover()?;
    // The open candidate stays locked across publication so an older writer
    // cannot acquire the upgraded file between rename and reopen.
    publish(candidate, path, true)?;
    sync_directory(directory)?;
    Ok(database)
}

fn staged_copy(source: &mut File, directory: &Path) -> io::Result<NamedTempFile> {
    source.rewind()?;
    let mut copy = tempfile::Builder::new()
        .prefix(".copal-redb-upgrade-")
        .tempfile_in(directory)?;
    io::copy(source, &mut copy)?;
    copy.as_file().sync_all()?;
    Ok(copy)
}

#[cfg(unix)]
fn publish(file: NamedTempFile, path: &Path, replace: bool) -> io::Result<()> {
    if replace {
        file.persist(path)?;
    } else {
        file.persist_noclobber(path)?;
    }
    Ok(())
}

#[cfg(unix)]
fn sync_directory(path: &Path) -> io::Result<()> {
    File::open(path)?.sync_all()
}

#[cfg(windows)]
fn publish(file: NamedTempFile, path: &Path, replace: bool) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };

    let file = file.into_temp_path();
    let from: Vec<_> = file.as_os_str().encode_wide().chain([0]).collect();
    let to: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    let flags = if replace {
        MOVEFILE_WRITE_THROUGH | MOVEFILE_REPLACE_EXISTING
    } else {
        MOVEFILE_WRITE_THROUGH
    };
    // Both paths are NUL-terminated UTF-16 and live across the call.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), flags) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(windows)]
fn sync_directory(_path: &Path) -> io::Result<()> {
    // The metadata move above is requested with write-through.
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Content, Db, SCHEMA_VERSION, SCHEMA_VERSION_KEY};
    use redb_v2::{ReadableTableMetadata as _, TableDefinition};
    use serde_json::json;

    const OLD_DOC: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAX";
    const INIT: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    const CREATED: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const OLD_TIMESTAMP_MS: u64 = 1_469_918_176_385;
    const OLD_TEXT: &str = "[[A linked note]]";
    const ASSET_BYTES: &[u8] = b"external asset";

    fn legacy_fixture(directory: &Path) -> (PathBuf, String) {
        let path = directory.join("copal.redb");
        let database = redb_v2::Database::create(&path).unwrap();
        let tx = database.begin_write().unwrap();
        let blob = blake3::hash(OLD_TEXT.as_bytes()).to_hex().to_string();
        let commit = json!({
            "doc": OLD_DOC, "parent": null, "predecessors": [], "name": "Note.md",
            "content": {"type": "blob", "hash": blob}, "ts": OLD_TIMESTAMP_MS
        })
        .to_string();
        let head = blake3::hash(commit.as_bytes()).to_hex().to_string();
        let rows = [
            (
                "docs",
                OLD_DOC,
                json!({
                    "schema_version": 2, "corpus": "notes", "kind": "markdown",
                    "created_op": CREATED, "owner": "shared", "workspace_id": "global"
                })
                .to_string(),
            ),
            ("commits", head.as_str(), commit),
            (
                "ops",
                INIT,
                json!({
                    "parent": null, "kind": "init", "description": "init",
                    "ts": OLD_TIMESTAMP_MS - 1, "view": {}
                })
                .to_string(),
            ),
            (
                "ops",
                CREATED,
                json!({
                    "parent": INIT, "kind": "create", "description": "create Note.md",
                    "ts": OLD_TIMESTAMP_MS, "view": {(OLD_DOC): head.as_str()}
                })
                .to_string(),
            ),
            ("meta", "op_head", CREATED.into()),
            ("meta", SCHEMA_VERSION_KEY, SCHEMA_VERSION.to_string()),
            ("task_index", "g\0shared\0global", "legacy-revision".into()),
            (
                "task_index_resources",
                "m\0shared\0global\0legacy-resource",
                OLD_DOC.into(),
            ),
        ];
        for (name, key, value) in rows {
            tx.open_table(TableDefinition::<&str, &str>::new(name))
                .unwrap()
                .insert(key, value.as_str())
                .unwrap();
        }
        tx.open_table(TableDefinition::<&str, &str>::new("guarded_actions"))
            .unwrap();
        tx.open_table(TableDefinition::<&str, &str>::new("owner_lifecycles"))
            .unwrap();
        tx.open_table(TableDefinition::<&str, &[u8]>::new("blobs"))
            .unwrap()
            .insert(blob.as_str(), OLD_TEXT.as_bytes())
            .unwrap();
        tx.commit().unwrap();
        drop(database);
        assert!(matches!(
            Database::open(&path),
            Err(DatabaseError::UpgradeRequired(2))
        ));
        fs::create_dir(directory.join("assets")).unwrap();
        fs::write(directory.join("assets/sample.bin"), ASSET_BYTES).unwrap();
        (path, head)
    }

    #[test]
    fn cutover_keeps_legacy_links_and_appends_old_and_new_ids() {
        let directory = tempfile::tempdir().unwrap();
        let (path, head) = legacy_fixture(directory.path());
        let original = fs::read(&path).unwrap();
        let db = Db::open(directory.path()).unwrap();
        assert!(redb_v2::Database::open(&path).is_err());
        assert_eq!(db.schema_version().unwrap(), SCHEMA_VERSION);
        let old = db.get_doc(OLD_DOC).unwrap().unwrap();
        assert_eq!(old.ts, OLD_TIMESTAMP_MS);
        assert_eq!(old.head, head);
        assert_eq!(old.text.as_deref(), Some(OLD_TEXT));
        let Content::Blob { hash } = old.content else {
            panic!("expected text blob")
        };
        assert_eq!(db.blob_bytes(&hash).unwrap().unwrap(), OLD_TEXT.as_bytes());
        assert_eq!(db.current_view().unwrap().len(), 1);
        let operations = db.ops(10, None).unwrap();
        assert_eq!(operations["ops"].as_array().unwrap().len(), 2);
        assert_eq!(operations["ops"][0]["op"], CREATED);
        assert_eq!(operations["ops"][0]["parent"], INIT);
        assert_eq!(operations["ops"][1]["op"], INIT);
        assert_eq!(
            db.task_index_generation("shared", "global").unwrap()["sourceRevision"],
            "legacy-revision"
        );
        assert_eq!(
            db.task_index_resolve("shared", "global", "legacy-resource")
                .unwrap()["id"],
            OLD_DOC
        );
        assert_eq!(
            fs::read(db.assets_dir().join("sample.bin")).unwrap(),
            ASSET_BYTES
        );

        db.write_doc(OLD_DOC, "updated [[A linked note]]", Some(&head))
            .unwrap();
        let after = db
            .create_doc("note", "Second.md", "new note", None)
            .unwrap();
        assert!(after.id.parse::<ulid::Ulid>().unwrap() > OLD_DOC.parse().unwrap());
        drop(db);

        let db = Db::open(directory.path()).unwrap();
        assert!(redb_v2::Database::open(&path).is_err());
        assert_eq!(db.current_view().unwrap().len(), 2);
        assert_eq!(db.history(OLD_DOC).unwrap()["changes"][1]["commit"], head);
        assert_eq!(
            db.get_doc(OLD_DOC).unwrap().unwrap().text.as_deref(),
            Some("updated [[A linked note]]")
        );
        assert_eq!(
            db.get_doc(&after.id).unwrap().unwrap().text.as_deref(),
            Some("new note")
        );
        let page = db.ops(10, None).unwrap();
        let operations = page["ops"].as_array().unwrap();
        assert_eq!(operations.len(), 4);
        let ids: Vec<_> = operations
            .iter()
            .map(|op| op["op"].as_str().unwrap().parse::<ulid::Ulid>().unwrap())
            .collect();
        assert!(ids.windows(2).all(|pair| pair[0] > pair[1]));
        assert!(operations[..2].iter().any(|op| op["parent"] == CREATED));
        assert_eq!(db.ops(10, Some(CREATED)).unwrap()["ops"][0]["op"], INIT);

        let backup = sibling(&path, ".v2-backup");
        assert_eq!(fs::read(&backup).unwrap(), original);
        let legacy = redb_v2::Database::open(backup).unwrap();
        let tx = legacy.begin_read().unwrap();
        let ops = tx
            .open_table(TableDefinition::<&str, &str>::new("ops"))
            .unwrap();
        assert_eq!(ops.len().unwrap(), 2);
        assert!(ops.get(CREATED).unwrap().is_some());
    }

    #[test]
    fn interrupted_cutover_retries_without_overwriting_backup() {
        const INTERRUPT_FIXTURE: &str = "COPAL_TEST_INTERRUPT_FIXTURE";
        const INTERRUPTED: i32 = 70;
        if let Some(directory) = std::env::var_os(INTERRUPT_FIXTURE) {
            let path = PathBuf::from(directory).join("copal.redb");
            upgrade(&path, || std::process::exit(INTERRUPTED)).unwrap();
            panic!("the cutover did not reach the interruption point");
        }

        let directory = tempfile::tempdir().unwrap();
        let (path, _) = legacy_fixture(directory.path());
        let original = fs::read(&path).unwrap();
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "format_upgrade::tests::interrupted_cutover_retries_without_overwriting_backup",
            ])
            .env(INTERRUPT_FIXTURE, directory.path())
            .output()
            .unwrap();
        assert_eq!(child.status.code(), Some(INTERRUPTED), "{child:?}");
        let backup = sibling(&path, ".v2-backup");
        assert_eq!(fs::read(&path).unwrap(), original);
        assert_eq!(fs::read(&backup).unwrap(), original);

        // A conflicting rollback file must never be overwritten.
        fs::write(&backup, b"unrelated").unwrap();
        assert!(Db::open(directory.path())
            .err()
            .unwrap()
            .to_string()
            .contains("differs"));
        assert_eq!(fs::read(&path).unwrap(), original);
        assert_eq!(fs::read(&backup).unwrap(), b"unrelated");
        fs::write(&backup, &original).unwrap();

        let db = Db::open(directory.path()).unwrap();
        assert!(db.get_doc(OLD_DOC).unwrap().is_some());
        assert_eq!(fs::read(&backup).unwrap(), original);
    }

    #[test]
    fn cutover_refuses_an_open_redb2_writer() {
        let directory = tempfile::tempdir().unwrap();
        let (path, _) = legacy_fixture(directory.path());
        let legacy = redb_v2::Database::open(&path).unwrap();
        assert!(open(&path).is_err());
        assert!(!sibling(&path, ".v2-backup").exists());
        drop(legacy);
        assert!(Db::open(directory.path()).is_ok());
    }
}
