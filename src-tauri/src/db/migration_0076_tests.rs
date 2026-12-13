use rusqlite::{params, Connection};

use crate::db::migrations::MigrationRunner;

const MIGRATION_0076_VERSION: &str = "0076_agent_teams_workflows_and_multi_link_labels";

fn open_db_before_0076() -> Connection {
    let connection = Connection::open_in_memory().expect("open memory db");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::runner_skipping(&[MIGRATION_0076_VERSION])
        .run(&connection)
        .expect("run migrations before 0076");
    connection
}

fn open_db_with_all_migrations() -> Connection {
    let connection = Connection::open_in_memory().expect("open memory db");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
    connection
}

fn seed_project(connection: &Connection, id: i64, name: &str, repo_path: &str) {
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (?1, ?2, ?3, 1, 1)",
            params![id, name, repo_path],
        )
        .expect("insert project");
}

#[test]
fn migration_0076_seeds_default_team_and_three_workflows_on_empty_db() {
    let connection = open_db_with_all_migrations();

    let applied: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM schema_migrations WHERE version = ?1",
            params![MIGRATION_0076_VERSION],
            |row| row.get(0),
        )
        .expect("query schema_migrations");
    assert_eq!(applied, 1, "migration 0076 should be recorded");

    let (team_id, team_name, is_default, enable_leader, leader_member_id, max_rounds): (
        i64,
        String,
        i64,
        i64,
        Option<i64>,
        i64,
    ) = connection
        .query_row(
            "SELECT id, name, is_default, enable_leader, leader_member_id, max_dispatch_rounds
             FROM agent_teams WHERE del = 0",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            },
        )
        .expect("query seeded default team");
    assert_eq!(team_name, "默认研发小队");
    assert_eq!(is_default, 1);
    assert_eq!(enable_leader, 1);
    assert_eq!(max_rounds, 6);

    let mut stmt = connection
        .prepare("SELECT id, name FROM team_members WHERE team_id = ?1 AND del = 0 ORDER BY sort_order ASC, id ASC")
        .expect("prepare member query");
    let members: Vec<(i64, String)> = stmt
        .query_map(params![team_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .expect("map members")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect members");
    assert_eq!(
        members.iter().map(|m| m.1.as_str()).collect::<Vec<_>>(),
        vec!["需求澄清", "开发实现", "Code Review", "集成测试"]
    );
    assert_eq!(leader_member_id, Some(members[0].0));

    let mut wf_stmt = connection
        .prepare("SELECT name, default_team_id, template_key, is_default, nodes_json FROM workflow_definitions WHERE del = 0 ORDER BY id ASC")
        .expect("prepare workflow query");
    let workflows: Vec<(String, i64, Option<String>, i64, String)> = wf_stmt
        .query_map([], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
            ))
        })
        .expect("map workflows")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect workflows");
    assert_eq!(workflows.len(), 3);
    assert_eq!(workflows[0].0, "标准研发交付");
    assert_eq!(workflows[0].1, team_id);
    assert_eq!(workflows[0].2.as_deref(), Some("fullstack"));
    assert_eq!(workflows[0].3, 1);
    assert_eq!(workflows[1].0, "Bug 快速修复");
    assert_eq!(workflows[1].2.as_deref(), Some("bugfix"));
    assert_eq!(workflows[1].3, 0);
    assert_eq!(workflows[2].0, "单步直出");
    assert_eq!(workflows[2].2.as_deref(), Some("single"));
    assert_eq!(workflows[2].3, 0);

    for (_, _, _, _, nodes_json) in workflows {
        let nodes: serde_json::Value =
            serde_json::from_str(&nodes_json).expect("valid workflow nodes_json");
        let array = nodes.as_array().expect("nodes array");
        assert!(!array.is_empty());
        for node in array {
            assert_eq!(node.get("maxReworks").and_then(|v| v.as_i64()), Some(1));
            assert!(node.get("stage").is_none());
            assert!(node.get("issueStatus").is_none());
            let node_type = node
                .get("nodeType")
                .and_then(|v| v.as_str())
                .expect("nodeType");
            assert!(
                matches!(node_type, "interactive" | "agent" | "script" | "approval"),
                "unexpected nodeType {node_type}"
            );
        }
    }
}

