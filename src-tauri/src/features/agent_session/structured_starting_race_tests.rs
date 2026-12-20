//! 结构化会话启动期（DB commit → skill materialization → provider start → register）
//! 必须受 `mark_starting` 保护，避免并发 `reconcile_unrecoverable_running_sessions`
//! 误判为重启遗留标成 `stopped`，进而让 `current_turn_source` 丢失并在注册后被
//! `pruned_runtime_session_ids` 杀掉刚拉起的进程（session 1866 故障回归测试）。

use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use rusqlite::params;

use super::service::AgentSessionService;
use super::skill_materialization_tests::{make_svc, seed_managed_and_local_skills, setup_env, Env};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession, ThreadIdBackfill,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::event_repository::EventRepository;
use crate::db::saved_agent_skill_repository::{SaveDualTrackSkillInput, SavedAgentSkillRepository};
use crate::types::agent_session::{
    AgentMessageAttachment, AgentSessionStatus, StartAgentSessionInput,
    StartStandaloneAgentSessionInput, WorkspaceMode,
};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::agent_skill::AgentSkillScope;
use crate::types::saved_agent_skill::SkillSourceKind;
use crate::types::session_event::SessionEventType;

struct RecordingHandle {
    sent_prompts: Arc<Mutex<Vec<String>>>,
}

