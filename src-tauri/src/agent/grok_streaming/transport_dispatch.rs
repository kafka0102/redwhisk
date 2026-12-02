//! JSON-RPC 2.0 帧分发与 stdin 行写回（`transport` 私有子模块）。

use std::io::Write;

use serde_json::{json, Value};

use super::{GrokStreamingError, TransportState};

pub(super) fn dispatch_message(state: &TransportState, value: Value) {
    // 带 `id` + `method` 的是 server→client 反向请求（如 session/request_permission），
    // 必须回复，否则 agent 会一直等它。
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

fn jsonrpc_id(value: &Value) -> Option<Value> {
    let id = value.get("id")?;
    (id.is_number() || id.is_string()).then(|| id.clone())
}

fn dispatch_server_request(state: &TransportState, id: Value, method: &str, value: &Value) {
    let params = value.get("params").cloned().unwrap_or(Value::Null);
    let handler = state
        .server_request_handler
        .lock()
        .ok()
        .and_then(|guard| guard.clone());
    let payload = match handler {
        Some(handler) => match handler(&id, method, &params) {
            Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
            Err(error) => json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32603, "message": error.to_string() }
            }),
        },
        None => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": -32601, "message": format!("unhandled ACP request: {method}") }
        }),
    };
    // 写失败（stdin 已关闭）不致命：等待方由 EOF 收尾。
    let _ = write_state_line(state, &payload);
}

pub(super) fn write_state_line(
    state: &TransportState,
    value: &Value,
) -> Result<(), GrokStreamingError> {
    let mut line = serde_json::to_string(value)?;
    line.push('\n');
    let mut stdin_guard = state
        .stdin
        .lock()
        .map_err(|_| GrokStreamingError::Protocol("grok agent stdio stdin lock poisoned".into()))?;
    let stdin = stdin_guard
        .as_mut()
        .ok_or_else(|| GrokStreamingError::Closed("grok agent stdio stdin closed".into()))?;
    stdin.write_all(line.as_bytes())?;
    stdin.flush()?;
    Ok(())
}

fn dispatch_response(state: &TransportState, id: i64, value: Value) {
    let mut pending = match state.pending.lock() {
        Ok(guard) => guard,
        Err(_) => return,
    };
    let Some(mut entry) = pending.remove(&id) else {
        return;
    };
    drop(pending);
    let result = if let Some(error) = value.get("error") {
        let message = error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("Unknown error")
            .to_string();
        Err(GrokStreamingError::ServerError { message })
    } else {
        Ok(value.get("result").cloned().unwrap_or(Value::Null))
    };
    if let Ok(ref val) = result {
        if let Some(cb) = entry.on_success.take() {
            cb(val);
        }
    }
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
