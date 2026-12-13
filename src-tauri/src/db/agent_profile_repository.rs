use std::collections::HashSet;

use rusqlite::{params, Connection, OptionalExtension};

use crate::types::agent_profile::{AgentScope, AgentType};

pub struct AgentProfileRepository<'connection> {
    connection: &'connection Connection,
}

impl<'connection> AgentProfileRepository<'connection> {
    pub fn new(connection: &'connection Connection) -> Self {
        Self { connection }
    }

    pub fn connection(&self) -> &'connection Connection {
        self.connection
    }

    pub fn list_profiles_by_scope(
        &self,
        scope: &AgentScope,
        project_id: Option<i64>,
    ) -> rusqlite::Result<Vec<AgentProfileRow>> {
        self.backfill_missing_display_orders()?;
        match scope {
            AgentScope::Global => {
                let mut statement = self.connection.prepare(
                    "SELECT id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del, display_mode, enabled, display_order
                     FROM agent_profiles
                     WHERE scope = 'global' AND del = 0
                     ORDER BY display_order ASC, id ASC",
                )?;
                let rows = statement
                    .query_map([], agent_profile_from_row)?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                Ok(rows)
            }
            AgentScope::Project => {
                let mut statement = self.connection.prepare(
                    "SELECT id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del, display_mode, enabled, display_order
                     FROM agent_profiles
                     WHERE scope = 'project' AND project_id = ?1 AND del = 0
                     ORDER BY display_order ASC, id ASC",
                )?;
                let rows = statement
                    .query_map(params![project_id], agent_profile_from_row)?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                Ok(rows)
            }
        }
    }

    pub fn find_profile_by_id(&self, id: i64) -> rusqlite::Result<Option<AgentProfileRow>> {
        self.connection
            .query_row(
                "SELECT id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del, display_mode, enabled, display_order
                 FROM agent_profiles
                 WHERE id = ?1",
                params![id],
                agent_profile_from_row,
            )
            .optional()
    }

    /// 只读查询全部未删除的智能体配置（按显示顺序与 id 升序），不触发 `display_order` 回填写入。
    pub fn list_active_profiles(&self) -> rusqlite::Result<Vec<AgentProfileRow>> {
        let mut statement = self.connection.prepare(
            "SELECT id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del, display_mode, enabled, display_order
             FROM agent_profiles
             WHERE del = 0
             ORDER BY COALESCE(display_order, 2147483647) ASC, id ASC",
        )?;
        let rows = statement
            .query_map([], agent_profile_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn count_active_profiles_by_scope(
        &self,
        scope: &AgentScope,
        project_id: Option<i64>,
        exclude_id: Option<i64>,
    ) -> rusqlite::Result<i64> {
        match scope {
            AgentScope::Global => self.connection.query_row(
                "SELECT COUNT(*) FROM agent_profiles
                 WHERE scope = 'global' AND del = 0 AND (?1 IS NULL OR id <> ?1)",
                params![exclude_id],
                |row| row.get(0),
            ),
            AgentScope::Project => self.connection.query_row(
                "SELECT COUNT(*) FROM agent_profiles
                 WHERE scope = 'project' AND project_id = ?1 AND del = 0
                   AND (?2 IS NULL OR id <> ?2)",
                params![project_id, exclude_id],
                |row| row.get(0),
            ),
        }
    }

    /// 还没有显示顺序的未删除 profile，按升级前规则排一次并写入。
    /// 启用在前，同组按 id 升序，接在已有最大顺序之后。软删行不参与。
    fn backfill_missing_display_orders(&self) -> rusqlite::Result<()> {
        self.connection.execute(
            "UPDATE agent_profiles
             SET display_order = ranked.position + (
                 SELECT COALESCE(MAX(display_order), 0)
                 FROM agent_profiles
                 WHERE del = 0 AND display_order IS NOT NULL
             )
             FROM (
                 SELECT id,
                        ROW_NUMBER() OVER (
                            ORDER BY CASE WHEN enabled = 1 THEN 0 ELSE 1 END ASC, id ASC
                        ) AS position
                 FROM agent_profiles
                 WHERE del = 0 AND display_order IS NULL
             ) AS ranked
             WHERE agent_profiles.id = ranked.id",
            [],
        )?;
        Ok(())
    }

    pub fn save_profile(
        &self,
        id: Option<i64>,
        name: &str,
        agent_type: AgentType,
        command: &str,
        scope: &AgentScope,
        project_id: Option<i64>,
        mode: &str,
        dangerous: bool,
        default_skill: &str,
        prompt_template: &str,
        display_mode: &str,
        enabled: bool,
    ) -> rusqlite::Result<AgentProfileRow> {
        let agent_type_str = agent_type.as_db_str();
        let scope_str = scope_to_str(scope);
        let dangerous_int = bool_to_sqlite(dangerous);
        let enabled_int = bool_to_sqlite(enabled);
        // 新建和软删后重新出现都要接在当前表尾，先把尚无顺序的存量行落位。
        self.backfill_missing_display_orders()?;

        match id {
            Some(id) => {
                self.connection.execute(
                    "UPDATE agent_profiles
                     SET name = ?1,
                         agent_type = ?2,
                         command = ?3,
                         scope = ?4,
                         project_id = ?5,
                         mode = ?6,
                         dangerous = ?7,
                         default_skill = ?8,
                         prompt_template = ?9,
                         del = 0,
                         display_mode = ?10,
                         enabled = ?11,
                         display_order = CASE
                             WHEN del = 1 THEN (
                                 SELECT COALESCE(MAX(display_order), 0) + 1
                                 FROM agent_profiles
                                 WHERE del = 0
                             )
                             ELSE display_order
                         END
                     WHERE id = ?12",
                    params![
                        name,
                        agent_type_str,
                        command,
                        scope_str,
                        project_id,
                        mode,
                        dangerous_int,
                        default_skill,
                        prompt_template,
                        display_mode,
                        enabled_int,
                        id
                    ],
                )?;

                self.find_profile_by_id(id)?
                    .ok_or(rusqlite::Error::QueryReturnedNoRows)
            }
            None => {
                self.connection.execute(
                    "INSERT INTO agent_profiles (
                       name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del, display_mode, enabled, display_order
                     ) VALUES (
                       ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, ?10, ?11,
                       (SELECT COALESCE(MAX(display_order), 0) + 1 FROM agent_profiles WHERE del = 0)
                     )",
                    params![
                        name,
                        agent_type_str,
                        command,
                        scope_str,
                        project_id,
                        mode,
                        dangerous_int,
                        default_skill,
                        prompt_template,
                        display_mode,
                        enabled_int
                    ],
                )?;

                let id = self.connection.last_insert_rowid();
                self.find_profile_by_id(id)?
                    .ok_or(rusqlite::Error::QueryReturnedNoRows)
            }
        }
    }

    /// 用提交的 id 顺序覆盖全部未删除 profile 的显示顺序。
    /// 不匹配时回滚且返回 `false`，不改已有顺序。
    pub fn replace_active_display_order(&self, profile_ids: &[i64]) -> rusqlite::Result<bool> {
        let transaction = self.connection.unchecked_transaction()?;
        self.backfill_missing_display_orders()?;

        let mut statement = self
            .connection
            .prepare("SELECT id FROM agent_profiles WHERE del = 0")?;
        let active_ids = statement
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<i64>>>()?;
        drop(statement);

        if !submitted_ids_cover_active(&active_ids, profile_ids) {
            return Ok(false);
        }

        for (index, id) in profile_ids.iter().enumerate() {
            self.connection.execute(
                "UPDATE agent_profiles SET display_order = ?1 WHERE id = ?2 AND del = 0",
                params![index as i64 + 1, id],
            )?;
        }

        transaction.commit()?;
        Ok(true)
    }

    pub fn soft_delete_profile(&self, id: i64) -> rusqlite::Result<bool> {
        let affected = self.connection.execute(
            "UPDATE agent_profiles SET del = 1 WHERE id = ?1 AND del = 0",
            params![id],
        )?;

        Ok(affected > 0)
    }

    /// 按 `agent_type` 是否存在任意记录（含软删 `del=1`），用于内置 agent 播种幂等判定。
    ///
    /// 见 ADR-0020：库中已有该类型记录（含软删）则不再自动播种，软删后重启不冒回。
    pub fn exists_profile_by_agent_type(&self, agent_type: AgentType) -> rusqlite::Result<bool> {
        let agent_type_str = agent_type.as_db_str();
        let count: i64 = self.connection.query_row(
            "SELECT COUNT(*) FROM agent_profiles WHERE agent_type = ?1",
            params![agent_type_str],
            |row| row.get(0),
        )?;
        Ok(count > 0)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentProfileRow {
    pub id: i64,
    pub name: String,
    pub agent_type: AgentType,
    pub command: String,
    pub scope: AgentScope,
    pub project_id: Option<i64>,
    pub mode: String,
    pub dangerous: bool,
    pub default_skill: String,
    pub prompt_template: String,
    pub del: i64,
    pub display_mode: String,
    pub enabled: bool,
    pub display_order: Option<i64>,
}

fn agent_profile_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<AgentProfileRow> {
    Ok(AgentProfileRow {
        id: row.get(0)?,
        name: row.get(1)?,
        agent_type: AgentType::from_db_str(&row.get::<_, String>(2)?)
            .ok_or(rusqlite::Error::InvalidQuery)?,
        command: row.get(3)?,
        scope: scope_from_str(&row.get::<_, String>(4)?)?,
        project_id: row.get(5)?,
        mode: row.get(6)?,
        dangerous: sqlite_to_bool(row.get(7)?),
        default_skill: row.get(8)?,
        prompt_template: row.get(9)?,
        del: row.get(10)?,
        display_mode: row.get(11)?,
        enabled: sqlite_to_bool(row.get(12)?),
        display_order: row.get(13)?,
    })
}

fn submitted_ids_cover_active(active_ids: &[i64], submitted_ids: &[i64]) -> bool {
    if active_ids.len() != submitted_ids.len() {
        return false;
    }

    let active: HashSet<i64> = active_ids.iter().copied().collect();
    if active.len() != active_ids.len() {
        return false;
    }

    let mut seen = HashSet::with_capacity(submitted_ids.len());
    submitted_ids
        .iter()
        .all(|id| active.contains(id) && seen.insert(*id))
}

fn scope_to_str(scope: &AgentScope) -> &'static str {
    match scope {
        AgentScope::Project => "project",
        AgentScope::Global => "global",
    }
}

fn scope_from_str(value: &str) -> rusqlite::Result<AgentScope> {
    match value {
        "project" => Ok(AgentScope::Project),
        "global" => Ok(AgentScope::Global),
        _ => Err(rusqlite::Error::InvalidQuery),
    }
}

fn bool_to_sqlite(value: bool) -> i64 {
    if value {
        1
    } else {
        0
    }
}

fn sqlite_to_bool(value: i64) -> bool {
    value != 0
}

#[cfg(test)]
#[path = "agent_profile_repository_tests.rs"]
mod tests;
