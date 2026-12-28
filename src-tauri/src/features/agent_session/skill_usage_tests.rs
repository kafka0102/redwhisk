use std::sync::Arc;

use rusqlite::{params, Connection};

use super::service::AgentSessionService;
use super::skill_usage::{
    record_issue_launch_skill_usage, record_standalone_tui_initial_prompt_skill_usage,
    resolve_issue_launch_skill_names,
};
use super::workflow_launch::{InternalSessionLaunchExtras, IssueSessionLaunchPorts};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession, ThreadIdBackfill,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::{
    AgentMessageDispatchContext, AgentSessionError, AgentSessionHandle,
};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent_skill::index::AgentSkillIndex;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::db::skill_usage_repository::SkillUsageRepository;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::{
    AgentMessageAttachment, AgentPermissionDecision, SendAgentMessageInput, StartAgentSessionInput,
    WorkspaceMode,
};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::agent_skill::{AgentSkillRecord, AgentSkillScope};
use crate::types::skill_usage::SkillUsageScene;

struct StubHandle {
    fail: bool,
}

impl AgentSessionHandle for StubHandle {
    fn send_message(
        &self,
        _: String,
        _: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn send_message_with_context(
        &self,
        _: String,
        _: Vec<AgentMessageAttachment>,
        _: AgentMessageDispatchContext,
    ) -> Result<(), AgentSessionError> {
        if self.fail {
            return Err(AgentSessionError::NotRunning("closed".into()));
        }
        Ok(())
    }
    fn steer_turn(
        &self,
        _: String,
        _: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn steer_turn_with_context(
        &self,
        _: String,
        _: Vec<AgentMessageAttachment>,
        _: AgentMessageDispatchContext,
    ) -> Result<(), AgentSessionError> {
        if self.fail {
            return Err(AgentSessionError::NoSteerableTurn);
        }
        Ok(())
    }
    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn respond_permission(
        &self,
        _: &str,
        _: AgentPermissionDecision,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_model(&self, _: String) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_effort(&self, _: Option<String>) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_mode(&self, _: &str) -> Result<(), AgentSessionError> {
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
    fn thread_id(&self) -> Option<String> {
        Some("thr-usage".into())
    }
    fn shutdown(&self) {}
}

struct StubFactory {
    fail: bool,
}

impl AgentSessionProviderFactory for StubFactory {
    fn start(&self, _: AgentSessionStartRequest) -> Result<StartedSession, AgentSessionError> {
        if self.fail {
            return Err(AgentSessionError::Other("boom".into()));
        }
        Ok(StartedSession {
            handle: Arc::new(StubHandle { fail: false }),
            thread_id: Some("thr-launch".into()),
            backfill: ThreadIdBackfill::WhenPresent,
        })
    }
}

fn open_db(repo_path: &str) -> Connection {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::default()
        .run(&conn)
        .expect("run migrations");
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'Proj', ?1, 1, 1)",
        params![repo_path],
    )
    .expect("project");
    conn.execute(
        "INSERT INTO agent_profiles (id, name, agent_type, command, scope, mode, dangerous, default_skill, prompt_template, del, display_mode, enabled)
         VALUES
           (10, 'Codex JSON', 'codex', 'codex', 'global', 'full-access', 1, '', '', 0, 'json', 1),
           (11, 'Codex TUI', 'codex', 'codex', 'global', 'full-access', 1, '', '', 0, 'tui', 1)",
        [],
    )
    .expect("profiles");
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
         VALUES
           (20, 1, 1, 'Issue 1', '', 'backlog', 1, 1, 0),
           (21, 1, 2, 'Issue 2', '', 'backlog', 1, 1, 0),
           (22, 1, 3, 'Issue 3', '', 'backlog', 1, 1, 0),
           (23, 1, 4, 'Issue 4', '', 'backlog', 1, 1, 0)",
        [],
    )
    .expect("issues");
    conn.execute(
        "INSERT INTO saved_agent_skills (id, name, scope, project_id, skill_paths_json, del, created_at, updated_at)
         VALUES
           (30, 'TDD', 'global', NULL, '[]', 0, 1, 1),
           (31, 'DeletedSkill', 'global', NULL, '[]', 1, 1, 1)",
        [],
    )
    .expect("skills");
    conn
}

fn make_service(conn: &Connection) -> AgentSessionService<'_> {
    AgentSessionService::new(
        IssueRepository::new(conn),
        ProjectRepository::new(conn),
        AgentProfileRepository::new(conn),
        AgentSessionRepository::new(conn),
    )
}

