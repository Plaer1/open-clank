use std::path::Path;

use redb::{Database, DatabaseError, ReadOnlyDatabase};

#[cfg(not(unix))]
pub(super) fn open_writable(path: &Path, create: bool) -> Result<Database, DatabaseError> {
    if create {
        Database::create(path)
    } else {
        Database::open(path)
    }
}

#[cfg(not(unix))]
pub(super) fn open_read_only(path: &Path) -> Result<ReadOnlyDatabase, DatabaseError> {
    ReadOnlyDatabase::open(path)
}

#[cfg(unix)]
pub(super) use unix::{open_read_only, open_writable};

#[cfg(unix)]
mod unix {
    use std::fs::{File, OpenOptions, TryLockError};
    use std::io;
    use std::ops::Bound;

    use redb::backends::FileBackend;
    use redb::{BackendError, StorageBackend};

    use super::*;

    pub(crate) fn open_writable(path: &Path, create: bool) -> Result<Database, DatabaseError> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(create)
            .truncate(false)
            .open(path)?;
        let storage = WholeFileBackend::lock(file, true)?;
        if !create && storage.len()? == 0 {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "empty Copal database").into());
        }
        Database::builder().create_with_backend(storage)
    }

    pub(crate) fn open_read_only(path: &Path) -> Result<ReadOnlyDatabase, DatabaseError> {
        let storage = WholeFileBackend::lock(File::open(path)?, false)?;
        Database::builder().open_read_only_with_backend(storage)
    }

    /// Keep the redb 2 flock for the lifetime of the handle. Redb 5
    /// normally holds byte-range locks, which do not exclude redb 2 on Unix.
    /// Its whole-storage fallback lets us keep the standard I/O backend.
    #[derive(Debug)]
    struct WholeFileBackend {
        storage: FileBackend,
        file: File,
    }

    impl WholeFileBackend {
        fn lock(file: File, writable: bool) -> Result<Self, DatabaseError> {
            let locked = if writable {
                file.try_lock()
            } else {
                file.try_lock_shared()
            };
            match locked {
                Ok(()) => {}
                Err(TryLockError::WouldBlock) => return Err(DatabaseError::DatabaseAlreadyOpen),
                Err(TryLockError::Error(error)) => return Err(error.into()),
            }
            let storage = FileBackend::new(file.try_clone()?);
            Ok(Self { storage, file })
        }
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
                // This backend already holds the whole-file lock.
                Ok(true)
            } else {
                Err(BackendError::Unsupported)
            }
        }

        fn try_lock_shared_range(
            &self,
            start: Bound<u64>,
            end: Bound<u64>,
        ) -> Result<bool, BackendError> {
            self.try_lock_range(start, end)
        }

        fn unlock_range(&self, start: Bound<u64>, end: Bound<u64>) -> Result<(), BackendError> {
            self.try_lock_range(start, end)?;
            self.close()
        }

        fn close(&self) -> Result<(), BackendError> {
            self.file.unlock()?;
            Ok(())
        }
    }
}
