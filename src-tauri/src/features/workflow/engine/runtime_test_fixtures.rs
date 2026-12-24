use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rusqlite::{params, Connection};
use serde_json::{json, Value};
use tempfile::TempDir;

use super::runtime_manager::WorkflowRuntimeManager;
use super::runtime_service::WorkflowEngineService;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession, ThreadIdBackfill,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::db::workflow_repository::WorkflowRepository;
use crate::features::workflow::gate_mcp::protocol::GateSubmissionOutcome;
use crate::features::workflow::gate_mcp::server::{run_gate_mcp_stdio, GateMcpProcessEnv};
use crate::features::workflow::gate_mcp::socket::{
    workflow_gate_socket_path, WorkflowGateSocketServer,
};
use crate::features::workflow::service::save_workflow_definition_in_connection;
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::workflow::{
    SaveWorkflowDefinitionInput, WorkflowNodeConfig, WorkflowNodeType, WorkflowReportMode,
};
use crate::types::workflow_run::{
    PromoteSessionToWorkflowInput, StartWorkflowRunInput, WorkflowRunDetail, WorkflowWorkspaceMode,
};

pub struct DummyHandle;

impl AgentSessionHandle for DummyHandle {
    fn send_message(
        &self,
        _: String,
        _: Vec<crate::types::agent_session::AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn respond_permission(
        &self,
        _: &str,
        _: crate::types::agent_session::AgentPermissionDecision,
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
    fn shutdown(&self) {}
    fn thread_id(&self) -> Option<String> {
        Some("thread-ok".into())
    }
}

pub struct CapturingFactory {
    pub captured: Arc<Mutex<Vec<AgentSessionStartRequest>>>,
}

impl CapturingFactory {
    pub fn new() -> Self {
        Self {
            captured: Arc::new(Mutex::new(Vec::new())),
        }
    }
}

impl AgentSessionProviderFactory for CapturingFactory {
    fn start(
        &self,
        request: AgentSessionStartRequest,
    ) -> Result<StartedSession, AgentSessionError> {
        self.captured.lock().unwrap().push(request.clone());
        Ok(StartedSession {
            handle: Arc::new(DummyHandle),
            thread_id: Some(format!("thread-{}", request.session_id)),
            backfill: ThreadIdBackfill::WhenPresent,
        })
    }
}

pub fn run_git(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .expect("git");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
}

pub struct TestRuntimeEnv {
    pub _root: TempDir,
    pub repo_dir: PathBuf,
    pub data_dir: PathBuf,
    pub conn: Connection,
    pub pty_sessions: PtySessionManager,
    pub agent_registry: AgentSessionRegistry,
    pub broadcaster: AgentEventBroadcaster,
    pub runtime: WorkflowRuntimeManager,
    pub captured: Arc<Mutex<Vec<AgentSessionStartRequest>>>,
    pub workflow_id: i64,
    pub team_id: i64,
    pub member_id: i64,
}

impl TestRuntimeEnv {
    pub fn svc(&self) -> WorkflowEngineService<'_> {
        WorkflowEngineService::new(
            &self.data_dir,
            &self.pty_sessions,
            &self.agent_registry,
            &self.broadcaster,
            &self.runtime,
        )
    }

    pub fn bind_gate_socket(&self) -> WorkflowGateSocketServer {
        let sock_path = workflow_gate_socket_path(&self.data_dir);
        let data_dir = self.data_dir.clone();
        let pty = self.pty_sessions.clone();
        let reg = self.agent_registry.clone();
        let bc = self.broadcaster.clone();
        let rt = self.runtime.clone();
        WorkflowGateSocketServer::bind_with_handler(
            &sock_path,
            "test-gate-token".to_string(),
            move |req| {
                WorkflowEngineService::new(&data_dir, &pty, &reg, &bc, &rt)
                    .handle_gate_socket_request(req)
            },
        )
        .expect("bind workflow gate socket")
    }

    pub fn start_input(&self, issue_id: i64, mode: WorkflowWorkspaceMode) -> StartWorkflowRunInput {
        StartWorkflowRunInput {
            project_id: 1,
            issue_id,
            workflow_id: Some(self.workflow_id),
            team_id: Some(self.team_id),
            overrides: Vec::new(),
            skipped_node_ids: Vec::new(),
            workspace_mode: mode,
            target_branch: None,
            worktree_setup_command: None,
            source_session_id: None,
            source_context_summary: None,
        }
    }

    pub fn start_default_run(&self, mode: WorkflowWorkspaceMode) -> WorkflowRunDetail {
        self.svc()
            .start_workflow_run(self.start_input(10, mode))
            .expect("start workflow run")
    }

    pub fn insert_issue(&self, issue_id: i64, title: &str) {
        self.conn
            .execute(
                "INSERT INTO issues (id, project_id, number, title, description, status, label_ids, created_at, updated_at, del)
                 VALUES (?1, 1, ?1, ?2, '', 'backlog', '[]', 1, 1, 0)",
                params![issue_id, title],
            )
            .unwrap();
    }

    pub fn promote_input(&self, source_session_id: i64) -> PromoteSessionToWorkflowInput {
        PromoteSessionToWorkflowInput {
            project_id: 1,
            source_session_id,
            workflow_id: Some(self.workflow_id),
            team_id: Some(self.team_id),
            overrides: Vec::new(),
            skipped_node_ids: Vec::new(),
            target_issue_id: None,
            new_issue_title: None,
            new_issue_description: None,
            source_context_summary: None,
            workspace_mode: None,
            target_branch: None,
            worktree_setup_command: None,
        }
    }
}

pub fn make_node(
    id: &str,
    name: &str,
    node_type: WorkflowNodeType,
    member_id: Option<i64>,
) -> WorkflowNodeConfig {
    WorkflowNodeConfig {
        id: id.to_string(),
        name: name.to_string(),
        node_type,
        enabled: true,
        optional: false,
        reject_to_node_id: None,
        max_reworks: 1,
        report_mode: WorkflowReportMode::Card,
        instruction: format!("Execute {name}"),
        team_member_id: member_id,
        model_override: None,
        require_confirm_after: false,
        command: if node_type == WorkflowNodeType::Script {
            "echo ok".to_string()
        } else {
            String::new()
        },
        timeout_sec: 10,
        approval_checklist: String::new(),
        sub_workflow_id: None,
        gate_evidence_mode: crate::types::workflow::WorkflowGateEvidenceMode::Auto,
        pre_submit_check_command: None,
    }
}

pub fn setup_env_with_nodes<F>(build_nodes: F) -> TestRuntimeEnv
where
    F: FnOnce(i64) -> Vec<WorkflowNodeConfig>,
{
    let root = tempfile::tempdir().expect("tempdir");
    let data_dir = root.path().join(".redwhisk");
    fs::create_dir_all(&data_dir).unwrap();
    let repo_dir = root.path().join("repo");
    fs::create_dir_all(&repo_dir).unwrap();
    run_git(&repo_dir, &["init", "-b", "main"]);
    run_git(&repo_dir, &["config", "user.name", "Test"]);
    run_git(&repo_dir, &["config", "user.email", "t@redwhisk.local"]);
    run_git(&repo_dir, &["commit", "--allow-empty", "-m", "init"]);

    let db = DatabaseConfig::new(&data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");
    db.connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at) VALUES (1, 'RedWhisk', ?1, 1, 1)",
            params![repo_dir.to_string_lossy().to_string()],
        )
        .unwrap();
    db.connection
        .execute_batch(
            "INSERT INTO issues (id, project_id, number, title, description, status, label_ids, created_at, updated_at, del)
             VALUES (10, 1, 1, 'Implement workflow runtime', 'Full E2E', 'backlog', '[]', 1, 1, 0);
             INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, display_mode, del)
             VALUES (1, 'Claude', 'claude', 'claude', 'global', NULL, 'full-access', 1, '', '', 'json', 0);",
        )
        .unwrap();
    let snapshot = WorkflowRepository::new(&db.connection)
        .get_execution_snapshot(None)
        .expect("query snapshot")
        .expect("default snapshot");
    let team_id = snapshot.team.id;
    let member_id = snapshot.members[0].member.id;
    db.connection
        .execute(
            "UPDATE team_members SET agent_profile_id = 1 WHERE id = ?1",
            params![member_id],
        )
        .unwrap();

    let saved = save_workflow_definition_in_connection(
        &db.connection,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "Runtime Test Workflow".to_string(),
            default_team_id: team_id,
            template_key: None,
            nodes: build_nodes(member_id),
        },
    )
    .expect("save workflow");

    let factory = Arc::new(CapturingFactory::new());
    let captured = Arc::clone(&factory.captured);
    let runtime = WorkflowRuntimeManager::new();
    runtime.set_provider_factory(factory);
    runtime.set_gate_token("test-gate-token".to_string());
    let broadcaster = AgentEventBroadcaster::new();
    let tc = runtime.tool_counter().clone();
    broadcaster.register_stream_event_hook(move |_pid, sid, evt| {
        tc.record_stream_event_if_tracked(sid, evt);
    });

    TestRuntimeEnv {
        _root: root,
        repo_dir,
        data_dir,
        conn: db.connection,
        pty_sessions: PtySessionManager::new(),
        agent_registry: AgentSessionRegistry::new(),
        broadcaster,
        runtime,
        captured,
        workflow_id: saved.id,
        team_id,
        member_id,
    }
}