fn insert_session(
    conn: &Connection,
    id: i64,
    number: i64,
    profile_id: i64,
    display_mode: &str,
    wd: &str,
) {
    conn.execute(
        "INSERT INTO agent_sessions (
           id, project_id, number, issue_id, agent_profile_id, status, attention,
           is_turn_running, working_dir, command_snapshot, prompt_snapshot, log_path,
           last_active_at, started_at, display_mode, del
         ) VALUES (?1, 1, ?2, NULL, ?3, 'running', 'none', 0, ?4, 'codex', '', '/tmp/u.log', 1, 1, ?5, 0)",
        params![id, number, profile_id, wd, display_mode],
    )
    .expect("insert session");
}

fn skill_record(name: &str) -> AgentSkillRecord {
    AgentSkillRecord {
        name: name.into(),
        path: format!("/skills/{}/SKILL.md", name.to_ascii_lowercase()),
        agent_type: AgentType::Codex,
        scope: AgentSkillScope::Global,
        project_id: None,
        source_root: "/skills".into(),
        description: None,
        user_invocable: true,
        disable_model_invocation: false,
        overrides_global: false,
    }
}

fn make_skill_index() -> AgentSkillIndex {
    let index = AgentSkillIndex::default();
    index.replace_global(vec![skill_record("TDD"), skill_record("Review")]);
    index
}

fn launch_input(
    issue_id: i64,
    skill_ids: Vec<i64>,
    workflow_skill_name: Option<&str>,
    workflow_run_node_id: Option<&str>,
) -> StartAgentSessionInput {
    StartAgentSessionInput {
        project_id: 1,
        issue_id,
        agent_profile_id: 10,
        prompt_snapshot: format!("launch-{issue_id}"),
        workspace_mode: Some(WorkspaceMode::CurrentBranch),
        skill_ids,
        workflow_skill_name: workflow_skill_name.map(str::to_string),
        workflow_run_node_id: workflow_run_node_id.map(str::to_string),
        ..Default::default()
    }
}

fn msg_input(message: &str) -> SendAgentMessageInput {
    SendAgentMessageInput {
        project_id: 1,
        session_id: 100,
        message: message.into(),
        attachments: Vec::new(),
    }
}

#[test]
fn issue_launch_skill_resolution_prefers_active_skill_ids_and_skips_workflow_nodes() {
    let conn = open_db("/tmp/repo");

    assert_eq!(
        resolve_issue_launch_skill_names(&conn, &[30], Some("Fallback")),
        vec!["TDD".to_string()]
    );
    assert_eq!(
        resolve_issue_launch_skill_names(&conn, &[31], Some("  Fallback  ")),
        vec!["Fallback".to_string()]
    );
    assert!(resolve_issue_launch_skill_names(&conn, &[], Some("   ")).is_empty());

    assert!(!record_issue_launch_skill_usage(
        &conn,
        &[30],
        None,
        Some("run:1:node:n0:attempt:1"),
        1000,
    ));
    assert!(SkillUsageRepository::new(&conn)
        .list_usage_stats(SkillUsageScene::IssueLaunch)
        .expect("list")
        .is_empty());
}

