// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What the catalog tells the rest of the server when it learns something
//! changed. The catalog (`catalog_store.rs`) produces these; the event bus
//! (`events.rs`) turns them into pushed events. Neither knows the other.

/// One change the catalog noticed, by any route: a write through this
/// process, the directory watch, the rotating fstat, a boot reconcile.
#[derive(Clone, Debug, PartialEq)]
pub enum CatalogChange {
    /// Documents added, changed or removed: their paths (`doc-…` ids, the
    /// same strings as `LibraryItem.path`). Fed to the 250 ms debounce that
    /// becomes one `clan-library-changed`.
    Docs(Vec<String>),
    /// A Brand Clan's `kit_version` moved (compared old card vs new card in
    /// the write hook). `client` is `None` when the Brand Clan has no client.
    Brand {
        client: Option<String>,
        document_id: String,
        kit_version: String,
    },
    /// An installed app template was written or removed (`apps-changed`).
    Apps,
    /// The client registry was written (`clients-changed`).
    Clients,
}

/// Where changes go. `tenant` is the tenant directory name, as in
/// `StoreEvent::tenant`. Called from blocking and background threads; it must
/// not block.
pub trait ChangeSink: Send + Sync {
    fn send(&self, tenant: &str, change: CatalogChange);
}

/// A sink that drops everything: the default when nothing listens.
pub struct NoSink;

impl ChangeSink for NoSink {
    fn send(&self, _tenant: &str, _change: CatalogChange) {}
}
