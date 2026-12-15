//! Keep the catalog's Unix lock interoperable with the redb 2 writer.
use std::fs::{File, OpenOptions, TryLockError};
use std::io;
use std::ops::Bound;
use std::path::Path;

use redb::backends::FileBackend;
use redb::{BackendError, Database, DatabaseError, StorageBackend};

pub(crate) fn open(path: &Path, create: bool) -> Result<Database, DatabaseError> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(create)
        .truncate(false)
        .open(path)?;
    match file.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => return Err(DatabaseError::DatabaseAlreadyOpen),
        Err(TryLockError::Error(error)) => return Err(error.into()),
    }
    if !create && file.metadata()?.len() == 0 {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "empty history catalog").into());
    }
    let storage = FileBackend::new(file.try_clone()?);
    Database::builder().create_with_backend(WholeFileBackend { storage, file })
}

/// redb 5's normal exclusive writer uses byte-range locks. On Unix those
/// don't exclude the old redb 2 flock. Use redb's whole-storage lock fallback
/// and keep its regular file backend for all data and durability operations.
#[derive(Debug)]
struct WholeFileBackend {
    storage: FileBackend,
    file: File,
}

impl StorageBackend for WholeFileBackend {
    fn len(&self) -> Result<u64, BackendError> {
        self.storage.len()
    }

    fn read(&self, offset: u64, out: &mut [u8]) -> Result<(), BackendError> {
        self.storage.read(offset, out)
    }

    fn set_len(&self, len: u64) -> Result<(), BackendError> {
        self.storage.set_len(len)
    }

    fn sync_data(&self) -> Result<(), BackendError> {
        self.storage.sync_data()
    }

    fn write(&self, offset: u64, data: &[u8]) -> Result<(), BackendError> {
        self.storage.write(offset, data)
    }

    fn try_lock_range(&self, start: Bound<u64>, end: Bound<u64>) -> Result<bool, BackendError> {
        if matches!(start, Bound::Unbounded | Bound::Included(0)) && end == Bound::Unbounded {
            // The private descriptor already holds the exclusive lock from open().
            Ok(true)
        } else {
            Err(BackendError::Unsupported)
        }
    }

    fn unlock_range(&self, start: Bound<u64>, end: Bound<u64>) -> Result<(), BackendError> {
        if matches!(start, Bound::Unbounded | Bound::Included(0)) && end == Bound::Unbounded {
            self.close()
        } else {
            Err(BackendError::Unsupported)
        }
    }

    fn close(&self) -> Result<(), BackendError> {
        self.file.unlock()?;
        Ok(())
    }
}
