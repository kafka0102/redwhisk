use super::*;
use crate::types::agent_session::{AgentMessageAttachment, AgentPermissionDecision};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use std::sync::Mutex;

fn base_request(agent_type: AgentType) -> AgentSessionStartRequest {
    AgentSessionStartRequest {
        agent_type,
        project_id: 1,
        session_id: 42,
        binary: "fake-binary".into(),
        cwd: "/tmp".into(),
        mode_id: None,
        dangerous: false,
        model: None,
        effort: None,
        resume_thread_id: None,
        broadcaster: AgentEventBroadcaster::new(),
        config_home: None,
        spawn_overrides: ProviderSpawnOverrides::default(),
    }
}

#[test]
fn plan_routes_codex_with_required_backfill() {
    let request = base_request(AgentType::Codex);
    let plan = plan_provider_start(&request).expect("plan");
    assert_eq!(
        plan,
        ProviderStartPlan::Codex {
            mode: PlannedCodexMode::FullAccess,
            backfill: ThreadIdBackfill::Required,
        }
    );
}

#[test]
fn plan_routes_claude_new_with_defer_backfill() {
    let request = base_request(AgentType::Claude);
    let plan = plan_provider_start(&request).expect("plan");
    assert_eq!(
        plan,
        ProviderStartPlan::Claude {
            backfill: ThreadIdBackfill::DeferToStream,
        }
    );
}

#[test]
fn plan_routes_claude_resume_with_when_present_backfill() {
    let mut request = base_request(AgentType::Claude);
    request.resume_thread_id = Some("claude-sess-1".into());
    let plan = plan_provider_start(&request).expect("plan");
    assert_eq!(
        plan,
        ProviderStartPlan::Claude {
            backfill: ThreadIdBackfill::WhenPresent,
        }
    );
}

#[test]
fn resolve_codex_mode_accepts_canonical_and_aliases() {
    assert_eq!(
        resolve_codex_mode(Some("auto"), false).unwrap(),
        PlannedCodexMode::Auto
    );
    assert_eq!(
        resolve_codex_mode(Some("full-access"), false).unwrap(),
        PlannedCodexMode::FullAccess
    );
    assert_eq!(
        resolve_codex_mode(Some("read-only"), false).unwrap(),
        PlannedCodexMode::ReadOnly
    );
    assert_eq!(
        resolve_codex_mode(Some("default"), false).unwrap(),
        PlannedCodexMode::FullAccess
    );
    assert_eq!(
        resolve_codex_mode(Some(""), false).unwrap(),
        PlannedCodexMode::FullAccess
    );
    assert_eq!(
        resolve_codex_mode(Some("read_only"), false).unwrap(),
        PlannedCodexMode::ReadOnly
    );
    assert_eq!(
        resolve_codex_mode(Some("danger-full-access"), false).unwrap(),
        PlannedCodexMode::FullAccess
    );
    assert_eq!(
        resolve_codex_mode(None, false).unwrap(),
        PlannedCodexMode::FullAccess
    );
}

#[test]
fn resolve_codex_mode_rejects_unknown_unless_dangerous() {
    let err = resolve_codex_mode(Some("nope"), false).expect_err("unknown mode");
    assert!(matches!(err, AgentSessionError::UnsupportedMode(ref m) if m == "nope"));

    assert_eq!(
        resolve_codex_mode(Some("nope"), true).unwrap(),
        PlannedCodexMode::FullAccess
    );
}

#[test]
fn plan_rejects_illegal_codex_mode() {
    let mut request = base_request(AgentType::Codex);
    request.mode_id = Some("invalid-mode".into());
    let err = plan_provider_start(&request).expect_err("illegal mode");
    assert!(matches!(
        err,
        AgentSessionError::UnsupportedMode(ref m) if m == "invalid-mode"
    ));
}

#[test]
fn plan_maps_resume_field_without_changing_codex_backfill() {
    let mut request = base_request(AgentType::Codex);
    request.resume_thread_id = Some("thread-abc".into());
    request.mode_id = Some("read-only".into());
    let plan = plan_provider_start(&request).expect("plan");
    assert_eq!(
        plan,
        ProviderStartPlan::Codex {
            mode: PlannedCodexMode::ReadOnly,
            backfill: ThreadIdBackfill::Required,
        }
    );
}

/// 纯 fake factory：证明 trait 可注入，不依赖真实 provider 进程。
struct FakeProviderFactory {
    result: Mutex<Option<Result<StartedSession, AgentSessionError>>>,
    last_request: Mutex<Option<AgentSessionStartRequest>>,
}

struct FakeHandle {
    thread_id: Option<String>,
}

impl AgentSessionHandle for FakeHandle {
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
        self.thread_id.clone()
    }
}

impl AgentSessionProviderFactory for FakeProviderFactory {
    fn start(
        &self,
        request: AgentSessionStartRequest,
    ) -> Result<StartedSession, AgentSessionError> {
        *self.last_request.lock().expect("lock") = Some(request);
        self.result.lock().expect("lock").take().unwrap_or_else(|| {
            Err(AgentSessionError::Other(
                "fake result not configured".into(),
            ))
        })
    }
}

