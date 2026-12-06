//! Package `app/templates/ideation/` into the Ideation template app.clan, and its finished sample session into an instance, using the
//! SDK alone.
//!
//!     cargo run -p clan-sdk --example make_ideation -- [app.clan] [example.clan]
//!
//! Defaults: `ideation.app.clan` and `ideation.example.clan`.
//!
//! Ideation (`docs/contracts/ideation.md`) is the room's ideas on a board, grouped into themes and built into one campaign each. It is
//! a CLAN app the way Brief Maker and the Research Tool are: the OS's fields are inlined (`<clan-field>`, `<clan-cite>`, the evidence
//! drawer), and the facts and findings members are registered, empty, so a spin-off from a brief or research merges the carried pins
//! and findings into them. What this packer guards:
//!
//! 1. The id, version and spin-off contract are asserted (`accepts` Brief Maker and the Research Tool, `upstream` true, no map and no
//!    lift), as `make_territories` does; a brief or research can also be linked later (`attach`).
//! 2. The template's seed data (`seed.json`) is a valid blank document (the crew and the room, an empty board, no approvals), and the
//!    sample session is valid against `schema.json`: both are checked here against the schema the document carries.
//! 3. The pipeline contract, the member schemas and the two empty members travel into an instance under their roles.
//! 4. `make_template` replaces `agent/context.md`, so the app's own context is reinstalled and asserted to survive into an instance.

use clan_sdk::{
    create, instantiate, make_template, pack_html, patch_context, patch_requirements, validate,
    AppHome, AppInfo, AttachSpec, ClanBuilder, ClanFile, CreateOptions, FileEntry,
    InstantiateOptions, MakeTemplateOptions, SpinoffSpec,
};
use std::fs;
use std::path::{Path, PathBuf};

#[path = "shared/app_ui.rs"]
mod app_ui;

const APP_ID: &str = "ie.napkin.ideation";
const VERSION: &str = "1.0.0";
/// The apps an Ideation document is spun off from, whole, under `upstream`, or that are linked into one later.
const BRIEF_APP_ID: &str = "ie.napkin.brief-maker";
const RESEARCH_APP_ID: &str = "ie.napkin.campaign-research";
/// A Brand Clan (docs/contracts/brand-clan.md): the client's look, the frames' style.
const BRAND_APP_ID: &str = "ie.napkin.brand";
const PIPELINE_PATH: &str = "app/pipeline.yaml";
const SCHEMA_PATH: &str = "agent/output-schema.json";
const DATA_PATH: &str = "shared/data.yaml";
const FACTS_PATH: &str = "shared/facts.yaml";
const FINDINGS_PATH: &str = "shared/findings.yaml";
const FACTS_SCHEMA_PATH: &str = "app/schemas/facts.schema.json";
const FINDINGS_SCHEMA_PATH: &str = "app/schemas/findings.schema.json";

/// Registered members the template adds: (id, archive path, role, source).
enum Source {
    File(&'static str),
    Bytes(&'static [u8]),
}
const MEMBERS: &[(&str, &str, &str, Source)] = &[
    (
        "pipeline-contract",
        PIPELINE_PATH,
        "pipeline-contract",
        Source::File("app/pipeline.yaml"),
    ),
    (
        "facts-schema",
        FACTS_SCHEMA_PATH,
        "member-schema",
        Source::File("facts.schema.json"),
    ),
    (
        "findings-schema",
        FINDINGS_SCHEMA_PATH,
        "member-schema",
        Source::File("findings.schema.json"),
    ),
    (
        "pinned-facts",
        FACTS_PATH,
        "pinned-facts",
        Source::Bytes(b"facts: []\n"),
    ),
    (
        "findings",
        FINDINGS_PATH,
        "findings",
        Source::Bytes(b"findings: []\n"),
    ),
];

fn template_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join("app/templates/ideation")
}

fn content_type(path: &str) -> &'static str {
    match Path::new(path).extension().and_then(|e| e.to_str()) {
        Some("yaml") => "application/yaml",
        Some("json") => "application/json",
        Some("svg") => "image/svg+xml",
        _ => "text/plain",
    }
}

