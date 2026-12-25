//! Antigravity 结构化会话测试公共辅助函数。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::session::AntigravitySessionConfig;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_spawn::ProviderSpawnOverrides;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem,
};

pub(super) fn install_sink_and_log(
    broadcaster: &AgentEventBroadcaster,
    session_id: i64,
    log_path: &Path,
) -> Arc<Mutex<Vec<AgentStreamEventEnvelope>>> {
    let sink = Arc::new(Mutex::new(Vec::new()));
    let sink_cb = Arc::clone(&sink);
    let _ = broadcaster
        .throttle_timer
        .test_sink
        .set(Arc::new(move |env| {
            sink_cb.lock().expect("sink").push(env);
        }));
    broadcaster.register_session(session_id);
    broadcaster
        .persistence
        .lock()
        .expect("persistence")
        .get_mut(&session_id)
        .expect("session registered")
        .log_path = Some(log_path.to_string_lossy().into_owned());
    sink
}

pub(super) fn sink_assistant_items(envs: &[AgentStreamEventEnvelope]) -> Vec<String> {
    envs.iter()
        .filter_map(|env| match &env.event {
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage { text, .. },
                ..
            } => Some(text.to_string()),
            _ => None,
        })
        .collect()
}

pub(super) fn assert_sink_envelopes_valid(
    envs: &[AgentStreamEventEnvelope],
    session_id: i64,
    min_seq: u64,
) -> u64 {
    assert!(!envs.is_empty(), "test_sink 不应为空");
    let expected_epoch = envs[0].epoch.clone();
    assert!(expected_epoch.starts_with("epoch-"));
    let mut prev_seq = min_seq;
    for env in envs {
        assert_eq!(env.session_id, session_id);
        assert_eq!(env.epoch, expected_epoch);
        assert!(env.seq > prev_seq, "seq 必须严格递增");
        prev_seq = env.seq;
    }
    assert!(envs.iter().any(|env| env.log_offset.is_some()));
    prev_seq
}

pub(super) fn base_config(
    binary: &Path,
    cwd: &Path,
    event_log: Arc<Mutex<Vec<AgentStreamEvent>>>,
) -> AntigravitySessionConfig {
    AntigravitySessionConfig {
        project_id: 7,
        session_id: 9,
        binary: binary.to_string_lossy().into_owned(),
        cwd: cwd.to_string_lossy().into_owned(),
        dangerous: false,
        mode_id: None,
        model: None,
        effort: None,
        resume_session_id: None,
        config_home: Some(cwd.to_path_buf()),
        broadcaster: AgentEventBroadcaster::new(),
        spawn_overrides: ProviderSpawnOverrides::default(),
        event_log,
        subagent_poll_interval_ms: Some(25),
        transient_retry_delays_ms: None,
        detached_quiet_window_ms: None,
        stalled_bg_idle_quiet_window_ms: None,
    }
}

pub(super) fn write_script(dir: &Path, name: &str, source: &str) -> PathBuf {
    let script_path = dir.join(name);
    fs::write(&script_path, source).expect("write fake acp script");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut permissions = fs::metadata(&script_path).expect("meta").permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&script_path, permissions).expect("chmod");
    }
    script_path
}

pub(super) fn wait_until(
    budget: Duration,
    events: &Arc<Mutex<Vec<AgentStreamEvent>>>,
    ready: impl Fn(&[AgentStreamEvent]) -> bool,
) -> Vec<AgentStreamEvent> {
    let deadline = Instant::now() + budget;
    loop {
        let current = events.lock().expect("event log").clone();
        if ready(&current) {
            return current;
        }
        if Instant::now() >= deadline {
            panic!("expected stream event did not arrive in time: {current:?}");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

pub(super) fn turn_completed_count(events: &[AgentStreamEvent]) -> usize {
    events
        .iter()
        .filter(|event| {
            matches!(
                event,
                AgentStreamEvent::TurnCompleted {
                    stop_reason: Some(reason),
                    ..
                } if reason == "end_turn"
            )
        })
        .count()
}

pub(super) fn timeline_texts(events: &[AgentStreamEvent], kind: &str) -> Vec<String> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentStreamEvent::Timeline { item, .. } => match (kind, item) {
                ("user", AgentTimelineItem::UserMessage { text, .. }) => Some(text.clone()),
                ("assistant", AgentTimelineItem::AssistantMessage { text, .. }) => {
                    Some(text.to_string())
                }
                ("reasoning", AgentTimelineItem::Reasoning { text, .. }) => Some(text.to_string()),
                _ => None,
            },
            _ => None,
        })
        .collect()
}

pub(super) fn assert_process_gone(pid_file: &Path) {
    let deadline = Instant::now() + Duration::from_secs(5);
    let pid = loop {
        if let Ok(text) = fs::read_to_string(pid_file) {
            if let Ok(pid) = text.trim().parse::<i32>() {
                break pid;
            }
        }
        if Instant::now() >= deadline {
            panic!("fake acp did not write pid file: {}", pid_file.display());
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    loop {
        let alive = std::process::Command::new("kill")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .args(["-0", &pid.to_string()])
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
        if !alive {
            return;
        }
        if Instant::now() >= deadline {
            panic!("process {pid} is still alive after shutdown");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}
