use rusqlite::Connection;

use super::service::SettingsService;
use crate::agent::command_detector::AgentCommandDetector;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::db::project_label_links_repository::ProjectLabelLinksRepository;
use crate::db::project_label_repository::ProjectLabelRepository;
use crate::db::project_repository::ProjectRepository;
use crate::db::saved_agent_skill_repository::SavedAgentSkillRepository;
use crate::db::workflow_repository::WorkflowRepository;
use crate::types::errors::CommandErrorCode;
use crate::types::project_label::{
    DeleteProjectLabelInput, GetProjectLabelDeleteImpactInput, ListProjectLabelsInput,
    ProjectLabelIssueStats, ProjectLabelScope, SaveProjectLabelInput,
};

#[derive(Default, Clone)]
struct TestDetector;

impl AgentCommandDetector for TestDetector {
    fn detect_command(&self, command_name: &str) -> Result<String, String> {
        Ok(command_name.to_string())
    }

    fn test_command(&self, command: &str) -> Result<String, String> {
        Ok(command.to_string())
    }
}

fn setup_service_and_seed() -> (tempfile::TempDir, crate::db::connection::Database, i64) {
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

    database
        .connection
        .execute(
            "INSERT INTO saved_agent_skills (id, name, scope, project_id, skill_paths_json, del, created_at, updated_at)
             VALUES
               (301, 'tdd', 'global', NULL, '[]', 0, 1, 1),
               (302, 'code-review', 'global', NULL, '[]', 0, 1, 1),
               (303, 'deleted-skill', 'global', NULL, '[]', 1, 1, 1)",
            [],
        )
        .expect("insert skills");

    (temp_dir, database, project_id)
}

fn test_service<'a>(connection: &'a Connection) -> SettingsService<'a, TestDetector> {
    SettingsService::new(
        AgentProfileRepository::new(connection),
        ProjectLabelRepository::new(connection),
        SavedAgentSkillRepository::new(connection),
        ProjectRepository::new(connection),
        TestDetector,
    )
}

#[test]
fn save_and_list_project_labels_force_global_preserve_link_order_and_derive_workflow_skill() {
    let (_temp_dir, database, project_id) = setup_service_and_seed();
    let service = test_service(&database.connection);
    let workflows = WorkflowRepository::new(&database.connection)
        .list_workflows()
        .expect("list workflows");
    assert!(workflows.len() >= 2);
    let wf_first = workflows[1].id;
    let wf_second = workflows[0].id;

    let saved = service
        .save_project_label(SaveProjectLabelInput {
            id: None,
            name: "feature".to_string(),
            scope: Some(ProjectLabelScope::Project),
            project_id: Some(project_id),
            color: "#2563eb".to_string(),
            workflow_skill: None,
            workflow_ids: Some(vec![wf_first, wf_second, wf_first]),
            skill_ids: Some(vec![302, 301, 302]),
        })
        .expect("save multi-link label");

    assert_eq!(saved.scope, ProjectLabelScope::Global);
    assert_eq!(saved.project_id, None);
    assert_eq!(saved.workflow_ids, vec![wf_first, wf_second]);
    assert_eq!(saved.skill_ids, vec![302, 301]);
    assert_eq!(saved.workflow_skill.as_deref(), Some("code-review"));

    let listed_none = service
        .list_project_labels(None)
        .expect("list without input");
    assert_eq!(listed_none.labels.len(), 1);
    assert_eq!(listed_none.labels[0], saved);

    let listed_project_scope = service
        .list_project_labels(Some(ListProjectLabelsInput {
            scope: Some(ProjectLabelScope::Project),
            project_id: Some(999_999),
        }))
        .expect("list ignores project_id and scope");
    assert_eq!(listed_project_scope.labels, vec![saved.clone()]);

    let cleared = service
        .save_project_label(SaveProjectLabelInput {
            id: Some(saved.id),
            name: "feature".to_string(),
            scope: None,
            project_id: None,
            color: "#2563eb".to_string(),
            workflow_skill: None,
            workflow_ids: Some(vec![]),
            skill_ids: Some(vec![]),
        })
        .expect("clear links");
    assert!(cleared.workflow_ids.is_empty());
    assert!(cleared.skill_ids.is_empty());
    assert_eq!(cleared.workflow_skill, None);

    let via_legacy_name = service
        .save_project_label(SaveProjectLabelInput {
            id: Some(saved.id),
            name: "feature".to_string(),
            scope: None,
            project_id: None,
            color: "#2563eb".to_string(),
            workflow_skill: Some("TDD".to_string()),
            workflow_ids: None,
            skill_ids: None,
        })
        .expect("legacy workflowSkill resolves active skill id");
    assert_eq!(via_legacy_name.skill_ids, vec![301]);
    assert_eq!(via_legacy_name.workflow_skill.as_deref(), Some("tdd"));
}

