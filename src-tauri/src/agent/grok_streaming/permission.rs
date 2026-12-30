//! grok 结构化会话的 ACP 反向请求处理（权限审批）。

use std::collections::HashMap;
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Instant;

use serde_json::Value;

use crate::agent::acp_permission::{
    auto_allow_outcome, build_permission_request, decision_resolution, is_permission_request,
    outcome_for_decision, parse_options, permission_request_id, AcpPermissionOption,
};
use crate::agent::acp_session_flush::AcpSessionEmitter;
use crate::agent::grok_streaming::argv::should_always_approve;
use crate::agent::grok_streaming::session::GrokSessionConfig;
use crate::agent::grok_streaming::session_runtime::SessionState;
use crate::agent::grok_streaming::transport::GrokStreamingError;
use crate::types::agent_session::AgentPermissionDecision;
use crate::types::agent_session_stream::AgentStreamEvent;

/// 已挂起、等用户决策的权限请求。
struct PendingPermission {
    sender: mpsc::Sender<Value>,
    options: Vec<AcpPermissionOption>,
}

/// 反向请求挂起表。
///
/// 独立于 `SessionState`：等用户决策时会**阻塞**当前线程（传输层读线程），
/// 不能占着会话状态锁与 `emit_lock`。
#[derive(Default)]
pub(super) struct PermissionLedger {
    pending: Mutex<HashMap<String, PendingPermission>>,
}

impl PermissionLedger {
    pub(super) fn new() -> Self {
        Self::default()
    }

    pub(super) fn is_empty(&self) -> bool {
        self.pending
            .lock()
            .map(|pending| pending.is_empty())
            .unwrap_or(false)
    }

    pub(super) fn len(&self) -> usize {
        self.pending
            .lock()
            .map(|pending| pending.len())
            .unwrap_or(0)
    }

    #[cfg(test)]
    pub(super) fn insert_pending_for_test(&self, request_id: String, sender: mpsc::Sender<Value>) {
        self.pending.lock().expect("pending").insert(
            request_id,
            PendingPermission {
                sender,
                options: Vec::new(),
            },
        );
    }

    #[cfg(test)]
    pub(super) fn clear_pending_for_test(&self) {
        self.pending.lock().expect("pending").clear();
    }

    fn handle_request(
        &self,
        emitter: &AcpSessionEmitter<SessionState>,
        config: &GrokSessionConfig,
        rpc_id: &Value,
        params: &Value,
    ) -> Result<Value, GrokStreamingError> {
        let options = parse_options(params);
        if should_always_approve(config.mode_id.as_deref(), config.dangerous) {
            return auto_allow_outcome(&options).map_err(GrokStreamingError::from);
        }
        let request = build_permission_request(permission_request_id(rpc_id), None, params);
        let (sender, receiver) = mpsc::channel();
        {
            let mut pending = self
                .pending
                .lock()
                .map_err(|_| GrokStreamingError::Protocol("permission 锁中毒".into()))?;
            pending.insert(request.id.clone(), PendingPermission { sender, options });
        }
        emitter.emit_event(AgentStreamEvent::PermissionRequested { request });
        receiver
            .recv()
            .map_err(|_| GrokStreamingError::Closed("permission decision channel closed".into()))
    }

    /// 用户决策 → 写回被阻塞的 handler，并广播卡片消失。
    pub(super) fn resolve(
        &self,
        emitter: &AcpSessionEmitter<SessionState>,
        request_id: &str,
        decision: AgentPermissionDecision,
    ) -> Result<(), GrokStreamingError> {
        let (sender, outcome) = {
            let mut pending = self
                .pending
                .lock()
                .map_err(|_| GrokStreamingError::Protocol("permission 锁中毒".into()))?;
            let entry = pending.remove(request_id).ok_or_else(|| {
                GrokStreamingError::Protocol(format!("no pending permission request: {request_id}"))
            })?;
            match outcome_for_decision(decision, &entry.options) {
                Ok(outcome) => (entry.sender, outcome),
                Err(error) => {
                    pending.insert(request_id.to_string(), entry);
                    return Err(GrokStreamingError::from(error));
                }
            }
        };
        sender
            .send(outcome)
            .map_err(|_| GrokStreamingError::Closed("permission decision channel closed".into()))?;
        emitter.emit_event(AgentStreamEvent::PermissionResolved {
            request_id: request_id.to_string(),
            resolution: decision_resolution(decision).to_string(),
        });
        Ok(())
    }
}

/// 处理 agent→client 反向请求：先刷出前序流式尾帧并彻底释锁，再阻塞等待审批结果。
pub(super) fn handle_server_request(
    emitter: &AcpSessionEmitter<SessionState>,
    config: &GrokSessionConfig,
    ledger: &PermissionLedger,
    rpc_id: &Value,
    method: &str,
    params: &Value,
) -> Result<Value, GrokStreamingError> {
    if !is_permission_request(method) {
        return Err(GrokStreamingError::Protocol(format!(
            "unhandled ACP request: {method}"
        )));
    }
    emitter.run_and_emit(|guard| {
        let events = guard.mapper.flush_pending_at(Instant::now());
        (events, guard.mapper.next_flush_deadline())
    });
    ledger.handle_request(emitter, config, rpc_id, params)
}
