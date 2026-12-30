//! Antigravity `conversation_summaries.db` 索引感知的运行态后代查询。
//!
//! 规避 `WITH RECURSIVE ... ON parent = ... OR spawner = ...` 引发的 O(N * M) 全表扫，
//! 优先命中 `idx_conversation_summaries_spawner_recency` 与
//! `idx_conversation_summaries_exempt_recency` 两个部分索引，并在缺失时安全降级。

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection};

use super::{evaluate_summary_is_running, value_ref_to_bool, value_ref_to_trimmed_string};

const EXEMPT_INDEX_SQL_QUERY: &str = "\
SELECT sql
FROM sqlite_master
WHERE type = 'index'
  AND tbl_name = 'conversation_summaries'
  AND name = 'idx_conversation_summaries_exempt_recency'
LIMIT 1";

// Predicate must match Antigravity's partial index verbatim so SQLite proves implication.
pub(crate) const DIRECT_SPAWNED_QUERY: &str = "\
SELECT conversation_id, status, not_fully_idle, killed
FROM conversation_summaries
WHERE spawner_conversation_id != ''
  AND spawner_conversation_id = ?1
  AND conversation_id != ?1";

pub(crate) const EXEMPT_SPAWNED_CANDIDATES_QUERY: &str = "\
SELECT conversation_id, parent_conversation_id, spawner_conversation_id, status, not_fully_idle, killed
FROM conversation_summaries
WHERE (pinned = 1 OR coordinator = 1 OR (has_waiting_steps = 1 OR (killed = 0 AND (not_fully_idle = 1 OR status IN ('CASCADE_RUN_STATUS_RUNNING', 'CASCADE_RUN_STATUS_BUSY', 'CASCADE_RUN_STATUS_CANCELING')))))";

const ALL_SPAWNED_CANDIDATES_QUERY: &str = "\
SELECT conversation_id, parent_conversation_id, spawner_conversation_id, status, not_fully_idle, killed
FROM conversation_summaries
WHERE conversation_id != ?1";

const SPAWNED_ANCESTORS_BY_ID_QUERY: &str = "\
SELECT parent_conversation_id, spawner_conversation_id
FROM conversation_summaries
WHERE conversation_id = ?1";

pub(crate) const EXEMPT_PARENT_CANDIDATES_QUERY: &str = "\
SELECT conversation_id, parent_conversation_id, status, not_fully_idle, killed
FROM conversation_summaries
WHERE (pinned = 1 OR coordinator = 1 OR (has_waiting_steps = 1 OR (killed = 0 AND (not_fully_idle = 1 OR status IN ('CASCADE_RUN_STATUS_RUNNING', 'CASCADE_RUN_STATUS_BUSY', 'CASCADE_RUN_STATUS_CANCELING')))))";

const PARENT_ANCESTORS_BY_ID_QUERY: &str = "\
SELECT parent_conversation_id
FROM conversation_summaries
WHERE conversation_id = ?1";

struct RunningCandidate {
    conversation_id: String,
    ancestors: Vec<String>,
}

/// 校验目标库存在结构兼容的 `idx_conversation_summaries_exempt_recency` 部分索引。
pub(crate) fn has_exempt_running_index(conn: &Connection) -> bool {
    let sql = conn
        .query_row(EXEMPT_INDEX_SQL_QUERY, [], |row| row.get::<_, String>(0))
        .ok();
    let Some(sql) = sql else {
        return false;
    };
    let lower = sql.to_ascii_lowercase();
    let matches_predicate = lower.contains("pinned = 1")
        && lower.contains("coordinator = 1")
        && lower.contains("has_waiting_steps = 1")
        && lower.contains("not_fully_idle = 1")
        && sql.contains("CASCADE_RUN_STATUS_RUNNING");
    matches_predicate && conn.prepare(EXEMPT_PARENT_CANDIDATES_QUERY).is_ok()
}

fn push_unique_ancestor(
    out: &mut Vec<String>,
    self_id: &str,
    exclude_id: &str,
    raw: Option<String>,
) {
    let Some(value) = raw else {
        return;
    };
    if value == self_id || value == exclude_id || out.iter().any(|item| item == &value) {
        return;
    }
    out.push(value);
}

