// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Parallel writers and readers on one `.clan` file, run against the built
//! `clan` binary (multi-user-sync step 0, baseline cases A7 and A8).
//!
//! Before the fix, 8 parallel `clan patch-data` runs lost keys in 20 of 20
//! repeats, and 1.6% of reads failed while a writer ran: each command read
//! the whole file, patched it and wrote it back with a truncating write.

use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Barrier};

fn clan(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_clan"))
        .args(args)
        .env("CLAN_NO_BANNER", "1")
        .env("CLAN_NO_HINTS", "1")
        .output()
        .expect("failed to run clan binary")
}

fn stderr(out: &Output) -> String {
    String::from_utf8_lossy(&out.stderr).into_owned()
}

fn stdout(out: &Output) -> String {
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn create(dir: &Path, name: &str) -> PathBuf {
    let path = dir.join(name);
    let out = clan(&[
        "create",
        "--title",
        "Parallel writes",
        "--brief",
        "throwaway",
        "--output",
        path.to_str().unwrap(),
    ]);
    assert!(out.status.success(), "create failed: {}", stderr(&out));
    path
}

/// Run `n` clan commands at the same moment, one per thread, and return their
/// outputs in order. `args_for(i)` builds the i-th command line.
fn run_parallel(n: usize, args_for: impl Fn(usize) -> Vec<String>) -> Vec<Output> {
    let start = Arc::new(Barrier::new(n));
    let handles: Vec<_> = (0..n)
        .map(|i| {
            let args = args_for(i);
            let start = Arc::clone(&start);
            std::thread::spawn(move || {
                start.wait();
                let refs: Vec<&str> = args.iter().map(String::as_str).collect();
                clan(&refs)
            })
        })
        .collect();
    handles.into_iter().map(|h| h.join().unwrap()).collect()
}

fn data(path: &Path) -> serde_yaml::Value {
    let out = clan(&["read", "data", path.to_str().unwrap()]);
    assert!(out.status.success(), "read data failed: {}", stderr(&out));
    serde_yaml::from_str(&stdout(&out)).expect("data.yaml parses")
}

/// No temp file from an atomic write is left beside the document.
fn assert_no_leftovers(dir: &Path) {
    let names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert!(
        names.iter().all(|n| !n.ends_with(".tmp")),
        "temp files left behind: {names:?}"
    );
}

#[test]
fn parallel_patch_data_keeps_every_key() {
    // A7: 8 writers, each with its own key, several repeats. Every key must
    // survive in every repeat.
    const WRITERS: usize = 8;
    for rep in 0..5 {
        let dir = tempfile::tempdir().unwrap();
        let file = create(dir.path(), "doc.clan");
        let f = file.to_str().unwrap().to_string();
        let outs = run_parallel(WRITERS, |i| {
            vec![
                "patch-data".into(),
                f.clone(),
                format!(r#"{{"k{i}": "rep{rep}-writer{i}"}}"#),
                "--no-decision".into(),
            ]
        });
        for (i, out) in outs.iter().enumerate() {
            assert!(out.status.success(), "writer {i}: {}", stderr(out));
        }
        let data = data(&file);
        for i in 0..WRITERS {
            assert_eq!(
                data.get(format!("k{i}")).and_then(|v| v.as_str()),
                Some(format!("rep{rep}-writer{i}").as_str()),
                "rep {rep}: key k{i} was lost: {data:?}"
            );
        }
        let v = clan(&["validate", &f]);
        assert!(v.status.success(), "rep {rep}: {}", stdout(&v));
        assert_no_leftovers(dir.path());
    }
}

#[test]
fn parallel_attributed_patches_keep_every_key_and_decision() {
    // The attributed path writes data and the chain in one rewrite; both must
    // keep every writer's part.
    const WRITERS: usize = 6;
    let dir = tempfile::tempdir().unwrap();
    let file = create(dir.path(), "doc.clan");
    let f = file.to_str().unwrap().to_string();
    let outs = run_parallel(WRITERS, |i| {
        vec![
            "patch-data".into(),
            f.clone(),
            format!(r#"{{"field{i}": {i}}}"#),
            "--agent".into(),
            format!("writer{i}"),
            "--action".into(),
            format!("set field{i}"),
        ]
    });
    for (i, out) in outs.iter().enumerate() {
        assert!(out.status.success(), "writer {i}: {}", stderr(out));
    }
    let data = data(&file);
    let chain = stdout(&clan(&["read", "chain", &f]));
    for i in 0..WRITERS {
        assert!(
            data.get(format!("field{i}")).is_some(),
            "field{i} lost: {data:?}"
        );
        assert!(
            chain.contains(&format!("set field{i}")),
            "decision of writer{i} lost: {chain}"
        );
    }
}

#[test]
fn parallel_patch_decision_and_context_keep_every_entry() {
    // The other in-place commands share the same lock: decisions, notes and
    // state written at once all survive.
    let dir = tempfile::tempdir().unwrap();
    let file = create(dir.path(), "doc.clan");
    let f = file.to_str().unwrap().to_string();
    let notes = dir.path().join("notes");
    std::fs::create_dir(&notes).unwrap();
    for i in 0..3 {
        std::fs::write(notes.join(format!("n{i}.md")), format!("note-{i}\n")).unwrap();
    }
    let notes_dir = notes.clone();
    let outs = run_parallel(9, |i| match i % 3 {
        0 => vec![
            "patch-decision".into(),
            f.clone(),
            "--agent".into(),
            format!("agent{i}"),
            "--action".into(),
            format!("decided {i}"),
            "--rationale".into(),
            "parallel".into(),
        ],
        1 => vec![
            "patch-context".into(),
            f.clone(),
            notes_dir
                .join(format!("n{}.md", i / 3))
                .to_string_lossy()
                .into_owned(),
            "--append".into(),
        ],
        _ => vec![
            "patch-state".into(),
            f.clone(),
            "--set".into(),
            format!("s{i}=on"),
        ],
    });
    for (i, out) in outs.iter().enumerate() {
        assert!(out.status.success(), "command {i}: {}", stderr(out));
    }
    let chain = stdout(&clan(&["read", "chain", &f]));
    let doc = clan_sdk::ClanFile::from_bytes(std::fs::read(&file).unwrap()).unwrap();
    let context = doc.read_entry_string("agent/context.md").unwrap();
    let state_entry = doc.read_entry_string("agent/state.yaml").unwrap();
    for i in (0..9).filter(|i| i % 3 == 0) {
        assert!(
            chain.contains(&format!("decided {i}")),
            "decision {i} lost: {chain}"
        );
    }
    for n in 0..3 {
        assert!(
            context.contains(&format!("note-{n}")),
            "appended note {n} lost: {context}"
        );
    }
    for i in (0..9).filter(|i| i % 3 == 2) {
        assert!(
            state_entry.contains(&format!("s{i}")),
            "state key s{i} lost: {state_entry}"
        );
    }
}

#[test]
fn reader_never_sees_a_partial_file_while_a_writer_runs() {
    // A8: one writer patches in a loop while readers read the raw file as
    // fast as they can. Every read must be a whole, openable archive whose
    // data entry parses.
    let dir = tempfile::tempdir().unwrap();
    let file = create(dir.path(), "doc.clan");
    let f = file.to_str().unwrap().to_string();
    let done = Arc::new(AtomicBool::new(false));

    let readers: Vec<_> = (0..3)
        .map(|_| {
            let file = file.clone();
            let done = Arc::clone(&done);
            std::thread::spawn(move || {
                let mut reads = 0usize;
                let mut failures = Vec::new();
                while !done.load(Ordering::SeqCst) {
                    reads += 1;
                    let result = std::fs::read(&file)
                        .map_err(|e| e.to_string())
                        .and_then(|raw| {
                            clan_sdk::ClanFile::from_bytes(raw).map_err(|e| e.to_string())
                        })
                        .and_then(|c| {
                            c.read_entry_string("shared/data.yaml")
                                .map_err(|e| e.to_string())
                        })
                        .and_then(|y| {
                            serde_yaml::from_str::<serde_yaml::Value>(&y).map_err(|e| e.to_string())
                        });
                    if let Err(e) = result {
                        failures.push(e);
                    }
                }
                (reads, failures)
            })
        })
        .collect();

    // A large value makes each rewrite take long enough to be caught midway.
    let filler = "x".repeat(64 * 1024);
    for i in 0..40 {
        let out = clan(&[
            "patch-data",
            &f,
            &format!(r#"{{"w": {i}, "filler": "{filler}"}}"#),
            "--no-decision",
        ]);
        assert!(out.status.success(), "write {i}: {}", stderr(&out));
    }
    done.store(true, Ordering::SeqCst);

    let mut total = 0;
    for r in readers {
        let (reads, failures) = r.join().unwrap();
        total += reads;
        assert!(
            failures.is_empty(),
            "{} of {reads} reads saw a partial file, e.g. {:?}",
            failures.len(),
            failures.first()
        );
    }
    assert!(total > 0, "readers never ran");
    assert_eq!(data(&file).get("w").and_then(|v| v.as_i64()), Some(39));
    assert_no_leftovers(dir.path());
}

#[cfg(unix)]
#[test]
fn in_place_rewrite_keeps_permissions_and_symlinks() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let file = create(dir.path(), "doc.clan");
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o640)).unwrap();
    let link = dir.path().join("link.clan");
    std::os::unix::fs::symlink(&file, &link).unwrap();

    let out = clan(&[
        "patch-data",
        link.to_str().unwrap(),
        r#"{"via": "link"}"#,
        "--no-decision",
    ]);
    assert!(out.status.success(), "{}", stderr(&out));

    assert!(
        std::fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink(),
        "the symlink must stay a symlink"
    );
    assert_eq!(
        data(&file).get("via").and_then(|v| v.as_str()),
        Some("link"),
        "the write lands in the linked file"
    );
    let mode = std::fs::metadata(&file).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o640, "permissions kept across the rewrite");
}
