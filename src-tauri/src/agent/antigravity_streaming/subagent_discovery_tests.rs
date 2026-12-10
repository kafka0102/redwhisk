use super::*;
use rusqlite::Connection;
use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use tempfile::tempdir;

fn create_summaries_db(cli_dir: &Path) -> Connection {
    let db_path = cli_dir.join("conversation_summaries.db");
    let conn = Connection::open(db_path).expect("open temp sqlite db");
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS conversation_summaries (
            conversation_id TEXT PRIMARY KEY,
            parent_conversation_id TEXT,
            title TEXT,
            agent_name TEXT,
            status TEXT,
            not_fully_idle INTEGER,
            killed INTEGER,
            last_modified_time TEXT
        );",
    )
    .expect("create conversation_summaries table");
    conn
}

#[test]
fn resolve_cli_dir_prefers_explicit_config_home_and_handles_env_fallbacks() {
    let dir = resolve_antigravity_cli_dir(Some(Path::new("/tmp/custom-home")));
    assert_eq!(
        dir,
        Some(PathBuf::from("/tmp/custom-home/.gemini/antigravity-cli"))
    );

    assert_eq!(
        resolve_antigravity_cli_dir_with_env(
            Some(Path::new("")),
            Some(OsStr::new("/Users/alice")),
            Some(OsStr::new("C:\\Users\\alice")),
        ),
        Some(PathBuf::from("/Users/alice/.gemini/antigravity-cli"))
    );
    assert_eq!(
        resolve_antigravity_cli_dir_with_env(
            None,
            Some(OsStr::new("")),
            Some(OsStr::new("C:\\Users\\alice")),
        ),
        Some(
            PathBuf::from("C:\\Users\\alice")
                .join(".gemini")
                .join("antigravity-cli")
        )
    );
    assert_eq!(
        resolve_antigravity_cli_dir_with_env(None, Some(OsStr::new("")), None),
        None
    );
    assert_eq!(
        resolve_antigravity_cli_dir_with_env(None, None, Some(OsStr::new(""))),
        None
    );
    let expected_from_env = std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()))
        .map(|base| PathBuf::from(base).join(".gemini").join("antigravity-cli"));
    assert_eq!(resolve_antigravity_cli_dir(None), expected_from_env);
}

#[test]
fn discover_descendants_returns_empty_for_missing_corrupt_or_bad_schema_db() {
    let tmp = tempdir().expect("tempdir");
    let cli_dir = tmp.path();

    assert!(discover_descendants(cli_dir, "root-1").is_empty());
    assert!(!cli_dir.join("conversation_summaries.db").exists());

    fs::write(cli_dir.join("conversation_summaries.db"), b"not-sqlite").expect("write corrupt");
    assert!(discover_descendants(cli_dir, "root-1").is_empty());

    fs::remove_file(cli_dir.join("conversation_summaries.db")).expect("remove corrupt");
    let conn = Connection::open(cli_dir.join("conversation_summaries.db")).expect("open sqlite");
    conn.execute_batch("CREATE TABLE unrelated (id TEXT);")
        .expect("create unrelated");
    drop(conn);
    assert!(discover_descendants(cli_dir, "root-1").is_empty());

    fs::remove_file(cli_dir.join("conversation_summaries.db")).expect("remove unrelated");
    let conn = Connection::open(cli_dir.join("conversation_summaries.db")).expect("open sqlite");
    conn.execute_batch(
        "CREATE TABLE conversation_summaries (conversation_id TEXT, parent_conversation_id TEXT);",
    )
    .expect("create partial table");
    drop(conn);
    assert!(discover_descendants(cli_dir, "root-1").is_empty());
    assert!(discover_descendants(cli_dir, "   ").is_empty());
}

