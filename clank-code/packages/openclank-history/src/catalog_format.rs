//! Upgrade the redb file format independently of the application schema.
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek};
use std::path::{Path, PathBuf};

use redb::{Database, DatabaseError};
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;

use crate::catalog::CatalogResult;
use crate::platform::{available_bytes, publish_catalog_upgrade};

const BYTE_TABLES: &[&str] = &[
    "history_meta",
    "history_actions",
    "history_policies",
    "history_reservations",
    "history_expiry",
    "history_restores",
    "history_change_index_v1",
    "history_change_revisions_v1",
    "history_recorded_time_v1",
    "history_origin_resource_v1",
    "history_origin_recorded_time_v1",
    "history_memery_manifest_v1",
    "history_memery_components_v1",
];
const SWEEP: &str = "history_memery_component_sweep_v1";

fn hash_field(hasher: &mut Sha256, field: &[u8]) {
    hasher.update((field.len() as u64).to_le_bytes());
    hasher.update(field);
}

// The redb crates expose distinct transaction and table types. Read each
// engine with its own APIs and compare the same ordered logical contents.
macro_rules! fingerprint {
    ($name:ident, $engine:ident) => {
        fn $name(read: &$engine::ReadTransaction) -> CatalogResult<[u8; 32]> {
            use $engine::{ReadableTable, ReadableTableMetadata, TableDefinition, TableHandle};
            if read.list_multimap_tables()?.next().is_some() {
                return Err("unexpected multimap in history catalog".into());
            }
            let mut names: Vec<_> = read
                .list_tables()?
                .map(|table| table.name().to_owned())
                .collect();
            names.sort_unstable();
            let mut hasher = Sha256::new();
            for name in names {
                hash_field(&mut hasher, name.as_bytes());
                if name == SWEEP {
                    let table = read.open_table(TableDefinition::<&str, &str>::new(&name))?;
                    hasher.update(table.len()?.to_le_bytes());
                    for row in table.iter()? {
                        let (key, value) = row?;
                        hash_field(&mut hasher, key.value().as_bytes());
                        hash_field(&mut hasher, value.value().as_bytes());
                    }
                } else if BYTE_TABLES.contains(&name.as_str()) {
                    let table = read.open_table(TableDefinition::<&str, &[u8]>::new(&name))?;
                    hasher.update(table.len()?.to_le_bytes());
                    for row in table.iter()? {
                        let (key, value) = row?;
                        hash_field(&mut hasher, key.value().as_bytes());
                        hash_field(&mut hasher, value.value());
                    }
                } else {
                    return Err(format!("unknown history catalog table {name}").into());
                }
            }
            Ok(hasher.finalize().into())
        }
    };
}
fingerprint!(legacy_fingerprint, redb_v2);
fingerprint!(current_fingerprint, redb);

/// Open a private disposable copy for the offline catalog preparation workflow.
/// The caller retains the independent baseline and owns the copy's inode.
#[cfg(unix)]
pub(crate) fn open_owned_copy(path: &Path) -> CatalogResult<Database> {
    match Database::open(path) {
        Err(DatabaseError::UpgradeRequired(2)) => upgrade_copy(path),
        other => Ok(other?),
    }
}

fn upgrade_copy(path: &Path) -> CatalogResult<Database> {
    use redb::ReadableDatabase;

    let mut old = redb_v2::Database::open(path)?;
    let expected = legacy_fingerprint(&old.begin_read()?)?;
    if !old.upgrade()? {
        return Err("history catalog no longer uses the expected v2 file format".into());
    }
    drop(old);

    let mut upgraded = Database::open(path)?;
    if !upgraded.check_integrity()? || current_fingerprint(&upgraded.begin_read()?)? != expected {
        return Err("history catalog format conversion failed verification".into());
    }
    Ok(upgraded)
}

fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

fn private_temp(parent: &Path) -> io::Result<NamedTempFile> {
    tempfile::Builder::new()
        .prefix(".history-redb-upgrade-")
        .tempfile_in(parent)
}

fn check_space(parent: &Path, required: u64) -> io::Result<()> {
    #[cfg(test)]
    test_fault("space")?;
    if available_bytes(parent).is_some_and(|free| free < required) {
        return Err(io::Error::new(
            io::ErrorKind::StorageFull,
            "insufficient space for history catalog conversion and rollback copy",
        ));
    }
    Ok(())
}

fn digest_file(file: &mut File) -> io::Result<[u8; 32]> {
    file.rewind()?;
    let mut digest = Sha256::new();
    let mut buffer = [0; 64 * 1024];
    loop {
        let len = file.read(&mut buffer)?;
        if len == 0 {
            break;
        }
        digest.update(&buffer[..len]);
    }
    Ok(digest.finalize().into())
}

