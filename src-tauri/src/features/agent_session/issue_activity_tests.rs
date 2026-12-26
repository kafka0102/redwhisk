use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::sync::Arc;

use rusqlite::{params, Connection};
use tempfile::tempdir;

use super::service::AgentSessionService;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession, ThreadIdBackfill,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::test_support::pty_test_lock;
use crate::agent_skill::index::AgentSkillIndex;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::project::ProjectService;
use crate::types::agent_session::{
    AgentMessageAttachment, AgentPermissionDecision, AgentSessionPromptKind,
    InjectAgentSessionPromptInput, ResumeAgentSessionInput, SendAgentMessageInput,
    StartAgentSessionInput, StartStandaloneAgentSessionInput, WorkspaceMode,
};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};

struct FakeFactory;

impl AgentSessionProviderFactory for FakeFactory {
    fn start(
        &self,
        _request: AgentSessionStartRequest,
    ) -> Result<StartedSession, AgentSessionError> {
        Ok(StartedSession {
            handle: Arc::new(FakeHandle),
            thread_id: Some("thread-fake-1".to_string()),
            backfill: ThreadIdBackfill::WhenPresent,
        })
    }
}

struct FakeHandle;

impl AgentSessionHandle for FakeHandle {
    fn send_message(
        &self,
        _text: String,
        _attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn steer_turn(
        &self,
        _text: String,
        _attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn respond_permission(
        &self,
        _request_id: &str,
        _decision: AgentPermissionDecision,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_model(&self, _model_id: String) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_effort(&self, _effort: Option<String>) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_mode(&self, _mode_id: &str) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn list_models(&self) -> Result<Vec<AgentModel>, AgentSessionError> {
        Ok(Vec::new())
    }
    fn list_modes(&self) -> Vec<AgentMode> {
        Vec::new()
    }
    fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, AgentSessionError> {
        Ok(Vec::new())
    }
    fn shutdown(&self) {}
    fn thread_id(&self) -> Option<String> {
        Some("thread-fake-1".to_string())
    }
}

pub(super) fn create_git_repo(repo_dir: &Path) {
    fs::create_dir_all(repo_dir).expect("create repo");
    let run = |args: &[&str]| {
        let out = Command::new("git")
            .args(args)
            .current_dir(repo_dir)
            .output()
            .expect("run git");
        assert!(out.status.success(), "git {args:?} failed");
    };
    run(&["init"]);
    run(&["config", "user.email", "redwhisk@example.test"]);
    run(&["config", "user.name", "RedWhisk Test"]);
    run(&["checkout", "-b", "main"]);
    fs::write(repo_dir.join("README.md"), "base\n").expect("write readme");
    run(&["add", "README.md"]);
    run(&["commit", "-m", "initial"]);
}

pub(super) fn write_sleep_script(path: &Path) {
    fs::write(path, "#!/bin/sh\nsleep 5\n").expect("write script");
    let mut perms = fs::metadata(path).expect("meta").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(path, perms).expect("chmod");
}

pub(super) fn open_db(data_dir: &Path) -> crate::db::connection::Database {
    let database = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");
    database
}

pub(super) fn service(connection: &Connection) -> AgentSessionService<'_> {
    AgentSessionService::new(
        IssueRepository::new(connection),
        ProjectRepository::new(connection),
        AgentProfileRepository::new(connection),
        AgentSessionRepository::new(connection),
    )
}

pub(super) fn seed_two_projects(conn: &Connection, repo_a: &Path, repo_b: &Path, script: &Path) {
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'Alpha', ?1, 2000, 1), (2, 'Beta', ?2, 1000, 1)",
        params![
            repo_a.to_string_lossy().to_string(),
            repo_b.to_string_lossy().to_string(),
        ],
    )
    .expect("insert projects");
    for (profile_id, project_id, display_mode, command) in [
        (101_i64, 1_i64, "json", "codex".to_string()),
        (102, 2, "tui", script.to_string_lossy().to_string()),
        (103, 2, "json", "codex".to_string()),
    ] {
        conn.execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               ?1, 'Codex', 'codex', ?2, 'project', ?3, 'full-access', 1,
               '', '', 0, ?4, 1
             )",
            params![profile_id, command, project_id, display_mode],
        )
        .expect("insert profile");
    }
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
         VALUES (11, 1, 1, 'Issue A', '', 'running', 1, 1, 0),
                (21, 2, 1, 'Issue B', '', 'backlog', 1, 1, 0),
                (22, 2, 2, 'Issue B2', '', 'running', 1, 1, 0)",
        [],
    )
    .expect("insert issues");
}

