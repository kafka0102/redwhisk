use std::fs;
use std::path::Path;

use super::provider_injection::{
    build_gate_mcp_server_spec, inject_gate_mcp_into_overrides, upsert_codex_mcp_toml,
};
use crate::agent::ProviderSpawnOverrides;
use crate::types::agent_profile::AgentType;

fn sample_spec() -> crate::agent::StdioMcpServerSpec {
    build_gate_mcp_server_spec(
        "/Applications/RedWhisk.app/Contents/MacOS/redwhisk",
        "/tmp/workflow-gate.sock",
        "tok-abc",
        42,
        "review-node",
        2,
    )
}

#[test]
fn codex_toml_upsert_preserves_array_of_tables_after_replaced_gate_section() {
    let existing = "\
model = \"gpt-5\"

[mcp_servers.redwhisk_gate]
command = \"old\"

[mcp_servers.redwhisk_gate.env]
OLD = \"x\"

[[projects]]
path = \"/tmp/a\"

[[mcp_servers.other.items]] # inline comment
name = \"keep-item\"
";
    let updated = upsert_codex_mcp_toml(existing, &sample_spec());
    assert!(
        updated.contains("[[projects]]\npath = \"/tmp/a\""),
        "{updated}"
    );
    assert!(
        updated.contains("[[mcp_servers.other.items]] # inline comment\nname = \"keep-item\""),
        "{updated}"
    );
    assert!(!updated.contains("command = \"old\""), "{updated}");
    assert!(!updated.contains("OLD = \"x\""), "{updated}");
}

