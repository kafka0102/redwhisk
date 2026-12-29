use rusqlite::{params, params_from_iter, types::Value, Connection, OptionalExtension};
use serde_json;

use crate::types::agent_profile::AgentType;
use crate::types::agent_skill::AgentSkillScope;
use crate::types::saved_agent_skill::{SavedAgentSkillPath, SkillSourceKind};

const SAVED_AGENT_SKILL_COLUMNS: &str = "id, name, scope, project_id, skill_paths_json, del, source_kind, source_origin, source_url, managed_path, content_sha256, summary";

pub struct SaveDualTrackSkillInput<'a> {
    pub id: Option<i64>,
    pub name: &'a str,
    pub scope: &'a AgentSkillScope,
    pub project_id: Option<i64>,
    pub skill_paths: &'a [SavedAgentSkillPath],
    pub source_kind: SkillSourceKind,
    pub source_origin: &'a str,
    pub source_url: Option<&'a str>,
    pub managed_path: Option<&'a str>,
    pub content_sha256: Option<&'a str>,
    pub summary: &'a str,
}

pub struct SavedAgentSkillRepository<'connection> {
    connection: &'connection Connection,
}

impl<'connection> SavedAgentSkillRepository<'connection> {
    pub fn new(connection: &'connection Connection) -> Self {
        Self { connection }
    }

