//! JSON-RPC 2.0 帧分发与 stdin 行写回（`transport` 私有子模块）。

use std::io::Write;
use std::sync::atomic::Ordering;
use std::sync::{mpsc, Arc};

use serde_json::{json, Value};

use super::{
    AntigravityStreamingError, PendingRequest, PendingRpcResponse, ServerRequestHandler,
    TransportState, JSONRPC_INTERNAL_ERROR, JSONRPC_METHOD_NOT_FOUND,
};

pub(super) fn closed_reason(state: &TransportState) -> Option<String> {
    state.closed.lock().ok().and_then(|guard| guard.clone())
}

pub(super) fn remove_pending_entry(state: &TransportState, id: i64) {
    if let Ok(mut pending) = state.pending.lock() {
        pending.remove(&id);
    }
}

pub(super) fn fail_all_pending(state: &TransportState, reason: &str) {
    if let Ok(mut pending) = state.pending.lock() {
        for (_, mut entry) in pending.drain() {
            if let Some(sender) = entry.sender.take() {
                let _ = sender.send(Err(AntigravityStreamingError::Closed(reason.to_string())));
            }
        }
    }
}

pub(super) fn clear_handlers(state: &TransportState) {
    let notif = state
        .notification_handler
        .lock()
        .ok()
        .and_then(|mut g| g.take());
    let req = state.request_handler.lock().ok().and_then(|mut g| g.take());
    let exit = state
        .exit_state
        .lock()
        .ok()
        .and_then(|mut g| g.handler.take());
    drop((notif, req, exit));
}

pub(super) fn start_state_request(
    state: &Arc<TransportState>,
    method: &str,
    params: Value,
) -> Result<PendingRpcResponse, AntigravityStreamingError> {
    if let Some(message) = closed_reason(state) {
        return Err(AntigravityStreamingError::Closed(format!(
            "agy acp exited: {message}"
        )));
    }

    let id = state.next_id.fetch_add(1, Ordering::SeqCst);
    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params
    });
    let (tx, rx) = mpsc::channel::<Result<Value, AntigravityStreamingError>>();
    {
        let mut pending = state
            .pending
            .lock()
            .map_err(|_| AntigravityStreamingError::Protocol("pending lock poisoned".into()))?;
        if let Some(message) = closed_reason(state) {
            return Err(AntigravityStreamingError::Closed(format!(
                "agy acp exited: {message}"
            )));
        }
        pending.insert(id, PendingRequest { sender: Some(tx) });
    }

    if let Err(error) = write_state_line(state, &payload) {
        remove_pending_entry(state, id);
        return Err(error);
    }

    Ok(PendingRpcResponse {
        state: Arc::clone(state),
        id,
        method: method.to_string(),
        receiver: rx,
    })
}

pub(super) fn dispatch_message(state: &TransportState, value: Value) {
    if let (Some(rpc_id), Some(method)) = (
        jsonrpc_id(&value),
        value.get("method").and_then(Value::as_str),
    ) {
        dispatch_server_request(state, rpc_id, method, &value);
        return;
    }
    match value.get("id").and_then(Value::as_i64) {
        Some(id) => dispatch_response(state, id, value),
        None => {
            if let Some(method) = value.get("method").and_then(Value::as_str) {
                dispatch_notification(state, method, &value);
            }
        }
    }
}

pub(super) fn build_server_request_response(
    id: Value,
    method: &str,
    params: &Value,
    handler: Option<ServerRequestHandler>,
) -> Value {
    match handler {
        Some(handler) => match handler(&id, method, params) {
            Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
            Err(AntigravityStreamingError::MethodNotFound(detail)) => json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": JSONRPC_METHOD_NOT_FOUND, "message": detail }
            }),
            Err(error) => json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": JSONRPC_INTERNAL_ERROR, "message": error.to_string() }
            }),
        },
        None => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": JSONRPC_METHOD_NOT_FOUND,
                "message": format!("Method not found: {method}")
            }
        }),
    }
}

pub(super) fn write_state_line(
    state: &TransportState,
    value: &Value,
) -> Result<(), AntigravityStreamingError> {
    let mut line = serde_json::to_string(value)?;
    line.push('\n');
    let mut stdin_guard = state
        .stdin
        .lock()
        .map_err(|_| AntigravityStreamingError::Protocol("stdin lock poisoned".into()))?;
    let stdin = stdin_guard
        .as_mut()
        .ok_or_else(|| AntigravityStreamingError::Closed("agy acp stdin closed".into()))?;
    stdin.write_all(line.as_bytes())?;
    stdin.flush()?;
    Ok(())
}

fn jsonrpc_id(value: &Value) -> Option<Value> {
    let id = value.get("id")?;
    (id.is_number() || id.is_string()).then(|| id.clone())
}

fn dispatch_server_request(state: &TransportState, id: Value, method: &str, value: &Value) {
    let params = value.get("params").cloned().unwrap_or(Value::Null);
    let handler = state
        .request_handler
        .lock()
        .ok()
        .and_then(|guard| guard.clone());
    let payload = build_server_request_response(id, method, &params, handler);
    let _ = write_state_line(state, &payload);
}

fn dispatch_response(state: &TransportState, id: i64, value: Value) {
    let mut pending = match state.pending.lock() {
        Ok(guard) => guard,
        Err(_) => return,
    };
    let Some(mut entry) = pending.remove(&id) else {
        return;
    };
    let result = if let Some(error) = value.get("error") {
        let message = error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("Unknown error")
            .to_string();
        Err(AntigravityStreamingError::ServerError { message })
    } else {
        Ok(value.get("result").cloned().unwrap_or(Value::Null))
    };
    if let Some(sender) = entry.sender.take() {
        let _ = sender.send(result);
    }
}

fn dispatch_notification(state: &TransportState, method: &str, value: &Value) {
    let params = value.get("params").cloned().unwrap_or(Value::Null);
    if let Ok(guard) = state.notification_handler.lock() {
        if let Some(handler) = guard.as_ref() {
            handler(method, &params);
        }
    }
}
