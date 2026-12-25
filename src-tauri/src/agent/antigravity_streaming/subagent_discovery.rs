//! Antigravity 本机子智能体发现与名称解析（只读 SQLite + `transcript.jsonl`）。
//!
//! 下游由 `subagent_watcher`（Ticket 03）消费。

use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::OsStr;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection};
use serde_json::{Deserializer, Value};

use super::idle_turn_reconcile::{
    has_running_spawned_descendant_on_conn, query_root_summary_status_on_conn, RootSummaryStatus,
};
use super::summaries_db_cache::{
    evaluate_summary_is_running, open_summaries_db_readonly_path, value_ref_to_bool,
    value_ref_to_string, value_ref_to_trimmed_string, SummariesDbCache, CONVERSATION_SUMMARIES_DB,
};

const ANTIGRAVITY_GEMINI_DIR: &str = ".gemini";
const ANTIGRAVITY_CLI_DIR: &str = "antigravity-cli";
const SUBAGENT_CREATED_MARKER: &str = "Created the following subagent:";
const MAX_DESCENDANT_DEPTH: i64 = 16;

const DESCENDANTS_QUERY: &str = "\
WITH RECURSIVE descendants(
    conversation_id,
    parent_conversation_id,
    depth,
    title,
    agent_name,
    status,
    not_fully_idle,
    killed,
    last_modified_time
) AS (
    SELECT
        cs.conversation_id,
        cs.parent_conversation_id,
        1 AS depth,
        cs.title,
        cs.agent_name,
        cs.status,
        cs.not_fully_idle,
        cs.killed,
        COALESCE(cs.last_modified_time, '') AS last_modified_time
    FROM conversation_summaries cs
    WHERE cs.parent_conversation_id = ?1
      AND cs.conversation_id != ?1
    UNION ALL
    SELECT
        cs.conversation_id,
        cs.parent_conversation_id,
        d.depth + 1,
        cs.title,
        cs.agent_name,
        cs.status,
        cs.not_fully_idle,
        cs.killed,
        COALESCE(cs.last_modified_time, '') AS last_modified_time
    FROM conversation_summaries cs
    INNER JOIN descendants d
        ON cs.parent_conversation_id = d.conversation_id
    WHERE d.depth < ?2
      AND cs.conversation_id != ?1
      AND cs.conversation_id != d.conversation_id
)
SELECT
    conversation_id,
    parent_conversation_id,
    depth,
    title,
    agent_name,
    status,
    not_fully_idle,
    killed,
    last_modified_time
FROM descendants
ORDER BY depth ASC, last_modified_time ASC, conversation_id ASC";

/// `conversation_summaries.db` 中发现的后代子智能体元数据。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscoveredSubagent {
    pub conversation_id: String,
    pub parent_conversation_id: String,
    pub depth: i64,
    pub title: Option<String>,
    pub agent_name: Option<String>,
    pub is_running: bool,
    pub last_modified_time: String,
}

/// `transcript.jsonl` 中从 `invoke_subagent` 提取的角色元数据。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TranscriptSubagentMeta {
    pub role: Option<String>,
    pub type_name: Option<String>,
}

/// 解析 Antigravity CLI 数据目录：`<home>/.gemini/antigravity-cli`。
pub fn resolve_antigravity_cli_dir(config_home: Option<&Path>) -> Option<PathBuf> {
    resolve_antigravity_cli_dir_with_env(
        config_home,
        std::env::var_os("HOME").as_deref(),
        std::env::var_os("USERPROFILE").as_deref(),
    )
}

fn resolve_antigravity_cli_dir_with_env(
    config_home: Option<&Path>,
    home: Option<&OsStr>,
    userprofile: Option<&OsStr>,
) -> Option<PathBuf> {
    let base = config_home
        .filter(|path| !path.as_os_str().is_empty())
        .map(Path::to_path_buf)
        .or_else(|| non_empty_os_path(home))
        .or_else(|| non_empty_os_path(userprofile))?;
    Some(base.join(ANTIGRAVITY_GEMINI_DIR).join(ANTIGRAVITY_CLI_DIR))
}

