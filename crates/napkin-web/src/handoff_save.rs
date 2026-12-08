// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A whole-project save (Production, [`crate::save`]) and person handoff
//! (04-handoff-design.md §2a, §3).
//!
//! Production's browser saves the whole `.clan` with `If-Match` on the version
//! it opened. Every handoff step (assign, reassign, recall, opened, done, a
//! copy noted, complete) is a server-side write that moves the version on, so
//! without help every open Production tab, the assignee's own included, would
//! meet "saved somewhere else" at its next save. Two rules fix that:
//!
//! - **(a) The entry is kept.** The stored `shared/handoff.yaml` is put into
//!   the bytes saved, whatever the browser sent: only the host writes it, and
//!   a browser store that drops an entry it does not know must not drop it.
//! - **(b) A save over handoff-only writes goes through.** When every write
//!   between the browser's base and the stored version was a handoff write,
//!   the save is applied on the stored version, carrying the stored entry and
//!   the `lease` decisions the browser has not seen.
//!
//! Which versions were handoff-only is a small per-document list beside the
//! snapshots ([`HandoffLog`]): `<tenant>/snapshots/<doc>/handoff-only.jsonl`,
//! one `{from, to}` line per handoff write. The directory is the snapshot
//! ring's, whose listing reads only `.clan` files, so the list is never taken
//! for a snapshot.

use std::collections::BTreeSet;
use std::io::Write as _;
use std::path::PathBuf;

use clan_sdk::handoff::{self, HANDOFF_PATH};
use clan_sdk::{ClanBuilder, ClanFile, Decision, DecisionChain, MANIFEST_PATH};
use napkin_host::Version;
use serde::{Deserialize, Serialize};

const CHAIN: &str = "agent/decision-chain.yaml";
/// The list's file, in the document's snapshot directory.
pub const LOG_FILE: &str = "handoff-only.jsonl";
/// Lines kept when the list is pruned.
const KEEP: usize = 64;
/// The longest walk from a base to the stored version.
const MAX_HOPS: usize = 64;

/// One handoff-only write: the version it was based on, and the one it made.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Hop {
    pub from: String,
    pub to: String,
}

/// The per-document list of handoff-only versions, beside the snapshots.
#[derive(Clone, Debug)]
pub struct HandoffLog {
    dir: PathBuf,
}

impl HandoffLog {
    /// `snapshots_dir` is the tenant's (`TenantStore::snapshots_dir`).
    pub fn new(snapshots_dir: PathBuf) -> Self {
        Self { dir: snapshots_dir }
    }

    /// The same directory name the snapshot ring uses for `slug`.
    fn file(&self, slug: &str) -> PathBuf {
        let safe: String = slug
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
                    c
                } else {
                    '-'
                }
            })
            .collect();
        self.dir.join(safe).join(LOG_FILE)
    }

    /// Every hop recorded for `slug`, oldest first. A line that does not read
    /// is skipped.
    pub fn hops(&self, slug: &str) -> Vec<Hop> {
        std::fs::read_to_string(self.file(slug))
            .map(|t| {
                t.lines()
                    .filter_map(|l| serde_json::from_str::<Hop>(l).ok())
                    .collect()
            })
            .unwrap_or_default()
    }

    /// Note that the write `from` → `to` of `slug` was handoff-only. One line,
    /// appended (another task appending at the same time interleaves whole
    /// lines); the list is cut back to its newest [`KEEP`] now and then.
    pub fn record(&self, slug: &str, from: &str, to: &str) -> std::io::Result<()> {
        if from == to {
            return Ok(());
        }
        let file = self.file(slug);
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let hop = Hop {
            from: from.to_string(),
            to: to.to_string(),
        };
        let mut line = serde_json::to_string(&hop).map_err(std::io::Error::other)?;
        line.push('\n');
        let mut f = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&file)?;
        f.write_all(line.as_bytes())?;
        drop(f);
        let hops = self.hops(slug);
        if hops.len() > KEEP * 2 {
            let kept: String = hops[hops.len() - KEEP..]
                .iter()
                .filter_map(|h| serde_json::to_string(h).ok())
                .map(|l| l + "\n")
                .collect();
            let tmp = file.with_extension(format!("{}.tmp", std::process::id()));
            std::fs::write(&tmp, kept)?;
            std::fs::rename(&tmp, &file)?;
        }
        Ok(())
    }

    /// Whether `stored` is reached from `base` by handoff-only writes alone.
    pub fn reaches(&self, slug: &str, base: &str, stored: &str) -> bool {
        if base == stored {
            return true;
        }
        let hops = self.hops(slug);
        let mut at = base.to_string();
        let mut seen = BTreeSet::new();
        for _ in 0..MAX_HOPS {
            let Some(next) = hops.iter().rev().find(|h| h.from == at) else {
                return false;
            };
            if next.to == stored {
                return true;
            }
            if !seen.insert(next.to.clone()) {
                return false;
            }
            at = next.to.clone();
        }
        false
    }
}

