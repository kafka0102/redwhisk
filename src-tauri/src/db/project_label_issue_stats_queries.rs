use std::collections::{HashMap, HashSet};

use rusqlite::Connection;

use crate::types::project_label::ProjectLabelIssueStats;

/// Batch-load read-only issue counts for the requested project labels.
///
/// Aggregates non-deleted issues (`del = 0`) whose `label_ids` JSON array contains
/// any target label ID, deduplicating repeated IDs within each issue and skipping
/// empty or malformed JSON values without failing the query.
pub fn load_issue_stats_for_labels(
    connection: &Connection,
    label_ids: &[i64],
) -> rusqlite::Result<HashMap<i64, ProjectLabelIssueStats>> {
    if label_ids.is_empty() {
        return Ok(HashMap::new());
    }

    let mut stats: HashMap<i64, ProjectLabelIssueStats> = HashMap::with_capacity(label_ids.len());
    for &label_id in label_ids {
        stats.entry(label_id).or_default();
    }

    let mut stmt = connection.prepare(
        "SELECT status, label_ids
         FROM issues
         WHERE del = 0 AND label_ids != '[]' AND label_ids != ''",
    )?;
    let mut rows = stmt.query([])?;
    let mut seen_in_issue: HashSet<i64> = HashSet::new();

    while let Some(row) = rows.next()? {
        let status: String = row.get(0)?;
        let raw_label_ids: String = row.get(1)?;
        let Ok(parsed_ids) = serde_json::from_str::<Vec<i64>>(&raw_label_ids) else {
            continue;
        };

        let is_open = status != "completed" && status != "cancelled";
        let is_running = status == "running";

        seen_in_issue.clear();
        for label_id in parsed_ids {
            if !seen_in_issue.insert(label_id) {
                continue;
            }
            if let Some(entry) = stats.get_mut(&label_id) {
                entry.total += 1;
                if is_open {
                    entry.open += 1;
                }
                if is_running {
                    entry.running += 1;
                }
            }
        }
    }

    Ok(stats)
}

#[cfg(test)]
#[path = "project_label_issue_stats_queries_tests.rs"]
mod project_label_issue_stats_queries_tests;