fn non_empty_os_path(value: Option<&OsStr>) -> Option<PathBuf> {
    value.filter(|raw| !raw.is_empty()).map(PathBuf::from)
}

/// 单次查询获得的根会话运行态与后代列表快照（供 watcher 与 detached 收口同 tick 共享）。
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(super) struct ConversationTreeSnapshot {
    pub(super) root_status: Option<RootSummaryStatus>,
    pub(super) has_running_spawned: bool,
    pub(super) descendants: Vec<DiscoveredSubagent>,
}

impl ConversationTreeSnapshot {
    pub(super) fn is_tree_running(&self) -> Option<bool> {
        let root = self.root_status?;
        Some(
            root.is_running()
                || self.has_running_spawned
                || self.descendants.iter().any(|child| child.is_running),
        )
    }

    pub(super) fn is_root_cascade_idle_without_running_descendants(&self) -> bool {
        self.root_status
            .is_some_and(RootSummaryStatus::is_idle_without_waiting_steps)
            && !self.has_running_spawned
            && !self.descendants.iter().any(|child| child.is_running)
    }
}

fn open_summaries_db_readonly(cli_dir: &Path) -> Option<Connection> {
    open_summaries_db_readonly_path(&cli_dir.join(CONVERSATION_SUMMARIES_DB))
}

pub(super) fn query_tree_snapshot_on_conn(
    conn: &Connection,
    root_id: &str,
) -> Option<ConversationTreeSnapshot> {
    let root_status = query_root_summary_status_on_conn(conn, root_id);
    let descendants = query_descendants_on_conn(conn, root_id)?;
    let has_running_spawned = has_running_spawned_descendant_on_conn(conn, root_id);
    Some(ConversationTreeSnapshot {
        root_status,
        has_running_spawned,
        descendants,
    })
}

/// 经只读连接复用缓存查询会话树快照；返回 `(snapshot, refreshed)`。
pub(super) fn query_cached_tree_snapshot(
    cache: &mut SummariesDbCache<ConversationTreeSnapshot>,
    cli_dir: &Path,
    root_session_id: &str,
) -> (Option<ConversationTreeSnapshot>, bool) {
    let root_id = root_session_id.trim();
    if root_id.is_empty() {
        return (None, false);
    }
    let db_path = cli_dir.join(CONVERSATION_SUMMARIES_DB);
    cache.query_by_db_path(&db_path, root_id, |conn| {
        query_tree_snapshot_on_conn(conn, root_id)
    })
}

fn query_descendants_on_conn(conn: &Connection, root_id: &str) -> Option<Vec<DiscoveredSubagent>> {
    let mut stmt = conn.prepare(DESCENDANTS_QUERY).ok()?;
    let rows = stmt
        .query_map(params![root_id, MAX_DESCENDANT_DEPTH], |row| {
            Ok(raw_row_to_subagent(row))
        })
        .ok()?;

    let mut seen = HashSet::new();
    let mut results = Vec::new();
    for entry in rows {
        let Ok(Some(subagent)) = entry else {
            continue;
        };
        if seen.insert(subagent.conversation_id.clone()) {
            results.push(subagent);
        }
    }
    Some(results)
}

/// 只读递归查询 `root_session_id` 会话树下的全部子智能体（含嵌套与 swarm worker）。
pub fn discover_descendants(cli_dir: &Path, root_session_id: &str) -> Vec<DiscoveredSubagent> {
    let root_id = root_session_id.trim();
    if root_id.is_empty() {
        return Vec::new();
    }
    let Some(conn) = open_summaries_db_readonly(cli_dir) else {
        return Vec::new();
    };
    query_descendants_on_conn(&conn, root_id).unwrap_or_default()
}

