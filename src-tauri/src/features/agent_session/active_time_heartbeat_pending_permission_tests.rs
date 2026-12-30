use std::sync::Arc;

use tempfile::TempDir;

use super::{
    has_active_app_nap_workload, run_active_time_heartbeat_tick_with_app_nap, HeartbeatTickContext,
};
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::app_nap_guard::{AppNapBackend, AppNapGuard};
use crate::db::connection::{open_initialized, DatabaseConfig};
use crate::features::agent_session::tui_antigravity_turn_sync::AntigravityTuiTurnSync;
use crate::features::agent_session::tui_session_metrics_sync::TuiSessionMetricsSync;
use crate::features::workflow::engine::runtime_manager::WorkflowRuntimeManager;
use crate::local_data_service::LocalDataService;
use crate::types::agent_session::{AgentMessageAttachment, AgentPermissionDecision};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};

struct PendingPermissionOnlyHandle;

impl AgentSessionHandle for PendingPermissionOnlyHandle {
    fn send_message(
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
        None
    }
    fn pending_permission_count(&self) -> usize {
        1
    }
}

#[test]
fn has_active_app_nap_workload_detects_pending_permissions_only() {
    let dir = TempDir::new().expect("temp dir");
    LocalDataService::new()
        .initialize(dir.path())
        .expect("initialize");
    let db = open_initialized(&DatabaseConfig::new(dir.path())).expect("open db");
    db.connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'P1', '/tmp/p1', 1, 1)",
            [],
        )
        .expect("project");
    db.connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (101, 'Codex', 'codex', 'codex', 'project', 1, 'full-access', 1, '', '', 0, 'json', 1)",
            [],
        )
        .expect("profile");
    db.connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, agent_profile_id, status, attention,
               working_dir, command_snapshot, prompt_snapshot, log_path,
               display_mode, list_inserted_at, last_active_at, started_at, del, is_turn_running
             ) VALUES (5, 1, 5, 101, 'running', 'none', '/tmp/p1', 'codex', '', '/tmp/5.log', 'json', 5, 1, 1, 0, 0)",
            [],
        )
        .expect("insert idle session");
    let runtime = WorkflowRuntimeManager::new();
    let registry = AgentSessionRegistry::new();
    assert!(!has_active_app_nap_workload(
        &db.connection,
        &runtime,
        &registry
    ));

    registry.register(1, 5, Arc::new(PendingPermissionOnlyHandle));
    assert!(has_active_app_nap_workload(
        &db.connection,
        &runtime,
        &registry
    ));
}

struct StubAppNapBackend;

impl AppNapBackend for StubAppNapBackend {
    fn begin_activity(&self, _reason: &str) -> Option<Box<dyn Send + 'static>> {
        Some(Box::new(()))
    }

    fn end_activity(&self, _token: Box<dyn Send + 'static>) {}
}

fn new_stub_app_nap_guard() -> AppNapGuard {
    AppNapGuard::with_backend(Arc::new(StubAppNapBackend))
}

fn run_uninitialized_tick(
    dir: &TempDir,
    workflow_runtime: &WorkflowRuntimeManager,
    agent_sessions: &AgentSessionRegistry,
    app_nap_guard: &AppNapGuard,
) {
    let mut agy_sync = AntigravityTuiTurnSync::new();
    let mut metrics_sync = TuiSessionMetricsSync::new();
    let mut context = HeartbeatTickContext {
        data_dir: dir.path(),
        antigravity_summaries_db: None,
        codex_home: None,
        antigravity_turn_sync: &mut agy_sync,
        tui_metrics_sync: &mut metrics_sync,
    };
    run_active_time_heartbeat_tick_with_app_nap(
        &mut context,
        5_000,
        1_000_000,
        Some((workflow_runtime, agent_sessions, app_nap_guard)),
        |_, _, _| panic!("uninitialized tick must not emit"),
    );
}

#[test]
fn uninitialized_heartbeat_tick_gates_app_nap_on_active_scripts_or_pending_permissions() {
    let dir = tempfile::tempdir().expect("temp dir");

    // 1. Neither active scripts nor pending permissions -> inactive.
    let runtime_none = WorkflowRuntimeManager::new();
    let registry_none = AgentSessionRegistry::new();
    let guard_none = new_stub_app_nap_guard();
    assert!(!runtime_none.has_active_scripts());
    assert!(!registry_none.has_any_pending_permissions());
    run_uninitialized_tick(&dir, &runtime_none, &registry_none, &guard_none);
    assert!(!guard_none.is_active());

    // 2. Active scripts only -> active; clearing scripts returns to inactive.
    let runtime_script = WorkflowRuntimeManager::new();
    let cancel_token = runtime_script.register_script_cancel(1, "script-1");
    let registry_empty = AgentSessionRegistry::new();
    let guard_script = new_stub_app_nap_guard();
    assert!(runtime_script.has_active_scripts());
    assert!(!registry_empty.has_any_pending_permissions());
    run_uninitialized_tick(&dir, &runtime_script, &registry_empty, &guard_script);
    assert!(guard_script.is_active());

    runtime_script.unregister_script_cancel(1, "script-1", &cancel_token);
    assert!(!runtime_script.has_active_scripts());
    run_uninitialized_tick(&dir, &runtime_script, &registry_empty, &guard_script);
    assert!(!guard_script.is_active());

    // 3. Pending permissions only -> active.
    let runtime_empty = WorkflowRuntimeManager::new();
    let registry_pending = AgentSessionRegistry::new();
    registry_pending.register(1, 7, Arc::new(PendingPermissionOnlyHandle));
    let guard_pending = new_stub_app_nap_guard();
    assert!(!runtime_empty.has_active_scripts());
    assert!(registry_pending.has_any_pending_permissions());
    run_uninitialized_tick(&dir, &runtime_empty, &registry_pending, &guard_pending);
    assert!(guard_pending.is_active());
}