pub fn call_gate_mcp_submit(
    sock_path: &Path,
    run_id: i64,
    node_id: &str,
    attempt: i64,
    arguments: Value,
) -> GateSubmissionOutcome {
    let rpc = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": { "name": "submit_gate_result", "arguments": arguments }
    });
    let input = format!("{rpc}\n");
    let mut out = Vec::new();
    let code = run_gate_mcp_stdio(
        Cursor::new(input.as_bytes()),
        &mut out,
        &GateMcpProcessEnv {
            socket_path: sock_path.to_string_lossy().into_owned(),
            token: "test-gate-token".to_string(),
            run_id,
            node_id: node_id.to_string(),
            attempt,
            gate_mode: crate::features::workflow::gate_mcp::protocol::GateMcpMode::Node,
            directive_member_id: None,
        },
    );
    assert_eq!(code, 0, "gate-mcp stdio failed");
    let resp: Value = serde_json::from_slice(&out).expect("valid json-rpc response");
    let text = resp["result"]["content"][0]["text"]
        .as_str()
        .expect("mcp text result");
    serde_json::from_str(text).expect("gate submission outcome json")
}

pub fn wait_until<T>(timeout: Duration, mut poll: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(hit) = poll() {
            return hit;
        }
        assert!(Instant::now() < deadline, "timed out waiting for condition");
        std::thread::sleep(Duration::from_millis(20));
    }
}
