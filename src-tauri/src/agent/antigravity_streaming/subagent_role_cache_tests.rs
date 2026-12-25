//! AC-2.2 字节预筛与 `TranscriptRoleCache` 增量偏移缓存隔离单测。

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use serde_json::json;
use tempfile::tempdir;

use super::subagent_discovery::TranscriptSubagentMeta;
use super::subagent_role_cache::{
    line_may_contain_subagent_role, read_bounded_line, TranscriptRoleCache,
};

fn transcript_path(cli_dir: &Path, parent_id: &str) -> PathBuf {
    let dir = cli_dir
        .join("brain")
        .join(parent_id)
        .join(".system_generated")
        .join("logs");
    fs::create_dir_all(&dir).expect("create logs dir");
    dir.join("transcript.jsonl")
}

fn append_bytes(path: &Path, bytes: &[u8]) {
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .expect("open append");
    file.write_all(bytes).expect("append bytes");
}

#[test]
fn prefilter_skips_irrelevant_lines_and_accepts_case_insensitive_invoke_subagent() {
    let noise_read = json!({
        "type": "PLANNER_RESPONSE",
        "tool_calls": [{"name": "read_file", "args": {"path": "lib.rs"}}]
    })
    .to_string();
    assert!(!line_may_contain_subagent_role(noise_read.as_bytes()));

    let noise_generic = json!({
        "type": "GENERIC",
        "text": "Normal command output finished"
    })
    .to_string();
    assert!(!line_may_contain_subagent_role(noise_generic.as_bytes()));

    let wrong_type = json!({
        "type": "USER_INPUT",
        "text": "invoke_subagent Created the following subagent: {\"conversationId\":\"x\"}"
    })
    .to_string();
    assert!(!line_may_contain_subagent_role(wrong_type.as_bytes()));

    let mixed_case = json!({
        "type": "PLANNER_RESPONSE",
        "tool_calls": [{"name": "Invoke_Subagent", "args": {"Role": "Scout", "TypeName": "research"}}]
    })
    .to_string();
    assert!(line_may_contain_subagent_role(mixed_case.as_bytes()));

    let created = json!({
        "type": "GENERIC",
        "text": "Created the following subagent: {\"conversationId\": \"s-1\"}"
    })
    .to_string();
    assert!(line_may_contain_subagent_role(created.as_bytes()));

    let missing_marker = json!({
        "type": "GENERIC",
        "text": "invoke_subagent happened earlier"
    })
    .to_string();
    assert!(!line_may_contain_subagent_role(missing_marker.as_bytes()));
}

#[test]
fn role_cache_reads_incrementally_skips_unchanged_and_handles_missing_and_unsafe_ids() {
    let tmp = tempdir().expect("tempdir");
    let cli_dir = tmp.path();
    let mut cache = TranscriptRoleCache::default();

    for bad_id in ["", "   ", "../escape", "a/b", "a\\b", "bad\0id"] {
        assert!(cache.resolve_roles(cli_dir, bad_id).is_empty());
        assert_eq!(cache.last_bytes_read(bad_id), 0);
    }
    assert!(cache.resolve_roles(cli_dir, "missing-parent").is_empty());
    assert_eq!(cache.last_bytes_read("missing-parent"), 0);

    let path = transcript_path(cli_dir, "parent-inc");
    let first_chunk = format!(
        "{}\n{}\n{}\n",
        json!({"type": "USER_INPUT", "text": "irrelevant noise line"}),
        json!({
            "type": "PLANNER_RESPONSE",
            "tool_calls": [{"name": "InVoKe_SuBaGeNt", "args": {"Role": "Alpha", "TypeName": "coder"}}]
        }),
        json!({
            "type": "GENERIC",
            "text": "Created the following subagent: {\"conversationId\": \"sub-a\"}"
        }),
    );
    fs::write(&path, &first_chunk).expect("write first chunk");

    let r1 = cache.resolve_roles(cli_dir, "parent-inc");
    assert_eq!(cache.open_count("parent-inc"), 1);
    assert_eq!(
        cache.last_bytes_read("parent-inc"),
        first_chunk.len() as u64
    );
    assert_eq!(
        r1.get("sub-a"),
        Some(&TranscriptSubagentMeta {
            role: Some("Alpha".into()),
            type_name: Some("coder".into()),
        })
    );

    // 无变更再次读取 -> 0 次 open、0 字节读盘，结果不变。
    let r2 = cache.resolve_roles(cli_dir, "parent-inc");
    assert_eq!(cache.open_count("parent-inc"), 1);
    assert_eq!(cache.last_bytes_read("parent-inc"), 0);
    assert_eq!(r2, r1);

    // 追加新内容 -> 仅读新增区间字节。
    let append_chunk = format!(
        "{}\n{}\n{}\n",
        json!({"type": "PLANNER_RESPONSE", "tool_calls": [{"name": "read_file"}]}),
        json!({
            "type": "PLANNER_RESPONSE",
            "tool_calls": [{"name": "invoke_subagent", "args": {"Role": "Beta", "TypeName": "qa"}}]
        }),
        json!({
            "type": "GENERIC",
            "text": "Created the following subagent: {\"conversationId\": \"sub-b\"}"
        }),
    );
    append_bytes(&path, append_chunk.as_bytes());
    let r3 = cache.resolve_roles(cli_dir, "parent-inc");
    assert_eq!(cache.open_count("parent-inc"), 2);
    assert_eq!(
        cache.last_bytes_read("parent-inc"),
        append_chunk.len() as u64
    );
    assert_eq!(r3.len(), 2);
    assert_eq!(
        r3.get("sub-b"),
        Some(&TranscriptSubagentMeta {
            role: Some("Beta".into()),
            type_name: Some("qa".into()),
        })
    );

    // 文件消失 -> 清除缓存并返回空。
    fs::remove_file(&path).expect("remove transcript");
    assert!(cache.resolve_roles(cli_dir, "parent-inc").is_empty());
    assert_eq!(cache.last_bytes_read("parent-inc"), 0);
}

