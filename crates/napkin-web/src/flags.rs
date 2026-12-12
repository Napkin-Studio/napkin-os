// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What the speed work (features/slim-raw-copy.clan) adds to Phase 0's
//! runtime flags ([`crate::state::Flags`], `<root>/.napkin/flags.json`, read
//! every 10 s by [`crate::state::AppCtx::reload_flags`]).
//!
//! Every flag is off by default and off is develop's behaviour. A flag is
//! turned on by writing the file on the server's volume; nothing in a request
//! can turn one on.

pub use crate::state::Flags;

/// The flags that switch code outside this crate, which cannot see `AppCtx`:
/// `raw_copy` is clan-sdk's process-wide switch for every archive writer, and
/// `slim_summary` napkin-host's for the writers of a document's summary
/// (`assemble`, `with_projection`).
pub fn apply_process_wide(flags: &Flags) {
    clan_sdk::container::set_raw_copy(flags.raw_copy);
    napkin_host::view::set_slim_summary(flags.slim_summary);
}

/// Where the flags live under the data root.
pub fn path(root: &std::path::Path) -> std::path::PathBuf {
    root.join(".napkin").join("flags.json")
}

/// The flags as the file says now; all off when it is missing or unreadable.
pub fn load(root: &std::path::Path) -> Flags {
    std::fs::read(path(root))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}
