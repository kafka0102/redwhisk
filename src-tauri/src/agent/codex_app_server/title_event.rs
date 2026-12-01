use std::sync::{Arc, Mutex};

use crate::types::agent_session_stream::AgentStreamEvent;

use super::session::{is_session_user_thread, SessionState};

pub(super) fn build_thread_name_updated_events(
    state: &Arc<Mutex<SessionState>>,
    thread_id: Option<String>,
    thread_name: Option<String>,
) -> Vec<AgentStreamEvent> {
    let is_user_thread = state
        .lock()
        .ok()
        .map(|session| is_session_user_thread(session.thread_id.as_deref(), thread_id.as_deref()))
        .unwrap_or(true);
    if !is_user_thread {
        return Vec::new();
    }
    let Some(title) = thread_name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
    else {
        return Vec::new();
    };
    vec![AgentStreamEvent::SessionTitleUpdated { title }]
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::build_thread_name_updated_events;
    use crate::agent::codex_app_server::session::tests::empty_state;
    use crate::types::agent_session_stream::AgentStreamEvent;

    #[test]
    fn emits_session_title_updated_for_matching_user_thread() {
        let state = Arc::new(Mutex::new(empty_state()));
        state.lock().expect("lock").thread_id = Some("thr_main".into());

        let events = build_thread_name_updated_events(
            &state,
            Some("thr_main".into()),
            Some("  Refactor title capture  ".into()),
        );
        assert_eq!(
            events,
            vec![AgentStreamEvent::SessionTitleUpdated {
                title: "Refactor title capture".into(),
            }]
        );
    }

    #[test]
    fn ignores_subagent_thread_and_blank_titles() {
        let state = Arc::new(Mutex::new(empty_state()));
        state.lock().expect("lock").thread_id = Some("thr_main".into());

        let child_events = build_thread_name_updated_events(
            &state,
            Some("thr_child".into()),
            Some("Child Thread".into()),
        );
        assert!(child_events.is_empty());

        let blank_events = build_thread_name_updated_events(
            &state,
            Some("thr_main".into()),
            Some("   \t  ".into()),
        );
        assert!(blank_events.is_empty());
    }
}
