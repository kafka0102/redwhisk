//! Antigravity 本机子智能体发现与名称解析（只读 SQLite + `transcript.jsonl`）。
//!
//! 下游由 `subagent_watcher`（Ticket 03）消费。

use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection};
use serde_json::{Deserializer, Value};

use super::idle_turn_reconcile::{
    has_running_spawned_descendant_on_conn, query_root_summary_status_on_conn, RootSummaryStatus,
};
use super::subagent_role_cache::parse_transcript_roles_prefiltered;
use super::summaries_db_cache::{
    evaluate_summary_is_running, open_summaries_db_readonly_path, value_ref_to_bool,
    value_ref_to_string, value_ref_to_trimmed_string, CachedQueryResult, SummariesDbCache,
    CONVERSATION_SUMMARIES_DB,
};
use super::transcript_usage::resolve_transcript_path;

const ANTIGRAVITY_GEMINI_DIR: &str = ".gemini";
const ANTIGRAVITY_CLI_DIR: &str = "antigravity-cli";
pub(super) const SUBAGENT_CREATED_MARKER: &str = "Created the following subagent:";
const MAX_DESCENDANT_DEPTH: i64 = 16;

const DIRECT_CHILDREN_QUERY: &str = "\
SELECT
    conversation_id,
    parent_conversation_id,
    title,
    agent_name,
    status,
    not_fully_idle,
    killed,
    COALESCE(last_modified_time, '') AS last_modified_time
FROM conversation_summaries
WHERE parent_conversation_id = ?1
  AND conversation_id != ?1";

const SINGLE_PARENT_CHILDREN_QUERY: &str = "\
SELECT
    conversation_id,
    parent_conversation_id,
    title,
    agent_name,
    status,
    not_fully_idle,
    killed,
    COALESCE(last_modified_time, '') AS last_modified_time
FROM conversation_summaries
WHERE parent_conversation_id = ?1
  AND conversation_id != ?2
  AND conversation_id != ?1";

const ALL_CHILD_ROWS_QUERY: &str = "\
SELECT
    conversation_id,
    parent_conversation_id,
    title,
    agent_name,
    status,
    not_fully_idle,
    killed,
    COALESCE(last_modified_time, '') AS last_modified_time
FROM conversation_summaries
WHERE parent_conversation_id IS NOT NULL
  AND parent_conversation_id != ''
  AND conversation_id != ?1";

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

/// 经只读连接复用缓存查询会话树快照，同时返回目标根快照是否真实变化。
pub(super) fn query_cached_tree_snapshot_with_change(
    cache: &mut SummariesDbCache<ConversationTreeSnapshot>,
    cli_dir: &Path,
    root_session_id: &str,
) -> CachedQueryResult<ConversationTreeSnapshot> {
    let root_id = root_session_id.trim();
    if root_id.is_empty() {
        return CachedQueryResult {
            value: None,
            queried: false,
            value_changed: false,
        };
    }
    let db_path = cli_dir.join(CONVERSATION_SUMMARIES_DB);
    cache.query_by_db_path_with_change(&db_path, root_id, |conn| {
        query_tree_snapshot_on_conn(conn, root_id)
    })
}

fn sort_descendant_level(level: &mut [DiscoveredSubagent]) {
    level.sort_by(|a, b| {
        a.last_modified_time
            .cmp(&b.last_modified_time)
            .then_with(|| a.conversation_id.cmp(&b.conversation_id))
    });
}

fn push_deduped_level(
    mut level: Vec<DiscoveredSubagent>,
    seen: &mut HashSet<String>,
    results: &mut Vec<DiscoveredSubagent>,
) -> Vec<String> {
    sort_descendant_level(&mut level);
    let mut frontier = Vec::new();
    for subagent in level {
        if seen.insert(subagent.conversation_id.clone()) {
            frontier.push(subagent.conversation_id.clone());
            results.push(subagent);
        }
    }
    frontier
}

fn collect_subagent_rows(
    stmt: &mut rusqlite::Statement<'_>,
    query_params: impl rusqlite::Params,
    depth: i64,
) -> Option<Vec<DiscoveredSubagent>> {
    let rows = stmt
        .query_map(query_params, |row| Ok(raw_row_to_subagent(row, depth)))
        .ok()?;
    let mut results = Vec::new();
    for entry in rows {
        if let Ok(Some(subagent)) = entry {
            results.push(subagent);
        }
    }
    Some(results)
}