impl AgentSessionHandle for RecordingHandle {
    fn send_message(
        &self,
        text: String,
        _attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        self.sent_prompts.lock().unwrap().push(text);
        Ok(())
    }
    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn respond_permission(
        &self,
        _request_id: &str,
        _decision: crate::types::agent_session::AgentPermissionDecision,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_model(&self, _model: String) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_effort(&self, _effort: Option<String>) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn set_mode(&self, _mode: &str) -> Result<(), AgentSessionError> {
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
        Some("thread-race-ok".into())
    }
}

struct RecordingFactory {
    sent_prompts: Arc<Mutex<Vec<String>>>,
}

impl RecordingFactory {
    fn new() -> Self {
        Self {
            sent_prompts: Arc::new(Mutex::new(Vec::new())),
        }
    }
}

impl AgentSessionProviderFactory for RecordingFactory {
    fn start(
        &self,
        request: AgentSessionStartRequest,
    ) -> Result<StartedSession, AgentSessionError> {
        Ok(StartedSession {
            handle: Arc::new(RecordingHandle {
                sent_prompts: Arc::clone(&self.sent_prompts),
            }),
            thread_id: Some(format!("thread-{}", request.session_id)),
            backfill: ThreadIdBackfill::WhenPresent,
        })
    }
}

fn seed_heavy_codex_home(home_dir: &Path) {
    let codex_home = home_dir.join(".codex");
    fs::create_dir_all(codex_home.join("sessions/2026/12/19")).unwrap();
    fs::create_dir_all(codex_home.join("profiles/asxs")).unwrap();
    fs::create_dir_all(codex_home.join("prompts")).unwrap();
    fs::write(
        codex_home.join("config.toml"),
        "model = \"deepseek-flash\"\n",
    )
    .unwrap();
    fs::write(codex_home.join("prompts/helper.md"), "# Helper\n").unwrap();

    // 构造大体积运行态文件与大量历史文件，放大未收敛拷贝窗口以稳定命中并发 reconcile。
    let chunk = vec![b'x'; 16 * 1024 * 1024];
    fs::write(codex_home.join("thread_history_1.sqlite"), &chunk).unwrap();
    for i in 0..80 {
        fs::write(
            codex_home.join(format!("sessions/2026/12/19/rollout-{i}.jsonl")),
            vec![b'a'; 128 * 1024],
        )
        .unwrap();
    }
    fs::write(
        codex_home.join("profiles/asxs/huge.bin"),
        vec![b'p'; 8 * 1024 * 1024],
    )
    .unwrap();
}

fn seed_issue(env: &Env, issue_id: i64, number: i64, title: &str) {
    env.conn
        .execute(
            "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
             VALUES (?1, 1, ?2, ?3, '', 'backlog', 1, 1, 0)",
            params![issue_id, number, title],
        )
        .unwrap();
}

fn spawn_reconciler(
    data_dir: &Path,
    pty: &PtySessionManager,
    registry: &AgentSessionRegistry,
) -> (Arc<AtomicBool>, thread::JoinHandle<()>) {
    let stop = Arc::new(AtomicBool::new(false));
    let stop_flag = Arc::clone(&stop);
    let data_dir_buf = data_dir.to_path_buf();
    let pty_clone = pty.clone();
    let registry_clone = registry.clone();
    let handle = thread::spawn(move || {
        let db = DatabaseConfig::new(&data_dir_buf).open().expect("open db");
        let svc = make_svc(&db.connection);
        while !stop_flag.load(Ordering::Relaxed) {
            let _ = svc.reconcile_unrecoverable_running_sessions(1, &pty_clone, &registry_clone);
            thread::sleep(Duration::from_millis(1));
        }
    });
    (stop, handle)
}

#[test]
fn structured_issue_start_with_codex_skills_survives_concurrent_reconcile_without_being_pruned() {
    let env = setup_env();
    let _ = seed_managed_and_local_skills(&env);
    seed_heavy_codex_home(env._root.path());
    seed_issue(&env, 445, 445, "codex race");

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let factory = RecordingFactory::new();

    let (stop, reconciler) = spawn_reconciler(&env.data_dir, &pty, &registry);
    let svc = make_svc(&env.conn);
    let launch = svc
        .prepare_issue_session_launch(
            &env.data_dir,
            &StartAgentSessionInput {
                project_id: 1,
                issue_id: 445,
                agent_profile_id: 2, // codex json
                prompt_snapshot: "run task prompt".into(),
                workflow_skill_name: Some("managed-a".into()),
                workspace_mode: Some(WorkspaceMode::Worktree),
                ..Default::default()
            },
            None,
        )
        .expect("prepare issue launch");
    let started = svc
        .start_structured_issue_agent_session(
            &env.data_dir,
            StartAgentSessionInput {
                project_id: 1,
                issue_id: 445,
                agent_profile_id: 2,
                prompt_snapshot: "run task prompt".into(),
                workflow_skill_name: Some("managed-a".into()),
                workspace_mode: Some(WorkspaceMode::Worktree),
                ..Default::default()
            },
            launch,
            &registry,
            &broadcaster,
            &factory,
        )
        .expect("start structured issue session");

    stop.store(true, Ordering::Relaxed);
    reconciler.join().expect("join reconciler");

    let record = AgentSessionRepository::new(&env.conn)
        .find_by_id(started.session_id)
        .expect("find session")
        .expect("session row");
    assert_eq!(
        record.status,
        AgentSessionStatus::Running,
        "并发 reconcile 不应将正在实体化 codex-home 的会话误杀为 stopped"
    );
    let (current_turn_source, _) = AgentSessionRepository::new(&env.conn)
        .find_current_turn(started.session_id)
        .expect("find current turn");
    assert_eq!(
        current_turn_source.as_deref(),
        Some("initial"),
        "首条任务提示词派发前会话必须仍处于 running 才能写入 current_turn_source"
    );

    let events = EventRepository::new(&env.conn)
        .list_session_events(started.session_id)
        .expect("list session events");
    assert!(
        !events.iter().any(|ev| {
            ev.event_type == SessionEventType::SessionExited
                && ev.payload_json.contains("app_restarted_no_active_pty")
        }),
        "不应产生 app_restarted_no_active_pty 的误杀事件"
    );

    let list_result = AgentSessionService::list_agent_sessions_on_connection(
        &env.conn,
        &env.data_dir,
        1,
        None,
        &pty,
        &registry,
    )
    .expect("list sessions");
    assert!(
        !list_result
            .pruned_runtime_session_ids
            .contains(&started.session_id),
        "刚启动完成的会话不应进入 pruned_runtime_session_ids 被杀掉"
    );
    assert!(registry.get(started.session_id).is_some());
    assert_eq!(
        factory.sent_prompts.lock().unwrap().as_slice(),
        &["run task prompt".to_string()]
    );
}

#[test]
fn standalone_structured_start_with_codex_skills_survives_concurrent_reconcile() {
    let env = setup_env();
    let (managed_id, _) = seed_managed_and_local_skills(&env);
    seed_heavy_codex_home(env._root.path());

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let factory = RecordingFactory::new();

    let (stop, reconciler) = spawn_reconciler(&env.data_dir, &pty, &registry);
    let started = make_svc(&env.conn)
        .start_standalone_agent_session(
            &env.data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 2, // codex json
                workspace_mode: Some(WorkspaceMode::Worktree),
                target_branch: None,
                worktree_setup_command: None,
                model: None,
                title: Some("standalone race".into()),
                initial_prompt: None,
                initial_attachments: None,
                request_id: None,
                skill_ids: vec![managed_id],
            },
            &pty,
            &registry,
            &broadcaster,
            &factory,
        )
        .expect("start standalone session");

