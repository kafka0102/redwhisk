//! `idle_turn_reconcile` 只读探测子模块：根状态与工作流子会话查询、`tasks/` 元数据签名与 `transcript.jsonl` 尾行校验。

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

use crate::agent::antigravity_streaming::summaries_db_cache::{
    evaluate_summary_is_running, value_ref_to_bool, value_ref_to_trimmed_string, FileSignature,
};
use crate::agent::antigravity_streaming::transcript_tail;

const MAX_SPAWNED_DEPTH: i64 = 16;

const ROOT_STATUS_WITH_WAITING_QUERY: &str = "\
SELECT status, not_fully_idle, killed, has_waiting_steps
FROM conversation_summaries
WHERE conversation_id = ?1";

const ROOT_STATUS_LEGACY_QUERY: &str = "\
SELECT status, not_fully_idle, killed
FROM conversation_summaries
WHERE conversation_id = ?1";

const SPAWNED_DESCENDANTS_RUNNING_QUERY: &str = "\
WITH RECURSIVE spawned(
    conversation_id,
    depth,
    status,
    not_fully_idle,
    killed
) AS (
    SELECT
        cs.conversation_id,
        1 AS depth,
        cs.status,
        cs.not_fully_idle,
        cs.killed
    FROM conversation_summaries cs
    WHERE cs.spawner_conversation_id = ?1
      AND cs.conversation_id != ?1
    UNION ALL
    SELECT
        cs.conversation_id,
        s.depth + 1,
        cs.status,
        cs.not_fully_idle,
        cs.killed
    FROM conversation_summaries cs
    INNER JOIN spawned s
        ON cs.parent_conversation_id = s.conversation_id
        OR cs.spawner_conversation_id = s.conversation_id
    WHERE s.depth < ?2
      AND cs.conversation_id != ?1
      AND cs.conversation_id != s.conversation_id
)
SELECT status, not_fully_idle, killed
FROM spawned";

/// 根会话在 `conversation_summaries.db` 中的精细状态快照。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(in crate::agent::antigravity_streaming) struct RootSummaryStatus {
    pub(in crate::agent::antigravity_streaming) cascade_running: bool,
    pub(in crate::agent::antigravity_streaming) cascade_idle: bool,
    pub(in crate::agent::antigravity_streaming) not_fully_idle: bool,
    pub(in crate::agent::antigravity_streaming) killed: bool,
    pub(in crate::agent::antigravity_streaming) has_waiting_steps: bool,
}

impl RootSummaryStatus {
    pub(in crate::agent::antigravity_streaming) fn is_running(self) -> bool {
        !self.killed && (self.cascade_running || self.not_fully_idle)
    }

    pub(in crate::agent::antigravity_streaming) fn is_idle_without_waiting_steps(self) -> bool {
        !self.killed && self.cascade_idle && !self.has_waiting_steps
    }
}

/// 探测 `conversation_summaries` 是否包含新版本可选列，兼容旧版或测试用 8 列 schema。
pub(super) fn detect_optional_summary_columns(conn: &Connection) -> (bool, bool) {
    let Ok(mut stmt) = conn.prepare("PRAGMA table_info(conversation_summaries)") else {
        return (false, false);
    };
    let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(1)) else {
        return (false, false);
    };
    let mut has_waiting_steps = false;
    let mut has_spawner_id = false;
    for name in rows.flatten() {
        if name.eq_ignore_ascii_case("has_waiting_steps") {
            has_waiting_steps = true;
        } else if name.eq_ignore_ascii_case("spawner_conversation_id") {
            has_spawner_id = true;
        }
    }
    (has_waiting_steps, has_spawner_id)
}