#[test]
fn role_cache_handles_unterminated_tail_without_tearing_and_resets_on_truncate_or_replace() {
    let tmp = tempdir().expect("tempdir");
    let cli_dir = tmp.path();
    let path = transcript_path(cli_dir, "parent-tail");
    let mut cache = TranscriptRoleCache::default();

    let complete_invoke = format!(
        "{}\n",
        json!({
            "type": "PLANNER_RESPONSE",
            "tool_calls": [{"name": "invoke_subagent", "args": {"Role": "First", "TypeName": "explore"}}]
        })
    );
    let partial_created = json!({
        "type": "GENERIC",
        "text": "Created the following subagent: {\"conversationId\": \"sub-1\"}"
    })
    .to_string();

    // 末尾无 `\n` 的完整 JSON 行仍能即时解析返回，且不推进 offset 防止半行撕裂。
    fs::write(&path, format!("{complete_invoke}{partial_created}")).expect("write no trailing nl");
    let r_unterm = cache.resolve_roles(cli_dir, "parent-tail");
    assert_eq!(
        r_unterm.get("sub-1"),
        Some(&TranscriptSubagentMeta {
            role: Some("First".into()),
            type_name: Some("explore".into()),
        })
    );

    // 补上换行与第二对记录后，不应丢弃或重复消费 sub-1 的 pending 槽位。
    let tail_finish = format!(
        "\n{}\n{}\n",
        json!({
            "type": "PLANNER_RESPONSE",
            "tool_calls": [{"name": "invoke_subagent", "args": {"Role": "Second", "TypeName": "writer"}}]
        }),
        json!({
            "type": "GENERIC",
            "text": "Created the following subagent: {\"conversationId\": \"sub-2\"}"
        }),
    );
    append_bytes(&path, tail_finish.as_bytes());
    let r_after = cache.resolve_roles(cli_dir, "parent-tail");
    assert_eq!(
        cache.last_bytes_read("parent-tail"),
        (partial_created.len() + tail_finish.len()) as u64
    );
    assert_eq!(r_after.len(), 2);
    assert_eq!(
        r_after.get("sub-1").and_then(|m| m.role.as_deref()),
        Some("First")
    );
    assert_eq!(
        r_after.get("sub-2").and_then(|m| m.role.as_deref()),
        Some("Second")
    );

    // 截断变短 -> 重置从 0 重扫。
    let truncated = format!(
        "{}\n{}\n",
        json!({
            "type": "PLANNER_RESPONSE",
            "tool_calls": [{"name": "invoke_subagent", "args": {"Role": "TruncRole", "TypeName": "t"}}]
        }),
        json!({
            "type": "GENERIC",
            "text": "Created the following subagent: {\"conversationId\": \"sub-t\"}"
        }),
    );
    fs::write(&path, &truncated).expect("truncate transcript");
    let r_trunc = cache.resolve_roles(cli_dir, "parent-tail");
    assert_eq!(cache.last_bytes_read("parent-tail"), truncated.len() as u64);
    assert_eq!(r_trunc.len(), 1);
    assert_eq!(
        r_trunc.get("sub-t").and_then(|m| m.role.as_deref()),
        Some("TruncRole")
    );

    // 同等或更长内容经 rename 替换 inode -> 重置从 0 重扫，不沿用旧 offset 与角色。
    let replaced_tmp = path.with_extension("jsonl.new");
    let replaced = format!(
        "{}\n{}\n{}\n",
        json!({"type": "USER_INPUT", "text": "padding so len >= previous file length"}),
        json!({
            "type": "PLANNER_RESPONSE",
            "tool_calls": [{"name": "invoke_subagent", "args": {"Role": "ReplacedRole", "TypeName": "r"}}]
        }),
        json!({
            "type": "GENERIC",
            "text": "Created the following subagent: {\"conversationId\": \"sub-r\"}"
        }),
    );
    assert!(replaced.len() >= truncated.len());
    fs::write(&replaced_tmp, &replaced).expect("write replacement");
    fs::rename(&replaced_tmp, &path).expect("rename replace");
    let r_rep = cache.resolve_roles(cli_dir, "parent-tail");
    assert_eq!(cache.last_bytes_read("parent-tail"), replaced.len() as u64);
    assert_eq!(r_rep.len(), 1);
    assert_eq!(
        r_rep.get("sub-r").and_then(|m| m.role.as_deref()),
        Some("ReplacedRole")
    );
}

#[test]
fn read_bounded_line_skips_oversized_lines_across_chunks_without_keeping_tail() {
    let mut reader =
        std::io::BufReader::with_capacity(4, std::io::Cursor::new(b"123456789\n12345\n"));
    let mut buf = Vec::new();

    let (consumed1, nl1, exceeded1) = read_bounded_line(&mut reader, &mut buf, 5).expect("line 1");
    assert_eq!((consumed1, nl1, exceeded1), (10, true, true));
    assert!(buf.is_empty());

    let (consumed2, nl2, exceeded2) = read_bounded_line(&mut reader, &mut buf, 5).expect("line 2");
    assert_eq!((consumed2, nl2, exceeded2), (6, true, false));
    assert_eq!(buf, b"12345");
}