fn load_direct_spawned(conn: &Connection, root_id: &str) -> (bool, HashSet<String>) {
    let mut direct_ids = HashSet::new();
    let Ok(mut stmt) = conn.prepare(DIRECT_SPAWNED_QUERY) else {
        return (false, direct_ids);
    };
    let Ok(rows) = stmt.query_map(params![root_id], |row| {
        Ok((
            value_ref_to_trimmed_string(row.get_ref(0)?),
            value_ref_to_trimmed_string(row.get_ref(1)?),
            value_ref_to_bool(row.get_ref(2)?),
            value_ref_to_bool(row.get_ref(3)?),
        ))
    }) else {
        return (false, direct_ids);
    };
    for entry in rows {
        let Ok((Some(cid), status, not_fully_idle, killed)) = entry else {
            continue;
        };
        if evaluate_summary_is_running(status.as_deref(), not_fully_idle, killed) {
            return (true, direct_ids);
        }
        direct_ids.insert(cid);
    }
    (false, direct_ids)
}

fn collect_spawned_candidates(
    conn: &Connection,
    root_id: &str,
    direct_ids: &HashSet<String>,
    use_exempt_index: bool,
) -> Vec<RunningCandidate> {
    let (sql, bind_root) = if use_exempt_index {
        (EXEMPT_SPAWNED_CANDIDATES_QUERY, false)
    } else {
        (ALL_SPAWNED_CANDIDATES_QUERY, true)
    };
    let Ok(mut stmt) = conn.prepare(sql) else {
        return Vec::new();
    };
    let mapper = |row: &rusqlite::Row<'_>| {
        Ok((
            value_ref_to_trimmed_string(row.get_ref(0)?),
            value_ref_to_trimmed_string(row.get_ref(1)?),
            value_ref_to_trimmed_string(row.get_ref(2)?),
            value_ref_to_trimmed_string(row.get_ref(3)?),
            value_ref_to_bool(row.get_ref(4)?),
            value_ref_to_bool(row.get_ref(5)?),
        ))
    };
    let Ok(rows) = (if bind_root {
        stmt.query_map(params![root_id], mapper)
    } else {
        stmt.query_map([], mapper)
    }) else {
        return Vec::new();
    };
    let mut candidates = Vec::new();
    for entry in rows {
        let Ok((Some(cid), parent_id, spawner_id, status, not_fully_idle, killed)) = entry else {
            continue;
        };
        if cid == root_id || direct_ids.contains(&cid) {
            continue;
        }
        if !evaluate_summary_is_running(status.as_deref(), not_fully_idle, killed) {
            continue;
        }
        let mut ancestors = Vec::with_capacity(2);
        push_unique_ancestor(&mut ancestors, &cid, root_id, parent_id);
        push_unique_ancestor(&mut ancestors, &cid, root_id, spawner_id);
        if !ancestors.is_empty() {
            candidates.push(RunningCandidate {
                conversation_id: cid,
                ancestors,
            });
        }
    }
    candidates
}

fn load_ancestors_cached<'a>(
    stmt: &mut rusqlite::Statement<'_>,
    cache: &'a mut HashMap<String, Vec<String>>,
    node_id: &str,
    root_id: &str,
    include_spawner: bool,
) -> &'a [String] {
    if !cache.contains_key(node_id) {
        let mut ancestors = Vec::new();
        let rows = stmt.query_map(params![node_id], |row| {
            let parent_id = value_ref_to_trimmed_string(row.get_ref(0)?);
            let spawner_id = if include_spawner {
                value_ref_to_trimmed_string(row.get_ref(1)?)
            } else {
                None
            };
            Ok((parent_id, spawner_id))
        });
        if let Ok(iter) = rows {
            for entry in iter {
                let Ok((parent_id, spawner_id)) = entry else {
                    continue;
                };
                push_unique_ancestor(&mut ancestors, node_id, root_id, parent_id);
                if include_spawner {
                    push_unique_ancestor(&mut ancestors, node_id, root_id, spawner_id);
                }
            }
        }
        cache.insert(node_id.to_string(), ancestors);
    }
    cache.get(node_id).map_or(&[], Vec::as_slice)
}

