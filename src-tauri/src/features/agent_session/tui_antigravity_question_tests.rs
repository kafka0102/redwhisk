use std::fs;
use std::path::Path;

use serde_json::json;

use super::tui_antigravity_question::{detect_pending_ask_question, read_tail_text_bounded};

fn write_transcript(cli_root: &Path, session_id: &str, file_name: &str, content: &str) {
    let dir = cli_root
        .join("brain")
        .join(session_id)
        .join(".system_generated")
        .join("logs");
    fs::create_dir_all(&dir).expect("create logs dir");
    fs::write(dir.join(file_name), content).expect("write transcript");
}

fn ask_line(step_index: i64, created_at: &str) -> String {
    json!({
        "step_index": step_index,
        "source": "MODEL",
        "type": "PLANNER_RESPONSE",
        "status": "DONE",
        "created_at": created_at,
        "tool_calls": [{"name": "ask_question"}]
    })
    .to_string()
}

fn normal_planner_line(step_index: i64) -> String {
    json!({
        "step_index": step_index,
        "source": "MODEL",
        "type": "PLANNER_RESPONSE",
        "status": "DONE",
        "content": "finished"
    })
    .to_string()
}

#[test]
fn rejects_unsafe_or_empty_provider_session_ids() {
    let dir = tempfile::tempdir().expect("temp");
    for bad in ["", "   ", "a/b", "a\\b", "..", "../x", "a\0b"] {
        assert_eq!(
            detect_pending_ask_question(dir.path(), bad),
            None,
            "{bad:?}"
        );
    }
}

#[test]
fn prefers_compact_transcript_over_full_and_falls_back_when_compact_missing() {
    let dir = tempfile::tempdir().expect("temp");
    let root = dir.path();

    // 碰撞夹具 1：compact 无提问、full 有提问 -> 必须以 compact 为准返回 None。
    write_transcript(
        root,
        "s-prefer-compact",
        "transcript.jsonl",
        &normal_planner_line(2),
    );
    write_transcript(
        root,
        "s-prefer-compact",
        "transcript_full.jsonl",
        &ask_line(1, "2026-12-16T05:00:00Z"),
    );
    assert_eq!(detect_pending_ask_question(root, "s-prefer-compact"), None);

    // 碰撞夹具 2：compact 有提问、full 无提问 -> 必须以 compact 为准返回 Some。
    write_transcript(
        root,
        "s-compact-ask",
        "transcript.jsonl",
        &ask_line(3, "2026-12-16T05:01:00Z"),
    );
    write_transcript(
        root,
        "s-compact-ask",
        "transcript_full.jsonl",
        &normal_planner_line(4),
    );
    let key = detect_pending_ask_question(root, "s-compact-ask").expect("compact ask");
    assert_eq!(key.step_index, Some(3));
    assert_eq!(key.created_at.as_deref(), Some("2026-12-16T05:01:00Z"));

    // 仅存在 transcript_full.jsonl 时正确回退命中。
    write_transcript(
        root,
        "s-fallback-full",
        "transcript_full.jsonl",
        &ask_line(5, "2026-12-16T05:02:00Z"),
    );
    let fallback_key = detect_pending_ask_question(root, "s-fallback-full").expect("full fallback");
    assert_eq!(fallback_key.step_index, Some(5));
}