#[test]
fn save_project_label_rejects_missing_links_and_delete_cleans_impact_and_links() {
    let (_temp_dir, database, _project_id) = setup_service_and_seed();
    let service = test_service(&database.connection);
    let workflows = WorkflowRepository::new(&database.connection)
        .list_workflows()
        .expect("list workflows");

    let err = service
        .save_project_label(SaveProjectLabelInput {
            id: None,
            name: "bad-wf".to_string(),
            scope: None,
            project_id: None,
            color: "#2563eb".to_string(),
            workflow_skill: None,
            workflow_ids: Some(vec![999_999]),
            skill_ids: None,
        })
        .expect_err("missing workflow should fail");
    assert_eq!(err.code, CommandErrorCode::AgentProfileValidationFailed);
    assert_eq!(err.reason.as_deref(), Some("workflowDefinitionNotFound"));

    let err = service
        .save_project_label(SaveProjectLabelInput {
            id: None,
            name: "bad-skill".to_string(),
            scope: None,
            project_id: None,
            color: "#2563eb".to_string(),
            workflow_skill: None,
            workflow_ids: None,
            skill_ids: Some(vec![303]),
        })
        .expect_err("deleted skill should fail");
    assert_eq!(err.code, CommandErrorCode::AgentProfileValidationFailed);
    assert_eq!(err.reason.as_deref(), Some("skillNotFound"));

    let saved = service
        .save_project_label(SaveProjectLabelInput {
            id: None,
            name: "bug".to_string(),
            scope: None,
            project_id: None,
            color: "#b42318".to_string(),
            workflow_skill: None,
            workflow_ids: Some(vec![workflows[0].id]),
            skill_ids: Some(vec![301, 302]),
        })
        .expect("save label with links");

    let impact = service
        .get_project_label_delete_impact(GetProjectLabelDeleteImpactInput { id: saved.id })
        .expect("delete impact");
    assert_eq!(impact.label_id, saved.id);
    assert_eq!(impact.workflow_names, vec![workflows[0].name.clone()]);
    assert_eq!(impact.skill_names, vec!["tdd", "code-review"]);

    service
        .delete_project_label(DeleteProjectLabelInput { id: saved.id })
        .expect("delete label");

    let links = ProjectLabelLinksRepository::new(&database.connection)
        .get_label_links(saved.id)
        .expect("links cleaned");
    assert!(links.workflow_ids.is_empty());
    assert!(links.skill_ids.is_empty());

    let err = service
        .get_project_label_delete_impact(GetProjectLabelDeleteImpactInput { id: saved.id })
        .expect_err("deleted label impact should fail");
    assert_eq!(err.reason.as_deref(), Some("labelNotFound"));

    let err = service
        .delete_project_label(DeleteProjectLabelInput { id: 999_999 })
        .expect_err("delete missing label should fail");
    assert_eq!(err.reason.as_deref(), Some("labelNotFound"));
}