/// 查询根会话状态；自动兼容缺少 `has_waiting_steps` 列的旧表。
pub(in crate::agent::antigravity_streaming) fn query_root_summary_status_on_conn(
    conn: &Connection,
    root_id: &str,
) -> Option<RootSummaryStatus> {
    let (has_waiting_col, _) = detect_optional_summary_columns(conn);
    if has_waiting_col {
        conn.query_row(ROOT_STATUS_WITH_WAITING_QUERY, params![root_id], |row| {
            let status = value_ref_to_trimmed_string(row.get_ref(0)?);
            let not_fully_idle = value_ref_to_bool(row.get_ref(1)?);
            let killed = value_ref_to_bool(row.get_ref(2)?);
            let has_waiting_steps = value_ref_to_bool(row.get_ref(3)?);
            Ok(build_root_status(
                status.as_deref(),
                not_fully_idle,
                killed,
                has_waiting_steps,
            ))
        })
        .optional()
        .ok()
        .flatten()
    } else {
        conn.query_row(ROOT_STATUS_LEGACY_QUERY, params![root_id], |row| {
            let status = value_ref_to_trimmed_string(row.get_ref(0)?);
            let not_fully_idle = value_ref_to_bool(row.get_ref(1)?);
            let killed = value_ref_to_bool(row.get_ref(2)?);
            Ok(build_root_status(
                status.as_deref(),
                not_fully_idle,
                killed,
                false,
            ))
        })
        .optional()
        .ok()
        .flatten()
    }
}

fn build_root_status(
    status: Option<&str>,
    not_fully_idle: bool,
    killed: bool,
    has_waiting_steps: bool,
) -> RootSummaryStatus {
    let trimmed = status.map(str::trim);
    RootSummaryStatus {
        cascade_running: trimmed
            .is_some_and(|value| value.eq_ignore_ascii_case("CASCADE_RUN_STATUS_RUNNING")),
        cascade_idle: trimmed
            .is_some_and(|value| value.eq_ignore_ascii_case("CASCADE_RUN_STATUS_IDLE")),
        not_fully_idle,
        killed,
        has_waiting_steps,
    }
}

/// 检查经 `spawner_conversation_id` 拉起的工作流子会话树（含嵌套）是否仍有节点运行。
pub(in crate::agent::antigravity_streaming) fn has_running_spawned_descendant_on_conn(
    conn: &Connection,
    root_id: &str,
) -> bool {
    let (_, has_spawner_col) = detect_optional_summary_columns(conn);
    if !has_spawner_col {
        return false;
    }
    let Ok(mut stmt) = conn.prepare(SPAWNED_DESCENDANTS_RUNNING_QUERY) else {
        return false;
    };
    let Ok(rows) = stmt.query_map(params![root_id, MAX_SPAWNED_DEPTH], |row| {
        Ok((
            value_ref_to_trimmed_string(row.get_ref(0)?),
            value_ref_to_bool(row.get_ref(1)?),
            value_ref_to_bool(row.get_ref(2)?),
        ))
    }) else {
        return false;
    };
    for entry in rows {
        let Ok((status, not_fully_idle, killed)) = entry else {
            continue;
        };
        if evaluate_summary_is_running(status.as_deref(), not_fully_idle, killed) {
            return true;
        }
    }
    false
}

/// `brain/<root>/.system_generated/tasks` 目录的只读元数据签名，用于检测后台任务日志是否仍在写入。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(super) struct TasksDirSignature {
    pub(super) file_count: u64,
    pub(super) total_len: u64,
    pub(super) max_modified_ns: Option<u128>,
}

pub(super) fn is_safe_session_id(raw: &str) -> bool {
    let trimmed = raw.trim();
    !trimmed.is_empty()
        && trimmed != "."
        && trimmed != ".."
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
        && !trimmed.contains('\0')
        && !trimmed.contains("..")
}

