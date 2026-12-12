use super::*;
use serde_json::json;

#[test]
fn split_command_line_preserves_program_and_args() {
    let (program, args) = split_command_line("codex --dangerously-bypass-approvals-and-sandbox");

    assert_eq!(program, "codex");
    assert_eq!(args, vec!["--dangerously-bypass-approvals-and-sandbox"]);
}

#[test]
fn dispatch_response_routes_result_to_pending() {
    let state = TransportState {
        pending: Mutex::new(HashMap::new()),
        request_handlers: Mutex::new(HashMap::new()),
        notification_handler: Mutex::new(None),
        stderr_buffer: Mutex::new(String::new()),
        next_id: AtomicI64::new(1),
        stdin: Mutex::new(None),
        closed: Mutex::new(None),
    };
    let state = Arc::new(state);

    let (tx, rx) = mpsc::channel();
    state
        .pending
        .lock()
        .unwrap()
        .insert(42, PendingRequest { sender: Some(tx) });

    dispatch_message(
        &state,
        json!({ "id": 42, "result": { "thread": { "id": "thr_1" } } }),
    );

    let result = rx.recv_timeout(std::time::Duration::from_secs(1)).unwrap();
    assert_eq!(result.unwrap()["thread"]["id"], "thr_1");
}

#[test]
fn dispatch_response_routes_error_to_pending() {
    let state = TransportState {
        pending: Mutex::new(HashMap::new()),
        request_handlers: Mutex::new(HashMap::new()),
        notification_handler: Mutex::new(None),
        stderr_buffer: Mutex::new(String::new()),
        next_id: AtomicI64::new(1),
        stdin: Mutex::new(None),
        closed: Mutex::new(None),
    };
    let state = Arc::new(state);

    let (tx, rx) = mpsc::channel();
    state
        .pending
        .lock()
        .unwrap()
        .insert(7, PendingRequest { sender: Some(tx) });

    dispatch_message(&state, json!({ "id": 7, "error": { "message": "boom" } }));

    let result = rx.recv_timeout(std::time::Duration::from_secs(1)).unwrap();
    match result {
        Err(CodexAppServerError::ServerError { message }) => assert_eq!(message, "boom"),
        other => panic!("期望 ServerError，实际 {other:?}"),
    }
}

#[test]
fn dispatch_notification_invokes_handler() {
    let state = TransportState {
        pending: Mutex::new(HashMap::new()),
        request_handlers: Mutex::new(HashMap::new()),
        notification_handler: Mutex::new(None),
        stderr_buffer: Mutex::new(String::new()),
        next_id: AtomicI64::new(1),
        stdin: Mutex::new(None),
        closed: Mutex::new(None),
    };
    let state = Arc::new(state);

    let captured: Arc<Mutex<Vec<(String, Value)>>> = Arc::new(Mutex::new(Vec::new()));
    let captured_for_handler = Arc::clone(&captured);
    let handler: NotificationHandler = Arc::new(move |method, params| {
        captured_for_handler
            .lock()
            .unwrap()
            .push((method.to_string(), params.clone()));
    });
    if let Ok(mut notification_handler) = state.notification_handler.lock() {
        *notification_handler = Some(handler);
    }

    dispatch_message(
        &state,
        json!({ "method": "turn/started", "params": { "turn": { "id": "t1" } } }),
    );

    let captured = captured.lock().unwrap();
    assert_eq!(captured.len(), 1);
    assert_eq!(captured[0].0, "turn/started");
    assert_eq!(captured[0].1["turn"]["id"], "t1");
}
