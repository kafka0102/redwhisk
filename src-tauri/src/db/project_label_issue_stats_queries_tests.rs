use rusqlite::params;

use super::load_issue_stats_for_labels;
use crate::db::connection::{Database, DatabaseConfig};
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::types::project_label::ProjectLabelIssueStats;

fn setup_db() -> (tempfile::TempDir, Database, i64) {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let database = DatabaseConfig::new(temp_dir.path())
        .open()
        .expect("database");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrations");
    let project_id = ProjectRepository::new(&database.connection)
        .insert("repo-a", "/tmp/repo-a")
        .expect("project")
        .id;
    (temp_dir, database, project_id)
}

fn insert_issue(
    database: &Database,
    project_id: i64,
    number: i64,
    status: &str,
    label_ids_json: &str,
    del: i64,
) {
    database
        .connection
        .execute(
            "INSERT INTO issues (
                project_id, number, title, description, status, label_ids, created_at, updated_at, del
             ) VALUES (?1, ?2, ?3, '', ?4, ?5, 1, 1, ?6)",
            params![
                project_id,
                number,
                format!("Issue {number}"),
                status,
                label_ids_json,
                del
            ],
        )
        .expect("insert issue");
}

#[test]
fn empty_label_ids_returns_empty_map_without_querying_issues() {
    let connection = rusqlite::Connection::open_in_memory().expect("in memory db");
    let stats = load_issue_stats_for_labels(&connection, &[]).expect("empty input succeeds");
    assert!(stats.is_empty());
}

#[test]
fn targets_without_matching_issues_return_zero_stats() {
    let (_temp_dir, database, project_id) = setup_db();
    insert_issue(&database, project_id, 1, "running", "[99]", 0);

    let stats = load_issue_stats_for_labels(&database.connection, &[10, 20])
        .expect("load stats for unmatched labels");

    assert_eq!(stats.len(), 2);
    assert_eq!(stats.get(&10), Some(&ProjectLabelIssueStats::default()));
    assert_eq!(stats.get(&20), Some(&ProjectLabelIssueStats::default()));
    assert!(!stats.contains_key(&99));
}

#[test]
fn aggregates_all_statuses_and_excludes_soft_deleted_issues() {
    let (_temp_dir, database, project_id) = setup_db();
    insert_issue(&database, project_id, 1, "planning", "[1]", 0);
    insert_issue(&database, project_id, 2, "backlog", "[1]", 0);
    insert_issue(&database, project_id, 3, "running", "[1]", 0);
    insert_issue(&database, project_id, 4, "review", "[1]", 0);
    insert_issue(&database, project_id, 5, "blocked", "[1]", 0);
    insert_issue(&database, project_id, 6, "completed", "[1]", 0);
    insert_issue(&database, project_id, 7, "cancelled", "[1]", 0);
    insert_issue(&database, project_id, 8, "running", "[1]", 1);

    let stats = load_issue_stats_for_labels(&database.connection, &[1]).expect("load stats");

    assert_eq!(
        stats.get(&1),
        Some(&ProjectLabelIssueStats {
            total: 7,
            open: 5,
            running: 1,
        })
    );
}

#[test]
fn deduplicates_repeated_label_ids_within_single_issue() {
    let (_temp_dir, database, project_id) = setup_db();
    insert_issue(&database, project_id, 1, "running", "[1, 1, 2, 1, 99]", 0);

    let stats =
        load_issue_stats_for_labels(&database.connection, &[1, 2, 1]).expect("load deduped stats");

    assert_eq!(stats.len(), 2);
    assert_eq!(
        stats.get(&1),
        Some(&ProjectLabelIssueStats {
            total: 1,
            open: 1,
            running: 1,
        })
    );
    assert_eq!(
        stats.get(&2),
        Some(&ProjectLabelIssueStats {
            total: 1,
            open: 1,
            running: 1,
        })
    );
    assert!(!stats.contains_key(&99));
}

#[test]
fn skips_malformed_json_and_empty_label_arrays_safely() {
    let (_temp_dir, database, project_id) = setup_db();
    insert_issue(&database, project_id, 1, "running", "", 0);
    insert_issue(&database, project_id, 2, "running", "[]", 0);
    insert_issue(&database, project_id, 3, "running", "not-json", 0);
    insert_issue(&database, project_id, 4, "running", "{\"id\": 1}", 0);
    insert_issue(&database, project_id, 5, "review", "[1]", 0);

    let stats =
        load_issue_stats_for_labels(&database.connection, &[1]).expect("skip malformed json");

    assert_eq!(
        stats.get(&1),
        Some(&ProjectLabelIssueStats {
            total: 1,
            open: 1,
            running: 0,
        })
    );
}

#[test]
fn excludes_non_target_labels_and_keeps_per_label_counts_isolated() {
    let (_temp_dir, database, project_id) = setup_db();
    insert_issue(&database, project_id, 1, "running", "[1, 2, 3]", 0);
    insert_issue(&database, project_id, 2, "completed", "[2, 3]", 0);
    insert_issue(&database, project_id, 3, "cancelled", "[3]", 0);
    insert_issue(&database, project_id, 4, "backlog", "[4]", 0);

    let stats =
        load_issue_stats_for_labels(&database.connection, &[1, 2]).expect("load isolated stats");

    assert_eq!(stats.len(), 2);
    assert_eq!(
        stats.get(&1),
        Some(&ProjectLabelIssueStats {
            total: 1,
            open: 1,
            running: 1,
        })
    );
    assert_eq!(
        stats.get(&2),
        Some(&ProjectLabelIssueStats {
            total: 2,
            open: 1,
            running: 1,
        })
    );
    assert!(!stats.contains_key(&3));
    assert!(!stats.contains_key(&4));
}