    pub fn connection(&self) -> &'connection Connection {
        self.connection
    }

    pub fn list_skills(
        &self,
        scope_filter: Option<&AgentSkillScope>,
        project_id_filter: Option<i64>,
    ) -> rusqlite::Result<Vec<SavedAgentSkillRow>> {
        let mut sql = format!(
            "SELECT {SAVED_AGENT_SKILL_COLUMNS}
             FROM saved_agent_skills
             WHERE del = 0"
        );
        let mut params_vec: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        let mut param_idx = 1;

        if let Some(scope) = scope_filter {
            sql.push_str(&format!(" AND scope = ?{}", param_idx));
            params_vec.push(Box::new(scope_to_str(scope)));
            param_idx += 1;
        }

        if let Some(project_id) = project_id_filter {
            if scope_filter.is_none() || scope_filter == Some(&AgentSkillScope::Project) {
                sql.push_str(&format!(
                    " AND (scope != 'project' OR project_id = ?{})",
                    param_idx
                ));
                params_vec.push(Box::new(project_id));
            }
        }

        sql.push_str(" ORDER BY id ASC");

        let mut statement = self.connection.prepare(&sql)?;
        let params_slice = params_vec
            .iter()
            .map(|p| p.as_ref() as &dyn rusqlite::ToSql)
            .collect::<Vec<_>>();
        let rows = statement
            .query_map(params_slice.as_slice(), saved_agent_skill_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn find_skill_by_id(&self, id: i64) -> rusqlite::Result<Option<SavedAgentSkillRow>> {
        let sql = format!(
            "SELECT {SAVED_AGENT_SKILL_COLUMNS}
             FROM saved_agent_skills
             WHERE id = ?1"
        );
        self.connection
            .query_row(&sql, params![id], saved_agent_skill_from_row)
            .optional()
    }

    pub fn find_skills_by_ids(&self, ids: &[i64]) -> rusqlite::Result<Vec<SavedAgentSkillRow>> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let placeholders = (1..=ids.len())
            .map(|idx| format!("?{idx}"))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "SELECT {SAVED_AGENT_SKILL_COLUMNS}
             FROM saved_agent_skills
             WHERE del = 0 AND id IN ({placeholders})
             ORDER BY id ASC"
        );
        let mut statement = self.connection.prepare(&sql)?;
        let rows = statement
            .query_map(
                params_from_iter(ids.iter().copied().map(Value::Integer)),
                saved_agent_skill_from_row,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn find_active_by_lower_name(
        &self,
        name: &str,
        excluding_id: Option<i64>,
    ) -> rusqlite::Result<Option<SavedAgentSkillRow>> {
        let sql = format!(
            "SELECT {SAVED_AGENT_SKILL_COLUMNS}
             FROM saved_agent_skills
             WHERE del = 0
               AND lower(name) = lower(?1)
               AND (?2 IS NULL OR id != ?2)
             ORDER BY id ASC
             LIMIT 1"
        );
        self.connection
            .query_row(
                &sql,
                params![name, excluding_id],
                saved_agent_skill_from_row,
            )
            .optional()
    }

    pub fn find_duplicate_name(
        &self,
        name: &str,
        scope: &AgentSkillScope,
        project_id: Option<i64>,
        excluding_id: Option<i64>,
    ) -> rusqlite::Result<Option<SavedAgentSkillRow>> {
        match scope {
            AgentSkillScope::Project => {
                let sql = format!(
                    "SELECT {SAVED_AGENT_SKILL_COLUMNS}
                     FROM saved_agent_skills
                     WHERE del = 0
                       AND scope = 'project'
                       AND project_id = ?2
                       AND lower(name) = lower(?1)
                       AND (?3 IS NULL OR id != ?3)
                     LIMIT 1"
                );
                self.connection
                    .query_row(
                        &sql,
                        params![name, project_id, excluding_id],
                        saved_agent_skill_from_row,
                    )
                    .optional()
            }
            AgentSkillScope::Global => {
                let sql = format!(
                    "SELECT {SAVED_AGENT_SKILL_COLUMNS}
                     FROM saved_agent_skills
                     WHERE del = 0
                       AND scope = 'global'
                       AND lower(name) = lower(?1)
                       AND (?2 IS NULL OR id != ?2)
                     LIMIT 1"
                );
                self.connection
                    .query_row(
                        &sql,
                        params![name, excluding_id],
                        saved_agent_skill_from_row,
                    )
                    .optional()
            }
        }
    }

    pub fn save_skill(
        &self,
        id: Option<i64>,
        name: &str,
        scope: &AgentSkillScope,
        project_id: Option<i64>,
        skill_paths: &[SavedAgentSkillPath],
    ) -> rusqlite::Result<SavedAgentSkillRow> {
        let scope_str = scope_to_str(scope);
        let skill_paths_json = serialize_skill_paths(skill_paths)?;

        match id {
            Some(id) => {
                self.connection.execute(
                    "UPDATE saved_agent_skills
                     SET name = ?1,
                         scope = ?2,
                         project_id = ?3,
                         skill_paths_json = ?4,
                         del = 0,
                         updated_at = strftime('%s', 'now') * 1000
                     WHERE id = ?5",
                    params![name, scope_str, project_id, skill_paths_json, id],
                )?;
                self.find_skill_by_id(id)?
                    .ok_or(rusqlite::Error::QueryReturnedNoRows)
            }
            None => {
                self.connection.execute(
                    "INSERT INTO saved_agent_skills (
                        name,
                        scope,
                        project_id,
                        skill_paths_json,
                        del,
                        created_at,
                        updated_at
                     ) VALUES (?1, ?2, ?3, ?4, 0, strftime('%s', 'now') * 1000, strftime('%s', 'now') * 1000)",
                    params![name, scope_str, project_id, skill_paths_json],
                )?;
                self.find_skill_by_id(self.connection.last_insert_rowid())?
                    .ok_or(rusqlite::Error::QueryReturnedNoRows)
            }
        }
    }

    pub fn save_dual_track_skill(
        &self,
        input: SaveDualTrackSkillInput<'_>,
    ) -> rusqlite::Result<SavedAgentSkillRow> {
        let scope_str = scope_to_str(input.scope);
        let skill_paths_json = serialize_skill_paths(input.skill_paths)?;
        let source_kind_str = input.source_kind.as_str();

        match input.id {
            Some(id) => {
                self.connection.execute(
                    "UPDATE saved_agent_skills
                     SET name = ?1,
                         scope = ?2,
                         project_id = ?3,
                         skill_paths_json = ?4,
                         source_kind = ?5,
                         source_origin = ?6,
                         source_url = ?7,
                         managed_path = ?8,
                         content_sha256 = ?9,
                         summary = ?10,
                         del = 0,
                         updated_at = strftime('%s', 'now') * 1000
                     WHERE id = ?11",
                    params![
                        input.name,
                        scope_str,
                        input.project_id,
                        skill_paths_json,
                        source_kind_str,
                        input.source_origin,
                        input.source_url,
                        input.managed_path,
                        input.content_sha256,
                        input.summary,
                        id,
                    ],
                )?;
                self.find_skill_by_id(id)?
                    .ok_or(rusqlite::Error::QueryReturnedNoRows)
            }
            None => {
                self.connection.execute(
                    "INSERT INTO saved_agent_skills (
                        name,
                        scope,
                        project_id,
                        skill_paths_json,
                        source_kind,
                        source_origin,
                        source_url,
                        managed_path,
                        content_sha256,
                        summary,
                        del,
                        created_at,
                        updated_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, strftime('%s', 'now') * 1000, strftime('%s', 'now') * 1000)",
                    params![
                        input.name,
                        scope_str,
                        input.project_id,
                        skill_paths_json,
                        source_kind_str,
                        input.source_origin,
                        input.source_url,
                        input.managed_path,
                        input.content_sha256,
                        input.summary,
                    ],
                )?;
                self.find_skill_by_id(self.connection.last_insert_rowid())?
                    .ok_or(rusqlite::Error::QueryReturnedNoRows)
            }
        }
    }

    pub fn update_managed_content_metadata(
        &self,
        id: i64,
        content_sha256: &str,
        summary: &str,
    ) -> rusqlite::Result<Option<SavedAgentSkillRow>> {
        let affected = self.connection.execute(
            "UPDATE saved_agent_skills
             SET content_sha256 = ?1,
                 summary = ?2,
                 updated_at = strftime('%s', 'now') * 1000
             WHERE id = ?3 AND del = 0",
            params![content_sha256, summary, id],
        )?;
        if affected == 0 {
            return Ok(None);
        }
        self.find_skill_by_id(id)
    }

    pub fn soft_delete_skill(&self, id: i64) -> rusqlite::Result<bool> {
        let affected = self.connection.execute(
            "UPDATE saved_agent_skills SET del = 1 WHERE id = ?1 AND del = 0",
            params![id],
        )?;
        Ok(affected > 0)
    }
}

