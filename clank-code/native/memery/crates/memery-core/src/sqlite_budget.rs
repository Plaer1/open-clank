//! Connection-owned progress hooks and operation-owned work budgets.

use rusqlite::{Connection, Error, Result};
use std::sync::{Arc, Mutex};

const CONTROLLER_KEY: &std::ffi::CStr = c"openclank.memery.progress";

type Callback = Box<dyn FnMut(usize) -> bool + Send>;

#[derive(Default)]
struct State {
    next_id: u64,
    callbacks: Vec<(u64, Callback)>,
}

type Controller = Arc<Mutex<State>>;

fn controller(db: &Connection) -> Result<Option<&Controller>> {
    // Only `prepare_with_interval` writes to this private key.
    unsafe { db.get_clientdata(CONTROLLER_KEY) }
}

pub(crate) fn prepare(db: &mut Connection) -> Result<()> {
    prepare_with_interval(db, 128)
}

pub(crate) fn prepare_with_interval(db: &mut Connection, interval: i32) -> Result<()> {
    let controller: Controller = Default::default();
    let active = controller.clone();
    db.progress_handler(
        interval,
        Some(move || {
            let mut state = active.lock().unwrap_or_else(|error| error.into_inner());
            // Nested verification contributes to the enclosing budget as well.
            // Evaluate both callbacks so an interruption can be attributed to its scope.
            let mut interrupt = false;
            for (_, callback) in &mut state.callbacks {
                interrupt |= callback(interval as usize);
            }
            interrupt
        }),
    )?;
    // The callback and the clientdata entry share ownership until SQLite closes.
    unsafe {
        db.set_clientdata(CONTROLLER_KEY, Some(controller))?;
    }
    Ok(())
}

pub(crate) struct ProgressScope {
    controller: Controller,
    id: u64,
}

impl ProgressScope {
    pub(crate) fn start(
        db: &Connection,
        callback: impl FnMut(usize) -> bool + Send + 'static,
    ) -> Result<Self> {
        let controller = controller(db)?.ok_or(Error::InvalidQuery)?.clone();
        let mut state = controller.lock().unwrap_or_else(|error| error.into_inner());
        let id = state.next_id;
        state.next_id += 1;
        state.callbacks.push((id, Box::new(callback)));
        drop(state);
        Ok(Self { controller, id })
    }
}

impl Drop for ProgressScope {
    fn drop(&mut self) {
        let mut state = self
            .controller
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        state.callbacks.retain(|(id, _)| *id != self.id);
    }
}

pub(crate) struct LengthLimit<'db> {
    db: &'db Connection,
    previous: i32,
}

impl<'db> LengthLimit<'db> {
    pub(crate) fn new(db: &'db Connection, maximum: i32) -> Self {
        use rusqlite::ffi::{sqlite3_limit, SQLITE_LIMIT_LENGTH};
        // Negative values query the current setting without modifying it.
        let previous = unsafe { sqlite3_limit(db.handle(), SQLITE_LIMIT_LENGTH, -1) };
        unsafe {
            sqlite3_limit(db.handle(), SQLITE_LIMIT_LENGTH, previous.min(maximum));
        }
        Self { db, previous }
    }
}

impl Drop for LengthLimit<'_> {
    fn drop(&mut self) {
        use rusqlite::ffi::{sqlite3_limit, SQLITE_LIMIT_LENGTH};
        unsafe {
            sqlite3_limit(self.db.handle(), SQLITE_LIMIT_LENGTH, self.previous);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repository::ResetFenceBudget;
    use rusqlite::{ErrorCode, TransactionBehavior};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;

    const SOURCE: &str = "WITH RECURSIVE n(x) AS (
        VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<10000
    )";
    const SUM: i64 = 50_005_000;

    #[test]
    fn nested_read_scope_preserves_outer_cancellation_and_releases_callbacks() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        prepare(&mut db)?;
        let sql = format!("{SOURCE} SELECT sum(x) FROM n");
        let tx = db.transaction()?;
        let cancelled = Arc::new(AtomicBool::new(false));
        let flag = cancelled.clone();
        let outer = ProgressScope::start(&tx, move |_| flag.load(Ordering::Relaxed))?;
        {
            let _inner = ProgressScope::start(&tx, |_| false)?;
            cancelled.store(true, Ordering::Relaxed);
            let failure = tx
                .query_row(&sql, [], |row| row.get::<_, i64>(0))
                .unwrap_err();
            assert_eq!(
                failure.sqlite_error_code(),
                Some(ErrorCode::OperationInterrupted)
            );
        }
        let failure = tx
            .query_row(&sql, [], |row| row.get::<_, i64>(0))
            .unwrap_err();
        assert_eq!(
            failure.sqlite_error_code(),
            Some(ErrorCode::OperationInterrupted)
        );
        drop(outer);
        tx.rollback()?;
        assert!(db.is_autocommit());
        assert_eq!(db.query_row(&sql, [], |row| row.get::<_, i64>(0))?, SUM);
        Ok(())
    }

    #[test]
    fn timed_out_write_rolls_back_and_restores_connection_limits() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        prepare(&mut db)?;
        db.execute_batch(
            "CREATE TABLE results (x INTEGER NOT NULL); INSERT INTO results VALUES(7);",
        )?;
        let original = unsafe {
            rusqlite::ffi::sqlite3_limit(db.handle(), rusqlite::ffi::SQLITE_LIMIT_LENGTH, -1)
        };
        let insert = format!("{SOURCE} INSERT INTO results SELECT x FROM n");
        {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            tx.execute("INSERT INTO results VALUES(8)", [])?;
            let budget = ResetFenceBudget::install_bounded(&tx, Duration::ZERO);
            assert!(
                unsafe {
                    rusqlite::ffi::sqlite3_limit(
                        tx.handle(),
                        rusqlite::ffi::SQLITE_LIMIT_LENGTH,
                        -1,
                    )
                } < original
            );
            let failure = tx.execute(&insert, []).unwrap_err();
            assert_eq!(
                failure.sqlite_error_code(),
                Some(ErrorCode::OperationInterrupted)
            );
            drop(budget);
        }
        assert!(db.is_autocommit());
        assert_eq!(
            unsafe {
                rusqlite::ffi::sqlite3_limit(db.handle(), rusqlite::ffi::SQLITE_LIMIT_LENGTH, -1)
            },
            original
        );
        assert_eq!(
            db.query_row("SELECT sum(x) FROM results", [], |row| row.get::<_, i64>(0))?,
            7
        );
        {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            tx.execute(&insert, [])?;
            tx.commit()?;
        }
        assert_eq!(
            db.query_row("SELECT sum(x) FROM results", [], |row| row.get::<_, i64>(0))?,
            SUM + 7
        );
        Ok(())
    }
}
