// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! People's display names, as their accounts give them, for every place that
//! labels a person: a picker entry ("Two versions: Keith's and Aoife's"), the
//! edit-lock list ("Keith is writing this"), the conflict box (features/
//! multi-user-sync.clan, person-handoff.clan).
//!
//! The People store (`people.json`, the roster's or a password provider's
//! gate) is the source. A person with no account, or a server with no store
//! (anonymous mode), falls back to the host's reading of the sign-in id
//! (`strat1@wk` → "Strat1", [`napkin_host::ops::field_contest::person_name`]).
//! The host itself never reads a store: napkin-web hands it the agency's
//! names on the [`napkin_host::Ctx`] it builds ([`Directory::ctx_for`]).

use std::sync::{Arc, OnceLock};

use napkin_host::ops::field_contest::person_name;
use napkin_host::Names;

use crate::tenant::{Identity, Mode, TenantId};

/// The names of everyone in `tenant`'s agency the store lists (removed people
/// included: their old entries still name them). Empty without a store.
pub fn of_tenant(identity: &Identity, tenant: &TenantId) -> Names {
    let Some(people) = people_of(identity) else {
        return Names::default();
    };
    let book = people.book();
    let mut agencies: Vec<(&str, bool)> = Vec::new();
    book.people
        .iter()
        .filter(|p| {
            let known = agencies.iter().find(|(a, _)| *a == p.agency.as_str());
            let ours = match known {
                Some((_, ours)) => *ours,
                None => {
                    let ours = TenantId::of_agency(&p.agency) == *tenant;
                    agencies.push((p.agency.as_str(), ours));
                    ours
                }
            };
            ours
        })
        .filter_map(|p| {
            Some((
                p.id.clone(),
                p.name.clone().filter(|n| !n.trim().is_empty())?,
            ))
        })
        .collect()
}

/// One person's account name, when the store lists them with one.
pub fn of_person(identity: &Identity, person: &str) -> Option<String> {
    people_of(identity)?
        .book()
        .person(person)?
        .name
        .clone()
        .filter(|n| !n.trim().is_empty())
}

fn people_of(identity: &Identity) -> Option<&crate::people::People> {
    match &identity.mode {
        Mode::Accounts { provider, .. } => provider.people(),
        Mode::Anonymous => None,
    }
}

/// The server's way to the names, for code that runs outside a request's
/// extensions (the sandbox, the lock table, the agents' waits). Set once,
/// when the router is built ([`crate::router_full`]); empty until then, and
/// in tests that never build one, where every name falls back to the id.
#[derive(Clone, Default)]
pub struct Directory(Arc<OnceLock<Arc<Identity>>>);

impl Directory {
    /// Read names from `identity`'s People store from now on. The first call
    /// wins: one server has one identity.
    pub fn set(&self, identity: Arc<Identity>) {
        let _ = self.0.set(identity);
    }

    /// Everyone's names in `tenant`'s agency.
    pub fn names(&self, tenant: &TenantId) -> Names {
        self.0
            .get()
            .map(|i| of_tenant(i, tenant))
            .unwrap_or_default()
    }

    /// `person`'s display name (`keith@wk` → their account's name), else the
    /// host's reading of the id.
    pub fn name(&self, person: &str) -> String {
        self.0
            .get()
            .and_then(|i| of_person(i, person))
            .unwrap_or_else(|| person_name(&format!("human:{person}")))
    }

    /// The host context for `person` acting in `tenant`, with the agency's
    /// names on it.
    pub fn ctx_for(&self, tenant: &TenantId, person: &str) -> napkin_host::Ctx {
        tenant.ctx_for(person).with_names(self.names(tenant))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn without_a_store_a_name_is_read_from_the_id() {
        let d = Directory::default();
        assert_eq!(d.name("strat1@wk"), "Strat1");
        assert!(d.names(&TenantId::of_agency("wk")).is_empty());
        let anonymous = Directory::default();
        anonymous.set(Arc::new(Identity::anonymous(false)));
        assert_eq!(anonymous.name("sam.jones@wk"), "Sam Jones");
    }
}
