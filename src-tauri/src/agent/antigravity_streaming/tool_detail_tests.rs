//! `tool_detail` 纯函数单测。

use super::*;
use serde_json::json;

#[test]
fn maps_execute_kind_and_command_input_to_shell() {
    let (detail, name) = map_antigravity_tool_detail(
        Some("Run cargo test"),
        Some("execute"),
        &json!({ "CommandLine": "cargo test --lib", "exitCode": 0 }),
        Some("test result: ok"),
        &[],
    );
    assert_eq!(name, "shell");
    assert_eq!(
        detail,
        ToolCallDetail::Shell {
            command: "cargo test --lib".to_string(),
            output: Some("test result: ok".to_string()),
            exit_code: Some(0),
        }
    );
}

#[test]
fn maps_read_edit_write_and_search_tools_with_location_fallback() {
    let (read_detail, read_name) = map_antigravity_tool_detail(
        Some("Read file"),
        Some("read"),
        &json!({}),
        Some("fn main() {}"),
        &["src/main.rs".to_string()],
    );
    assert_eq!(read_name, "read");
    assert_eq!(
        read_detail,
        ToolCallDetail::Read {
            path: "src/main.rs".to_string(),
            content: Some("fn main() {}".to_string()),
        }
    );

    let (write_detail, write_name) = map_antigravity_tool_detail(
        Some("write_to_file"),
        Some("edit"),
        &json!({ "TargetFile": "src/new.rs", "CodeContent": "pub mod x;" }),
        None,
        &[],
    );
    assert_eq!(write_name, "write");
    assert_eq!(
        write_detail,
        ToolCallDetail::Write {
            path: "src/new.rs".to_string(),
            content: Some("pub mod x;".to_string()),
        }
    );

    let (edit_detail, edit_name) = map_antigravity_tool_detail(
        Some("replace_file_content"),
        Some("edit"),
        &json!({ "path": "src/lib.rs", "diff": "-old\n+new" }),
        None,
        &[],
    );
    assert_eq!(edit_name, "edit");
    assert_eq!(
        edit_detail,
        ToolCallDetail::Edit {
            path: "src/lib.rs".to_string(),
            diff: Some("-old\n+new".to_string()),
        }
    );

    let (search_detail, search_name) = map_antigravity_tool_detail(
        Some("grep_search"),
        Some("search"),
        &json!({ "Query": "Antigravity" }),
        Some("src/a.rs:1\nsrc/b.rs:2\n"),
        &[],
    );
    assert_eq!(search_name, "search");
    assert_eq!(
        search_detail,
        ToolCallDetail::Search {
            query: "Antigravity".to_string(),
            mode: SearchMode::Content,
            matches: vec!["src/a.rs:1".to_string(), "src/b.rs:2".to_string()],
        }
    );
}

#[test]
fn unknown_tool_preserves_title_and_raw_payloads() {
    let (detail, name) = map_antigravity_tool_detail(
        Some("mcp_custom_tool"),
        Some("other"),
        &json!({ "foo": "bar" }),
        Some("done"),
        &[],
    );
    assert_eq!(name, "mcp_custom_tool");
    assert_eq!(
        detail,
        ToolCallDetail::Unknown {
            raw_input: Some(r#"{"foo":"bar"}"#.to_string()),
            raw_output: Some("done".to_string()),
        }
    );
}

#[test]
fn merges_raw_input_objects_without_dropping_prior_keys() {
    let first = json!({ "path": "src/lib.rs", "line": 10 });
    let second = json!({ "line": 12, "diff": "+added" });
    assert_eq!(
        merge_tool_input(&first, &second),
        json!({ "path": "src/lib.rs", "line": 12, "diff": "+added" })
    );
    assert_eq!(merge_tool_input(&first, &Value::Null), first);
}

#[test]
fn extracts_output_from_content_blocks_or_raw_output() {
    let from_content = json!({
        "content": [
            { "type": "content", "content": { "type": "text", "text": "line1\n" } },
            { "type": "text", "text": "line2" }
        ]
    });
    assert_eq!(
        tool_output_text(&from_content).as_deref(),
        Some("line1\nline2")
    );

    let from_raw_str = json!({ "rawOutput": "plain output" });
    assert_eq!(
        tool_output_text(&from_raw_str).as_deref(),
        Some("plain output")
    );

    let from_raw_obj = json!({ "rawOutput": { "stdout": "ok\n" } });
    assert_eq!(tool_output_text(&from_raw_obj).as_deref(), Some("ok\n"));

    let from_locations =
        json!({ "locations": [{ "path": "a.rs" }, { "path": "" }, { "path": "b.rs" }] });
    assert_eq!(location_paths(&from_locations), vec!["a.rs", "b.rs"]);
}
