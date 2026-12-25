use std::sync::Arc;

use super::tests::{
    insert_session_list_row, setup_session_list_database, test_agent_session_service,
    ControllableHandle,
};
use crate::agent::session_handle::AgentSessionHandle;
use crate::types::agent_session::AgentSessionStatus;

#[test]
fn resume_agent_session_short_circuits_when_already_registered() {
    let connection = setup_session_list_database();
    insert_session_list_row(
        &connection,
        601,
        Some(61),
        Some("registered resume issue"),
        Some("review"),
        AgentSessionStatus::Stopped,
        100,
        Some(200),
    );
    // 写入可续接 thread id
    connection
        .execute(
            "UPDATE agent_sessions SET provider_session_id = 'thread-resume', status = 'stopped' WHERE id = 601",
            [],
        )
        .expect("set thread id");
    let service = test_agent_session_service(&connection);
    let registry = crate::agent::session_registry::AgentSessionRegistry::new();
    let broadcaster = crate::agent::agent_event_broadcaster::AgentEventBroadcaster::new();
    let pty = crate::agent::pty_session_manager::PtySessionManager::new();
    registry.register(
        1,
        601,
        Arc::new(ControllableHandle {
            thread_id: Some("thread-active".into()),
            send_error: None,
            shutdown_count: Arc::new(std::sync::Mutex::new(0)),
        }),
    );
    let result = service
        .resume_agent_session(
            std::env::temp_dir().as_path(),
            crate::types::agent_session::ResumeAgentSessionInput {
                project_id: 1,
                session_id: 601,
                reopen_completed: false,
                workspace_branch: None,
            },
            &registry,
            &broadcaster,
            &pty,
        )
        .expect("resume short circuit");
    assert_eq!(result.session_id, 601);
    assert_eq!(result.thread_id, "thread-active");
}

#[test]
fn register_replacing_shuts_down_replaced_handle_once_and_keeps_new() {
    let registry = crate::agent::session_registry::AgentSessionRegistry::new();
    let old_shutdowns = Arc::new(std::sync::Mutex::new(0));
    let new_shutdowns = Arc::new(std::sync::Mutex::new(0));
    let old_handle: Arc<dyn AgentSessionHandle> = Arc::new(ControllableHandle {
        thread_id: Some("thread-old".into()),
        send_error: None,
        shutdown_count: Arc::clone(&old_shutdowns),
    });
    let new_handle: Arc<dyn AgentSessionHandle> = Arc::new(ControllableHandle {
        thread_id: Some("thread-new".into()),
        send_error: None,
        shutdown_count: Arc::clone(&new_shutdowns),
    });

    crate::features::agent_session::register_replacing(&registry, 1, 701, old_handle);
    crate::features::agent_session::register_replacing(&registry, 1, 701, Arc::clone(&new_handle));

    assert_eq!(*old_shutdowns.lock().expect("old shutdowns"), 1);
    assert_eq!(*new_shutdowns.lock().expect("new shutdowns"), 0);
    assert!(registry
        .get(701)
        .is_some_and(|current| Arc::ptr_eq(&current, &new_handle)));
}

#[test]
fn register_replacing_same_arc_does_not_shutdown_handle() {
    let registry = crate::agent::session_registry::AgentSessionRegistry::new();
    let shutdowns = Arc::new(std::sync::Mutex::new(0));
    let handle: Arc<dyn AgentSessionHandle> = Arc::new(ControllableHandle {
        thread_id: Some("thread-same".into()),
        send_error: None,
        shutdown_count: Arc::clone(&shutdowns),
    });

    crate::features::agent_session::register_replacing(&registry, 1, 702, Arc::clone(&handle));
    crate::features::agent_session::register_replacing(&registry, 1, 702, Arc::clone(&handle));

    assert_eq!(*shutdowns.lock().expect("shutdowns"), 0);
    assert!(registry
        .get(702)
        .is_some_and(|current| Arc::ptr_eq(&current, &handle)));
}
