use std::collections::HashSet;

use rusqlite::{params, Connection};

use crate::types::skill_usage::{
    SkillUsageScene, SkillUsageStatRecord, TeamSkillBindingRankRecord,
};

pub const SKILL_USAGE_SCENE_LIMIT: i64 = 10;

pub struct SkillUsageRepository<'connection> {
    connection: &'connection Connection,
}

impl<'connection> SkillUsageRepository<'connection> {
    pub fn new(connection: &'connection Connection) -> Self {
        Self { connection }
    }

    pub fn record_usage_batch(
        &self,
        scene: SkillUsageScene,
        skill_names: &[String],
        used_at_ms: i64,
    ) -> rusqlite::Result<bool> {
        let mut seen = HashSet::new();
        let mut entries: Vec<(String, &str)> = Vec::new();
        for raw_name in skill_names {
            let trimmed = raw_name.trim();
            if trimmed.is_empty() {
                continue;
            }
            let key = trimmed.to_ascii_lowercase();
            if seen.insert(key.clone()) {
                entries.push((key, trimmed));
            }
        }
        if entries.is_empty() {
            return Ok(false);
        }

        let scene_str = scene.as_str();
        let transaction = self.connection.unchecked_transaction()?;
        {
            let mut upsert = transaction.prepare(
                "INSERT INTO skill_usage_stats (scene, skill_key, skill_name, usage_count, last_used_at)
                 VALUES (?1, ?2, ?3, 1, ?4)
                 ON CONFLICT(scene, skill_key) DO UPDATE SET
                     skill_name = excluded.skill_name,
                     usage_count = skill_usage_stats.usage_count + 1,
                     last_used_at = MAX(skill_usage_stats.last_used_at, excluded.last_used_at)",
            )?;
            for (skill_key, skill_name) in entries {
                upsert.execute(params![scene_str, skill_key, skill_name, used_at_ms])?;
            }
        }
        transaction.execute(
            "DELETE FROM skill_usage_stats
             WHERE scene = ?1
               AND skill_key NOT IN (
                   SELECT skill_key
                   FROM skill_usage_stats
                   WHERE scene = ?1
                   ORDER BY last_used_at DESC, skill_key ASC
                   LIMIT ?2
               )",
            params![scene_str, SKILL_USAGE_SCENE_LIMIT],
        )?;
        transaction.commit()?;
        Ok(true)
    }

    pub fn list_usage_stats(
        &self,
        scene: SkillUsageScene,
    ) -> rusqlite::Result<Vec<SkillUsageStatRecord>> {
        let mut statement = self.connection.prepare(
            "SELECT skill_key, skill_name, usage_count, last_used_at
             FROM skill_usage_stats
             WHERE scene = ?1
             ORDER BY usage_count DESC, last_used_at DESC, skill_key ASC
             LIMIT ?2",
        )?;
        let rows = statement
            .query_map(params![scene.as_str(), SKILL_USAGE_SCENE_LIMIT], |row| {
                Ok(SkillUsageStatRecord {
                    skill_key: row.get(0)?,
                    skill_name: row.get(1)?,
                    usage_count: row.get(2)?,
                    last_used_at: row.get(3)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn list_team_role_skill_rankings(
        &self,
    ) -> rusqlite::Result<Vec<TeamSkillBindingRankRecord>> {
        let mut statement = self.connection.prepare(
            "WITH member_skills AS (
                 SELECT
                     tms.member_id,
                     lower(trim(s.name)) AS skill_key,
                     MIN(s.id) AS min_skill_id,
                     MAX(CASE WHEN tms.requirement_kind = 'required' THEN 1 ELSE 0 END) AS is_required
                 FROM team_member_skills tms
                 JOIN team_members m ON m.id = tms.member_id
                 JOIN agent_teams t ON t.id = m.team_id
                 JOIN saved_agent_skills s ON s.id = tms.skill_id
                 WHERE t.del = 0
                   AND m.del = 0
                   AND s.del = 0
                   AND trim(s.name) != ''
                 GROUP BY tms.member_id, lower(trim(s.name))
             ),
             aggregated AS (
                 SELECT
                     skill_key,
                     MIN(min_skill_id) AS canonical_skill_id,
                     COUNT(*) AS member_count,
                     SUM(is_required) AS required_member_count
                 FROM member_skills
                 GROUP BY skill_key
             )
             SELECT
                 a.skill_key,
                 trim(s.name) AS skill_name,
                 a.member_count,
                 a.required_member_count
             FROM aggregated a
             JOIN saved_agent_skills s ON s.id = a.canonical_skill_id
             ORDER BY
                 a.member_count DESC,
                 a.required_member_count DESC,
                 a.skill_key ASC,
                 a.canonical_skill_id ASC",
        )?;
        let rows = statement
            .query_map([], |row| {
                Ok(TeamSkillBindingRankRecord {
                    skill_key: row.get(0)?,
                    skill_name: row.get(1)?,
                    member_count: row.get(2)?,
                    required_member_count: row.get(3)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }
}

#[cfg(test)]
#[path = "skill_usage_repository_tests.rs"]
mod tests;
