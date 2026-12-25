use std::collections::{HashMap, HashSet};

use rusqlite::{params_from_iter, Connection};

/// Batch-load active reference counts for saved agent skills.
///
/// Matches `get_saved_agent_skill_delete_impact` semantics:
/// - Active label refs (`project_labels.del = 0`) matching `label_skills.skill_id`
///   or `lower(project_labels.workflow_skill) = lower(skill_name)`, deduplicated by `l.name`.
/// - Active team member refs (`team_members.del = 0 AND agent_teams.del = 0`)
///   matching `team_member_skills.skill_id`, deduplicated by `(team_id, member_id)`.
pub fn load_ref_counts_for_skills(
    connection: &Connection,
    skills: &[(i64, &str)],
) -> rusqlite::Result<HashMap<i64, i64>> {
    if skills.is_empty() {
        return Ok(HashMap::new());
    }

    let mut counts: HashMap<i64, i64> = HashMap::with_capacity(skills.len());
    let mut seen_ids: HashSet<i64> = HashSet::with_capacity(skills.len());
    let mut skill_ids: Vec<i64> = Vec::with_capacity(skills.len());
    let mut ids_by_lower_name: HashMap<String, Vec<i64>> = HashMap::new();
    let mut label_names_by_skill: HashMap<i64, HashSet<String>> = HashMap::new();

    for &(skill_id, skill_name) in skills {
        counts.entry(skill_id).or_insert(0);
        if seen_ids.insert(skill_id) {
            skill_ids.push(skill_id);
            let lower_name = skill_name.to_ascii_lowercase();
            ids_by_lower_name
                .entry(lower_name)
                .or_default()
                .push(skill_id);
        }
    }

    let id_placeholders = vec!["?"; skill_ids.len()].join(", ");

    let label_links_sql = format!(
        "SELECT ls.skill_id, l.name
         FROM label_skills AS ls
         INNER JOIN project_labels AS l ON l.id = ls.label_id
         WHERE l.del = 0 AND ls.skill_id IN ({id_placeholders})"
    );
    let mut stmt = connection.prepare(&label_links_sql)?;
    let mut rows = stmt.query(params_from_iter(skill_ids.iter().copied()))?;
    while let Some(row) = rows.next()? {
        let skill_id: i64 = row.get(0)?;
        let label_name: String = row.get(1)?;
        label_names_by_skill
            .entry(skill_id)
            .or_default()
            .insert(label_name);
    }

    let lower_names: Vec<&str> = ids_by_lower_name.keys().map(String::as_str).collect();
    let name_placeholders = vec!["?"; lower_names.len()].join(", ");
    let workflow_skill_sql = format!(
        "SELECT lower(l.workflow_skill), l.name
         FROM project_labels AS l
         WHERE l.del = 0
           AND l.workflow_skill IS NOT NULL
           AND lower(l.workflow_skill) IN ({name_placeholders})"
    );
    let mut stmt = connection.prepare(&workflow_skill_sql)?;
    let mut rows = stmt.query(params_from_iter(lower_names.iter().copied()))?;
    while let Some(row) = rows.next()? {
        let lower_skill_name: String = row.get(0)?;
        let label_name: String = row.get(1)?;
        if let Some(matching_ids) = ids_by_lower_name.get(&lower_skill_name) {
            for &skill_id in matching_ids {
                label_names_by_skill
                    .entry(skill_id)
                    .or_default()
                    .insert(label_name.clone());
            }
        }
    }

    for (skill_id, names) in label_names_by_skill {
        *counts.entry(skill_id).or_insert(0) += names.len() as i64;
    }

    let member_refs_sql = format!(
        "SELECT active_refs.skill_id, COUNT(*)
         FROM (
             SELECT DISTINCT tms.skill_id, t.id, m.id
             FROM team_member_skills AS tms
             INNER JOIN team_members AS m ON m.id = tms.member_id
             INNER JOIN agent_teams AS t ON t.id = m.team_id
             WHERE tms.skill_id IN ({id_placeholders}) AND m.del = 0 AND t.del = 0
         ) AS active_refs
         GROUP BY active_refs.skill_id"
    );
    let mut stmt = connection.prepare(&member_refs_sql)?;
    let mut rows = stmt.query(params_from_iter(skill_ids.iter().copied()))?;
    while let Some(row) = rows.next()? {
        let skill_id: i64 = row.get(0)?;
        let member_count: i64 = row.get(1)?;
        *counts.entry(skill_id).or_insert(0) += member_count;
    }

    Ok(counts)
}

#[cfg(test)]
#[path = "saved_agent_skill_ref_queries_tests.rs"]
mod saved_agent_skill_ref_queries_tests;