fn existing_backup(path: &Path, source: &mut File) -> CatalogResult<Option<File>> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() => {
            let mut backup = File::open(path)?;
            backup.try_lock_shared()?;
            if digest_file(&mut backup)? != digest_file(source)? {
                return Err(
                    "existing history catalog rollback copy does not match the source".into(),
                );
            }
            Ok(Some(backup))
        }
        Ok(_) => Err("history catalog rollback path is not a regular file".into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

fn copy_locked(source: &mut File, dest: &mut NamedTempFile, len: u64) -> io::Result<()> {
    source.rewind()?;
    if io::copy(&mut source.take(len.saturating_add(1)), dest)? != len {
        return Err(io::Error::other(
            "history catalog changed size during conversion",
        ));
    }
    dest.as_file().sync_all()
}

pub(crate) fn open_existing(
    path: &Path,
    validate: impl Fn(&Database) -> CatalogResult<()>,
) -> CatalogResult<Database> {
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let path = parent.join(path.file_name().ok_or("history catalog needs a filename")?);
    let path = path.as_path();

    // Keep a stable lock across the rename and the reopen, and also use redb
    // 2's whole-file lock so an older writer cannot race our byte copy.
    let lock = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(sibling(path, ".upgrade-lock"))?;
    lock.try_lock()?;
    match open_current(path, false) {
        Err(DatabaseError::UpgradeRequired(2)) => {}
        other => return Ok(other?),
    }
    if !fs::symlink_metadata(path)?.is_file() {
        return Err("history catalog conversion requires a regular file".into());
    }
    let mut source = OpenOptions::new().read(true).write(true).open(path)?;
    source.try_lock()?;
    let len = source.metadata()?.len();
    let backup_path = sibling(path, ".v2-backup");
    let previous_backup = existing_backup(&backup_path, &mut source)?;
    check_space(
        parent,
        len.saturating_mul(if previous_backup.is_some() { 1 } else { 2 }),
    )?;

    let mut candidate = private_temp(parent)?;
    copy_locked(&mut source, &mut candidate, len)?;
    let candidate = candidate.into_temp_path();
    let upgraded = upgrade_copy(&candidate)?;
    validate(&upgraded)?;
    upgraded.close()?;
    OpenOptions::new()
        .write(true)
        .open(&candidate)?
        .sync_all()?;

    if previous_backup.is_none() {
        let mut backup = private_temp(parent)?;
        copy_locked(&mut source, &mut backup, len)?;
        let backup = backup.into_temp_path();
        publish_catalog_upgrade(&backup, &backup_path, false)?;
    } else {
        crate::platform::finish_publication(&backup_path)?;
    }

    #[cfg(test)]
    test_fault("before-publish")?;
    publish_catalog_upgrade(&candidate, path, true)?;
    Ok(open_current(path, false)?)
}

pub(crate) fn open_current(path: &Path, create: bool) -> Result<Database, DatabaseError> {
    #[cfg(unix)]
    return crate::catalog_lock::open(path, create);

    #[cfg(not(unix))]
    if create {
        Database::create(path)
    } else {
        Database::open(path)
    }
}

#[cfg(test)]
fn test_fault(stage: &str) -> io::Result<()> {
    if let Ok(fault) = std::env::var("OPENCLANK_TEST_CATALOG_FORMAT_FAULT") {
        if fault == format!("{stage}:abort") {
            std::process::abort();
        }
        if fault == stage {
            return Err(io::ErrorKind::StorageFull.into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::process::Command;

    use redb_v2::TableDefinition;

    use super::*;
    use crate::catalog::Catalog;

    const RESTORE: TableDefinition<&str, &[u8]> = TableDefinition::new("history_restores");
    const RESTORE_BYTES: &[u8] = br#"{"old":true}"#;
    const PATH_ENV: &str = "OPENCLANK_TEST_CATALOG_FORMAT_PATH";

    fn old_catalog(path: &Path) {
        let db = redb_v2::Database::create(path).unwrap();
        let txn = db.begin_write().unwrap();
        {
            let mut meta = txn
                .open_table(TableDefinition::<&str, &[u8]>::new("history_meta"))
                .unwrap();
            meta.insert("schema", b"1".as_slice()).unwrap();
            for name in [
                "history_actions",
                "history_policies",
                "history_expiry",
                "history_reservations",
            ] {
                txn.open_table(TableDefinition::<&str, &[u8]>::new(name))
                    .unwrap();
            }
            txn.open_table(RESTORE)
                .unwrap()
                .insert("old-receipt", RESTORE_BYTES)
                .unwrap();
            txn.open_table(TableDefinition::<&str, &str>::new(SWEEP))
                .unwrap()
                .insert("old-sweep", "checkpoint")
                .unwrap();
        }
        txn.commit().unwrap();
    }

    #[test]
    fn upgrade_checks_legacy_catalog_lock_and_retains_old_reader_backup() {
        let dir = tempfile::tempdir().unwrap();
        let catalog_path = dir.path().join("catalog.redb");
        let backup_path = sibling(&catalog_path, ".v2-backup");
        old_catalog(&catalog_path);

        let old = redb_v2::Database::open(&catalog_path).unwrap();
        assert!(Catalog::open(&catalog_path, "owner").is_err());
        assert!(!backup_path.exists());
        drop(old);

        let original = fs::read(&catalog_path).unwrap();
        let new = Catalog::open(&catalog_path, "owner").unwrap();
        assert_eq!(
            new.get_restore::<serde_json::Value>("old-receipt").unwrap(),
            Some(serde_json::json!({"old": true}))
        );
        let new_receipt = serde_json::json!({"new": true});
        new.put_restore("new-receipt", &new_receipt).unwrap();
        assert!(redb_v2::Database::open(&catalog_path).is_err());
        drop(new);
        assert_eq!(original, fs::read(&backup_path).unwrap());
        assert!(matches!(
            Database::open(&backup_path),
            Err(DatabaseError::UpgradeRequired(2))
        ));
        let reopened = Catalog::open(&catalog_path, "owner").unwrap();
        assert_eq!(
            reopened
                .get_restore::<serde_json::Value>("new-receipt")
                .unwrap(),
            Some(new_receipt)
        );
        let backup = redb_v2::Database::open(&backup_path).unwrap();
        let txn = backup.begin_read().unwrap();
        let table = txn.open_table(RESTORE).unwrap();
        assert_eq!(
            table.get("old-receipt").unwrap().unwrap().value(),
            RESTORE_BYTES
        );
        assert!(table.get("new-receipt").unwrap().is_none());
    }

    #[test]
    fn rejects_unrelated_catalogs_and_backup_files() {
        let dir = tempfile::tempdir().unwrap();
        let catalog_path = dir.path().join("catalog.redb");
        old_catalog(&catalog_path);
        let corrupt_backup = sibling(&catalog_path, ".v2-backup");
        fs::write(&corrupt_backup, b"other contents").unwrap();
        let original = fs::read(&catalog_path).unwrap();
        assert!(Catalog::open(&catalog_path, "owner").is_err());
        assert_eq!(fs::read(&corrupt_backup).unwrap(), b"other contents");
        assert_eq!(fs::read(&catalog_path).unwrap(), original);
        fs::remove_file(corrupt_backup).unwrap();

        let unrelated = dir.path().join("unrelated.redb");
        drop(redb_v2::Database::create(&unrelated).unwrap());
        assert!(Catalog::open(&unrelated, "owner").is_err());
        assert!(matches!(
            Database::open(&unrelated),
            Err(DatabaseError::UpgradeRequired(2))
        ));
        assert!(!sibling(&unrelated, ".v2-backup").exists());
    }

    #[cfg(unix)]
    #[test]
    fn offline_upgrade_changes_only_the_owned_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let baseline = dir.path().join("baseline.redb");
        old_catalog(&baseline);
        let original = fs::read(&baseline).unwrap();
        let snapshot = dir.path().join("snapshot.redb");
        fs::copy(&baseline, &snapshot).unwrap();
        open_owned_copy(&snapshot).unwrap().close().unwrap();

        use redb::{ReadOnlyDatabase, ReadableDatabase, ReadableTable};
        let db = ReadOnlyDatabase::open(&snapshot).unwrap();
        let read = db.begin_read().unwrap();
        let table = read
            .open_table(redb::TableDefinition::<&str, &[u8]>::new(
                "history_restores",
            ))
            .unwrap();
        assert_eq!(
            table.get("old-receipt").unwrap().unwrap().value(),
            RESTORE_BYTES
        );
        assert_eq!(fs::read(&baseline).unwrap(), original);
        assert!(!sibling(&snapshot, ".v2-backup").exists());
    }

    #[test]
    fn interrupted_conversion_and_low_space_leave_a_recoverable_catalog() {
        if let Some(path) = std::env::var_os(PATH_ENV) {
            let err = Catalog::open(path, "owner").err().unwrap();
            assert_eq!(
                err.downcast_ref::<io::Error>().unwrap().kind(),
                io::ErrorKind::StorageFull
            );
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let catalog_path = dir.path().join("catalog.redb");
        let backup_path = sibling(&catalog_path, ".v2-backup");
        old_catalog(&catalog_path);
        let original = fs::read(&catalog_path).unwrap();
        let run_child = |fault| {
            Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "catalog_format::tests::interrupted_conversion_and_low_space_leave_a_recoverable_catalog"])
                .env(PATH_ENV, &catalog_path)
                .env("OPENCLANK_TEST_CATALOG_FORMAT_FAULT", fault)
                .current_dir(dir.path())
                .status()
                .unwrap()
        };
        assert!(run_child("space").success());
        assert_eq!(fs::read(&catalog_path).unwrap(), original);
        assert!(!backup_path.exists());

        let interrupted = run_child("before-publish:abort");
        assert!(!interrupted.success());
        #[cfg(unix)]
        {
            use std::os::unix::process::ExitStatusExt;
            assert_eq!(interrupted.signal(), Some(libc::SIGABRT));
        }
        assert_eq!(fs::read(&catalog_path).unwrap(), original);
        assert_eq!(fs::read(&backup_path).unwrap(), original);
        assert!(Catalog::open(&catalog_path, "owner").is_ok());
        assert_eq!(fs::read(backup_path).unwrap(), original);
    }
}