#[test]
fn fake_factory_is_injectable_and_returns_configured_session() {
    let factory = FakeProviderFactory {
        result: Mutex::new(Some(Ok(StartedSession {
            handle: Arc::new(FakeHandle {
                thread_id: Some("t-1".into()),
            }),
            thread_id: Some("t-1".into()),
            backfill: ThreadIdBackfill::Required,
        }))),
        last_request: Mutex::new(None),
    };

    let request = base_request(AgentType::Codex);
    let started = factory.start(request).expect("fake start");
    assert_eq!(started.thread_id.as_deref(), Some("t-1"));
    assert_eq!(started.backfill, ThreadIdBackfill::Required);
    assert_eq!(started.handle.thread_id().as_deref(), Some("t-1"));

    let captured = factory.last_request.lock().expect("lock").take();
    assert!(captured.is_some());
}

#[test]
fn fake_factory_can_simulate_start_failure() {
    let factory = FakeProviderFactory {
        result: Mutex::new(Some(Err(AgentSessionError::NotRunning(
            "spawn failed".into(),
        )))),
        last_request: Mutex::new(None),
    };
    let result = factory.start(base_request(AgentType::Codex));
    assert!(
        matches!(result, Err(AgentSessionError::NotRunning(_))),
        "expected NotRunning from fake factory"
    );
}

#[test]
fn default_factory_starts_claude_without_spawning_process() {
    // ClaudeSessionHandle::start 仅初始化状态，不启真实 claude 进程。
    let factory = DefaultAgentSessionProviderFactory;
    let mut request = base_request(AgentType::Claude);
    request.resume_thread_id = Some("resume-sess".into());
    let started = factory.start(request).expect("claude start");
    assert_eq!(started.thread_id.as_deref(), Some("resume-sess"));
    assert_eq!(started.backfill, ThreadIdBackfill::WhenPresent);
    assert_eq!(started.handle.thread_id().as_deref(), Some("resume-sess"));
}

#[test]
fn default_factory_claude_handle_persists_model_to_config_home() {
    let temp = tempfile::tempdir().expect("temp");
    let factory = DefaultAgentSessionProviderFactory;
    let mut request = base_request(AgentType::Claude);
    request.config_home = Some(temp.path().to_path_buf());
    let started = factory.start(request).expect("start");
    started
        .handle
        .set_model("sonnet".into())
        .expect("set model");
    let settings =
        crate::agent::claude_config::read_settings_from_home(temp.path()).expect("settings");
    assert_eq!(settings.model.as_deref(), Some("sonnet"));
}

#[test]
fn claude_handle_rejects_effort_via_trait() {
    let factory = DefaultAgentSessionProviderFactory;
    let started = factory
        .start(base_request(AgentType::Claude))
        .expect("start");
    let err = started
        .handle
        .set_effort(Some("high".into()))
        .expect_err("unsupported");
    assert!(matches!(err, AgentSessionError::UnsupportedMode(_)));
}

#[test]
fn plan_routes_opencode_new_with_defer_backfill() {
    let request = base_request(AgentType::OpenCode);
    let plan = plan_provider_start(&request).expect("plan");
    assert_eq!(
        plan,
        ProviderStartPlan::OpenCode {
            backfill: ThreadIdBackfill::DeferToStream,
        }
    );
}

#[test]
fn plan_routes_opencode_resume_with_when_present_backfill() {
    let mut request = base_request(AgentType::OpenCode);
    request.resume_thread_id = Some("ses_resume".into());
    let plan = plan_provider_start(&request).expect("plan");
    assert_eq!(
        plan,
        ProviderStartPlan::OpenCode {
            backfill: ThreadIdBackfill::WhenPresent,
        }
    );
}

#[test]
fn plan_routes_grok_new_with_defer_backfill() {
    let request = base_request(AgentType::Grok);
    let plan = plan_provider_start(&request).expect("plan");
    assert_eq!(
        plan,
        ProviderStartPlan::Grok {
            backfill: ThreadIdBackfill::DeferToStream,
        }
    );
}

#[test]
fn plan_routes_deepseek_new_with_defer_backfill() {
    let request = base_request(AgentType::DeepSeek);
    let plan = plan_provider_start(&request).expect("plan");
    assert_eq!(
        plan,
        ProviderStartPlan::DeepSeek {
            backfill: ThreadIdBackfill::DeferToStream,
        }
    );
}

#[test]
fn plan_routes_grok_resume_with_when_present_backfill() {
    let mut request = base_request(AgentType::Grok);
    request.resume_thread_id = Some("grok-session-1".into());
    let plan = plan_provider_start(&request).expect("plan");
    assert_eq!(
        plan,
        ProviderStartPlan::Grok {
            backfill: ThreadIdBackfill::WhenPresent,
        }
    );
}

