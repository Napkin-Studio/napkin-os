// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Feature flags for the speed work, read from `<root>/.napkin/flags.json`
//! and re-read every 10 s. Every flag is off by default, and off is today's
//! behaviour. A missing or unreadable file keeps every flag off.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::state::AppCtx;

// TODO(phase-0): Shrey's 0a reload replaces this fallback; the struct is the contract.
#[derive(Deserialize, Serialize, Default, Clone)]
#[serde(default)]
pub struct Flags {
    pub gen_etag: bool,
    pub catalog: bool,
    pub frame_cache: bool,
    pub raw_copy: bool,
    pub slim_page: bool,
    pub slim_summary: bool,
}

/// How often the file is read again.
pub const RELOAD_EVERY: Duration = Duration::from_secs(10);

/// Where the flags live under the data root.
pub fn path(root: &Path) -> PathBuf {
    root.join(".napkin").join("flags.json")
}

/// The flags as the file says now; all off when it is missing or unreadable.
pub fn load(root: &Path) -> Flags {
    std::fs::read(path(root))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// Re-read the flags every [`RELOAD_EVERY`] for as long as the process runs.
// TODO(phase-0): Shrey's 0a reload.
pub fn spawn_reload(ctx: Arc<AppCtx>) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(RELOAD_EVERY);
        tick.tick().await; // the first tick is immediate; AppCtx::new read them already
        loop {
            tick.tick().await;
            let root = ctx.root().to_path_buf();
            let flags =
                crate::lanes::blocking(crate::lanes::Lane::Background, move || load(&root)).await;
            let push = flags.catalog;
            *ctx.flags.write() = flags;
            // A catalog flip is told to open streams as a fresh hello (events.rs).
            ctx.events.set_push(push);
        }
    });
}