/// 只读检查 `root_session_id` 整棵会话树（根会话 + 全部未 `killed` 后代）是否仍有节点在运行。
///
/// DB 缺失、查询失败或找不到根记录时返回 `None`，调用方据此保持现状不做误收口。
pub fn is_conversation_tree_running(cli_dir: &Path, root_session_id: &str) -> Option<bool> {
    let root_id = root_session_id.trim();
    if root_id.is_empty() {
        return None;
    }
    let conn = open_summaries_db_readonly(cli_dir)?;
    let root_status = query_root_summary_status_on_conn(&conn, root_id)?;
    if root_status.is_running() {
        return Some(true);
    }
    let descendants = query_descendants_on_conn(&conn, root_id)?;
    if descendants.iter().any(|child| child.is_running) {
        return Some(true);
    }
    Some(has_running_spawned_descendant_on_conn(&conn, root_id))
}

fn raw_row_to_subagent(row: &rusqlite::Row<'_>) -> Option<DiscoveredSubagent> {
    let conversation_id = value_ref_to_trimmed_string(row.get_ref(0).ok()?)?;
    let parent_conversation_id = value_ref_to_trimmed_string(row.get_ref(1).ok()?)?;
    let depth = row.get::<_, i64>(2).ok()?;
    let title = value_ref_to_trimmed_string(row.get_ref(3).ok()?);
    let agent_name = value_ref_to_trimmed_string(row.get_ref(4).ok()?);
    let status = value_ref_to_trimmed_string(row.get_ref(5).ok()?);
    let not_fully_idle = value_ref_to_bool(row.get_ref(6).ok()?);
    let killed = value_ref_to_bool(row.get_ref(7).ok()?);
    let last_modified_time = value_ref_to_string(row.get_ref(8).ok()?);

    let is_running = evaluate_summary_is_running(status.as_deref(), not_fully_idle, killed);
    Some(DiscoveredSubagent {
        conversation_id,
        parent_conversation_id,
        depth,
        title,
        agent_name,
        is_running,
        last_modified_time,
    })
}

/// 解析 `<cli_dir>/brain/<parent_id>/.system_generated/logs/transcript.jsonl`，
/// 按序关联 `invoke_subagent` 的 `Role` / `TypeName` 与后续 `GENERIC` 返回的子会话 ID。
pub fn parse_transcript_subagent_roles(
    cli_dir: &Path,
    parent_id: &str,
) -> HashMap<String, TranscriptSubagentMeta> {
    let trimmed_parent = parent_id.trim();
    if trimmed_parent.is_empty() {
        return HashMap::new();
    }
    let transcript_path = cli_dir
        .join("brain")
        .join(trimmed_parent)
        .join(".system_generated")
        .join("logs")
        .join("transcript.jsonl");
    let Ok(file) = File::open(&transcript_path) else {
        return HashMap::new();
    };

    let reader = BufReader::new(file);
    let mut pending = VecDeque::new();
    let mut roles = HashMap::new();

    for line in reader.lines() {
        let Ok(raw_line) = line else {
            continue;
        };
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        process_transcript_entry(&value, &mut pending, &mut roles);
    }

    roles
}

fn process_transcript_entry(
    entry: &Value,
    pending: &mut VecDeque<TranscriptSubagentMeta>,
    roles: &mut HashMap<String, TranscriptSubagentMeta>,
) {
    let Some(step_type) = entry
        .get("type")
        .or_else(|| entry.get("stepType"))
        .or_else(|| entry.get("step_type"))
        .and_then(Value::as_str)
        .map(str::trim)
    else {
        return;
    };

    if step_type == "PLANNER_RESPONSE" || step_type.ends_with("_PLANNER_RESPONSE") {
        collect_invoke_subagent_calls(entry, pending);
    } else if step_type == "GENERIC" || step_type.ends_with("_GENERIC") {
        let Some(text) = extract_generic_text(entry) else {
            return;
        };
        if !text.contains(SUBAGENT_CREATED_MARKER) {
            return;
        }
        let meta = pending.pop_front();
        if let (Some(conversation_id), Some(meta)) = (extract_created_conversation_id(&text), meta)
        {
            roles.insert(conversation_id, meta);
        }
    }
}