fn register(builder: &mut ClanBuilder, id: &str, path: &str, role: &str, bytes: Vec<u8>) {
    builder.add_entry(path, bytes);
    let files = &mut builder.manifest_mut().files;
    if let Some(entry) = files.iter_mut().find(|f| f.path == path) {
        entry.role = role.into();
    } else {
        files.push(FileEntry {
            id: id.into(),
            path: path.into(),
            role: role.into(),
            content_type: content_type(path).into(),
            priority: None,
            sha256: None,
            linked: false,
        });
    }
}

fn copy_all(clan: &ClanFile) -> Result<ClanBuilder, Box<dyn std::error::Error>> {
    let mut builder = ClanBuilder::new(clan.manifest().clone());
    for (path, bytes) in clan.read_all_entries()? {
        builder.add_entry(path, bytes);
    }
    Ok(builder)
}

fn role_of<'a>(clan: &'a ClanFile, path: &str) -> Option<&'a str> {
    clan.manifest().file_by_path(path).map(|f| f.role.as_str())
}

/// Every problem `instance` has against the JSON Schema `clan` holds at `schema_path`.
fn schema_problems(
    clan: &ClanFile,
    schema_path: &str,
    instance: &serde_json::Value,
) -> Result<Vec<String>, Box<dyn std::error::Error>> {
    let schema: serde_json::Value = serde_json::from_slice(&clan.read_entry(schema_path)?)?;
    let validator = jsonschema::validator_for(&schema)
        .map_err(|e| format!("{schema_path} does not compile: {e}"))?;
    Ok(validator
        .iter_errors(instance)
        .map(|e| format!("{e} at {}", e.instance_path))
        .collect())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let dir = template_dir();
    let mut args = std::env::args().skip(1);
    let output = args
        .next()
        .unwrap_or_else(|| "ideation.app.clan".to_string());
    let example_output = args
        .next()
        .unwrap_or_else(|| "ideation.example.clan".to_string());

    let schema = fs::read_to_string(dir.join("schema.json"))?;
    // The OS's fields, the source cards and the one agent engine are inlined at the page's markers (one snippet each, every app), and
    // Production's canvas engine (the slice the board uses: a moved card's lines, where a dropped card lands) at its own.
    let index_html = app_ui::inline_canvas_engine(
        &dir.join(".."),
        &app_ui::inline_sphere(
            &dir.join(".."),
            &app_ui::inline_source_card(
                &dir.join(".."),
                &app_ui::inline_fields(
                    &dir.join(".."),
                    &fs::read_to_string(dir.join("index.html"))?,
                )?,
            )?,
        )?,
    )?;
    let requirements = fs::read_to_string(dir.join("agent/requirements.yaml"))?;
    let context = fs::read_to_string(dir.join("context.md"))?;
    let seed = fs::read_to_string(dir.join("seed.json"))?;
    let example = fs::read_to_string(dir.join("example/data.json"))?;
    // The carried research, as JSON (a YAML document whose strings are all quoted: a date stays a string to every reader).
    let facts_text = fs::read_to_string(dir.join("example/facts.json"))?;
    let findings_text = fs::read_to_string(dir.join("example/findings.json"))?;
    let example_facts: serde_json::Value = serde_json::from_str(&facts_text)?;
    let example_findings: serde_json::Value = serde_json::from_str(&findings_text)?;

    // 1. Base document, seeded with the contract's schema.
    let base = create(CreateOptions {
        title: "Ideation".into(),
        brief: "Template app: the room's ideas on a board, grouped into themes and built into campaigns".into(),
        document_type: None,
        no_render: false,
        schema: Some(schema),
    })?;
    let clan = ClanFile::from_bytes(base)?;

    // 2. The blank document as the template's seed, and the mark. The seed goes first: packing the view validates the data against
    //    the schema, which requires its members.
    let mut builder = copy_all(&clan)?;
    builder.add_entry(DATA_PATH, seed.clone().into_bytes());
    register(
        &mut builder,
        "app-icon",
        app_ui::ICON_PATH,
        "app-icon",
        app_ui::icon_svg(&dir)?,
    );
    let clan = ClanFile::from_bytes(builder.build()?)?;

    // 3. The app's UI is the human view.
    let clan = ClanFile::from_bytes(pack_html(&clan, &index_html, None, None, None, None)?)?;

    // 4. Capability requirements (spec 28).
    let clan = ClanFile::from_bytes(patch_requirements(&clan, &requirements)?)?;

    // 4b. The pipeline contract, the member schemas and the two empty members, registered. The members stay empty until a spin-off
    //     from a brief or research merges its pins and findings in (Contract 4 §5.2).
    let mut builder = copy_all(&clan)?;
    for (id, path, role, source) in MEMBERS {
        let bytes = match source {
            Source::File(rel) => fs::read(dir.join(rel))?,
            Source::Bytes(b) => b.to_vec(),
        };
        register(&mut builder, id, path, role, bytes);
    }
    let clan = ClanFile::from_bytes(builder.build()?)?;

    // 5. Stamp the app block and flip to template.
    let template_bytes = make_template(
        &clan,
        AppInfo {
            home: Some(AppHome {
                colour: Some("#14947F".into()),
                brand: Some("Ideation".into()),
                ..Default::default()
            }),
            name: "Ideation".into(),
            app_id: APP_ID.into(),
            version: VERSION.into(),
            icon: Some(app_ui::ICON_PATH.into()),
            entry: "human/index.html".into(),
            schema: Some(SCHEMA_PATH.into()),
            prompt_templates: vec![],
            data_seed: None,
            spinoff: Some(SpinoffSpec {
                accepts: vec![BRIEF_APP_ID.into(), RESEARCH_APP_ID.into()],
                upstream: true,
                ..Default::default()
            }),
            // A board may start empty and have its brief or research linked later (Portals, Link a brief…; several research at
            // once, as a brief takes them), and the client's Brand Clan (one) dresses the frames.
            attach: Some(AttachSpec {
                accepts: vec![
                    BRIEF_APP_ID.into(),
                    RESEARCH_APP_ID.into(),
                    BRAND_APP_ID.into(),
                ],
                many: vec![RESEARCH_APP_ID.into()],
                ..Default::default()
            }),
        },
        MakeTemplateOptions::default(),
    )?;

    // 6. Reinstall the app's own context: make_template replaced it.
    let template = ClanFile::from_bytes(template_bytes)?;
    let template_bytes = patch_context(&template, &context, false)?;
    let template = ClanFile::from_bytes(template_bytes.clone())?;

    // The spin-off contract, id and version are asserted, not assumed.
    let app_block = template.manifest().app.as_ref().expect("app block");
    assert_eq!(
        app_block.app_id, APP_ID,
        "the Ideation id is fixed by the contract"
    );
    assert_eq!(app_block.version, VERSION, "the Ideation template version");
    let spin = app_block.spinoff.as_ref().expect("app.spinoff is declared");
    assert_eq!(
        spin.accepts,
        vec![BRIEF_APP_ID.to_string(), RESEARCH_APP_ID.to_string()],
        "Ideation accepts the Brief Maker and the Research Tool"
    );
    assert!(
        spin.upstream,
        "app.spinoff.upstream must be true: the source is carried whole"
    );
    assert!(
        spin.map.is_none() && spin.lift.is_empty(),
        "no map and no lift: nothing is copied out of the source"
    );
    let seeded: serde_json::Value = serde_yaml::from_str(&template.read_entry_string(DATA_PATH)?)?;
    assert_eq!(
        seeded,
        serde_json::from_str::<serde_json::Value>(&seed)?,
        "the template's seed is the blank document in seed.json"
    );
    assert!(
        seeded["run"]["approvals"]
            .as_object()
            .is_some_and(|a| a.is_empty()),
        "a new document starts with no approvals: no gate is passed before a person passes it"
    );
    let problems = schema_problems(&template, SCHEMA_PATH, &seeded)?;
    assert!(
        problems.is_empty(),
        "the seed against the schema: {problems:#?}"
    );

    // 7. Self-checks: the contracts, the members and the context travel into an instance.
    let instance = ClanFile::from_bytes(instantiate(
        &template,
        InstantiateOptions {
            title: "smoke-instance".into(),
            ..Default::default()
        },
    )?)?;
    for (_, path, role, source) in MEMBERS {
        assert_eq!(
            role_of(&instance, path),
            Some(*role),
            "{path} did not travel into the instance as role {role}"
        );
        if let Source::Bytes(b) = source {
            assert_eq!(instance.read_entry(path)?, *b, "{path} is not empty");
        }
    }
    for path in ["agent/requirements.yaml", "agent/context.md", SCHEMA_PATH] {
        assert!(
            instance.has_entry(path),
            "{path} did not travel into the instance"
        );
    }
    assert!(
        instance
            .read_entry_string("agent/context.md")?
            .contains("Cite, never copy"),
        "the app's own context was lost: make_template's boilerplate won"
    );

    // 8. The example instance: the finished sample session as the document's data, and the research it carries (Territories'
    //    example pins and findings) in its members, each valid against the schema it travels with.
    let sample = ClanFile::from_bytes(instantiate(
        &template,
        InstantiateOptions {
            title: "Linea: Weekend by Rail (sample)".into(),
            ..Default::default()
        },
    )?)?;
    let mut builder = copy_all(&sample)?;
    builder.add_entry(DATA_PATH, example.clone().into_bytes());
    builder.add_entry(FACTS_PATH, facts_text.into_bytes());
    builder.add_entry(FINDINGS_PATH, findings_text.into_bytes());
    let sample_bytes = builder.build()?;
    let sample = ClanFile::from_bytes(sample_bytes.clone())?;
    assert_eq!(
        sample.read_entry_string(DATA_PATH)?,
        example,
        "the sample session was not stored byte for byte"
    );
    let data: serde_json::Value = serde_json::from_str(&example)?;
    for (path, want) in [
        (FACTS_PATH, &example_facts),
        (FINDINGS_PATH, &example_findings),
    ] {
        let read: serde_json::Value = serde_yaml::from_str(&sample.read_entry_string(path)?)?;
        assert_eq!(&read, want, "{path} does not read back as the example's");
    }
    for (path, schema, value) in [
        (DATA_PATH, SCHEMA_PATH, &data),
        (FACTS_PATH, FACTS_SCHEMA_PATH, &example_facts),
        (FINDINGS_PATH, FINDINGS_SCHEMA_PATH, &example_findings),
    ] {
        let problems = schema_problems(&sample, schema, value)?;
        assert!(
            problems.is_empty(),
            "{path} against {schema}: {problems:#?}"
        );
    }

    for (label, file) in [
        ("template", &template),
        ("instance", &instance),
        ("example", &sample),
    ] {
        let report = validate(file);
        if !report.is_valid() {
            eprintln!("[warn] {label} validation: {report:?}");
        }
    }

    fs::write(&output, &template_bytes)?;
    fs::write(&example_output, &sample_bytes)?;
    println!(
        "wrote {output} ({} bytes) and {example_output}: id, spin-off contract, seed, members and context verified",
        template_bytes.len()
    );
    println!("install: copy into the Napkin Studio app library as {APP_ID}/app.clan");
    Ok(())
}
