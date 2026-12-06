use std::fs;

use rusqlite::params;
use tempfile::tempdir;

use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::issue::IssueService;
use crate::types::issue::DeleteIssueInput;

#[test]
fn delete_issue_cleans_runtime_log_paths_and_session_attachments() {
    let temp = tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let database = DatabaseConfig::new(&data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");

    database
        .connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', '/tmp/repo', 1, 1)",
            [],
        )
        .expect("insert project");
    database
        .connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               101, 'Codex', 'codex', 'codex', 'project', 1, 'full-access', 1,
               '', '', 0, 'json', 1
             )",
            [],
        )
        .expect("insert profile");
    database
        .connection
        .execute(
            "INSERT INTO issues (id, project_id, title, description, status, label_ids, created_at, updated_at, del)
             VALUES (77, 1, 'Issue 77', '', 'completed', '[]', 1, 1, 0)",
            [],
        )
        .expect("insert issue");

    let archive_path = data_dir
        .join("session-logs")
        .join("archive")
        .join("project-1")
        .join("archive-77.log");
    let replay_path = data_dir
        .join("session-logs")
        .join("replay")
        .join("project-1")
        .join("replay-77.jsonl");
    let legacy_log_path = data_dir
        .join("session-logs")
        .join("archive")
        .join("project-1")
        .join("archive-77-old.log");
    let legacy_replay_path = data_dir
        .join("session-logs")
        .join("replay")
        .join("project-1")
        .join("replay-77-old.jsonl");
    let att_file = data_dir
        .join("agent-attachments")
        .join("770")
        .join("shot.png");
    let legacy_att_file = data_dir
        .join("agent-attachments")
        .join("769")
        .join("old.png");
    let other_att = data_dir
        .join("agent-attachments")
        .join("771")
        .join("keep.png");

    for path in [
        &archive_path,
        &replay_path,
        &legacy_log_path,
        &legacy_replay_path,
        &att_file,
        &legacy_att_file,
        &other_att,
    ] {
        fs::create_dir_all(path.parent().expect("parent")).expect("create dir");
        fs::write(path, b"content").expect("write");
    }

    database
        .connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, issue_id, title, agent_profile_id, provider_session_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot,
               workspace_mode, target_branch, workspace_branch, workspace_path,
               origin_branch, worktree_owner, log_path, runtime_log_path, number,
               list_inserted_at, last_active_at, started_at, closed_at, del
             ) VALUES (
               769, 1, 77, NULL, 101, 'p-769',
               'closed', 'none', '/tmp/repo', 'codex', '',
               'current_branch', NULL, NULL, NULL,
               NULL, 'external', ?1, ?2, 1,
               1, 2, 1, 3, 1
             )",
            params![
                legacy_log_path.to_string_lossy().to_string(),
                legacy_replay_path.to_string_lossy().to_string(),
            ],
        )
        .expect("insert legacy session");

    database
        .connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, issue_id, title, agent_profile_id, provider_session_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot,
               workspace_mode, target_branch, workspace_branch, workspace_path,
               origin_branch, worktree_owner, log_path, runtime_log_path, number,
               list_inserted_at, last_active_at, started_at, closed_at, del
             ) VALUES (
               770, 1, 77, NULL, 101, 'p-770',
               'closed', 'none', '/tmp/repo', 'codex', '',
               'current_branch', NULL, NULL, NULL,
               NULL, 'external', ?1, ?2, 2,
               1, 2, 1, 3, 0
             )",
            params![
                archive_path.to_string_lossy().to_string(),
                replay_path.to_string_lossy().to_string(),
            ],
        )
        .expect("insert session");

    let service = IssueService::new(
        IssueRepository::new(&database.connection),
        ProjectRepository::new(&database.connection),
    );
    let result = service
        .delete_issue(DeleteIssueInput {
            project_id: 1,
            issue_id: 77,
            sync_delete_host: false,
        })
        .expect("delete issue");

    assert_eq!(result.linked_session_id, Some(770));
    assert_eq!(
        result.linked_session_log_path.as_deref(),
        Some(archive_path.to_string_lossy().as_ref())
    );
    assert!(result.cleanup_session_ids.contains(&769));
    assert!(result.cleanup_session_ids.contains(&770));
    assert!(result
        .cleanup_session_log_paths
        .contains(&legacy_log_path.to_string_lossy().to_string()));
    assert!(
        !replay_path.exists(),
        "replay log must be cleaned on delete_issue"
    );
    assert!(
        !legacy_replay_path.exists(),
        "legacy session replay log must be cleaned on delete_issue"
    );
    assert!(
        !data_dir.join("agent-attachments").join("770").exists(),
        "session attachments dir must be cleaned on delete_issue"
    );
    assert!(
        !data_dir.join("agent-attachments").join("769").exists(),
        "legacy session attachments dir must be cleaned on delete_issue"
    );
    assert!(other_att.is_file(), "unrelated attachments must remain");
}
