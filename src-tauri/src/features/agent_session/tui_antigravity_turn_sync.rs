//! Antigravity TUI 对话树心跳对账。
//!
//! 复查本机 `conversation_summaries.db` 中以 `provider_session_id` 为根的整棵会话树
//! （主会话 + 所有未 `killed` 子孙）：
//! - 树仍在跑时刷新静默墙钟并按需纠偏置 1（兜底漏 hook / socket 瞬断 / 3 分钟长子任务）；
//! - 整棵树连续空闲且过 hook 保护窗时清 0（兜底漏 Stop）。

use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

use rusqlite::types::ValueRef;
use rusqlite::{params, Connection, OpenFlags};

use super::tui_antigravity_question::{detect_pending_ask_question, PendingAskQuestionKey};
use super::tui_hook_turn::{
    forget_tui_hook_turn_clock, note_tui_hook_turn_started, tui_hook_turn_last_marked_at,
};
use crate::db::agent_session_repository::AgentSessionRepository;

const MAX_TREE_DEPTH: i64 = 16;
const SQLITE_BUSY_TIMEOUT_MS: u64 = 200;
const CONSECUTIVE_IDLE_TICKS_TO_CLEAR: u8 = 2;
const RECENT_HOOK_RUNNING_GUARD_MS: i64 = 5_000;

const CONVERSATION_TREE_STATUS_QUERY: &str = "\
WITH RECURSIVE tree(
    conversation_id,
    depth,
    status,
    not_fully_idle,
    killed
) AS (
    SELECT
        cs.conversation_id,
        0 AS depth,
        cs.status,
        cs.not_fully_idle,
        cs.killed
    FROM conversation_summaries cs
    WHERE cs.conversation_id = ?1
    UNION ALL
    SELECT
        cs.conversation_id,
        t.depth + 1,
        cs.status,
        cs.not_fully_idle,
        cs.killed
    FROM conversation_summaries cs
    INNER JOIN tree t
        ON cs.parent_conversation_id = t.conversation_id
    WHERE t.depth < ?2
      AND cs.conversation_id != ?1
      AND cs.conversation_id != t.conversation_id
)
SELECT depth, status, not_fully_idle, killed
FROM tree";

/// 对话树运行态：区分「仅根节点运行」与「存在存活子孙运行」。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum TreeRunState {
    Idle,
    RootOnly,
    DescendantsRunning,
}

/// 只读检查 Antigravity 对话树是否仍有节点在运行。
///
/// 库缺失、表不可查或找不到根记录时返回 `None`，调用方据此保持现状不做误清。
#[cfg(test)]
pub(super) fn is_conversation_tree_running(db_path: &Path, root_session_id: &str) -> Option<bool> {
    conversation_tree_run_state(db_path, root_session_id).map(|state| state != TreeRunState::Idle)
}

/// 只读检查对话树运行态；缺库/缺根记录返回 `None`。
pub(super) fn conversation_tree_run_state(
    db_path: &Path,
    root_session_id: &str,
) -> Option<TreeRunState> {
    let root_id = root_session_id.trim();
    if root_id.is_empty() || !db_path.is_file() {
        return None;
    }
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let _ = conn.busy_timeout(Duration::from_millis(SQLITE_BUSY_TIMEOUT_MS));

    let mut stmt = conn.prepare(CONVERSATION_TREE_STATUS_QUERY).ok()?;
    let rows = stmt
        .query_map(params![root_id, MAX_TREE_DEPTH], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                value_ref_to_trimmed_string(row.get_ref(1)?),
                value_ref_to_bool(row.get_ref(2)?),
                value_ref_to_bool(row.get_ref(3)?),
            ))
        })
        .ok()?;

    let mut saw_row = false;
    let mut root_running = false;
    for entry in rows {
        let Ok((depth, status, not_fully_idle, killed)) = entry else {
            continue;
        };
        saw_row = true;
        if evaluate_node_running(status.as_deref(), not_fully_idle, killed) {
            if depth > 0 {
                return Some(TreeRunState::DescendantsRunning);
            }
            root_running = true;
        }
    }
    saw_row.then_some(if root_running {
        TreeRunState::RootOnly
    } else {
        TreeRunState::Idle
    })
}

fn evaluate_node_running(status: Option<&str>, not_fully_idle: bool, killed: bool) -> bool {
    if killed {
        return false;
    }
    let status_running = status
        .map(str::trim)
        .is_some_and(|value| value.eq_ignore_ascii_case("CASCADE_RUN_STATUS_RUNNING"));
    status_running || not_fully_idle
}

fn value_ref_to_bool(value: ValueRef<'_>) -> bool {
    match value {
        ValueRef::Null | ValueRef::Blob(_) => false,
        ValueRef::Integer(num) => num != 0,
        ValueRef::Real(num) => num != 0.0 && !num.is_nan(),
        ValueRef::Text(bytes) => std::str::from_utf8(bytes)
            .ok()
            .map(str::trim)
            .is_some_and(|text| text.eq_ignore_ascii_case("true") || text == "1"),
    }
}

fn value_ref_to_trimmed_string(value: ValueRef<'_>) -> Option<String> {
    let text = match value {
        ValueRef::Text(bytes) => String::from_utf8_lossy(bytes).trim().to_string(),
        ValueRef::Integer(num) => num.to_string(),
        ValueRef::Real(num) => num.to_string(),
        ValueRef::Null | ValueRef::Blob(_) => String::new(),
    };
    (!text.is_empty()).then_some(text)
}

