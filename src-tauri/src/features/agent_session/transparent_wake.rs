//! Transparent on-demand wake for hibernated structured agent sessions.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock, Weak};

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, DefaultAgentSessionProviderFactory,
};
use crate::agent::session_handle::{AgentSessionHandle, HibernatedRuntimeSnapshot};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::features::agent_session::commands::no_structured_session_error;
use crate::features::agent_session::service::{
    agent_session_error_to_command_error, AgentSessionService,
};
use crate::types::errors::CommandError;

pub(crate) struct WakeTarget<'a> {
    pub(crate) service: &'a AgentSessionService<'a>,
    pub(crate) data_dir: &'a Path,
    pub(crate) project_id: i64,
    pub(crate) session_id: i64,
    pub(crate) agent_sessions: &'a AgentSessionRegistry,
    pub(crate) broadcaster: &'a AgentEventBroadcaster,
    pub(crate) factory: &'a dyn AgentSessionProviderFactory,
}

fn wake_locks() -> &'static Mutex<HashMap<i64, Weak<Mutex<()>>>> {
    static LOCKS: OnceLock<Mutex<HashMap<i64, Weak<Mutex<()>>>>> = OnceLock::new();
    LOCKS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn session_wake_lock(session_id: i64) -> Arc<Mutex<()>> {
    let mut guard = wake_locks().lock().unwrap_or_else(|p| p.into_inner());
    guard.retain(|_, weak| weak.strong_count() > 0);
    if let Some(existing) = guard.get(&session_id).and_then(Weak::upgrade) {
        return existing;
    }
    let created = Arc::new(Mutex::new(()));
    guard.insert(session_id, Arc::downgrade(&created));
    created
}

#[cfg(not(test))]
pub(crate) fn ensure_structured_handle_or_wake(
    service: &AgentSessionService<'_>,
    data_dir: &Path,
    project_id: i64,
    session_id: i64,
    agent_sessions: &AgentSessionRegistry,
    broadcaster: &AgentEventBroadcaster,
) -> Result<Arc<dyn AgentSessionHandle>, CommandError> {
    ensure_structured_handle_or_wake_with_factory(
        service,
        data_dir,
        project_id,
        session_id,
        agent_sessions,
        broadcaster,
        &DefaultAgentSessionProviderFactory,
    )
}

pub(crate) fn ensure_structured_handle_or_wake_with_factory(
    service: &AgentSessionService<'_>,
    data_dir: &Path,
    project_id: i64,
    session_id: i64,
    agent_sessions: &AgentSessionRegistry,
    broadcaster: &AgentEventBroadcaster,
    factory: &dyn AgentSessionProviderFactory,
) -> Result<Arc<dyn AgentSessionHandle>, CommandError> {
    if let Some(handle) = agent_sessions.get(session_id) {
        agent_sessions.touch_activity(session_id);
        return Ok(handle);
    }
    if !agent_sessions.is_hibernated(session_id) {
        return Err(no_structured_session_error(session_id));
    }

    let wake_lock = session_wake_lock(session_id);
    let _wake_guard = wake_lock.lock().unwrap_or_else(|p| p.into_inner());

    if let Some(handle) = agent_sessions.get(session_id) {
        agent_sessions.touch_activity(session_id);
        return Ok(handle);
    }
    let Some(saved_snapshot) = agent_sessions.hibernated_snapshot(session_id) else {
        return Err(no_structured_session_error(session_id));
    };

    let session = match service.find_project_session_record(project_id, session_id) {
        Ok(record) => record,
        Err(error) => {
            let _ = agent_sessions.take_hibernated(session_id);
            return Err(error);
        }
    };

    agent_sessions.wait_for_hibernated_shutdown(session_id);

    if let Err(error) = service.resume_structured_agent_session_with_progress(
        data_dir,
        &session,
        project_id,
        None,
        false,
        agent_sessions,
        broadcaster,
        factory,
        None,
    ) {
        let _ = agent_sessions.take_hibernated(session_id);
        let _ = service.mark_session_stopped_after_restart(&session);
        return Err(error);
    }

    let Some(handle) = agent_sessions.get(session_id) else {
        let _ = agent_sessions.take_hibernated(session_id);
        return Err(no_structured_session_error(session_id));
    };
    agent_sessions.touch_activity(session_id);
    restore_hibernated_snapshot(handle.as_ref(), &saved_snapshot);
    Ok(handle)
}

fn non_empty_trimmed(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|text| !text.is_empty())
}

fn restore_hibernated_snapshot(handle: &dyn AgentSessionHandle, saved: &HibernatedRuntimeSnapshot) {
    let current = handle.hibernation_snapshot();
    if let Some(mode_id) = non_empty_trimmed(saved.mode_id.as_deref()) {
        if current.mode_id.as_deref() != Some(mode_id) {
            let _ = handle.set_mode(mode_id);
        }
    }
    if let Some(model) = non_empty_trimmed(saved.model.as_deref()) {
        if current.model.as_deref() != Some(model) {
            let _ = handle.set_model(model.to_string());
        }
    }
    if let Some(effort) = non_empty_trimmed(saved.effort.as_deref()) {
        if current.effort.as_deref() != Some(effort) {
            let _ = handle.set_effort(Some(effort.to_string()));
        }
    }
}

pub(crate) fn wake_and_apply(
    target: &WakeTarget<'_>,
    op: impl FnOnce(
        &dyn AgentSessionHandle,
    ) -> Result<(), crate::agent::session_handle::AgentSessionError>,
) -> Result<(), CommandError> {
    let handle = ensure_structured_handle_or_wake_with_factory(
        target.service,
        target.data_dir,
        target.project_id,
        target.session_id,
        target.agent_sessions,
        target.broadcaster,
        target.factory,
    )?;
    op(handle.as_ref()).map_err(agent_session_error_to_command_error)
}

pub(crate) fn wake_and_set_model(
    service: &AgentSessionService<'_>,
    data_dir: &Path,
    project_id: i64,
    session_id: i64,
    model_id: String,
    agent_sessions: &AgentSessionRegistry,
    broadcaster: &AgentEventBroadcaster,
) -> Result<(), CommandError> {
    let target = WakeTarget {
        service,
        data_dir,
        project_id,
        session_id,
        agent_sessions,
        broadcaster,
        factory: &DefaultAgentSessionProviderFactory,
    };
    wake_and_apply(&target, |handle| handle.set_model(model_id))
}

pub(crate) fn wake_and_set_effort(
    service: &AgentSessionService<'_>,
    data_dir: &Path,
    project_id: i64,
    session_id: i64,
    effort: Option<String>,
    agent_sessions: &AgentSessionRegistry,
    broadcaster: &AgentEventBroadcaster,
) -> Result<(), CommandError> {
    let target = WakeTarget {
        service,
        data_dir,
        project_id,
        session_id,
        agent_sessions,
        broadcaster,
        factory: &DefaultAgentSessionProviderFactory,
    };
    wake_and_apply(&target, |handle| handle.set_effort(effort))
}

pub(crate) fn wake_and_set_mode(
    service: &AgentSessionService<'_>,
    data_dir: &Path,
    project_id: i64,
    session_id: i64,
    mode_id: &str,
    agent_sessions: &AgentSessionRegistry,
    broadcaster: &AgentEventBroadcaster,
) -> Result<(), CommandError> {
    let target = WakeTarget {
        service,
        data_dir,
        project_id,
        session_id,
        agent_sessions,
        broadcaster,
        factory: &DefaultAgentSessionProviderFactory,
    };
    wake_and_apply(&target, |handle| handle.set_mode(mode_id))
}