pub(super) fn tasks_dir_signature(cli_dir: &Path, root_session_id: &str) -> TasksDirSignature {
    let trimmed = root_session_id.trim();
    if !is_safe_session_id(trimmed) {
        return TasksDirSignature::default();
    }
    let tasks_dir = cli_dir
        .join("brain")
        .join(trimmed)
        .join(".system_generated")
        .join("tasks");
    let Ok(entries) = fs::read_dir(&tasks_dir) else {
        return TasksDirSignature::default();
    };
    let mut sig = TasksDirSignature::default();
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        sig.file_count = sig.file_count.saturating_add(1);
        sig.total_len = sig.total_len.saturating_add(meta.len());
        let modified_ns = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos());
        if let Some(ns) = modified_ns {
            sig.max_modified_ns = Some(sig.max_modified_ns.map_or(ns, |prev| prev.max(ns)));
        }
    }
    sig
}

pub(super) fn resolve_transcript_with_sig(
    cli_dir: &Path,
    root_session_id: &str,
) -> Option<(PathBuf, FileSignature)> {
    let trimmed = root_session_id.trim();
    if !is_safe_session_id(trimmed) {
        return None;
    }
    let logs_dir = cli_dir
        .join("brain")
        .join(trimmed)
        .join(".system_generated")
        .join("logs");
    let compact = logs_dir.join("transcript.jsonl");
    let path = if compact.is_file() {
        compact
    } else {
        let full = logs_dir.join("transcript_full.jsonl");
        if !full.is_file() {
            return None;
        }
        full
    };
    let sig = FileSignature::from_path(&path);
    sig.exists.then_some((path, sig))
}

#[cfg(test)]
pub(super) fn read_tail_text(path: &Path) -> Option<String> {
    transcript_tail::read_tail_text(path).map(|(text, _)| text)
}

pub(super) fn read_tail_lines(path: &Path, max_lines: usize) -> Option<Vec<String>> {
    transcript_tail::read_tail_lines(path, max_lines)
}

fn step_tool_calls(value: &Value) -> Option<&Value> {
    value.get("tool_calls").or_else(|| value.get("toolCalls"))
}

enum SystemTaskEvent {
    StillRunning(String),
    Finished(String),
}

enum ManageTaskOutcome {
    Cancelled(String),
    Status { id: String, running: bool },
}

fn parse_system_task_event(content: &str) -> Option<SystemTaskEvent> {
    let message_line = content
        .lines()
        .find_map(|line| line.trim().strip_prefix("[Message] "))?;
    let sender = message_line
        .split_whitespace()
        .find_map(|token| token.strip_prefix("sender="))
        .map(str::trim)
        .filter(|value| !value.is_empty())?;
    let (_, body) = message_line.split_once("content=")?;
    let body = body.trim();
    if body.starts_with("Background command is still running") {
        return Some(SystemTaskEvent::StillRunning(sender.to_string()));
    }
    let rest = body.strip_prefix("Task id \"")?;
    let (task_id, tail) = rest.split_once('"')?;
    if tail.starts_with(" finished with result:") {
        return Some(SystemTaskEvent::Finished(task_id.to_string()));
    }
    None
}

fn parse_manage_task_outcome(content: &str) -> Option<ManageTaskOutcome> {
    let mut task_id: Option<&str> = None;
    let mut status: Option<&str> = None;
    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line == "Log output:" {
            break;
        }
        if let Some(rest) = line.strip_prefix("Task \"") {
            if let Some(id) = rest.strip_suffix("\" cancelled.") {
                if !id.is_empty() {
                    return Some(ManageTaskOutcome::Cancelled(id.to_string()));
                }
            }
        }
        if let Some(id) = line.strip_prefix("Task:") {
            let trimmed = id.trim();
            if !trimmed.is_empty() {
                task_id = Some(trimmed);
            }
        } else if let Some(val) = line.strip_prefix("Status:") {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                status = Some(trimmed);
            }
        }
    }
    let id = task_id?;
    let status = status?;
    Some(ManageTaskOutcome::Status {
        id: id.to_string(),
        running: status.eq_ignore_ascii_case("RUNNING"),
    })
}

