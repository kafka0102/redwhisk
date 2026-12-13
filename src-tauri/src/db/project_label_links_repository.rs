use std::collections::{HashMap, HashSet};

use rusqlite::{params, params_from_iter, Connection, OptionalExtension};

use super::agent_team_repository_helpers::with_savepoint;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct LabelLinkIds {
    pub workflow_ids: Vec<i64>,
    pub skill_ids: Vec<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct LabelDeleteImpactRow {
    pub workflow_names: Vec<String>,
    pub skill_names: Vec<String>,
}

pub struct ProjectLabelLinksRepository<'connection> {
    connection: &'connection Connection,
}

impl<'connection> ProjectLabelLinksRepository<'connection> {
    pub fn new(connection: &'connection Connection) -> Self {
        Self { connection }
    }

    pub fn get_label_links(&self, label_id: i64) -> rusqlite::Result<LabelLinkIds> {
        let mut links = self.get_links_for_labels(&[label_id])?;
        Ok(links.remove(&label_id).unwrap_or_default())
    }

    pub fn get_links_for_labels(
        &self,
        label_ids: &[i64],
    ) -> rusqlite::Result<HashMap<i64, LabelLinkIds>> {
        let mut grouped: HashMap<i64, LabelLinkIds> = HashMap::new();
        if label_ids.is_empty() {
            return Ok(grouped);
        }

        let placeholders = vec!["?"; label_ids.len()].join(", ");
        let wf_sql = format!(
            "SELECT lw.label_id, lw.workflow_id
             FROM label_workflows AS lw
             INNER JOIN workflow_definitions AS w ON w.id = lw.workflow_id
             WHERE w.del = 0 AND lw.label_id IN ({placeholders})
             ORDER BY lw.label_id ASC, lw.sort_order ASC, lw.workflow_id ASC"
        );
        let mut wf_stmt = self.connection.prepare(&wf_sql)?;
        let mut wf_rows = wf_stmt.query(params_from_iter(label_ids.iter().copied()))?;
        while let Some(row) = wf_rows.next()? {
            let label_id: i64 = row.get(0)?;
            let workflow_id: i64 = row.get(1)?;
            grouped
                .entry(label_id)
                .or_default()
                .workflow_ids
                .push(workflow_id);
        }

        let sk_sql = format!(
            "SELECT ls.label_id, ls.skill_id
             FROM label_skills AS ls
             INNER JOIN saved_agent_skills AS s ON s.id = ls.skill_id
             WHERE s.del = 0 AND ls.label_id IN ({placeholders})
             ORDER BY ls.label_id ASC, ls.sort_order ASC, ls.skill_id ASC"
        );
        let mut sk_stmt = self.connection.prepare(&sk_sql)?;
        let mut sk_rows = sk_stmt.query(params_from_iter(label_ids.iter().copied()))?;
        while let Some(row) = sk_rows.next()? {
            let label_id: i64 = row.get(0)?;
            let skill_id: i64 = row.get(1)?;
            grouped
                .entry(label_id)
                .or_default()
                .skill_ids
                .push(skill_id);
        }

        Ok(grouped)
    }

    pub fn replace_label_links(
        &self,
        label_id: i64,
        workflow_ids: &[i64],
        skill_ids: &[i64],
    ) -> rusqlite::Result<Option<String>> {
        with_savepoint(self.connection, "replace_label_links", || {
            self.connection.execute(
                "DELETE FROM label_workflows WHERE label_id = ?1",
                params![label_id],
            )?;
            self.connection.execute(
                "DELETE FROM label_skills WHERE label_id = ?1",
                params![label_id],
            )?;

            for (order, workflow_id) in dedup_preserving_order(workflow_ids).into_iter().enumerate()
            {
                self.connection.execute(
                    "INSERT INTO label_workflows (label_id, workflow_id, sort_order) VALUES (?1, ?2, ?3)",
                    params![label_id, workflow_id, order as i64],
                )?;
            }

            for (order, skill_id) in dedup_preserving_order(skill_ids).into_iter().enumerate() {
                self.connection.execute(
                    "INSERT INTO label_skills (label_id, skill_id, sort_order) VALUES (?1, ?2, ?3)",
                    params![label_id, skill_id, order as i64],
                )?;
            }

            self.recompute_label_workflow_skill(label_id)
        })
    }

