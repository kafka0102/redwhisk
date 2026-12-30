use std::sync::atomic::{AtomicUsize, Ordering};

use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::types::agent_session::{AgentMessageAttachment, AgentPermissionDecision};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};

/// 只记录 `shutdown` 调用次数的句柄替身：其余方法为空实现。
pub(crate) struct RecordingStubHandle {
    shutdown_count: AtomicUsize,
    on_shutdown: std::sync::Mutex<Option<Box<dyn Fn() + Send>>>,
}

impl RecordingStubHandle {
    pub(crate) fn new() -> Self {
        Self {
            shutdown_count: AtomicUsize::new(0),
            on_shutdown: std::sync::Mutex::new(None),
        }
    }

    pub(crate) fn with_on_shutdown(on_shutdown: impl Fn() + Send + 'static) -> Self {
        Self {
            shutdown_count: AtomicUsize::new(0),
            on_shutdown: std::sync::Mutex::new(Some(Box::new(on_shutdown))),
        }
    }

    pub(crate) fn shutdown_count(&self) -> usize {
        self.shutdown_count.load(Ordering::Acquire)
    }
}

impl AgentSessionHandle for RecordingStubHandle {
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
    fn shutdown(&self) {
        self.shutdown_count.fetch_add(1, Ordering::AcqRel);
        if let Ok(guard) = self.on_shutdown.lock() {
            if let Some(callback) = guard.as_ref() {
                callback();
            }
        }
    }
    fn thread_id(&self) -> Option<String> {
        None
    }
}