fn batch_invoked_manage_task(parsed: &[Value], idx: usize) -> bool {
    let mut cursor = idx;
    while cursor > 0 {
        let prev = &parsed[cursor - 1];
        let step_type = prev.get("type").and_then(Value::as_str);
        if step_type == Some("GENERIC") {
            cursor -= 1;
            continue;
        }
        if step_type != Some("PLANNER_RESPONSE") {
            return false;
        }
        return step_tool_calls(prev)
            .and_then(Value::as_array)
            .is_some_and(|calls| {
                calls
                    .iter()
                    .any(|call| call.get("name").and_then(Value::as_str) == Some("manage_task"))
            });
    }
    false
}

/// Checks whether the current turn tail still waits on an active background task.
/// Stops at unparseable JSON lines or `USER_INPUT` boundaries, and ignores earlier
/// non-adjacent `GENERIC status=RUNNING` steps to preserve #623 orphan settling.
pub(super) fn has_active_background_task_wait(preceding_lines: &[String]) -> bool {
    let mut parsed_rev: Vec<Value> = Vec::new();
    for line in preceding_lines.iter().rev() {
        let Ok(value) = serde_json::from_str::<Value>(line.trim()) else {
            break;
        };
        if value.get("type").and_then(Value::as_str) == Some("USER_INPUT") {
            break;
        }
        parsed_rev.push(value);
    }
    parsed_rev.reverse();

    for value in parsed_rev.iter().rev() {
        if value.get("type").and_then(Value::as_str) != Some("GENERIC") {
            break;
        }
        if value.get("status").and_then(Value::as_str) == Some("RUNNING") {
            return true;
        }
    }

    let mut resolved_tasks: HashSet<String> = HashSet::new();
    for (idx, value) in parsed_rev.iter().enumerate().rev() {
        let step_type = value.get("type").and_then(Value::as_str);
        let Some(content) = value.get("content").and_then(Value::as_str) else {
            continue;
        };
        match step_type {
            Some("SYSTEM_MESSAGE") => match parse_system_task_event(content) {
                Some(SystemTaskEvent::StillRunning(task_id)) => {
                    if !resolved_tasks.contains(&task_id) {
                        return true;
                    }
                }
                Some(SystemTaskEvent::Finished(task_id)) => {
                    resolved_tasks.insert(task_id);
                }
                None => {}
            },
            Some("GENERIC")
                if value.get("status").and_then(Value::as_str) == Some("DONE")
                    && batch_invoked_manage_task(&parsed_rev, idx) =>
            {
                match parse_manage_task_outcome(content) {
                    Some(ManageTaskOutcome::Cancelled(task_id)) => {
                        resolved_tasks.insert(task_id);
                    }
                    Some(ManageTaskOutcome::Status { id, running }) => {
                        if running && !resolved_tasks.contains(&id) {
                            return true;
                        }
                        resolved_tasks.insert(id);
                    }
                    None => {}
                }
            }
            _ => {}
        }
    }
    false
}

/// 判定 transcript 最后一条非空记录是否为不含工具调用、已完成且有正文的模型最终回复。
pub(super) fn is_plain_final_planner_response(value: &Value) -> bool {
    if value.get("type").and_then(Value::as_str) != Some("PLANNER_RESPONSE") {
        return false;
    }
    if value.get("status").and_then(Value::as_str) != Some("DONE") {
        return false;
    }
    let source_ok = match value.get("source") {
        None | Some(Value::Null) => true,
        Some(Value::String(src)) => src == "MODEL",
        Some(_) => false,
    };
    if !source_ok {
        return false;
    }
    let has_tool_calls = match step_tool_calls(value) {
        None | Some(Value::Null) => false,
        Some(Value::Array(calls)) => !calls.is_empty(),
        Some(_) => true,
    };
    if has_tool_calls {
        return false;
    }
    value
        .get("content")
        .or_else(|| value.get("text"))
        .and_then(Value::as_str)
        .is_some_and(|text| !text.trim().is_empty())
}