/// What a save writes, and the version it must find.
#[derive(Debug)]
pub struct Prepared {
    pub bytes: Vec<u8>,
    /// The version the store must still be at: the stored one when the save
    /// was rebased over handoff-only writes, else the browser's own base.
    pub base: String,
    /// The save went over handoff-only writes (rule b).
    pub rebased: bool,
    /// The stored entry was put into the bytes (rule a).
    pub carried: bool,
}

/// What to save, given the stored document, the bytes the browser sent and
/// the version it named. The sent bytes untouched when nothing needs carrying.
pub fn prepare(
    stored: &ClanFile,
    sent: &ClanFile,
    base: &str,
    log: Option<&HandoffLog>,
    slug: &str,
) -> clan_sdk::Result<Prepared> {
    let stored_version = Version::of_archive(stored.raw_bytes());
    let rebased = base != stored_version.as_str()
        && handoff::is_handoff_revision(stored)
        && log.is_some_and(|l| l.reaches(slug, base, stored_version.as_str()));
    let effective = if rebased {
        stored_version.as_str().to_string()
    } else {
        base.to_string()
    };

    let kept = stored
        .has_entry(HANDOFF_PATH)
        .then(|| stored.read_entry(HANDOFF_PATH))
        .transpose()?;
    let missing = if rebased {
        unseen_leases(stored, sent)?
    } else {
        Vec::new()
    };
    let differs = match &kept {
        Some(k) => {
            sent.read_entry(HANDOFF_PATH).ok().as_ref() != Some(k)
                || sent.manifest().file_by_path(HANDOFF_PATH).is_none()
        }
        None => false,
    };
    if !differs && missing.is_empty() {
        return Ok(Prepared {
            bytes: sent.raw_bytes().to_vec(),
            base: effective,
            rebased,
            carried: false,
        });
    }

    let mut manifest = sent.manifest().clone();
    if kept.is_some() && manifest.file_by_path(HANDOFF_PATH).is_none() {
        manifest.files.push(handoff::file_entry());
    }
    let mut b = ClanBuilder::new(manifest);
    for (path, bytes) in sent.read_all_entries()? {
        if path == MANIFEST_PATH
            || (kept.is_some() && path == HANDOFF_PATH)
            || (!missing.is_empty() && path == CHAIN)
        {
            continue;
        }
        b.add_entry(path, bytes);
    }
    if let Some(k) = &kept {
        b.add_entry(HANDOFF_PATH, k.clone());
    }
    if !missing.is_empty() {
        let mut chain = chain_of(sent)?;
        // newest first: the stored order, on top of what the browser holds
        for d in missing.into_iter().rev() {
            chain.prepend(d);
        }
        b.add_entry(CHAIN, chain.to_yaml()?);
    }
    Ok(Prepared {
        bytes: b.build()?,
        base: effective,
        rebased,
        carried: kept.is_some(),
    })
}

fn chain_of(clan: &ClanFile) -> clan_sdk::Result<DecisionChain> {
    if !clan.has_entry(CHAIN) {
        return Ok(DecisionChain::default());
    }
    DecisionChain::from_yaml(&clan.read_entry(CHAIN)?)
}

