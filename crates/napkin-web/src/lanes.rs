// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Blocking store work off the async runtime. Call sites are written in their
//! final form, `blocking(Lane::X, f).await`, so swapping this module for
//! `timing::blocking` changes only the path.

// TODO(phase-0): timing::blocking(Lane::X) replaces this module.

/// Which kind of blocking work a call is (Phase 0a gives each its permits).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lane {
    Write,
    Scan,
    Export,
    Background,
}

/// Run `f` on the blocking pool and wait for it. The fallback ignores `lane`.
/// A panic in `f` is resumed here, as if `f` had run inline.
pub async fn blocking<T, F>(_lane: Lane, f: F) -> T
where
    T: Send + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    match tokio::task::spawn_blocking(f).await {
        Ok(v) => v,
        Err(e) if e.is_panic() => std::panic::resume_unwind(e.into_panic()),
        Err(e) => panic!("blocking task did not finish: {e}"),
    }
}