/// 跨心跳 tick 维护每个会话的连续空闲计数与已通知提问去重键，防抖消除子→父唤醒间隙。
#[derive(Default)]
pub(crate) struct AntigravityTuiTurnSync {
    consecutive_idle_ticks: HashMap<i64, u8>,
    notified_ask_questions: HashMap<i64, PendingAskQuestionKey>,
}

impl AntigravityTuiTurnSync {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    /// 对所有运行中且已捕获 `provider_session_id` 的 Antigravity TUI 会话执行一轮对账。
    /// 返回状态实际发生翻转（turn 0↔1 或 attention none↔requested）的 session id（升序）。
    pub(crate) fn sync_once(
        &mut self,
        repository: &AgentSessionRepository<'_>,
        summaries_db_path: Option<&Path>,
        now_ms: i64,
    ) -> Vec<i64> {
        let Some(db_path) = summaries_db_path else {
            return Vec::new();
        };
        let Ok(sessions) = repository.list_running_antigravity_tui_sessions() else {
            return Vec::new();
        };

        self.consecutive_idle_ticks
            .retain(|session_id, _| sessions.iter().any(|s| s.session_id == *session_id));
        self.notified_ask_questions
            .retain(|session_id, _| sessions.iter().any(|s| s.session_id == *session_id));

        let cli_root = db_path.parent();
        let mut changed = Vec::new();
        for session in sessions {
            match conversation_tree_run_state(db_path, &session.provider_session_id) {
                Some(state @ (TreeRunState::RootOnly | TreeRunState::DescendantsRunning)) => {
                    self.consecutive_idle_ticks.remove(&session.session_id);
                    note_tui_hook_turn_started(session.session_id, now_ms);
                    let mut session_changed = false;
                    if !session.is_turn_running
                        && repository
                            .mark_tui_hook_turn_started(session.session_id, now_ms)
                            .is_ok()
                    {
                        session_changed = true;
                    }
                    if state == TreeRunState::RootOnly {
                        // 仅根节点运行：等待用户回答期间树仍 RUNNING，按提问对账 attention。
                        if self.reconcile_pending_ask_question(
                            repository,
                            cli_root,
                            session.session_id,
                            &session.provider_session_id,
                            session.attention_requested,
                        ) {
                            session_changed = true;
                        }
                    } else {
                        self.notified_ask_questions.remove(&session.session_id);
                        if session.attention_requested
                            && matches!(
                                repository.clear_tui_hook_attention(session.session_id),
                                Ok(true)
                            )
                        {
                            session_changed = true;
                        }
                    }
                    if session_changed {
                        changed.push(session.session_id);
                    }
                }
                Some(TreeRunState::Idle) => {
                    if tui_hook_turn_last_marked_at(session.session_id).is_some_and(|marked_at| {
                        now_ms.saturating_sub(marked_at) < RECENT_HOOK_RUNNING_GUARD_MS
                    }) {
                        self.consecutive_idle_ticks.remove(&session.session_id);
                        continue;
                    }
                    let mut session_changed = false;
                    if session.is_turn_running {
                        let ticks = self
                            .consecutive_idle_ticks
                            .entry(session.session_id)
                            .or_insert(0);
                        *ticks = ticks.saturating_add(1);
                        if *ticks < CONSECUTIVE_IDLE_TICKS_TO_CLEAR {
                            continue;
                        }
                        match repository.clear_tui_hook_turn(session.session_id) {
                            Ok(true) => {
                                forget_tui_hook_turn_clock(session.session_id);
                                self.consecutive_idle_ticks.remove(&session.session_id);
                                session_changed = true;
                            }
                            Ok(false) => {
                                forget_tui_hook_turn_clock(session.session_id);
                                self.consecutive_idle_ticks.remove(&session.session_id);
                            }
                            Err(_) => continue,
                        }
                    } else {
                        self.consecutive_idle_ticks.remove(&session.session_id);
                    }
                    if self.reconcile_pending_ask_question(
                        repository,
                        cli_root,
                        session.session_id,
                        &session.provider_session_id,
                        session.attention_requested,
                    ) {
                        session_changed = true;
                    }
                    if session_changed {
                        changed.push(session.session_id);
                    }
                }
                None => {
                    self.consecutive_idle_ticks.remove(&session.session_id);
                }
            }
        }
        changed.sort_unstable();
        changed
    }

    fn reconcile_pending_ask_question(
        &mut self,
        repository: &AgentSessionRepository<'_>,
        cli_root: Option<&Path>,
        session_id: i64,
        provider_session_id: &str,
        attention_requested: bool,
    ) -> bool {
        let pending =
            cli_root.and_then(|root| detect_pending_ask_question(root, provider_session_id));
        match pending {
            Some(key) => {
                if self.notified_ask_questions.get(&session_id) == Some(&key) {
                    return false;
                }
                self.notified_ask_questions.insert(session_id, key);
                !attention_requested
                    && matches!(
                        repository.set_tui_hook_attention_requested(session_id),
                        Ok(true)
                    )
            }
            None => {
                self.notified_ask_questions.remove(&session_id);
                attention_requested
                    && matches!(repository.clear_tui_hook_attention(session_id), Ok(true))
            }
        }
    }
}
