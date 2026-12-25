use std::collections::{HashMap, HashSet};

use rusqlite::{params, params_from_iter, Connection};

use super::agent_team_repository_helpers::current_unix_timestamp;
use super::workflow_node_codec::{decode_workflow_nodes, encode_workflow_nodes};
use crate::types::agent_team::WorkflowNodeMemberRef;
use crate::types::workflow::WorkflowRunStatsSummary;

pub(super) fn reassign_team_workflows(
    connection: &Connection,
    from_team_id: i64,
    to_team_id: i64,
) -> rusqlite::Result<usize> {
    let now = current_unix_timestamp(connection)?;
    let mut statement = connection.prepare(
        "SELECT id, nodes_json FROM workflow_definitions WHERE del = 0 AND default_team_id = ?1",
    )?;
    let rows = statement
        .query_map(params![from_team_id], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut updated = 0_usize;
    for (wf_id, nodes_json) in rows {
        let mut nodes = decode_workflow_nodes(&nodes_json)?;
        for node in &mut nodes {
            node.team_member_id = None;
        }
        let updated_json = encode_workflow_nodes(&nodes)?;
        updated += connection.execute(
            "UPDATE workflow_definitions SET default_team_id = ?1, nodes_json = ?2, updated_at = ?3 WHERE id = ?4",
            params![to_team_id, updated_json, now, wf_id],
        )?;
    }
    Ok(updated)
}

pub(super) fn list_workflow_refs_using_member(
    connection: &Connection,
    team_id: i64,
    member_id: i64,
) -> rusqlite::Result<Vec<WorkflowNodeMemberRef>> {
    let mut statement = connection.prepare(
        "SELECT id, name, nodes_json
         FROM workflow_definitions
         WHERE del = 0 AND default_team_id = ?1
         ORDER BY is_default DESC, id ASC",
    )?;
    let rows = statement
        .query_map(params![team_id], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut refs = Vec::new();
    for (wf_id, wf_name, nodes_json) in rows {
        let nodes = decode_workflow_nodes(&nodes_json)?;
        for node in nodes {
            if node.team_member_id == Some(member_id) {
                refs.push(WorkflowNodeMemberRef {
                    workflow_id: wf_id,
                    workflow_name: wf_name.clone(),
                    node_id: node.id,
                    node_name: node.name,
                });
            }
        }
    }
    Ok(refs)
}

pub(super) fn clear_removed_member_references(
    connection: &Connection,
    team_id: i64,
    active_member_ids: &[i64],
) -> rusqlite::Result<usize> {
    let active_set: HashSet<i64> = active_member_ids.iter().copied().collect();
    let now = current_unix_timestamp(connection)?;
    let mut statement = connection.prepare(
        "SELECT id, nodes_json FROM workflow_definitions WHERE del = 0 AND default_team_id = ?1",
    )?;
    let rows = statement
        .query_map(params![team_id], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut updated = 0_usize;
    for (wf_id, nodes_json) in rows {
        let mut nodes = decode_workflow_nodes(&nodes_json)?;
        let mut changed = false;
        for node in &mut nodes {
            if let Some(member_id) = node.team_member_id {
                if !active_set.contains(&member_id) {
                    node.team_member_id = None;
                    changed = true;
                }
            }
        }
        if changed {
            let updated_json = encode_workflow_nodes(&nodes)?;
            updated += connection.execute(
                "UPDATE workflow_definitions SET nodes_json = ?1, updated_at = ?2 WHERE id = ?3",
                params![updated_json, now, wf_id],
            )?;
        }
    }
    Ok(updated)
}

pub(super) fn load_bound_projects_for_workflows(
    connection: &Connection,
    workflow_ids: &[i64],
) -> rusqlite::Result<HashMap<i64, Vec<String>>> {
    let mut grouped: HashMap<i64, Vec<String>> = HashMap::new();
    if workflow_ids.is_empty() {
        return Ok(grouped);
    }
    let placeholders = vec!["?"; workflow_ids.len()].join(", ");
    let sql = format!(
        "SELECT default_workflow_id, name
         FROM projects
         WHERE default_workflow_id IN ({placeholders}) AND removed_at IS NULL
         ORDER BY id ASC"
    );
    let mut statement = connection.prepare(&sql)?;
    let mut rows = statement.query(params_from_iter(workflow_ids.iter().copied()))?;
    while let Some(row) = rows.next()? {
        let wf_id: i64 = row.get(0)?;
        let name: String = row.get(1)?;
        grouped.entry(wf_id).or_default().push(name);
    }
    Ok(grouped)
}

pub(super) fn list_workflow_names_using_team(
    connection: &Connection,
    team_id: i64,
) -> rusqlite::Result<Vec<String>> {
    let mut statement = connection.prepare(
        "SELECT name FROM workflow_definitions WHERE del = 0 AND default_team_id = ?1 ORDER BY is_default DESC, id ASC",
    )?;
    let rows = statement
        .query_map(params![team_id], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub(super) fn list_bound_project_names(
    connection: &Connection,
    workflow_id: i64,
) -> rusqlite::Result<Vec<String>> {
    let mut statement = connection
        .prepare("SELECT name FROM projects WHERE default_workflow_id = ?1 AND removed_at IS NULL ORDER BY id ASC")?;
    let rows = statement
        .query_map(params![workflow_id], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub(super) fn list_bound_label_names(
    connection: &Connection,
    workflow_id: i64,
) -> rusqlite::Result<Vec<String>> {
    let mut statement = connection.prepare(
        "SELECT l.name
         FROM label_workflows AS lw
         INNER JOIN project_labels AS l ON l.id = lw.label_id
         WHERE lw.workflow_id = ?1 AND l.del = 0
         ORDER BY l.id ASC",
    )?;
    let rows = statement
        .query_map(params![workflow_id], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub(super) fn load_run_stats_for_workflows(
    connection: &Connection,
    workflow_ids: &[i64],
) -> rusqlite::Result<HashMap<i64, WorkflowRunStatsSummary>> {
    let mut stats_by_wf: HashMap<i64, WorkflowRunStatsSummary> = HashMap::new();
    if workflow_ids.is_empty() {
        return Ok(stats_by_wf);
    }
    for &wf_id in workflow_ids {
        stats_by_wf.entry(wf_id).or_default();
    }

    let placeholders = vec!["?"; workflow_ids.len()].join(", ");
    let runs_sql = format!(
        "SELECT
             workflow_definition_id,
             COUNT(*),
             SUM(CASE WHEN status IN ('running', 'waiting_approval') THEN 1 ELSE 0 END),
             SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END),
             SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END)
         FROM workflow_runs
         WHERE workflow_definition_id IN ({placeholders})
         GROUP BY workflow_definition_id"
    );
    let mut stmt = connection.prepare(&runs_sql)?;
    let mut rows = stmt.query(params_from_iter(workflow_ids.iter().copied()))?;
    while let Some(row) = rows.next()? {
        let wf_id: i64 = row.get(0)?;
        let run_total: i64 = row.get(1)?;
        let run_active: i64 = row.get(2)?;
        let completed_count: i64 = row.get(3)?;
        let failed_count: i64 = row.get(4)?;
        let terminal_count = completed_count + failed_count;
        let success_rate = if terminal_count == 0 {
            None
        } else {
            Some((completed_count as f64 * 100.0 / terminal_count as f64).round() as i64)
        };
        let entry = stats_by_wf.entry(wf_id).or_default();
        entry.run_total = run_total;
        entry.run_active = run_active;
        entry.success_rate = success_rate;
    }

    let evals_sql = format!(
        "SELECT workflow_definition_id, CAST(ROUND(AVG(total_score)) AS INTEGER)
         FROM workflow_run_evals
         WHERE workflow_definition_id IN ({placeholders})
         GROUP BY workflow_definition_id"
    );
    let mut stmt = connection.prepare(&evals_sql)?;
    let mut rows = stmt.query(params_from_iter(workflow_ids.iter().copied()))?;
    while let Some(row) = rows.next()? {
        let wf_id: i64 = row.get(0)?;
        let avg_score: i64 = row.get(1)?;
        stats_by_wf.entry(wf_id).or_default().avg_score = Some(avg_score);
    }

    Ok(stats_by_wf)
}