#[test]
fn save_project_label_rejects_missing_or_deleted_id_and_preserves_workflow_links_when_none() {
    let (_temp_dir, database, _project_id) = setup_service_and_seed();
    let service = test_service(&database.connection);
    let workflows = WorkflowRepository::new(&database.connection)
        .list_workflows()
        .expect("list workflows");
    assert!(workflows.len() >= 2);
    let wf1 = workflows[1].id;
    let wf2 = workflows[0].id;

    let err = service
        .save_project_label(SaveProjectLabelInput {
            id: Some(999_999),
            name: "missing-id".to_string(),
            scope: None,
            project_id: None,
            color: "#2563eb".to_string(),
            workflow_skill: None,
            workflow_ids: None,
            skill_ids: None,
        })
        .expect_err("nonexistent label id should fail");
    assert_eq!(err.reason.as_deref(), Some("labelNotFound"));

    let saved = service
        .save_project_label(SaveProjectLabelInput {
            id: None,
            name: "preserve-wf".to_string(),
            scope: None,
            project_id: None,
            color: "#2563eb".to_string(),
            workflow_skill: None,
            workflow_ids: Some(vec![wf1, wf2]),
            skill_ids: Some(vec![301]),
        })
        .expect("save label with workflows");
    assert_eq!(saved.workflow_ids, vec![wf1, wf2]);

    let updated = service
        .save_project_label(SaveProjectLabelInput {
            id: Some(saved.id),
            name: "preserve-wf-2".to_string(),
            scope: None,
            project_id: None,
            color: "#0f766e".to_string(),
            workflow_skill: None,
            workflow_ids: None,
            skill_ids: None,
        })
        .expect("update label with None workflow_ids");
    assert_eq!(updated.name, "preserve-wf-2");
    assert_eq!(updated.workflow_ids, vec![wf1, wf2]);

    service
        .delete_project_label(DeleteProjectLabelInput { id: saved.id })
        .expect("soft delete label");

    let err = service
        .save_project_label(SaveProjectLabelInput {
            id: Some(saved.id),
            name: "deleted-id".to_string(),
            scope: None,
            project_id: None,
            color: "#2563eb".to_string(),
            workflow_skill: None,
            workflow_ids: None,
            skill_ids: None,
        })
        .expect_err("soft-deleted label id should fail");
    assert_eq!(err.reason.as_deref(), Some("labelNotFound"));
}

#[test]
fn save_list_and_delete_impact_include_live_issue_stats() {
    let (_temp_dir, database, project_id) = setup_service_and_seed();
    let service = test_service(&database.connection);

    let created = service
        .save_project_label(SaveProjectLabelInput {
            id: None,
            name: "stats-label".to_string(),
            scope: None,
            project_id: None,
            color: "#2563eb".to_string(),
            workflow_skill: None,
            workflow_ids: None,
            skill_ids: None,
        })
        .expect("create label");
    let zero_stats = ProjectLabelIssueStats {
        total: 0,
        open: 0,
        running: 0,
    };
    assert_eq!(created.issue_stats, Some(zero_stats.clone()));

    let initial_list = service.list_project_labels(None).expect("initial list");
    assert_eq!(initial_list.labels, vec![created.clone()]);

    let initial_impact = service
        .get_project_label_delete_impact(GetProjectLabelDeleteImpactInput { id: created.id })
        .expect("initial delete impact");
    assert_eq!(initial_impact.issue_stats, Some(zero_stats));

    let label_json = format!("[{}]", created.id);
    database
        .connection
        .execute(
            "INSERT INTO issues (
                project_id, number, title, description, status, label_ids, created_at, updated_at, del
             ) VALUES
               (?1, 1, 'Issue 1', '', 'planning', ?2, 1, 1, 0),
               (?1, 2, 'Issue 2', '', 'running', ?2, 1, 1, 0),
               (?1, 3, 'Issue 3', '', 'completed', ?2, 1, 1, 0),
               (?1, 4, 'Issue 4', '', 'running', ?2, 1, 1, 1)",
            rusqlite::params![project_id, label_json],
        )
        .expect("insert issues");

    let expected_stats = ProjectLabelIssueStats {
        total: 3,
        open: 2,
        running: 1,
    };

    let listed = service.list_project_labels(None).expect("list with issues");
    assert_eq!(listed.labels.len(), 1);
    assert_eq!(listed.labels[0].issue_stats, Some(expected_stats.clone()));

    let updated = service
        .save_project_label(SaveProjectLabelInput {
            id: Some(created.id),
            name: "stats-v2".to_string(),
            scope: None,
            project_id: None,
            color: "#0f766e".to_string(),
            workflow_skill: None,
            workflow_ids: None,
            skill_ids: None,
        })
        .expect("update label");
    assert_eq!(updated.issue_stats, Some(expected_stats.clone()));

    let listed_after_update = service
        .list_project_labels(None)
        .expect("list after update");
    assert_eq!(listed_after_update.labels, vec![updated]);

    let impact = service
        .get_project_label_delete_impact(GetProjectLabelDeleteImpactInput { id: created.id })
        .expect("delete impact with issues");
    assert_eq!(impact.issue_stats, Some(expected_stats));
}