fn candidate_reaches_targets(
    candidate: &RunningCandidate,
    targets: &HashSet<String>,
    max_hops: usize,
    root_id: &str,
    include_spawner: bool,
    stmt: &mut rusqlite::Statement<'_>,
    cache: &mut HashMap<String, Vec<String>>,
) -> bool {
    let mut visited = HashSet::new();
    visited.insert(candidate.conversation_id.clone());
    let mut frontier = candidate.ancestors.clone();
    for _ in 0..max_hops {
        if frontier.is_empty() {
            break;
        }
        let mut next_frontier = Vec::new();
        for anc in frontier {
            if targets.contains(&anc) {
                return true;
            }
            if !visited.insert(anc.clone()) {
                continue;
            }
            for next in load_ancestors_cached(stmt, cache, &anc, root_id, include_spawner) {
                if !visited.contains(next) {
                    next_frontier.push(next.clone());
                }
            }
        }
        frontier = next_frontier;
    }
    false
}

/// 检查经 `spawner_conversation_id` 拉起的工作流子会话树（含嵌套）是否仍有节点运行。
pub(crate) fn has_running_spawned_descendant(
    conn: &Connection,
    root_id: &str,
    max_depth: i64,
) -> bool {
    if max_depth <= 0 {
        return false;
    }
    let (direct_running, direct_ids) = load_direct_spawned(conn, root_id);
    if direct_running {
        return true;
    }
    if direct_ids.is_empty() || max_depth <= 1 {
        return false;
    }
    let use_exempt_index =
        has_exempt_running_index(conn) && conn.prepare(EXEMPT_SPAWNED_CANDIDATES_QUERY).is_ok();
    let candidates = collect_spawned_candidates(conn, root_id, &direct_ids, use_exempt_index);
    if candidates.is_empty() {
        return false;
    }
    let Ok(mut stmt) = conn.prepare(SPAWNED_ANCESTORS_BY_ID_QUERY) else {
        return false;
    };
    let mut cache = HashMap::new();
    let max_hops = (max_depth - 1) as usize;
    candidates.iter().any(|candidate| {
        candidate_reaches_targets(
            candidate,
            &direct_ids,
            max_hops,
            root_id,
            true,
            &mut stmt,
            &mut cache,
        )
    })
}

/// 经 `idx_conversation_summaries_exempt_recency` 检查 `parent_conversation_id` 子树是否仍有运行节点。
///
/// 缺失兼容部分索引时返回 `None`，由调用方回退原有查询。
pub(crate) fn has_running_parent_descendant_via_exempt_index(
    conn: &Connection,
    root_id: &str,
    max_depth: i64,
) -> Option<bool> {
    if !has_exempt_running_index(conn) {
        return None;
    }
    if max_depth <= 0 {
        return Some(false);
    }
    let mut stmt = conn.prepare(EXEMPT_PARENT_CANDIDATES_QUERY).ok()?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                value_ref_to_trimmed_string(row.get_ref(0)?),
                value_ref_to_trimmed_string(row.get_ref(1)?),
                value_ref_to_trimmed_string(row.get_ref(2)?),
                value_ref_to_bool(row.get_ref(3)?),
                value_ref_to_bool(row.get_ref(4)?),
            ))
        })
        .ok()?;
    let mut candidates = Vec::new();
    for entry in rows {
        let Ok((Some(cid), parent_id, status, not_fully_idle, killed)) = entry else {
            continue;
        };
        if cid == root_id {
            continue;
        }
        if !evaluate_summary_is_running(status.as_deref(), not_fully_idle, killed) {
            continue;
        }
        if let Some(pid) = parent_id.filter(|p| p != &cid) {
            candidates.push(RunningCandidate {
                conversation_id: cid,
                ancestors: vec![pid],
            });
        }
    }
    if candidates.is_empty() {
        return Some(false);
    }
    let mut targets = HashSet::new();
    targets.insert(root_id.to_string());
    let mut ancestor_stmt = conn.prepare(PARENT_ANCESTORS_BY_ID_QUERY).ok()?;
    let mut cache = HashMap::new();
    let max_hops = max_depth as usize;
    let found = candidates.iter().any(|candidate| {
        candidate_reaches_targets(
            candidate,
            &targets,
            max_hops,
            "",
            false,
            &mut ancestor_stmt,
            &mut cache,
        )
    });
    Some(found)
}