#[test]
fn discover_descendants_walks_tree_swarm_cycles_depth_cap_dedup_and_sort() {
    let tmp = tempdir().expect("tempdir");
    let cli_dir = tmp.path();
    let conn = create_summaries_db(cli_dir);

    conn.execute_batch(
        "INSERT INTO conversation_summaries VALUES
            ('root-1', NULL, 'Root', 'root', 'CASCADE_RUN_STATUS_RUNNING', 1, 0, '2026-01-01T00:00:00Z'),
            ('child-b', 'root-1', '  ', 'swarm-worker', 'CASCADE_RUN_STATUS_IDLE', 1, 0, '2026-01-01T00:00:01Z'),
            ('child-a', 'root-1', 'Child A', 'explore', 'CASCADE_RUN_STATUS_RUNNING', 0, 0, '2026-01-01T00:00:01Z'),
            ('grand-1', 'child-a', NULL, NULL, 'CASCADE_RUN_STATUS_IDLE', 0, 0, NULL),
            ('other-1', 'other-root', 'Other', 'other', 'CASCADE_RUN_STATUS_RUNNING', 1, 0, '2026-01-01T00:00:01Z');",
    )
    .expect("insert tree rows");
    let rows = discover_descendants(cli_dir, "root-1");
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0].conversation_id, "child-a");
    assert!(rows[0].is_running);
    assert_eq!(rows[1].conversation_id, "child-b");
    assert!(rows[1].is_running);
    assert_eq!(rows[1].title, None);
    assert_eq!(rows[1].agent_name.as_deref(), Some("swarm-worker"));
    assert_eq!(rows[2].conversation_id, "grand-1");
    assert_eq!(rows[2].depth, 2);
    assert!(!rows[2].is_running);
    assert_eq!(rows[2].title, None);
    assert_eq!(rows[2].agent_name, None);
    assert_eq!(rows[2].last_modified_time, "");

    // Diamond + cycle + deep chain (> 16)
    let cyc_dir = tmp.path().join("cyc");
    fs::create_dir_all(&cyc_dir).expect("mkdir");
    let cyc = create_summaries_db(&cyc_dir);
    cyc.execute_batch(
        "INSERT INTO conversation_summaries VALUES
            ('n1', 'root', 'N1', NULL, 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2026-01-01T00:00:01Z'),
            ('n2', 'root', 'N2', NULL, 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2026-01-01T00:00:02Z'),
            ('shared', 'n1', 'Shared', NULL, 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2026-01-01T00:00:03Z'),
            ('cyc-a', 'root', 'CycA', NULL, 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2026-01-01T00:00:04Z'),
            ('cyc-b', 'cyc-a', 'CycB', NULL, 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2026-01-01T00:00:05Z');
         UPDATE conversation_summaries SET parent_conversation_id = 'cyc-b' WHERE conversation_id = 'cyc-a';",
    )
    .expect("insert cycle");
    // Rebuild clean cycle root -> cyc-a -> cyc-b -> cyc-a plus diamond n1->shared & n2->shared
    cyc.execute(
        "UPDATE conversation_summaries SET parent_conversation_id = 'root' WHERE conversation_id = 'cyc-a'",
        [],
    )
    .expect("attach cyc-a");
    cyc.execute_batch(
        "CREATE TABLE dup_summaries AS SELECT * FROM conversation_summaries;
         DROP TABLE conversation_summaries;
         CREATE TABLE conversation_summaries (
            conversation_id TEXT, parent_conversation_id TEXT, title TEXT, agent_name TEXT,
            status TEXT, not_fully_idle INTEGER, killed INTEGER, last_modified_time TEXT
         );
         INSERT INTO conversation_summaries SELECT * FROM dup_summaries;
         INSERT INTO conversation_summaries VALUES ('shared', 'n2', 'Shared2', NULL, 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2026-01-01T00:00:09Z');
         INSERT INTO conversation_summaries VALUES ('cyc-a', 'cyc-b', 'CycLoop', NULL, 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2026-01-01T00:00:09Z');",
    )
    .expect("add diamond and cycle");
    let cyc_rows = discover_descendants(&cyc_dir, "root");
    let ids: Vec<&str> = cyc_rows
        .iter()
        .map(|r| r.conversation_id.as_str())
        .collect();
    assert_eq!(ids, vec!["n1", "n2", "cyc-a", "shared", "cyc-b"]);

    // Chain depth cap (depth 1..=18 -> returns depth 1..=16 only)
    let deep_dir = tmp.path().join("deep");
    fs::create_dir_all(&deep_dir).expect("mkdir");
    let deep = create_summaries_db(&deep_dir);
    for depth in 1..=18 {
        let id = format!("d-{depth}");
        let parent = if depth == 1 {
            "root".to_string()
        } else {
            format!("d-{}", depth - 1)
        };
        deep.execute(
            "INSERT INTO conversation_summaries VALUES (?1, ?2, NULL, NULL, 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2026-01-01T00:00:00Z')",
            rusqlite::params![id, parent],
        )
        .expect("insert deep node");
    }
    let deep_rows = discover_descendants(&deep_dir, "root");
    assert_eq!(deep_rows.len(), 16);
    assert_eq!(deep_rows.last().map(|r| r.depth), Some(16));
}

#[test]
fn discover_descendants_evaluates_killed_and_not_fully_idle_variants() {
    let tmp = tempdir().expect("tempdir");
    let cli_dir = tmp.path();
    let db_path = cli_dir.join("conversation_summaries.db");
    let conn = Connection::open(db_path).expect("open db");
    conn.execute_batch(
        "CREATE TABLE conversation_summaries (
            conversation_id TEXT PRIMARY KEY,
            parent_conversation_id TEXT,
            title TEXT,
            agent_name TEXT,
            status TEXT,
            not_fully_idle BLOB,
            killed BLOB,
            last_modified_time TEXT
        );
        INSERT INTO conversation_summaries VALUES
            ('k-int', 'root', NULL, NULL, 'CASCADE_RUN_STATUS_RUNNING', 1, 1, '01'),
            ('k-real', 'root', NULL, NULL, 'CASCADE_RUN_STATUS_RUNNING', 0, 1.0, '02'),
            ('k-str-true', 'root', NULL, NULL, 'CASCADE_RUN_STATUS_RUNNING', 0, 'TRUE', '03'),
            ('k-str-one', 'root', NULL, NULL, 'CASCADE_RUN_STATUS_RUNNING', 0, '1', '04'),
            ('run-ci', 'root', NULL, NULL, 'cascade_run_status_running', 0, 'false', '05'),
            ('nfi-true', 'root', NULL, NULL, 'CASCADE_RUN_STATUS_IDLE', 'True', 0.0, '06'),
            ('nfi-one', 'root', NULL, NULL, 'CASCADE_RUN_STATUS_IDLE', '1', NULL, '07'),
            ('idle', 'root', NULL, NULL, 'CASCADE_RUN_STATUS_IDLE', 0, 0, '08'),
            ('nulls', 'root', NULL, NULL, NULL, NULL, NULL, '09');",
    )
    .expect("insert variant rows");

    let rows = discover_descendants(cli_dir, "root");
    let map: HashMap<String, bool> = rows
        .into_iter()
        .map(|r| (r.conversation_id, r.is_running))
        .collect();
    assert_eq!(map.get("k-int"), Some(&false));
    assert_eq!(map.get("k-real"), Some(&false));
    assert_eq!(map.get("k-str-true"), Some(&false));
    assert_eq!(map.get("k-str-one"), Some(&false));
    assert_eq!(map.get("run-ci"), Some(&true));
    assert_eq!(map.get("nfi-true"), Some(&true));
    assert_eq!(map.get("nfi-one"), Some(&true));
    assert_eq!(map.get("idle"), Some(&false));
    assert_eq!(map.get("nulls"), Some(&false));
}

#[test]
fn parse_transcript_pairs_parallel_invocations_handles_noise_and_unescapes_args() {
    let tmp = tempdir().expect("tempdir");
    let cli_dir = tmp.path();
    assert!(parse_transcript_subagent_roles(cli_dir, "missing").is_empty());
    assert!(parse_transcript_subagent_roles(cli_dir, "   ").is_empty());

    let logs_dir = cli_dir
        .join("brain")
        .join("parent-1")
        .join(".system_generated")
        .join("logs");
    fs::create_dir_all(&logs_dir).expect("create logs dir");

    let lines = [
        "{broken-json-line".to_string(),
        serde_json::json!({
            "type": "PLANNER_RESPONSE",
            "tool_calls": [
                { "name": "read_file", "args": { "path": "a.rs" } },
                { "name": "invoke_subagent", "args": { "Role": "\"Probe Subagent\"", "TypeName": "\"explore\"" } },
                { "name": "invoke_subagent", "args": { "Role": "Second Agent", "TypeName": "reviewer" } }
            ]
        })
        .to_string(),
        serde_json::json!({ "type": "GENERIC", "text": "Normal assistant step without creation" }).to_string(),
        serde_json::json!({
            "type": "GENERIC",
            "text": "Created the following subagent:\n```json\n{\"conversationId\": \"sub-1\"}\n```"
        })
        .to_string(),
        serde_json::json!({
            "type": "GENERIC",
            "text": "Created the following subagent: {\"conversationId\": \"sub-2\"}"
        })
        .to_string(),
        serde_json::json!({
            "type": "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
            "plannerResponse": {
                "toolCalls": [
                    { "name": "invoke_subagent", "arguments": "{\"Role\":\"CorruptSlot\",\"TypeName\":\"tmp\"}" },
                    { "name": "invoke_subagent", "arguments": "{\"Role\":\"\\\"   \\\"\",\"TypeName\":\"qa\"}" },
                    { "name": "invoke_subagent", "arguments": "{\"Role\":\"Fourth\",\"TypeName\":\"\\\"\\\"\"}" }
                ]
            }
        })
        .to_string(),
        serde_json::json!({ "type": "GENERIC", "text": "Created the following subagent: {corrupt-json" }).to_string(),
        serde_json::json!({
            "type": "CORTEX_STEP_TYPE_GENERIC",
            "generic": { "content": [{ "text": "Created the following subagent: {\"conversation_id\": \"sub-3\"}" }] }
        })
        .to_string(),
        serde_json::json!({
            "type": "CORTEX_STEP_TYPE_GENERIC",
            "generic": { "text": "Created the following subagent: {\"conversationId\": \"sub-4\"}" }
        })
        .to_string(),
        serde_json::json!({
            "type": "GENERIC",
            "text": "Created the following subagent: {\"conversationId\": \"orphan-sub\"}"
        })
        .to_string(),
    ];
    fs::write(logs_dir.join("transcript.jsonl"), lines.join("\n")).expect("write transcript");

    let roles = parse_transcript_subagent_roles(cli_dir, "parent-1");
    assert_eq!(
        roles.get("sub-1"),
        Some(&TranscriptSubagentMeta {
            role: Some("Probe Subagent".to_string()),
            type_name: Some("explore".to_string()),
        })
    );
    assert_eq!(
        roles.get("sub-2"),
        Some(&TranscriptSubagentMeta {
            role: Some("Second Agent".to_string()),
            type_name: Some("reviewer".to_string()),
        })
    );
    assert_eq!(
        roles.get("sub-3"),
        Some(&TranscriptSubagentMeta {
            role: None,
            type_name: Some("qa".to_string()),
        })
    );
    assert_eq!(
        roles.get("sub-4"),
        Some(&TranscriptSubagentMeta {
            role: Some("Fourth".to_string()),
            type_name: None,
        })
    );
    assert_eq!(roles.len(), 4);
    assert!(!roles
        .values()
        .any(|meta| meta.role.as_deref() == Some("CorruptSlot")));
    assert!(!roles.contains_key("orphan-sub"));
}

#[test]
fn resolve_subagent_label_follows_priority_and_trims_blank_values() {
    assert_eq!(
        resolve_subagent_label(Some("Role"), Some("DB Title"), Some("Type"), Some("Agent")),
        Some("Role".to_string())
    );
    assert_eq!(
        resolve_subagent_label(
            Some("  "),
            Some(" DB Title "),
            Some("TypeName"),
            Some("AgentName")
        ),
        Some("DB Title".to_string())
    );
    assert_eq!(
        resolve_subagent_label(None, Some(""), Some(" explore "), Some("AgentName")),
        Some("explore".to_string())
    );
    assert_eq!(
        resolve_subagent_label(None, None, Some(" "), Some("  worker  ")),
        Some("worker".to_string())
    );
    assert_eq!(resolve_subagent_label(None, Some(" "), None, None), None);
}

#[test]
fn is_conversation_tree_running_checks_root_and_descendants_safely() {
    let tmp = tempdir().expect("tempdir");
    let cli_dir = tmp.path();

    assert_eq!(is_conversation_tree_running(cli_dir, "root-1"), None);
    assert_eq!(is_conversation_tree_running(cli_dir, "   "), None);

    let conn = create_summaries_db(cli_dir);
    assert_eq!(is_conversation_tree_running(cli_dir, "root-1"), None);

    conn.execute_batch(
        "INSERT INTO conversation_summaries VALUES
            ('root-1', NULL, 'Root', 'root', 'CASCADE_RUN_STATUS_RUNNING', 0, 0, '2026-01-01T00:00:00Z'),
            ('child-1', 'root-1', 'Child', 'explore', 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2026-01-01T00:00:01Z'),
            ('grand-1', 'child-1', 'Grand', 'explore', 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2026-01-01T00:00:02Z'),
            ('killed-running', 'root-1', 'Killed', 'explore', 'CASCADE_RUN_STATUS_RUNNING', 1, 1, '2026-01-01T00:00:03Z'),
            ('unrelated', NULL, 'Other', 'other', 'CASCADE_RUN_STATUS_RUNNING', 1, 0, '2026-01-01T00:00:04Z');",
    )
    .expect("insert initial tree");
    assert_eq!(is_conversation_tree_running(cli_dir, "root-1"), Some(true));

    conn.execute(
        "UPDATE conversation_summaries SET status = 'CASCADE_RUN_STATUS_IDLE', not_fully_idle = 1 WHERE conversation_id = 'root-1'",
        [],
    )
    .expect("set root not_fully_idle");
    assert_eq!(is_conversation_tree_running(cli_dir, "root-1"), Some(true));

    conn.execute(
        "UPDATE conversation_summaries SET not_fully_idle = 0 WHERE conversation_id = 'root-1'",
        [],
    )
    .expect("set root idle");
    assert_eq!(is_conversation_tree_running(cli_dir, "root-1"), Some(false));

    conn.execute(
        "UPDATE conversation_summaries SET not_fully_idle = 1 WHERE conversation_id = 'grand-1'",
        [],
    )
    .expect("set grandchild not_fully_idle");
    assert_eq!(is_conversation_tree_running(cli_dir, "root-1"), Some(true));

    conn.execute(
        "UPDATE conversation_summaries SET not_fully_idle = 0, status = 'CASCADE_RUN_STATUS_IDLE' WHERE conversation_id = 'grand-1'",
        [],
    )
    .expect("set grandchild idle");
    assert_eq!(is_conversation_tree_running(cli_dir, "root-1"), Some(false));
}