#[test]
fn codex_toml_upsert_handles_quoted_env_comments_brackets_and_non_alnum_env_keys() {
    let existing = "\
model = \"gpt-5\"

[mcp_servers.\"redwhisk_gate\"]
command = \"stale\"
stale_items = [\"a]b\"]

[mcp_servers.\"redwhisk_gate\".env]
OLD_KEY = \"stale-env\"
[not_a_header] trailing_tokens

[[projects]]
path = \"/tmp/work\"

[[mcp_servers.redwhisk_gate]]
keep_array_table = true

[features] # keep
items = [\"a]b\"]
";
    let mut spec = sample_spec();
    spec.env
        .push(("MY-KEY".to_string(), "dash-val".to_string()));
    spec.env.push(("MY.KEY".to_string(), "dot-val".to_string()));

    let updated = upsert_codex_mcp_toml(existing, &spec);
    assert!(!updated.contains("command = \"stale\""), "{updated}");
    assert!(!updated.contains("stale_items"), "{updated}");
    assert!(!updated.contains("OLD_KEY = \"stale-env\""), "{updated}");
    assert!(!updated.contains("trailing_tokens"), "{updated}");
    assert!(
        updated.contains("[[projects]]\npath = \"/tmp/work\""),
        "{updated}"
    );
    assert!(
        updated.contains("[[mcp_servers.redwhisk_gate]]\nkeep_array_table = true"),
        "{updated}"
    );
    assert!(
        updated.contains("[features] # keep\nitems = [\"a]b\"]"),
        "{updated}"
    );
    assert!(
        updated.contains("REDWHISK_GATE_TOKEN = \"tok-abc\""),
        "{updated}"
    );
    assert!(updated.contains("\"MY-KEY\" = \"dash-val\""), "{updated}");
    assert!(updated.contains("\"MY.KEY\" = \"dot-val\""), "{updated}");
}

#[test]
fn claude_mcp_config_dedup_requires_both_flag_and_exact_path() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let data_dir = tmp.path().join(".redwhisk");
    let spec = sample_spec();
    let expected_path = data_dir
        .join("session-control/51/mcp-config.json")
        .to_string_lossy()
        .into_owned();

    let left_only = ProviderSpawnOverrides {
        extra_args: vec!["--mcp-config".into(), "/other/path.json".into()],
        ..Default::default()
    };
    let injected_left =
        inject_gate_mcp_into_overrides(&AgentType::Claude, &data_dir, 51, left_only, &spec, None)
            .expect("left only");
    assert_eq!(
        injected_left.extra_args,
        vec![
            "--mcp-config".to_string(),
            "/other/path.json".to_string(),
            "--mcp-config".to_string(),
            expected_path.clone(),
        ]
    );

    let right_only = ProviderSpawnOverrides {
        extra_args: vec!["--plugin-dir".into(), expected_path.clone()],
        ..Default::default()
    };
    let injected_right =
        inject_gate_mcp_into_overrides(&AgentType::Claude, &data_dir, 51, right_only, &spec, None)
            .expect("right only");
    assert_eq!(
        injected_right.extra_args,
        vec![
            "--plugin-dir".to_string(),
            expected_path.clone(),
            "--mcp-config".to_string(),
            expected_path.clone(),
        ]
    );

    let both_match = ProviderSpawnOverrides {
        extra_args: vec!["--mcp-config".into(), expected_path.clone()],
        ..Default::default()
    };
    let injected_both =
        inject_gate_mcp_into_overrides(&AgentType::Claude, &data_dir, 51, both_match, &spec, None)
            .expect("both match");
    assert_eq!(
        injected_both.extra_args,
        vec!["--mcp-config".to_string(), expected_path]
    );
}

#[test]
fn codex_base_copy_filters_git_skills_symlinks_and_preserves_existing_files() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let data_dir = tmp.path().join(".redwhisk");
    let base_home = tmp.path().join("base-codex");
    fs::create_dir_all(base_home.join(".git")).expect("git dir");
    fs::create_dir_all(base_home.join("skills/s1")).expect("skills dir");
    fs::create_dir_all(base_home.join("prompts")).expect("prompts dir");
    fs::create_dir_all(base_home.join("sessions/2026/12/19")).expect("sessions dir");
    fs::create_dir_all(base_home.join("profiles/asxs")).expect("profiles dir");
    fs::write(base_home.join(".git/config"), "git-cfg").expect("git cfg");
    fs::write(base_home.join("skills/s1/SKILL.md"), "base-skill").expect("skill");
    fs::write(base_home.join("prompts/p.md"), "prompt-body").expect("prompt");
    fs::write(base_home.join("auth.json"), "host-auth").expect("auth");
    fs::write(base_home.join("sessions/2026/12/19/rollout.jsonl"), "big").expect("rollout");
    fs::write(base_home.join("profiles/asxs/huge.bin"), "profile").expect("profile");
    fs::write(base_home.join("thread_history_1.sqlite"), "history-db").expect("history db");
    fs::write(base_home.join("logs_2.sqlite"), "logs-db").expect("logs db");
    fs::write(base_home.join("state_5.sqlite"), "state-db").expect("state db");
    fs::write(base_home.join("history.jsonl"), "history").expect("history");

    #[cfg(unix)]
    {
        let outside = tmp.path().join("outside.txt");
        fs::write(&outside, "secret").expect("outside");
        std::os::unix::fs::symlink(&outside, base_home.join("link.txt")).expect("symlink");
    }

    let dest_home = data_dir.join("session-control/77/codex-home");
    fs::create_dir_all(&dest_home).expect("dest home");
    fs::write(dest_home.join("auth.json"), "keep-existing").expect("existing auth");

    let spec = sample_spec();
    let injected = inject_gate_mcp_into_overrides(
        &AgentType::Codex,
        &data_dir,
        77,
        ProviderSpawnOverrides::default(),
        &spec,
        Some(&base_home),
    )
    .expect("inject codex");

    assert_eq!(
        injected.extra_env,
        vec![(
            "CODEX_HOME".to_string(),
            dest_home.to_string_lossy().into_owned(),
        )]
    );
    assert!(!dest_home.join(".git").exists());
    assert!(!dest_home.join("skills").exists());
    assert!(!dest_home.join("sessions").exists());
    assert!(!dest_home.join("profiles").exists());
    assert!(!dest_home.join("thread_history_1.sqlite").exists());
    assert!(!dest_home.join("logs_2.sqlite").exists());
    assert!(!dest_home.join("state_5.sqlite").exists());
    assert!(!dest_home.join("history.jsonl").exists());
    #[cfg(unix)]
    assert!(fs::symlink_metadata(dest_home.join("link.txt")).is_err());
    assert_eq!(
        fs::read_to_string(dest_home.join("prompts/p.md")).expect("copied prompt"),
        "prompt-body"
    );
    assert_eq!(
        fs::read_to_string(dest_home.join("auth.json")).expect("kept auth"),
        "keep-existing"
    );
    assert!(Path::new(&dest_home).join("config.toml").is_file());
}

#[test]
fn codex_toml_upsert_exits_commented_gate_section_on_quoted_and_commented_headers_only() {
    let spec = sample_spec();
    let expected_headers = [
        "[features] # keep",
        "[mcp_servers.\"a#b\"]",
        "[mcp_servers.'a#b']",
        "[mcp_servers.\"a\\\"b\"]",
    ];
    for header in expected_headers {
        let existing = format!(
            "\
[mcp_servers.redwhisk_gate] # inline
command = \"stale\"
[not_a_header] = [\"a]b\"]
[[a]] [[b]]
[\"unclosed]

{header}
keep_flag = true
"
        );
        let updated = upsert_codex_mcp_toml(&existing, &spec);
        assert!(!updated.contains("command = \"stale\""), "{updated}");
        assert!(!updated.contains("[not_a_header]"), "{updated}");
        assert!(!updated.contains("[[a]] [[b]]"), "{updated}");
        assert!(!updated.contains("[\"unclosed]"), "{updated}");
        assert!(
            updated.contains(&format!("{header}\nkeep_flag = true")),
            "missing header {header} in:\n{updated}"
        );
        assert!(
            updated.contains("[mcp_servers.redwhisk_gate]\ncommand = "),
            "{updated}"
        );
    }
}