    stop.store(true, Ordering::Relaxed);
    reconciler.join().expect("join reconciler");

    let record = AgentSessionRepository::new(&env.conn)
        .find_by_id(started.session_id)
        .expect("find session")
        .expect("session row");
    assert_eq!(record.status, AgentSessionStatus::Running);

    let list_result = AgentSessionService::list_agent_sessions_on_connection(
        &env.conn,
        &env.data_dir,
        1,
        None,
        &pty,
        &registry,
    )
    .expect("list sessions");
    assert!(
        !list_result
            .pruned_runtime_session_ids
            .contains(&started.session_id),
        "刚启动完成的独立会话不应进入 pruned_runtime_session_ids"
    );
    assert!(registry.get(started.session_id).is_some());
}

#[test]
fn structured_issue_start_unmarks_starting_when_skill_materialization_fails() {
    let env = setup_env();
    seed_issue(&env, 446, 446, "broken skill");
    let broken_dir = env.data_dir.join("skills/broken-skill");
    fs::create_dir_all(&broken_dir).unwrap();
    // 故意缺少 SKILL.md，触发实体化校验失败。
    SavedAgentSkillRepository::new(&env.conn)
        .save_dual_track_skill(SaveDualTrackSkillInput {
            id: None,
            name: "broken-skill",
            scope: &AgentSkillScope::Global,
            project_id: None,
            skill_paths: &[],
            source_kind: SkillSourceKind::Managed,
            source_origin: "zip",
            source_url: None,
            managed_path: Some(&broken_dir.to_string_lossy()),
            content_sha256: Some("bad"),
            summary: "broken",
        })
        .unwrap();

    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let factory = RecordingFactory::new();
    let svc = make_svc(&env.conn);
    let input = StartAgentSessionInput {
        project_id: 1,
        issue_id: 446,
        agent_profile_id: 2,
        prompt_snapshot: "run broken".into(),
        workflow_skill_name: Some("broken-skill".into()),
        workspace_mode: Some(WorkspaceMode::Worktree),
        ..Default::default()
    };
    let launch = svc
        .prepare_issue_session_launch(&env.data_dir, &input, None)
        .expect("prepare");
    let err = svc
        .start_structured_issue_agent_session(
            &env.data_dir,
            input,
            launch,
            &registry,
            &broadcaster,
            &factory,
        )
        .expect_err("broken skill must fail");
    assert!(!err.message.is_empty());

    let latest_id: i64 = env
        .conn
        .query_row("SELECT MAX(id) FROM agent_sessions", [], |r| r.get(0))
        .unwrap();
    assert!(
        !registry.contains(latest_id),
        "skill 实体化失败后必须清理 mark_starting 标记"
    );
}

#[test]
fn standalone_structured_start_unmarks_starting_when_skill_materialization_fails() {
    let env = setup_env();
    let broken_dir = env.data_dir.join("skills/standalone-broken-skill");
    fs::create_dir_all(&broken_dir).unwrap();
    let skill = SavedAgentSkillRepository::new(&env.conn)
        .save_dual_track_skill(SaveDualTrackSkillInput {
            id: None,
            name: "standalone-broken-skill",
            scope: &AgentSkillScope::Global,
            project_id: None,
            skill_paths: &[],
            source_kind: SkillSourceKind::Managed,
            source_origin: "zip",
            source_url: None,
            managed_path: Some(&broken_dir.to_string_lossy()),
            content_sha256: Some("bad"),
            summary: "broken",
        })
        .unwrap();

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let factory = RecordingFactory::new();

    let err = make_svc(&env.conn)
        .start_standalone_agent_session(
            &env.data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 2,
                workspace_mode: Some(WorkspaceMode::Worktree),
                target_branch: None,
                worktree_setup_command: None,
                model: None,
                title: Some("standalone broken".into()),
                initial_prompt: None,
                initial_attachments: None,
                request_id: None,
                skill_ids: vec![skill.id],
            },
            &pty,
            &registry,
            &broadcaster,
            &factory,
        )
        .expect_err("broken skill must fail");
    assert!(!err.message.is_empty());

    let latest_id: i64 = env
        .conn
        .query_row("SELECT MAX(id) FROM agent_sessions", [], |r| r.get(0))
        .unwrap();
    assert!(
        !registry.contains(latest_id),
        "standalone skill 实体化失败后必须清理 mark_starting 标记"
    );
}