    pub fn delete_links_for_label(&self, label_id: i64) -> rusqlite::Result<()> {
        self.connection.execute(
            "DELETE FROM label_workflows WHERE label_id = ?1",
            params![label_id],
        )?;
        self.connection.execute(
            "DELETE FROM label_skills WHERE label_id = ?1",
            params![label_id],
        )?;
        Ok(())
    }

    pub fn get_delete_impact(&self, label_id: i64) -> rusqlite::Result<LabelDeleteImpactRow> {
        let mut wf_stmt = self.connection.prepare(
            "SELECT w.name
             FROM label_workflows AS lw
             INNER JOIN workflow_definitions AS w ON w.id = lw.workflow_id
             WHERE lw.label_id = ?1 AND w.del = 0
             ORDER BY lw.sort_order ASC, w.id ASC",
        )?;
        let workflow_names = wf_stmt
            .query_map(params![label_id], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let mut sk_stmt = self.connection.prepare(
            "SELECT s.name
             FROM label_skills AS ls
             INNER JOIN saved_agent_skills AS s ON s.id = ls.skill_id
             WHERE ls.label_id = ?1 AND s.del = 0
             ORDER BY ls.sort_order ASC, s.id ASC",
        )?;
        let skill_names = sk_stmt
            .query_map(params![label_id], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        Ok(LabelDeleteImpactRow {
            workflow_names,
            skill_names,
        })
    }

    pub fn list_label_names_for_skill(
        &self,
        skill_id: i64,
        skill_name: &str,
    ) -> rusqlite::Result<Vec<String>> {
        let mut statement = self.connection.prepare(
            "SELECT DISTINCT l.name
             FROM project_labels AS l
             LEFT JOIN label_skills AS ls ON ls.label_id = l.id AND ls.skill_id = ?1
             WHERE l.del = 0
               AND (
                 ls.skill_id IS NOT NULL
                 OR (l.workflow_skill IS NOT NULL AND lower(l.workflow_skill) = lower(?2))
               )
             ORDER BY l.id ASC",
        )?;
        let rows = statement
            .query_map(params![skill_id, skill_name], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn remove_skill_links_and_recompute_workflow_skill(
        &self,
        skill_id: i64,
        skill_name: &str,
    ) -> rusqlite::Result<usize> {
        with_savepoint(self.connection, "remove_skill_label_links", || {
            let mut affected_stmt = self.connection.prepare(
                "SELECT DISTINCT l.id
                 FROM project_labels AS l
                 LEFT JOIN label_skills AS ls ON ls.label_id = l.id AND ls.skill_id = ?1
                 WHERE l.del = 0
                   AND (
                     ls.skill_id IS NOT NULL
                     OR (l.workflow_skill IS NOT NULL AND lower(l.workflow_skill) = lower(?2))
                   )",
            )?;
            let affected_label_ids = affected_stmt
                .query_map(params![skill_id, skill_name], |row| row.get::<_, i64>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;

            self.connection.execute(
                "DELETE FROM label_skills WHERE skill_id = ?1",
                params![skill_id],
            )?;

            for label_id in &affected_label_ids {
                self.recompute_label_workflow_skill(*label_id)?;
            }
            Ok(affected_label_ids.len())
        })
    }

    fn recompute_label_workflow_skill(&self, label_id: i64) -> rusqlite::Result<Option<String>> {
        let first_skill_name: Option<String> = self
            .connection
            .query_row(
                "SELECT s.name
                 FROM label_skills AS ls
                 INNER JOIN saved_agent_skills AS s ON s.id = ls.skill_id
                 WHERE ls.label_id = ?1 AND s.del = 0
                 ORDER BY ls.sort_order ASC, ls.skill_id ASC
                 LIMIT 1",
                params![label_id],
                |row| row.get(0),
            )
            .optional()?;
        self.connection.execute(
            "UPDATE project_labels
             SET workflow_skill = ?1,
                 updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
             WHERE id = ?2",
            params![first_skill_name, label_id],
        )?;
        Ok(first_skill_name)
    }
}

fn dedup_preserving_order(ids: &[i64]) -> Vec<i64> {
    let mut seen = HashSet::new();
    let mut result = Vec::with_capacity(ids.len());
    for id in ids {
        if seen.insert(*id) {
            result.push(*id);
        }
    }
    result
}

#[cfg(test)]
#[path = "project_label_links_repository_tests.rs"]
mod project_label_links_repository_tests;