fn activity_of(conn: &Connection, project_id: i64) -> Option<i64> {
    ProjectRepository::new(conn)
        .find_by_id(project_id)
        .expect("find project")
        .expect("project exists")
        .last_issue_activity_at
}

fn ordered_project_ids(data_dir: &Path) -> Vec<i64> {
    ProjectService::list_projects_in_data_dir(data_dir)
        .expect("list projects")
        .projects
        .into_iter()
        .map(|p| p.id)
        .collect()
}

fn insert_json_session(
    conn: &Connection,
    session_id: i64,
    project_id: i64,
    issue_id: Option<i64>,
    profile_id: i64,
) {
    conn.execute(
        "INSERT INTO agent_sessions (
           id, project_id, number, issue_id, agent_profile_id, provider_session_id,
           status, attention, working_dir, command_snapshot, prompt_snapshot,
           workspace_mode, worktree_owner, log_path, list_inserted_at,
           last_active_at, started_at, del, display_mode
         ) VALUES (
           ?1, ?2, ?1, ?3, ?4, 'thread-1',
           'running', 'none', '/tmp/repo', 'codex', '',
           'current_branch', 'external', '/tmp/session.log', 1,
           1, 1, 0, 'json'
         )",
        params![session_id, project_id, issue_id, profile_id],
    )
    .expect("insert session");
}

