use std::path::Path;
use std::process::Command;

use super::service::IssueService;
use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_label_links_repository::ProjectLabelLinksRepository;
use crate::db::project_label_repository::ProjectLabelRepository;
use crate::db::project_repository::ProjectRepository;
use crate::db::workflow_repository::WorkflowRepository;
use crate::features::project::ProjectService;
use crate::types::issue::CreateIssueInput;
use crate::types::project::{CreateProjectInput, ProjectWorktreeLocation};
use crate::types::project_label::ProjectLabelScope;

fn setup_issue_label_db(root: &Path) -> (rusqlite::Connection, i64) {
    let repo_dir = root.join("repo");
    std::fs::create_dir_all(&repo_dir).expect("repo dir");
    for args in [
        vec!["init"],
        vec!["config", "user.name", "Test"],
        vec!["config", "user.email", "test@redwhisk.local"],
        vec!["commit", "--allow-empty", "-m", "init"],
    ] {
        let status = Command::new("git")
            .args(&args)
            .current_dir(&repo_dir)
            .status()
            .expect("git");
        assert!(status.success());
    }

    let data_dir = root.join("data");
    std::fs::create_dir_all(&data_dir).expect("data dir");
    let project = ProjectService::create_project_in_data_dir(
        &data_dir,
        CreateProjectInput {
            name: "label-links-demo".to_string(),
            repo_path: repo_dir.to_string_lossy().to_string(),
            worktree_location: ProjectWorktreeLocation::RepoSibling,
            worktree_setup_command: String::new(),
            ..Default::default()
        },
    )
    .expect("create project");
    let db = DatabaseConfig::new(&data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");
    (db.connection, project.id)
}

#[test]
fn issue_labels_hydrate_ordered_workflow_ids_and_skill_ids() {
    let temp = tempfile::tempdir().expect("temp dir");
    let (conn, project_id) = setup_issue_label_db(temp.path());

    conn.execute(
        "INSERT INTO saved_agent_skills (id, name, scope, project_id, skill_paths_json, del, created_at, updated_at)
         VALUES
           (301, 'tdd', 'global', NULL, '[]', 0, 1, 1),
           (302, 'code-review', 'global', NULL, '[]', 0, 1, 1)",
        [],
    )
    .expect("insert skills");

    let workflows = WorkflowRepository::new(&conn)
        .list_workflows()
        .expect("list workflows");
    assert!(workflows.len() >= 2);
    // 故意使用逆序，确保排序由 sort_order 决定而非 id 升序
    let expected_workflow_ids = vec![workflows[1].id, workflows[0].id];
    let expected_skill_ids = vec![302, 301];

    let label = ProjectLabelRepository::new(&conn)
        .save_label(
            None,
            "feature-wf",
            &ProjectLabelScope::Global,
            None,
            "#2563eb",
            None,
        )
        .expect("save label");
    let recomputed_skill = ProjectLabelLinksRepository::new(&conn)
        .replace_label_links(label.id, &expected_workflow_ids, &expected_skill_ids)
        .expect("replace label links");
    assert_eq!(recomputed_skill.as_deref(), Some("code-review"));

    let service = IssueService::new(IssueRepository::new(&conn), ProjectRepository::new(&conn));
    let created = service
        .create_issue(CreateIssueInput {
            project_id,
            title: "Hydrate label links".to_string(),
            description: String::new(),
            attachments: Vec::new(),
            label_ids: vec![label.id],
            status: None,
        })
        .expect("create issue");

    assert_eq!(created.labels.len(), 1);
    assert_eq!(created.labels[0].id, label.id);
    assert_eq!(created.labels[0].workflow_ids, expected_workflow_ids);
    assert_eq!(created.labels[0].skill_ids, expected_skill_ids);
    assert_eq!(
        created.labels[0].workflow_skill.as_deref(),
        Some("code-review")
    );

    let listed = service.list_issues(project_id).expect("list issues");
    assert_eq!(listed.issues.len(), 1);
    assert_eq!(listed.issues[0].labels.len(), 1);
    assert_eq!(
        listed.issues[0].labels[0].workflow_ids,
        expected_workflow_ids
    );
    assert_eq!(listed.issues[0].labels[0].skill_ids, expected_skill_ids);
}