#[test]
fn handles_tail_read_over_64k_single_long_line_empty_blank_and_corrupt_tail() {
    let dir = tempfile::tempdir().expect("temp");
    let root = dir.path();

    // > 64 KiB 多行文件，末尾为 ask_question（包含多字节中文前缀落在截断边界附近）。
    let mut big = String::new();
    let pad =
        json!({"type": "GENERIC", "status": "DONE", "content": "填充".repeat(120)}).to_string();
    for _ in 0..150 {
        big.push_str(&pad);
        big.push('\n');
    }
    big.push_str(&ask_line(9, "2026-12-16T05:03:00Z"));
    big.push_str("\n  \n\n");
    write_transcript(root, "s-big", "transcript.jsonl", &big);
    let big_key = detect_pending_ask_question(root, "s-big").expect("over 64k tail");
    assert_eq!(big_key.step_index, Some(9));

    // 单行超过 64 KiB（尾部无换行符）触发整文件回退解析。
    let giant_line = json!({
        "step_index": 10,
        "source": "MODEL",
        "type": "PLANNER_RESPONSE",
        "status": "DONE",
        "created_at": "2026-12-16T05:04:00Z",
        "content": "x".repeat(70_000),
        "tool_calls": [{"name": "ask_question"}]
    })
    .to_string();
    write_transcript(root, "s-giant-line", "transcript.jsonl", &giant_line);
    assert_eq!(
        detect_pending_ask_question(root, "s-giant-line").and_then(|k| k.step_index),
        Some(10)
    );

    // 空文件 -> None。
    write_transcript(root, "s-empty", "transcript.jsonl", "");
    assert_eq!(detect_pending_ask_question(root, "s-empty"), None);

    // 末尾半截 JSON 绝不向前回溯旧的 ask_question。
    let corrupt_tail = format!(
        "{}\n{{\"type\":\"PLANNER_RESPONSE\"",
        ask_line(11, "2026-12-16T05:05:00Z")
    );
    write_transcript(root, "s-corrupt", "transcript.jsonl", &corrupt_tail);
    assert_eq!(detect_pending_ask_question(root, "s-corrupt"), None);
}