#[test]
fn migration_0076_merges_duplicate_labels_remaps_issue_label_ids_and_backfills_skills() {
    let connection = open_db_before_0076();
    seed_project(&connection, 10, "Demo", "/tmp/demo-0076");

    connection
        .execute(
            "INSERT INTO saved_agent_skills (id, name, scope, project_id, skill_paths_json, del, created_at, updated_at)
             VALUES (101, 'TDD', 'global', NULL, '[]', 0, 1, 1)",
            [],
        )
        .expect("insert skill");

    connection
        .execute(
            "INSERT INTO project_labels (id, scope, project_id, name, color, workflow_skill, created_at, updated_at, del)
             VALUES
               (1, 'global', NULL, 'Bug', '#ef4444', 'tdd', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 0),
               (2, 'project', 10, 'bug', '#f97316', 'review', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 0),
               (3, 'project', 10, 'Chore', '#3b82f6', NULL, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 0)",
            [],
        )
        .expect("insert legacy labels");

    connection
        .execute(
            "INSERT INTO issues (id, project_id, number, title, description, status, label_ids, created_at, updated_at, del)
             VALUES
               (1, 10, 1, 'Issue A', '', 'planning', '[2, 1, 2, 3]', 1, 1, 0),
               (2, 10, 2, 'Issue B', '', 'planning', '[]', 1, 1, 0)",
            [],
        )
        .expect("insert issues");

    MigrationRunner::default()
        .run(&connection)
        .expect("run migration 0076");

    let query_label = |id: i64| -> (String, Option<i64>, i64) {
        connection
            .query_row(
                "SELECT scope, project_id, del FROM project_labels WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .expect("query label")
    };
    assert_eq!(query_label(1), ("global".to_string(), None, 0));
    assert_eq!(
        query_label(2).2,
        1,
        "duplicate project label must be soft deleted"
    );
    assert_eq!(query_label(3), ("global".to_string(), None, 0));

    let query_issue_labels = |id: i64| -> String {
        connection
            .query_row(
                "SELECT label_ids FROM issues WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .expect("query issue label_ids")
    };
    assert_eq!(query_issue_labels(1), "[1,3]");
    assert_eq!(query_issue_labels(2), "[]");

    let skill_link: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM label_skills WHERE label_id = 1 AND skill_id = 101 AND sort_order = 0",
            [],
            |row| row.get(0),
        )
        .expect("query backfilled label_skills");
    assert_eq!(skill_link, 1);

    let dup_insert = connection.execute(
        "INSERT INTO project_labels (scope, project_id, name, color, created_at, updated_at, del)
         VALUES ('global', NULL, 'BUG', '#000000', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 0)",
        [],
    );
    assert!(
        dup_insert.is_err(),
        "case-insensitive duplicate active label must violate idx_project_labels_global_unique_name"
    );
}

#[test]
fn migration_0076_binds_preferred_non_deepseek_profile_and_is_idempotent() {
    let connection = open_db_before_0076();
    connection
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, enabled, del)
             VALUES
               (10, 'DeepSeek', 'deepseek', 'deepseek', 'global', NULL, 1, 0),
               (11, 'Disabled Claude', 'claude', 'claude', 'global', NULL, 0, 0),
               (12, 'Codex', 'codex', 'codex', 'global', NULL, 1, 0),
               (13, 'Claude', 'claude', 'claude', 'global', NULL, 1, 0)",
            [],
        )
        .expect("insert profiles");

    MigrationRunner::default()
        .run(&connection)
        .expect("run migration 0076");

    let mut stmt = connection
        .prepare(
            "SELECT name, agent_profile_id FROM team_members WHERE del = 0 ORDER BY sort_order ASC",
        )
        .expect("prepare members");
    let bindings: Vec<(String, Option<i64>)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .expect("map bindings")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect bindings");

    assert_eq!(bindings.len(), 4);
    for (_, profile_id) in &bindings {
        assert_ne!(*profile_id, Some(10), "deepseek must never be bound");
        assert_ne!(
            *profile_id,
            Some(11),
            "disabled profile must never be bound"
        );
    }
    assert_eq!(bindings[0].1, Some(13));
    assert_eq!(bindings[1].1, Some(12));

    let runner = MigrationRunner::default();
    runner
        .run(&connection)
        .expect("re-run migrations idempotently");
    let team_count: i64 = connection
        .query_row("SELECT COUNT(*) FROM agent_teams WHERE del = 0", [], |r| {
            r.get(0)
        })
        .expect("count teams");
    let workflow_count: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM workflow_definitions WHERE del = 0",
            [],
            |r| r.get(0),
        )
        .expect("count workflows");
    assert_eq!(team_count, 1);
    assert_eq!(workflow_count, 3);
}

#[test]
fn migration_0076_enforces_constraints_and_projects_default_workflow_set_null() {
    let connection = open_db_with_all_migrations();
    seed_project(&connection, 20, "Proj", "/tmp/proj-0076");

    let default_wf_id: i64 = connection
        .query_row(
            "SELECT id FROM workflow_definitions WHERE is_default = 1 AND del = 0",
            [],
            |row| row.get(0),
        )
        .expect("query default workflow");

    connection
        .execute(
            "UPDATE projects SET default_workflow_id = ?1 WHERE id = 20",
            params![default_wf_id],
        )
        .expect("set project default_workflow_id");

    connection
        .execute(
            "DELETE FROM workflow_definitions WHERE id = ?1",
            params![default_wf_id],
        )
        .expect("delete workflow definition");

    let after_delete: Option<i64> = connection
        .query_row(
            "SELECT default_workflow_id FROM projects WHERE id = 20",
            [],
            |row| row.get(0),
        )
        .expect("query project default_workflow_id after delete");
    assert_eq!(after_delete, None);

    let bad_permission = connection.execute(
        "INSERT INTO team_members (team_id, name, abbr, avatar_color, tool_permission, created_at, updated_at)
         SELECT id, 'Bad', 'B', '#2563eb', 'admin', 1, 1 FROM agent_teams WHERE del = 0 LIMIT 1",
        [],
    );
    assert!(
        bad_permission.is_err(),
        "invalid tool_permission must fail CHECK"
    );
}