#[test]
fn plan_routes_antigravity_new_with_defer_backfill() {
    let request = base_request(AgentType::Antigravity);
    let plan = plan_provider_start(&request).expect("plan");
    assert_eq!(
        plan,
        ProviderStartPlan::Antigravity {
            backfill: ThreadIdBackfill::DeferToStream,
        }
    );
}

#[test]
fn plan_routes_antigravity_resume_with_when_present_backfill() {
    let mut request = base_request(AgentType::Antigravity);
    request.resume_thread_id = Some("ag-session-1".into());
    let plan = plan_provider_start(&request).expect("plan");
    assert_eq!(
        plan,
        ProviderStartPlan::Antigravity {
            backfill: ThreadIdBackfill::WhenPresent,
        }
    );
}

#[test]
fn default_factory_starts_opencode_without_spawning_process() {
    let factory = DefaultAgentSessionProviderFactory;
    let mut request = base_request(AgentType::OpenCode);
    request.resume_thread_id = Some("ses_resume".into());
    request.dangerous = true;
    request.mode_id = Some("full-access".into());
    request.model = Some("openai/gpt-5".into());
    let started = factory.start(request).expect("opencode start");
    assert_eq!(started.thread_id.as_deref(), Some("ses_resume"));
    assert_eq!(started.backfill, ThreadIdBackfill::WhenPresent);
    assert_eq!(started.handle.thread_id().as_deref(), Some("ses_resume"));
}

#[test]
fn default_factory_forwards_config_home_for_antigravity_subagent_discovery() {
    let dir = tempfile::tempdir().expect("tempdir");
    let log_path = dir.path().join("factory-config-home.jsonl");
    let script_path = dir.path().join("fake-agy-factory.py");
    let script = format!(
        r#"#!/usr/bin/env python3
import json, sys
log_path = {log_path:?}
def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()
for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    msg = json.loads(raw)
    with open(log_path, "a", encoding="utf-8") as f:
        f.write(raw + "\n")
    m = msg.get("method")
    mid = msg.get("id")
    if m == "initialize":
        send({{"jsonrpc":"2.0","id":mid,"result":{{"protocolVersion":1}}}})
    elif m == "session/new":
        send({{"jsonrpc":"2.0","id":mid,"result":{{"sessionId":"factory-parent-1"}}}})
    elif m == "session/prompt":
        import time
        time.sleep(0.4)
        send({{"jsonrpc":"2.0","id":mid,"result":{{"stopReason":"end_turn"}}}})
    elif mid is not None:
        send({{"jsonrpc":"2.0","id":mid,"result":{{}}}})
"#,
        log_path = log_path.to_string_lossy().into_owned()
    );
    std::fs::write(&script_path, script).expect("write script");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = std::fs::metadata(&script_path).expect("meta").permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&script_path, perms).expect("chmod");
    }

    let cli_dir = dir.path().join(".gemini").join("antigravity-cli");
    std::fs::create_dir_all(&cli_dir).expect("mkdir cli_dir");
    let conn = rusqlite::Connection::open(cli_dir.join("conversation_summaries.db")).expect("db");
    conn.execute_batch(
        "CREATE TABLE conversation_summaries (
            conversation_id TEXT PRIMARY KEY,
            parent_conversation_id TEXT,
            title TEXT,
            agent_name TEXT,
            status TEXT,
            not_fully_idle INTEGER,
            killed INTEGER,
            last_modified_time TEXT
        );
        INSERT INTO conversation_summaries VALUES
            ('factory-child-1', 'factory-parent-1', 'Factory Child', NULL, 'CASCADE_RUN_STATUS_RUNNING', 1, 0, '01');",
    )
    .expect("seed db");

    let mut request = base_request(AgentType::Antigravity);
    request.binary = script_path.to_string_lossy().into_owned();
    request.cwd = dir.path().to_string_lossy().into_owned();
    request.config_home = Some(dir.path().to_path_buf());
    let started = DefaultAgentSessionProviderFactory
        .start(request)
        .expect("factory start antigravity");
    started
        .handle
        .send_message("trigger discovery".into(), Vec::new())
        .expect("send message");

    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
    let mut loaded = false;
    while std::time::Instant::now() < deadline {
        if let Ok(log) = std::fs::read_to_string(&log_path) {
            if log.contains("\"session/load\"") && log.contains("factory-child-1") {
                loaded = true;
                break;
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    started.handle.shutdown();
    assert!(
        loaded,
        "provider_factory must forward config_home so antigravity discovers subagents"
    );
}

#[test]
fn prepare_managed_start_request_sets_env_for_all_types() {
    use AgentType::*;
    for t in [Codex, Claude, OpenCode, Grok, DeepSeek, Antigravity] {
        let mut r = base_request(t);
        r.spawn_overrides
            .upsert_env("REDWHISK_MANAGED_SESSION", "0");
        let env = prepare_managed_start_request(r).spawn_overrides.extra_env;
        assert_eq!(env, vec![("REDWHISK_MANAGED_SESSION".into(), "1".into())]);
    }
}
