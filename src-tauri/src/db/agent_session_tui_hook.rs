use rusqlite::{params, OptionalExtension};

use super::AgentSessionRepository;

/// hook 映射可读的最小行。只含 running + tui + codex/grok/antigravity。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TuiHookTurnTarget {
    pub agent_type: String,
    pub is_turn_running: bool,
    pub provider_session_id: Option<String>,
}

/// 运行中 Antigravity TUI 会话心跳对账所需的最小快照。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunningAntigravityTuiSession {
    pub session_id: i64,
    pub provider_session_id: String,
    pub is_turn_running: bool,
    pub attention_requested: bool,
}

impl AgentSessionRepository<'_> {
    /// 仅 `display_mode=tui`、`status=running`、`agent_type` 为 codex / grok / antigravity。
    /// json、已退出、其它 agent、已删除、不存在都是 `None`。
    pub fn find_tui_hook_turn_target(
        &self,
        session_id: i64,
    ) -> rusqlite::Result<Option<TuiHookTurnTarget>> {
        self.connection
            .query_row(
                "SELECT agent_profiles.agent_type,
                        agent_sessions.is_turn_running,
                        agent_sessions.provider_session_id
                 FROM agent_sessions
                 JOIN agent_profiles ON agent_profiles.id = agent_sessions.agent_profile_id
                 WHERE agent_sessions.id = ?1
                   AND agent_sessions.status = 'running'
                   AND agent_sessions.display_mode = 'tui'
                   AND agent_sessions.del = 0
                   AND agent_profiles.agent_type IN ('codex', 'grok', 'antigravity')",
                params![session_id],
                |row| {
                    let provider_session_id = row
                        .get::<_, Option<String>>(2)?
                        .map(|value| value.trim().to_string())
                        .filter(|value| !value.is_empty());
                    Ok(TuiHookTurnTarget {
                        agent_type: row.get(0)?,
                        is_turn_running: row.get::<_, i64>(1)? != 0,
                        provider_session_id,
                    })
                },
            )
            .optional()
    }

    /// 列出运行中、已捕获 `provider_session_id` 的 Antigravity TUI 会话供心跳对账。
    pub fn list_running_antigravity_tui_sessions(
        &self,
    ) -> rusqlite::Result<Vec<RunningAntigravityTuiSession>> {
        let mut statement = self.connection.prepare(
            "SELECT agent_sessions.id,
                    agent_sessions.provider_session_id,
                    agent_sessions.is_turn_running,
                    agent_sessions.attention
             FROM agent_sessions
             JOIN agent_profiles ON agent_profiles.id = agent_sessions.agent_profile_id
             WHERE agent_sessions.status = 'running'
               AND agent_sessions.display_mode = 'tui'
               AND agent_sessions.del = 0
               AND agent_profiles.agent_type = 'antigravity'
               AND COALESCE(TRIM(agent_sessions.provider_session_id), '') <> ''
             ORDER BY agent_sessions.id ASC",
        )?;
        let rows = statement.query_map([], |row| {
            let provider_session_id = row.get::<_, String>(1)?.trim().to_string();
            let attention_requested = row.get::<_, String>(3)?.eq_ignore_ascii_case("requested");
            Ok(RunningAntigravityTuiSession {
                session_id: row.get(0)?,
                provider_session_id,
                is_turn_running: row.get::<_, i64>(2)? != 0,
                attention_requested,
            })
        })?;
        rows.collect()
    }

    /// 仅当 running + tui 且 `provider_session_id` 为空或纯空白时回填；不覆盖已有值。
    pub fn backfill_tui_hook_provider_session_id(
        &self,
        session_id: i64,
        provider_session_id: &str,
    ) -> rusqlite::Result<bool> {
        let trimmed = provider_session_id.trim();
        if trimmed.is_empty() {
            return Ok(false);
        }
        let changed = self.connection.execute(
            "UPDATE agent_sessions
             SET provider_session_id = ?2
             WHERE id = ?1
               AND status = 'running'
               AND display_mode = 'tui'
               AND del = 0
               AND COALESCE(TRIM(provider_session_id), '') = ''",
            params![session_id, trimmed],
        )?;
        Ok(changed > 0)
    }

    /// 环境变量主路径：该 id 是 running tui，且 agent_type 与 kind 一致。
    pub fn tui_hook_session_matches_kind(
        &self,
        session_id: i64,
        agent_type: &str,
    ) -> rusqlite::Result<bool> {
        let matched: Option<i64> = self
            .connection
            .query_row(
                "SELECT agent_sessions.id
                 FROM agent_sessions
                 JOIN agent_profiles ON agent_profiles.id = agent_sessions.agent_profile_id
                 WHERE agent_sessions.id = ?1
                   AND agent_sessions.status = 'running'
                   AND agent_sessions.display_mode = 'tui'
                   AND agent_sessions.del = 0
                   AND agent_profiles.agent_type = ?2",
                params![session_id, agent_type],
                |row| row.get(0),
            )
            .optional()?;
        Ok(matched.is_some())
    }

    /// provider session id 回退。多条时取最近启动的一条。
    pub fn find_running_tui_session_by_provider_id(
        &self,
        provider_session_id: &str,
    ) -> rusqlite::Result<Option<i64>> {
        self.connection
            .query_row(
                "SELECT agent_sessions.id
                 FROM agent_sessions
                 JOIN agent_profiles ON agent_profiles.id = agent_sessions.agent_profile_id
                 WHERE agent_sessions.provider_session_id = ?1
                   AND agent_sessions.status = 'running'
                   AND agent_sessions.display_mode = 'tui'
                   AND agent_sessions.del = 0
                   AND agent_profiles.agent_type IN ('codex', 'grok', 'antigravity')
                 ORDER BY agent_sessions.started_at DESC, agent_sessions.id DESC
                 LIMIT 1",
                params![provider_session_id],
                |row| row.get(0),
            )
            .optional()
    }

    /// 置 1：与 broadcaster 处理 `TurnStarted` 的三步一致，但每步都锁 `display_mode='tui'`。
    /// 不写 `current_turn_id`。json 行的 turn 标志仍只由 broadcaster 写。
    pub fn mark_tui_hook_turn_started(&self, session_id: i64, now: i64) -> rusqlite::Result<()> {
        self.connection.execute(
            "UPDATE agent_sessions
             SET is_turn_running = 1,
                 turn_ended_at = NULL,
                 turn_started_at = ?2
             WHERE id = ?1
               AND status = 'running'
               AND display_mode = 'tui'
               AND del = 0",
            params![session_id, now],
        )?;
        Ok(())
    }

    pub fn find_session_project_id(&self, session_id: i64) -> rusqlite::Result<Option<i64>> {
        self.connection
            .query_row(
                "SELECT project_id FROM agent_sessions WHERE id = ?1 AND del = 0",
                params![session_id],
                |row| row.get(0),
            )
            .optional()
    }

    /// 置 0：立即结束，`turn_ended_at` 保持 NULL，不走 json grace。
    /// 当前已是 0 且没有 grace 时间戳时不改，返回 false。
    pub fn clear_tui_hook_turn(&self, session_id: i64) -> rusqlite::Result<bool> {
        let changed = self.connection.execute(
            "UPDATE agent_sessions
             SET is_turn_running = 0,
                 turn_ended_at = NULL
             WHERE id = ?1
               AND status = 'running'
               AND display_mode = 'tui'
               AND del = 0
               AND (is_turn_running = 1 OR turn_ended_at IS NOT NULL)",
            params![session_id],
        )?;
        Ok(changed > 0)
    }

    /// 置待确认：仅当 running + tui 且 `attention <> 'requested'` 时更新，不改 `last_active_at` 与 `issues`。
    pub fn set_tui_hook_attention_requested(&self, session_id: i64) -> rusqlite::Result<bool> {
        let changed = self.connection.execute(
            "UPDATE agent_sessions
             SET attention = 'requested'
             WHERE id = ?1
               AND status = 'running'
               AND display_mode = 'tui'
               AND del = 0
               AND attention <> 'requested'",
            params![session_id],
        )?;
        Ok(changed > 0)
    }

    /// 清除待确认：仅当 running + tui 且 `attention = 'requested'` 时更新，不改 `last_active_at` 与 `issues`。
    pub fn clear_tui_hook_attention(&self, session_id: i64) -> rusqlite::Result<bool> {
        let changed = self.connection.execute(
            "UPDATE agent_sessions
             SET attention = 'none'
             WHERE id = ?1
               AND status = 'running'
               AND display_mode = 'tui'
               AND del = 0
               AND attention = 'requested'",
            params![session_id],
        )?;
        Ok(changed > 0)
    }
}
