// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Safe rewrites of a `.clan` file on disk.
//!
//! Two parallel `clan patch-data` runs on one file used to read the same
//! bytes, patch them separately and both write the whole file back, so the
//! later write dropped the earlier one's keys (multi-user-sync baseline A7:
//! 20 of 20 repeats lost keys). A reader that opened the file while
//! `std::fs::write` was truncating it saw a broken archive (A8: 1.6% of reads
//! failed). This module fixes both:
//!
//! - [`lock_for_rewrite`] takes an advisory exclusive lock on the file for the
//!   whole read-modify-write, so a second patcher waits and then reads the
//!   first one's result instead of the stale bytes.
//! - [`write_atomic`] writes a temp file in the same directory, fsyncs it and
//!   renames it over the target, so a reader always sees either the whole old
//!   file or the whole new one, never a partial one.
//!
//! The lock is advisory: it serialises `clan` writers (and anything else that
//! takes the same lock), and readers need no lock because the rename is
//! atomic. On Unix the lock is held on the `.clan` file itself, so no lock
//! file is left beside documents; because each write renames a new file into
//! place, the holder re-checks after locking that the path still names the
//! file it locked, and retries if a writer replaced it meanwhile. Elsewhere a
//! hidden `.<name>.lock` file beside the document carries the lock.

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// An exclusive advisory lock on one `.clan` file. Released when dropped.
pub struct RewriteLock {
    _file: File,
}

/// Lock `path` for a read-modify-write. Waits while another writer holds it.
///
/// Returns `None` when no lock can be taken: the file does not exist (the
/// command's own open then reports the usual "could not open" error), or the
/// filesystem does not support locks. The write that follows is still atomic
/// in that case, so readers stay safe; only parallel writers lose the
/// serialisation.
pub fn lock_for_rewrite(path: &Path) -> Option<RewriteLock> {
    imp::lock(path)
}

#[cfg(unix)]
mod imp {
    use super::*;
    use std::os::unix::fs::MetadataExt;

    pub fn lock(path: &Path) -> Option<RewriteLock> {
        // A writer that held the lock may have renamed a new file over the
        // path while we waited on the old one: re-open and lock the new one.
        // Bounded so a path replaced in a tight loop cannot spin forever.
        for _ in 0..1000 {
            let file = File::open(path).ok()?;
            if file.lock().is_err() {
                return None;
            }
            let held = file.metadata().ok()?;
            let now = std::fs::metadata(path).ok()?;
            if held.dev() == now.dev() && held.ino() == now.ino() {
                return Some(RewriteLock { _file: file });
            }
        }
        None
    }
}

#[cfg(not(unix))]
mod imp {
    use super::*;

    pub fn lock(path: &Path) -> Option<RewriteLock> {
        if !path.exists() {
            return None;
        }
        let target = resolve_link(path);
        let name = target.file_name()?.to_string_lossy().into_owned();
        let lock_path = parent_dir(&target).join(format!(".{name}.lock"));
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(lock_path)
            .ok()?;
        file.lock().ok()?;
        Some(RewriteLock { _file: file })
    }
}

/// Write `bytes` to `path` atomically: a temp file in the same directory,
/// fsync, then rename over `path`. A symlink is followed, so the file it
/// points at is replaced and the link is kept. An existing file keeps its
/// permissions.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let target = resolve_link(path);
    let dir = parent_dir(&target);
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "clan".to_string());
    let existing = std::fs::metadata(&target).ok();

    let (tmp, mut file) = create_temp(&dir, &name)?;
    let written = (|| {
        file.write_all(bytes)?;
        if let Some(meta) = &existing {
            keep_permissions(&tmp, meta)?;
        }
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, &target)
    })();
    if let Err(e) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    sync_dir(&dir);
    Ok(())
}

/// A fresh temp file beside the target. The name starts with a dot and ends
/// in `.tmp`, so a leftover from a crash is never taken for a document.
fn create_temp(dir: &Path, name: &str) -> std::io::Result<(PathBuf, File)> {
    let mut last = None;
    for _ in 0..100 {
        let tmp = dir.join(format!(
            ".{name}.{}-{}.tmp",
            std::process::id(),
            TMP_SEQ.fetch_add(1, Ordering::SeqCst)
        ));
        match OpenOptions::new().write(true).create_new(true).open(&tmp) {
            Ok(f) => return Ok((tmp, f)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => last = Some(e),
            Err(e) => return Err(e),
        }
    }
    Err(last.unwrap_or_else(|| std::io::Error::other("could not create a temp file")))
}

#[cfg(unix)]
fn keep_permissions(tmp: &Path, meta: &std::fs::Metadata) -> std::io::Result<()> {
    std::fs::set_permissions(tmp, meta.permissions())
}

#[cfg(not(unix))]
fn keep_permissions(_tmp: &Path, _meta: &std::fs::Metadata) -> std::io::Result<()> {
    Ok(())
}

/// Make the rename itself durable. Not every platform can open a directory.
fn sync_dir(dir: &Path) {
    #[cfg(unix)]
    if let Ok(d) = File::open(dir) {
        let _ = d.sync_all();
    }
    #[cfg(not(unix))]
    let _ = dir;
}

fn resolve_link(path: &Path) -> PathBuf {
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.file_type().is_symlink() => {
            std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
        }
        _ => path.to_path_buf(),
    }
}

fn parent_dir(path: &Path) -> PathBuf {
    match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p.to_path_buf(),
        _ => PathBuf::from("."),
    }
}

/// True when `a` and `b` name the same existing file (an output written over
/// its own input).
pub fn same_file(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => false,
    }
}