fn collect_invoke_subagent_calls(entry: &Value, pending: &mut VecDeque<TranscriptSubagentMeta>) {
    let Some(calls) = entry
        .get("tool_calls")
        .or_else(|| entry.get("toolCalls"))
        .or_else(|| {
            entry.get("plannerResponse").and_then(|planner| {
                planner
                    .get("toolCalls")
                    .or_else(|| planner.get("tool_calls"))
            })
        })
        .and_then(Value::as_array)
    else {
        return;
    };

    for call in calls {
        let is_invoke_subagent = call
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .is_some_and(|name| name.eq_ignore_ascii_case("invoke_subagent"));
        if !is_invoke_subagent {
            continue;
        }
        let parsed_args = extract_call_args_object(call);
        let role = extract_unquoted_arg(parsed_args.as_ref(), &["Role", "role"]);
        let type_name =
            extract_unquoted_arg(parsed_args.as_ref(), &["TypeName", "type_name", "typeName"]);
        pending.push_back(TranscriptSubagentMeta { role, type_name });
    }
}

fn extract_call_args_object(call: &Value) -> Option<Value> {
    let raw = call.get("args").or_else(|| call.get("arguments"))?;
    match raw {
        Value::Object(_) => Some(raw.clone()),
        Value::String(encoded) => serde_json::from_str::<Value>(encoded).ok(),
        _ => None,
    }
}

fn extract_unquoted_arg(args: Option<&Value>, keys: &[&str]) -> Option<String> {
    let map = args?.as_object()?;
    for key in keys {
        if let Some(raw_val) = map.get(*key) {
            if let Some(raw_str) = raw_val.as_str() {
                if let Some(unquoted) = unquote_transcript_arg(raw_str) {
                    return Some(unquoted);
                }
            }
        }
    }
    None
}

fn unquote_transcript_arg(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let decoded = if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2 {
        serde_json::from_str::<String>(trimmed).unwrap_or_else(|_| trimmed.to_string())
    } else {
        trimmed.to_string()
    };
    let final_trimmed = decoded.trim();
    (!final_trimmed.is_empty()).then(|| final_trimmed.to_string())
}

fn extract_generic_text(entry: &Value) -> Option<String> {
    for key in ["text", "content", "message"] {
        if let Some(text) = value_to_plain_text(entry.get(key)) {
            return Some(text);
        }
    }
    let generic = entry.get("generic")?;
    for key in ["text", "content", "message"] {
        if let Some(text) = value_to_plain_text(generic.get(key)) {
            return Some(text);
        }
    }
    None
}

fn value_to_plain_text(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(text) => Some(text.clone()),
        Value::Array(items) => {
            let joined = items
                .iter()
                .filter_map(|item| item.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n");
            (!joined.is_empty()).then_some(joined)
        }
        _ => None,
    }
}

fn extract_created_conversation_id(text: &str) -> Option<String> {
    let marker_idx = text.find(SUBAGENT_CREATED_MARKER)?;
    let after = &text[marker_idx + SUBAGENT_CREATED_MARKER.len()..];
    let brace_idx = after.find('{')?;
    let json_slice = &after[brace_idx..];
    let payload = Deserializer::from_str(json_slice)
        .into_iter::<Value>()
        .next()?
        .ok()?;
    let id = payload
        .get("conversationId")
        .or_else(|| payload.get("conversation_id"))
        .and_then(Value::as_str)?
        .trim();
    (!id.is_empty()).then(|| id.to_string())
}

/// 严格按 `role` -> `db_title` -> `type_name` -> `db_agent_name` -> `None` 解析子智能体展示名。
pub fn resolve_subagent_label(
    role: Option<&str>,
    db_title: Option<&str>,
    type_name: Option<&str>,
    db_agent_name: Option<&str>,
) -> Option<String> {
    [role, db_title, type_name, db_agent_name]
        .into_iter()
        .flatten()
        .map(str::trim)
        .find(|value| !value.is_empty())
        .map(str::to_string)
}

#[cfg(test)]
#[path = "subagent_discovery_tests.rs"]
mod tests;