fn query_descendants_on_conn(conn: &Connection, root_id: &str) -> Option<Vec<DiscoveredSubagent>> {
    let mut direct_stmt = conn.prepare(DIRECT_CHILDREN_QUERY).ok()?;
    let level1 = collect_subagent_rows(&mut direct_stmt, params![root_id], 1)?;
    if level1.is_empty() {
        return Some(Vec::new());
    }

    let mut seen = HashSet::new();
    let mut results = Vec::new();
    let mut frontier = push_deduped_level(level1, &mut seen, &mut results);
    if MAX_DESCENDANT_DEPTH <= 1 || frontier.is_empty() {
        return Some(results);
    }

    // Fast path for the common single-child tree: avoid building SQLite's automatic index.
    if frontier.len() == 1 {
        let mut child_stmt = conn.prepare(SINGLE_PARENT_CHILDREN_QUERY).ok()?;
        let level2 = collect_subagent_rows(&mut child_stmt, params![frontier[0], root_id], 2)?;
        if level2.is_empty() {
            return Some(results);
        }
    }

    let mut all_stmt = conn.prepare(ALL_CHILD_ROWS_QUERY).ok()?;
    let all_rows = collect_subagent_rows(&mut all_stmt, params![root_id], 0)?;
    let mut by_parent: HashMap<String, Vec<DiscoveredSubagent>> = HashMap::new();
    for row in all_rows {
        if row.conversation_id == row.parent_conversation_id {
            continue;
        }
        by_parent
            .entry(row.parent_conversation_id.clone())
            .or_default()
            .push(row);
    }

    for depth in 2..=MAX_DESCENDANT_DEPTH {
        if frontier.is_empty() {
            break;
        }
        let mut level = Vec::new();
        for parent_id in &frontier {
            if let Some(children) = by_parent.get(parent_id) {
                for child in children {
                    let mut next = child.clone();
                    next.depth = depth;
                    level.push(next);
                }
            }
        }
        frontier = push_deduped_level(level, &mut seen, &mut results);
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

fn raw_row_to_subagent(row: &rusqlite::Row<'_>, depth: i64) -> Option<DiscoveredSubagent> {
    let conversation_id = value_ref_to_trimmed_string(row.get_ref(0).ok()?)?;
    let parent_conversation_id = value_ref_to_trimmed_string(row.get_ref(1).ok()?)?;
    let title = value_ref_to_trimmed_string(row.get_ref(2).ok()?);
    let agent_name = value_ref_to_trimmed_string(row.get_ref(3).ok()?);
    let status = value_ref_to_trimmed_string(row.get_ref(4).ok()?);
    let not_fully_idle = value_ref_to_bool(row.get_ref(5).ok()?);
    let killed = value_ref_to_bool(row.get_ref(6).ok()?);
    let last_modified_time = value_ref_to_string(row.get_ref(7).ok()?);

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
    let Some(transcript_path) = resolve_transcript_path(cli_dir, parent_id) else {
        return HashMap::new();
    };
    parse_transcript_roles_prefiltered(&transcript_path)
}

pub(super) fn process_transcript_entry(
    entry: &Value,
    pending: &mut VecDeque<TranscriptSubagentMeta>,
    roles: &mut HashMap<String, TranscriptSubagentMeta>,
) {
    let Some(step_type) = ["type", "stepType", "step_type"]
        .into_iter()
        .find_map(|k| entry.get(k).and_then(Value::as_str).map(str::trim))
    else {
        return;
    };
    if step_type == "PLANNER_RESPONSE" || step_type.ends_with("_PLANNER_RESPONSE") {
        collect_invoke_subagent_calls(entry, pending);
    } else if step_type == "GENERIC" || step_type.ends_with("_GENERIC") {
        if let Some(text) =
            extract_generic_text(entry).filter(|t| t.contains(SUBAGENT_CREATED_MARKER))
        {
            if let (Some(id), Some(meta)) =
                (extract_created_conversation_id(&text), pending.pop_front())
            {
                roles.insert(id, meta);
            }
        }
    }
}

fn collect_invoke_subagent_calls(entry: &Value, pending: &mut VecDeque<TranscriptSubagentMeta>) {
    let Some(calls) = entry
        .get("tool_calls")
        .or_else(|| entry.get("toolCalls"))
        .or_else(|| {
            entry
                .get("plannerResponse")
                .and_then(|p| p.get("toolCalls").or_else(|| p.get("tool_calls")))
        })
        .and_then(Value::as_array)
    else {
        return;
    };
    for call in calls {
        if !call
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .is_some_and(|n| n.eq_ignore_ascii_case("invoke_subagent"))
        {
            continue;
        }
        let args = call
            .get("args")
            .or_else(|| call.get("arguments"))
            .and_then(|raw| match raw {
                Value::Object(_) => Some(raw.clone()),
                Value::String(encoded) => serde_json::from_str::<Value>(encoded).ok(),
                _ => None,
            });
        pending.push_back(TranscriptSubagentMeta {
            role: extract_unquoted_arg(args.as_ref(), &["Role", "role"]),
            type_name: extract_unquoted_arg(args.as_ref(), &["TypeName", "type_name", "typeName"]),
        });
    }
}

fn extract_unquoted_arg(args: Option<&Value>, keys: &[&str]) -> Option<String> {
    let map = args?.as_object()?;
    keys.iter().find_map(|key| {
        let trimmed = map.get(*key)?.as_str()?.trim();
        let decoded = if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2 {
            serde_json::from_str::<String>(trimmed).unwrap_or_else(|_| trimmed.to_string())
        } else {
            trimmed.to_string()
        };
        let value = decoded.trim();
        (!value.is_empty()).then(|| value.to_string())
    })
}

fn extract_generic_text(entry: &Value) -> Option<String> {
    [Some(entry), entry.get("generic")]
        .into_iter()
        .flatten()
        .find_map(|obj| {
            ["text", "content", "message"]
                .into_iter()
                .find_map(|k| match obj.get(k)? {
                    Value::String(text) => Some(text.clone()),
                    Value::Array(items) => {
                        let joined = items
                            .iter()
                            .filter_map(|i| i.get("text").and_then(Value::as_str))
                            .collect::<Vec<_>>()
                            .join("\n");
                        (!joined.is_empty()).then_some(joined)
                    }
                    _ => None,
                })
        })
}

fn extract_created_conversation_id(text: &str) -> Option<String> {
    let after = &text[text.find(SUBAGENT_CREATED_MARKER)? + SUBAGENT_CREATED_MARKER.len()..];
    let payload = Deserializer::from_str(&after[after.find('{')?..])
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
