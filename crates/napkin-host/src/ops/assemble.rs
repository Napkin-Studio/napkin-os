// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! One generation of a document that carries the members: the data, the
//! facts, findings and sources members, and the decisions that justify the
//! change, written as one archive.
//!
//! Everything that changes a member goes through here — a middleware change
//! and a person's review decision alike — so the projection is always rebuilt
//! from the member bytes actually written, the members are always registered
//! under their roles, and `pack` always validates the data against the
//! document's schema.

use clan_sdk::{pack, AgentOutput, ClanFile, Decision, FileEntry, PackOptions};
use serde_json::Value;

use crate::error::HostResult;

use super::members::{self, EDITS, FACTS, FINDINGS, PROJECTION_KEY, SOURCES};

/// The three list members as they are to be written.
pub struct Members {
    pub facts: Vec<serde_yaml::Value>,
    pub findings: Vec<serde_yaml::Value>,
    pub sources: Vec<serde_yaml::Value>,
    /// A person's wording edits (`shared/edits.yaml`); written only once there is one.
    pub edits: Vec<serde_yaml::Value>,
}

impl Members {
    /// What `clan` holds now.
    pub fn of(clan: &ClanFile) -> HostResult<Self> {
        Ok(Self {
            facts: members::read_list(clan, FACTS)?,
            findings: members::read_list(clan, FINDINGS)?,
            sources: members::read_list(clan, SOURCES)?,
            edits: members::read_list(clan, EDITS)?,
        })
    }
}

/// The document's `shared/data.yaml` as JSON, without the host-owned
/// projection (which [`assemble`] rebuilds).
pub fn data_of(clan: &ClanFile) -> HostResult<Value> {
    let mut data = match clan.read_entry("shared/data.yaml") {
        Ok(bytes) => {
            let y: serde_yaml::Value = serde_yaml::from_slice(&bytes)
                .map_err(|e| crate::error::HostError::internal(format!("shared/data.yaml: {e}")))?;
            serde_json::to_value(y).unwrap_or(Value::Null)
        }
        Err(_) => Value::Null,
    };
    if !data.is_object() {
        data = Value::Object(Default::default());
    }
    if let Some(o) = data.as_object_mut() {
        o.remove(PROJECTION_KEY);
    }
    Ok(data)
}

/// Build the next archive from `clan`: `data` (its projection rebuilt here),
/// the three members, and `decisions` prepended to the chain in the order
/// given (so the last one given ends up newest).
///
/// The sources member is written once there is something in it: a document
/// that never cited a source does not grow an empty file. The projection
/// carries sources only when the document's schema has room for them
/// ([`members::projects_sources`]).
///
/// A document that carries no members and is given none (a brief, marked
/// good) is written without them, and without a projection its schema may
/// not allow — unless `always_members`, which the middleware path keeps.
///
/// With `slim_summary` on, a document of the slim apps is written with no
/// projection at all ([`crate::view::stores_summary`]); its readers compute
/// it from the members. Production keeps storing its own.
pub fn assemble(
    clan: &ClanFile,
    mut data: Value,
    m: Members,
    decisions: Vec<Decision>,
    delta: &str,
    now: &str,
    always_members: bool,
) -> HostResult<Vec<u8>> {
    let with_members = always_members
        || members::carries_members(clan)
        || !m.facts.is_empty()
        || !m.findings.is_empty()
        || !m.sources.is_empty();
    let facts_bytes = members::write_doc(members::read_doc(clan, FACTS)?, FACTS, m.facts.clone())?;
    let findings_bytes = members::write_doc(
        members::read_doc(clan, FINDINGS)?,
        FINDINGS,
        m.findings.clone(),
    )?;
    let has_sources = !m.sources.is_empty() || clan.has_entry(SOURCES.path);
    let sources_bytes = members::write_doc(
        members::read_doc(clan, SOURCES)?,
        SOURCES,
        m.sources.clone(),
    )?;
    let has_edits = !m.edits.is_empty() || clan.has_entry(EDITS.path);
    let edits_bytes = members::write_doc(members::read_doc(clan, EDITS)?, EDITS, m.edits.clone())?;
    let projected_sources =
        members::projects_sources(clan).then_some((m.sources.as_slice(), sources_bytes.as_slice()));

    if let Some(obj) = data.as_object_mut() {
        if !crate::view::stores_summary(clan) {
            // Slim step 2: the summary is computed as it is read
            // (`view::computed_projection`), so none is stored, and one the
            // caller read in (the middleware's current data) is dropped.
            obj.remove(PROJECTION_KEY);
        } else if with_members {
            obj.insert(
                PROJECTION_KEY.into(),
                members::projection(
                    &m.facts,
                    &facts_bytes,
                    &m.findings,
                    &findings_bytes,
                    projected_sources,
                    now,
                ),
            );
        }
    }

    // One archive in one build: the data, the members written and
    // registered with their roles, and the decisions prepended to the chain.
    let mut register = Vec::new();
    let mut extra = Vec::new();
    if with_members {
        register.push(member_row(FACTS));
        register.push(member_row(FINDINGS));
        extra.push((FACTS.path.to_string(), facts_bytes));
        extra.push((FINDINGS.path.to_string(), findings_bytes));
    }
    if with_members && has_sources {
        register.push(member_row(SOURCES));
        extra.push((SOURCES.path.to_string(), sources_bytes));
    }
    if has_edits {
        register.push(member_row(EDITS));
        extra.push((EDITS.path.to_string(), edits_bytes));
    }

    Ok(pack(
        clan,
        AgentOutput {
            mode: "data-update".into(),
            structured: data,
            design: None,
            human: None,
            decision: None,
        },
        PackOptions {
            delta: Some(delta.to_string()),
            extra_entries: extra,
            extra_decisions: decisions,
            register_members: register,
            ..Default::default()
        },
        None,
    )?)
}

/// The row [`members::register`] writes for `m`, for `pack` to register when
/// the path is not registered yet (whoever registered it first wins).
fn member_row(m: members::Member) -> FileEntry {
    FileEntry {
        id: m.role.to_string(),
        path: m.path.to_string(),
        role: m.role.to_string(),
        content_type: "application/yaml".into(),
        priority: None,
        sha256: None,
        linked: false,
    }
}