#[test]
fn isolates_every_ask_question_field_predicate_and_answered_history() {
    let dir = tempfile::tempdir().expect("temp");
    let root = dir.path();

    // 必须同时满足 type/status/source/tool_calls 才命中；逐项隔离反例：
    let negatives = [
        (
            "wrong-type",
            json!({"source":"MODEL","type":"GENERIC","status":"DONE","tool_calls":[{"name":"ask_question"}]}),
        ),
        (
            "canceled",
            json!({"source":"MODEL","type":"PLANNER_RESPONSE","status":"CANCELED","tool_calls":[{"name":"ask_question"}]}),
        ),
        (
            "running",
            json!({"source":"MODEL","type":"PLANNER_RESPONSE","status":"RUNNING","tool_calls":[{"name":"ask_question"}]}),
        ),
        (
            "missing-status",
            json!({"source":"MODEL","type":"PLANNER_RESPONSE","tool_calls":[{"name":"ask_question"}]}),
        ),
        (
            "user-source",
            json!({"source":"USER_EXPLICIT","type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"ask_question"}]}),
        ),
        (
            "empty-tools",
            json!({"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[]}),
        ),
        (
            "missing-tools",
            json!({"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE"}),
        ),
        (
            "run-cmd",
            json!({"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"run_command"}]}),
        ),
        (
            "subagent",
            json!({"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"invoke_subagent"}]}),
        ),
    ];
    for (id, value) in negatives {
        write_transcript(root, id, "transcript.jsonl", &value.to_string());
        assert_eq!(detect_pending_ask_question(root, id), None, "{id}");
    }

    // source 缺省或 null 均接受。
    for (id, value) in [
        (
            "src-omitted",
            json!({"type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"ask_question"}]}),
        ),
        (
            "src-null",
            json!({"source":null,"type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"ask_question"}]}),
        ),
    ] {
        write_transcript(root, id, "transcript.jsonl", &value.to_string());
        assert!(detect_pending_ask_question(root, id).is_some(), "{id}");
    }

    // 历史 ask_question 之后已有 GENERIC（用户回答工具结果）或普通 PLANNER_RESPONSE -> 视为已回答。
    let answered_generic = format!(
        "{}\n{}",
        ask_line(1, "2026-12-16T05:00:00Z"),
        json!({"source":"MODEL","type":"GENERIC","status":"DONE","content":"Duration: 5s"})
    );
    write_transcript(
        root,
        "answered-generic",
        "transcript.jsonl",
        &answered_generic,
    );
    assert_eq!(detect_pending_ask_question(root, "answered-generic"), None);

    let answered_planner = format!(
        "{}\n{}",
        ask_line(1, "2026-12-16T05:00:00Z"),
        normal_planner_line(2)
    );
    write_transcript(
        root,
        "answered-planner",
        "transcript.jsonl",
        &answered_planner,
    );
    assert_eq!(detect_pending_ask_question(root, "answered-planner"), None);
}

#[test]
fn bounded_tail_read_handles_giant_line_with_trailing_newline_cross_block_blanks_and_cap() {
    let dir = tempfile::tempdir().expect("temp");
    let root = dir.path();

    // 1. 超过 64 KiB 单行且末尾带 `\n  \n\n`：旧实现切空误判为 None，新实现应正确命中 ask_question。
    let giant_with_nl = format!(
        "{}\n  \n\n",
        json!({
            "step_index": 21,
            "source": "MODEL",
            "type": "PLANNER_RESPONSE",
            "status": "DONE",
            "created_at": "2026-12-16T06:00:00Z",
            "content": "y".repeat(70_000),
            "tool_calls": [{"name": "ask_question"}]
        })
    );
    write_transcript(root, "s-giant-nl", "transcript.jsonl", &giant_with_nl);
    assert_eq!(
        detect_pending_ask_question(root, "s-giant-nl").and_then(|k| k.step_index),
        Some(21)
    );

    // 2. 跨块尾随空白/换行（超过 64 KiB）仍能倍增回溯到之前的 ask_question。
    let blank_tail = format!(
        "{}{}",
        ask_line(22, "2026-12-16T06:01:00Z"),
        "\n \t\r\n".repeat(18_000)
    );
    write_transcript(root, "s-blank-tail", "transcript.jsonl", &blank_tail);
    assert_eq!(
        detect_pending_ask_question(root, "s-blank-tail").and_then(|k| k.step_index),
        Some(22)
    );

    // 3. 超过 max_bytes 硬上限且无换行（包含前导历史行）-> 直接返回 None，绝不整文件读盘。
    let over_cap_path = root.join("over-cap.jsonl");
    let over_cap = format!("prefix\n{}", "z".repeat(4096));
    fs::write(&over_cap_path, &over_cap).expect("write over cap");
    assert_eq!(read_tail_text_bounded(&over_cap_path, 256, 1024), None);

    // 4. 超过 max_bytes 且末尾带尾随换行（无更早换行）同样返回 None。
    let over_cap_nl_path = root.join("over-cap-nl.jsonl");
    fs::write(
        &over_cap_nl_path,
        format!("prefix\n{}\n  \n", "z".repeat(4096)),
    )
    .expect("write over cap nl");
    assert_eq!(read_tail_text_bounded(&over_cap_nl_path, 256, 1024), None);

    // 5. 末尾纯空白且超过 max_bytes 返回 None。
    let all_blank_over_cap = root.join("all-blank-over-cap.jsonl");
    fs::write(
        &all_blank_over_cap,
        format!("{}{}", "ok", " \n".repeat(2048)),
    )
    .expect("write blank over cap");
    assert_eq!(read_tail_text_bounded(&all_blank_over_cap, 256, 1024), None);

    // 6. 损坏半行带尾随换行绝不向前回溯旧的 ask_question。
    let corrupt_with_nl = format!(
        "{}\n{{\"type\":\"PLANNER_RESPONSE\"\n  \n",
        ask_line(23, "2026-12-16T06:02:00Z")
    );
    write_transcript(root, "s-corrupt-nl", "transcript.jsonl", &corrupt_with_nl);
    assert_eq!(detect_pending_ask_question(root, "s-corrupt-nl"), None);

    // 7. max_bytes 恰好容纳单行无换行 -> 命中返回；max_bytes == 0 -> 返回 None。
    let exact_path = root.join("exact.jsonl");
    let exact_line = ask_line(24, "2026-12-16T06:03:00Z");
    fs::write(&exact_path, &exact_line).expect("write exact");
    assert_eq!(read_tail_text_bounded(&exact_path, 64, 0), None);
    let (text, len) =
        read_tail_text_bounded(&exact_path, 64, exact_line.len() as u64).expect("exact");
    assert_eq!(text, exact_line);
    assert_eq!(len, exact_line.len() as u64);
}