#[test]
fn agent_session_issue_activity_touches_issue_operations_and_ignores_standalone() {
    let temp = tempdir().expect("tempdir");
    let data_dir = temp.path().join("data");
    let repo_a = temp.path().join("repo-a");
    let repo_b = temp.path().join("repo-b");
    create_git_repo(&repo_a);
    create_git_repo(&repo_b);
    let script = temp.path().join("fake-tui.sh");
    write_sleep_script(&script);

    let db = open_db(&data_dir);
    seed_two_projects(&db.connection, &repo_a, &repo_b, &script);
    assert_eq!(ordered_project_ids(&data_dir), vec![1, 2]);

    let svc = service(&db.connection);
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();

    // 1. start_standalone_agent_session MUST NOT touch activity or reorder
    let standalone = svc
        .start_standalone_agent_session(
            &data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 2,
                agent_profile_id: 103,
                workspace_mode: Some(WorkspaceMode::CurrentBranch),
                target_branch: None,
                worktree_setup_command: None,
                model: None,
                title: Some("Standalone".to_string()),
                initial_prompt: None,
                initial_attachments: None,
                request_id: None,
                ..Default::default()
            },
            &pty,
            &registry,
            &broadcaster,
            &FakeFactory,
        )
        .expect("start standalone");
    assert_eq!(activity_of(&db.connection, 2), None);
    assert_eq!(ordered_project_ids(&data_dir), vec![1, 2]);

    // 2. inject & resume on standalone session MUST NOT touch activity
    svc.inject_session_prompt(
        InjectAgentSessionPromptInput {
            project_id: 2,
            session_id: standalone.session_id,
            prompt: "hello standalone".to_string(),
            kind: AgentSessionPromptKind::FollowUp,
        },
        &pty,
        &registry,
    )
    .expect("inject standalone");
    svc.resume_agent_session(
        &data_dir,
        ResumeAgentSessionInput {
            project_id: 2,
            session_id: standalone.session_id,
            workspace_branch: None,
            reopen_completed: false,
        },
        &registry,
        &broadcaster,
        &pty,
    )
    .expect("resume standalone");
    let empty_skills = AgentSkillIndex::default();
    let (_, standalone_send_has_issue) = svc
        .send_agent_message(
            SendAgentMessageInput {
                project_id: 2,
                session_id: standalone.session_id,
                message: "send standalone".to_string(),
                attachments: Vec::new(),
            },
            &registry,
            &empty_skills,
        )
        .expect("send standalone");
    assert!(!standalone_send_has_issue);
    let standalone_steer_has_issue = svc
        .steer_agent_turn(
            SendAgentMessageInput {
                project_id: 2,
                session_id: standalone.session_id,
                message: "steer standalone".to_string(),
                attachments: Vec::new(),
            },
            &registry,
            &empty_skills,
        )
        .expect("steer standalone");
    assert!(!standalone_steer_has_issue);
    assert_eq!(activity_of(&db.connection, 2), None);
    assert_eq!(ordered_project_ids(&data_dir), vec![1, 2]);

    // 3. start_agent_session (Issue-linked) on Project 2 MUST touch activity & lift Project 2
    {
        let _pty_guard = pty_test_lock();
        let started = svc
            .start_agent_session_with_runtime(
                &data_dir,
                StartAgentSessionInput {
                    model: None,
                    project_id: 2,
                    issue_id: 21,
                    agent_profile_id: 102,
                    prompt_snapshot: "work on issue 21".to_string(),
                    workflow_skill_name: None,
                    workspace_mode: Some(WorkspaceMode::CurrentBranch),
                    target_branch: None,
                    worktree_setup_command: None,
                    ..Default::default()
                },
                &pty,
                &registry,
                &broadcaster,
            )
            .expect("start issue session");
        let _ = pty.kill_and_wait(started.session_id);
    }
    let p2_after_start = activity_of(&db.connection, 2).expect("start_agent_session must touch");
    assert_eq!(ordered_project_ids(&data_dir), vec![2, 1]);

    // 4. inject_session_prompt & resume_agent_session on Issue-linked session (Project 1) lift Project 1
    insert_json_session(&db.connection, 901, 1, Some(11), 101);
    registry.register(1, 901, Arc::new(FakeHandle));
    svc.inject_session_prompt(
        InjectAgentSessionPromptInput {
            project_id: 1,
            session_id: 901,
            prompt: "inject issue".to_string(),
            kind: AgentSessionPromptKind::FollowUp,
        },
        &pty,
        &registry,
    )
    .expect("inject issue");
    let p1_after_inject = activity_of(&db.connection, 1).expect("inject on issue must touch");
    assert!(p1_after_inject > p2_after_start);
    assert_eq!(ordered_project_ids(&data_dir), vec![1, 2]);

    // Advance Project 2 first via another issue session activity, then resume Project 1's issue session
    insert_json_session(&db.connection, 902, 2, Some(22), 103);
    registry.register(2, 902, Arc::new(FakeHandle));
    svc.inject_session_prompt(
        InjectAgentSessionPromptInput {
            project_id: 2,
            session_id: 902,
            prompt: "inject p2".to_string(),
            kind: AgentSessionPromptKind::FollowUp,
        },
        &pty,
        &registry,
    )
    .expect("inject p2");
    assert_eq!(ordered_project_ids(&data_dir), vec![2, 1]);

    svc.resume_agent_session(
        &data_dir,
        ResumeAgentSessionInput {
            project_id: 1,
            session_id: 901,
            workspace_branch: None,
            reopen_completed: false,
        },
        &registry,
        &broadcaster,
        &pty,
    )
    .expect("resume issue");
    assert_eq!(ordered_project_ids(&data_dir), vec![1, 2]);

    // 5. send_agent_message & steer_agent_turn on Issue-linked session lift target project
    let (_, send_p2_has_issue) = svc
        .send_agent_message(
            SendAgentMessageInput {
                project_id: 2,
                session_id: 902,
                message: "follow up p2".to_string(),
                attachments: Vec::new(),
            },
            &registry,
            &empty_skills,
        )
        .expect("send issue p2");
    assert!(send_p2_has_issue);
    assert_eq!(ordered_project_ids(&data_dir), vec![2, 1]);

    let steer_p1_has_issue = svc
        .steer_agent_turn(
            SendAgentMessageInput {
                project_id: 1,
                session_id: 901,
                message: "steer p1".to_string(),
                attachments: Vec::new(),
            },
            &registry,
            &empty_skills,
        )
        .expect("steer issue p1");
    assert!(steer_p1_has_issue);
    assert_eq!(ordered_project_ids(&data_dir), vec![1, 2]);
}

#[path = "issue_activity_validation_tests.rs"]
mod validation_tests;