/// The stored document's handoff steps (`lease` decisions with a handoff
/// action, [`handoff::is_handoff_step`]) the sent chain does not hold, in the
/// stored (newest-first) order: what the handoff writes added. An edit-lock
/// take-over is a `lease` too, but an edit: it is never carried.
fn unseen_leases(stored: &ClanFile, sent: &ClanFile) -> clan_sdk::Result<Vec<Decision>> {
    let theirs = chain_of(sent)?;
    let known = theirs.ids();
    Ok(chain_of(stored)?
        .decisions
        .into_iter()
        .filter(handoff::is_handoff_step)
        .filter(|d| d.id.as_deref().is_some_and(|id| !known.contains(id)))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_walk_follows_recorded_hops_only() {
        let dir = tempfile::tempdir().unwrap();
        let log = HandoffLog::new(dir.path().to_path_buf());
        log.record("doc-1", "v0", "v1").unwrap();
        log.record("doc-1", "v1", "v2").unwrap();
        assert!(log.reaches("doc-1", "v0", "v2"));
        assert!(log.reaches("doc-1", "v1", "v2"));
        assert!(log.reaches("doc-1", "v2", "v2"));
        assert!(!log.reaches("doc-1", "v9", "v2"), "a base nobody recorded");
        assert!(!log.reaches("doc-2", "v0", "v2"), "another document's list");
        assert!(!log.reaches("doc-1", "v0", "v3"));
    }

    fn with_chain(decisions: Vec<Decision>) -> ClanFile {
        let bytes = clan_sdk::create(clan_sdk::CreateOptions {
            title: "Invented".into(),
            brief: String::new(),
            document_type: None,
            no_render: true,
            schema: None,
        })
        .unwrap();
        let clan = ClanFile::from_bytes(bytes).unwrap();
        let mut chain = DecisionChain::default();
        for d in decisions.into_iter().rev() {
            chain.prepend(d);
        }
        let mut b = ClanBuilder::new(clan.manifest().clone());
        for (path, bytes) in clan.read_all_entries().unwrap() {
            if path != MANIFEST_PATH && path != CHAIN {
                b.add_entry(path, bytes);
            }
        }
        b.add_entry(CHAIN, chain.to_yaml().unwrap());
        ClanFile::from_bytes(b.build().unwrap()).unwrap()
    }

    fn with_id(mut d: Decision, id: &str) -> Decision {
        d.id = Some(id.into());
        d
    }

    #[test]
    fn only_handoff_steps_are_carried_never_a_take_over() {
        let assign = with_id(
            handoff::lease_decision(handoff::action::ASSIGN, "to keith", "t2", "doc", &[]),
            "d_assign",
        );
        let mut takeover = Decision::new("human:aoife@wk", "lock_takeover", "took insight", "t1");
        takeover.kind = Some(handoff::LEASE_KIND.into());
        let takeover = with_id(takeover, "d_takeover");
        let edit = with_id(Decision::new("human:sam@wk", "patch", "", "t0"), "d_edit");

        let stored = with_chain(vec![assign, takeover, edit.clone()]);
        let sent = with_chain(vec![edit]);
        let carried: Vec<String> = unseen_leases(&stored, &sent)
            .unwrap()
            .into_iter()
            .filter_map(|d| d.id)
            .collect();
        assert_eq!(carried, vec!["d_assign".to_string()]);
    }

    #[test]
    fn the_list_is_cut_back_and_never_looks_like_a_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let log = HandoffLog::new(dir.path().to_path_buf());
        for i in 0..(KEEP * 2 + 5) {
            log.record("doc-1", &format!("v{i}"), &format!("v{}", i + 1))
                .unwrap();
        }
        assert!(log.hops("doc-1").len() <= KEEP * 2);
        let ring = crate::snapshots::Ring::new(dir.path().to_path_buf());
        assert!(ring.list("doc-1").is_empty());
    }
}