#[derive(Debug, Clone)]
pub struct SavedAgentSkillRow {
    pub id: i64,
    pub name: String,
    pub scope: AgentSkillScope,
    pub project_id: Option<i64>,
    pub skill_paths: Vec<SavedAgentSkillPath>,
    pub del: i64,
    pub source_kind: SkillSourceKind,
    pub source_origin: String,
    pub source_url: Option<String>,
    pub managed_path: Option<String>,
    pub content_sha256: Option<String>,
    pub summary: String,
}

fn serialize_skill_paths(skill_paths: &[SavedAgentSkillPath]) -> rusqlite::Result<String> {
    serde_json::to_string(skill_paths)
        .map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSavedAgentSkillPath {
    agent_type: String,
    path: String,
}

fn parse_skill_paths_json(
    raw_json: &str,
) -> Result<Vec<SavedAgentSkillPath>, Box<dyn std::error::Error + Send + Sync>> {
    let entries: Vec<RawSavedAgentSkillPath> = serde_json::from_str(raw_json)?;
    entries
        .into_iter()
        .map(|entry| {
            let normalized = if entry.agent_type == "claude_code" {
                "claude"
            } else {
                entry.agent_type.as_str()
            };
            let agent_type = AgentType::from_db_str(normalized)
                .ok_or_else(|| format!("invalid skill agent_type: {}", entry.agent_type))?;
            Ok(SavedAgentSkillPath {
                agent_type,
                path: entry.path,
            })
        })
        .collect()
}

fn saved_agent_skill_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SavedAgentSkillRow> {
    let skill_paths_json: String = row.get(4)?;
    let skill_paths = parse_skill_paths_json(&skill_paths_json).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(4, rusqlite::types::Type::Text, e)
    })?;
    let source_kind_raw: String = row.get(6)?;
    let source_kind = SkillSourceKind::from_db_str(&source_kind_raw).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            6,
            rusqlite::types::Type::Text,
            format!("invalid skill source_kind: {source_kind_raw}").into(),
        )
    })?;

    Ok(SavedAgentSkillRow {
        id: row.get(0)?,
        name: row.get(1)?,
        scope: scope_from_str(&row.get::<_, String>(2)?)?,
        project_id: row.get(3)?,
        skill_paths,
        del: row.get(5)?,
        source_kind,
        source_origin: row.get(7)?,
        source_url: row.get(8)?,
        managed_path: row.get(9)?,
        content_sha256: row.get(10)?,
        summary: row.get(11)?,
    })
}

fn scope_to_str(scope: &AgentSkillScope) -> &'static str {
    match scope {
        AgentSkillScope::Project => "project",
        AgentSkillScope::Global => "global",
    }
}

fn scope_from_str(value: &str) -> rusqlite::Result<AgentSkillScope> {
    match value {
        "project" => Ok(AgentSkillScope::Project),
        "global" => Ok(AgentSkillScope::Global),
        _ => Err(rusqlite::Error::InvalidQuery),
    }
}