#[test]
fn workflow_launch_records_issue_launch_only_for_non_workflow_success_with_skill() {
    let temp = tempfile::tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let repo_dir = temp.path().join("repo");
    std::fs::create_dir_all(&data_dir).expect("data dir");
    std::fs::create_dir_all(&repo_dir).expect("repo dir");
    let status = std::process::Command::new("git")
        .args(["init", "-b", "main"])
        .current_dir(&repo_dir)
        .status()
        .expect("git init");
    assert!(status.success());

    let conn = open_db(&repo_dir.to_string_lossy());
    let svc = make_service(&conn);
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();

    // 1. No skill -> does not record.
    let extras = InternalSessionLaunchExtras::default();
    let ok_factory = StubFactory { fail: false };
    let fail_factory = StubFactory { fail: true };
    fn ports<'a>(
        pty_sessions: &'a PtySessionManager,
        agent_registry: &'a AgentSessionRegistry,
        broadcaster: &'a AgentEventBroadcaster,
        extras: &'a InternalSessionLaunchExtras,
        factory: &'a StubFactory,
    ) -> IssueSessionLaunchPorts<'a> {
        IssueSessionLaunchPorts {
            pty_sessions,
            agent_registry,
            broadcaster,
            progress: None,
            extras,
            factory,
        }
    }
    let (_res, recorded_none) = svc
        .start_agent_session_with_runtime_ports_and_usage(
            &data_dir,
            launch_input(20, vec![], None, None),
            ports(&pty, &registry, &broadcaster, &extras, &ok_factory),
        )
        .expect("start without skill");
    assert!(!recorded_none);

    // 2. Launch failure -> does not record.
    assert!(svc
        .start_agent_session_with_runtime_ports_and_usage(
            &data_dir,
            launch_input(21, vec![30], None, None),
            ports(&pty, &registry, &broadcaster, &extras, &fail_factory),
        )
        .is_err());

    // 3. Workflow node launch -> does not record.
    let (_wf_res, recorded_wf) = svc
        .start_agent_session_with_runtime_ports_and_usage(
            &data_dir,
            launch_input(22, vec![30], None, Some("run:1:node:n0:attempt:1")),
            ports(&pty, &registry, &broadcaster, &extras, &ok_factory),
        )
        .expect("start workflow node");
    assert!(!recorded_wf);

    assert!(SkillUsageRepository::new(&conn)
        .list_usage_stats(SkillUsageScene::IssueLaunch)
        .expect("list empty")
        .is_empty());

    // 4. Single-agent launch with skill_ids + fallback name -> records skill_ids only.
    let (_ok_res, recorded_ok) = svc
        .start_agent_session_with_runtime_ports_and_usage(
            &data_dir,
            launch_input(23, vec![30], Some("Fallback"), None),
            ports(&pty, &registry, &broadcaster, &extras, &ok_factory),
        )
        .expect("start single with skill");
    assert!(recorded_ok);

    let stats = SkillUsageRepository::new(&conn)
        .list_usage_stats(SkillUsageScene::IssueLaunch)
        .expect("list recorded");
    assert_eq!(stats.len(), 1);
    assert_eq!(stats[0].skill_key, "tdd");
    assert_eq!(stats[0].usage_count, 1);
}

#[test]
fn composer_send_steer_and_standalone_tui_track_deduplicated_skills_only_on_success() {
    let temp = tempfile::tempdir().expect("temp dir");
    let wd = temp.path().to_string_lossy().to_string();
    let conn = open_db(&wd);
    insert_session(&conn, 100, 1, 10, "json", &wd);
    insert_session(&conn, 101, 2, 11, "tui", &wd);
    let svc = make_service(&conn);
    let skills = make_skill_index();
    let registry = AgentSessionRegistry::new();

    // Send & steer failure must not record.
    registry.register(1, 100, Arc::new(StubHandle { fail: true }));
    assert!(svc
        .send_agent_message(msg_input("$TDD please help"), &registry, &skills)
        .is_err());
    assert!(svc
        .steer_agent_turn_with_usage(msg_input("$Review please"), &registry, &skills)
        .is_err());
    assert!(SkillUsageRepository::new(&conn)
        .list_usage_stats(SkillUsageScene::SessionComposer)
        .expect("empty after errors")
        .is_empty());

    // Success without $skill must not record.
    registry.register(1, 100, Arc::new(StubHandle { fail: false }));
    let (_, _, no_skill_send) = svc
        .send_agent_message_with_usage(msg_input("plain message"), &registry, &skills)
        .expect("send plain");
    assert!(!no_skill_send);

    // Duplicate $TDD / $tdd counts once per message.
    let (_, _, send_recorded) = svc
        .send_agent_message_with_usage(msg_input("$TDD and again $tdd"), &registry, &skills)
        .expect("send with skill");
    assert!(send_recorded);

    // Steer success records once.
    let (_, steer_recorded) = svc
        .steer_agent_turn_with_usage(msg_input("$Review now"), &registry, &skills)
        .expect("steer with skill");
    assert!(steer_recorded);

    // Standalone JSON session must NOT record; empty or '$' -free TUI prompts skip too.
    for (session_id, prompt) in [
        (101, Some("   ")),
        (101, Some("plain tui prompt without mention")),
        (100, Some("$Review initial")),
    ] {
        assert!(!record_standalone_tui_initial_prompt_skill_usage(
            &conn, &skills, 1, session_id, prompt, 2000,
        ));
    }
    // Standalone TUI session DOES record initial_prompt with $skill.
    assert!(record_standalone_tui_initial_prompt_skill_usage(
        &conn,
        &skills,
        1,
        101,
        Some("$TDD first tui prompt"),
        3000,
    ));

    let stats = SkillUsageRepository::new(&conn)
        .list_usage_stats(SkillUsageScene::SessionComposer)
        .expect("list session_composer");
    assert_eq!(stats.len(), 2);
    assert_eq!(stats[0].skill_key, "tdd");
    assert_eq!(stats[0].usage_count, 2);
    assert_eq!(stats[1].skill_key, "review");
    assert_eq!(stats[1].usage_count, 1);
}
