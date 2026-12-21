use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use super::protocol::is_document_open_notification;
use super::reader::{
    handshake_and_listen, kill_and_wait_child, DiagnosticsListener, Handshake, PendingResponses,
    HANDSHAKE_TIMEOUT,
};
use super::readiness::{Readiness, ReadinessConfig};
use super::resolver::LanguageRuntime;
use super::rpc::{file_uri, write_rpc};
use crate::types::code_language::CodeLanguageUnavailableReason;

const NEXT_REQUEST_ID: i64 = 3;

#[derive(Debug)]
pub struct LanguageHost {
    child: Arc<Mutex<Option<Child>>>,
    stdin: Arc<Mutex<ChildStdin>>,
    pending: PendingResponses,
    next_id: AtomicI64,
    readiness: Arc<Readiness>,
    handshake: Handshake,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SpawnLanguageHostError {
    Unavailable(CodeLanguageUnavailableReason),
}

impl LanguageHost {
    pub fn spawn(runtime: &LanguageRuntime) -> Result<Self, SpawnLanguageHostError> {
        Self::spawn_with_diagnostics(runtime, Arc::new(|_, _| {}))
    }

    pub fn spawn_with_diagnostics(
        runtime: &LanguageRuntime,
        on_diagnostics: DiagnosticsListener,
    ) -> Result<Self, SpawnLanguageHostError> {
        Self::spawn_with_readiness(runtime, on_diagnostics, ReadinessConfig::default())
    }

    pub(crate) fn spawn_with_readiness(
        runtime: &LanguageRuntime,
        on_diagnostics: DiagnosticsListener,
        readiness_config: ReadinessConfig,
    ) -> Result<Self, SpawnLanguageHostError> {
        let mut command = Command::new(&runtime.program);
        command
            .args(&runtime.args)
            .current_dir(&runtime.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        let mut child = command.spawn().map_err(|_| {
            SpawnLanguageHostError::Unavailable(CodeLanguageUnavailableReason::SpawnFailed)
        })?;
        let stdin = child
            .stdin
            .take()
            .ok_or(SpawnLanguageHostError::Unavailable(
                CodeLanguageUnavailableReason::SpawnFailed,
            ))?;
        let stdout = child
            .stdout
            .take()
            .ok_or(SpawnLanguageHostError::Unavailable(
                CodeLanguageUnavailableReason::SpawnFailed,
            ))?;
        let stdin = Arc::new(Mutex::new(stdin));
        let pending: PendingResponses = Arc::new(Mutex::new(Default::default()));
        let readiness = Arc::new(Readiness::new(readiness_config));
        let handshake = Handshake::new();

        let initialize = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "processId": std::process::id(),
                "rootUri": file_uri(&runtime.cwd),
                "rootPath": runtime.cwd,
                // 声明 workDoneProgress 后语言服务才会推送项目加载 `$/progress`（就绪判定依赖它）。
                "capabilities": {
                    "window": { "workDoneProgress": true }
                },
                "initializationOptions": {
                    "hostInfo": "RedWhisk",
                    "tsserver": {
                        "path": runtime.tsserver_path
                    }
                }
            }
        });

        let child = Arc::new(Mutex::new(Some(child)));
        if let Err(reason) = handshake_and_listen(
            Arc::clone(&stdin),
            stdout,
            Arc::clone(&child),
            initialize,
            on_diagnostics,
            Arc::clone(&pending),
            Arc::clone(&readiness),
            handshake.clone(),
        ) {
            handshake.mark_failed();
            kill_and_wait_child(&child);
            return Err(SpawnLanguageHostError::Unavailable(reason));
        }

        Ok(Self {
            child,
            stdin,
            pending,
            next_id: AtomicI64::new(NEXT_REQUEST_ID),
            readiness,
            handshake,
        })
    }

    pub fn is_alive(&self) -> bool {
        match self.child.lock() {
            Ok(mut guard) => match guard.as_mut() {
                Some(child) => matches!(child.try_wait(), Ok(None)),
                None => false,
            },
            Err(_) => false,
        }
    }

    #[cfg(test)]
    pub(crate) fn wait_until_handshake(&self, timeout: Duration) -> bool {
        self.handshake.wait(timeout)
    }

    #[cfg(test)]
    pub(crate) fn lock_child_for_test(&self) -> std::sync::MutexGuard<'_, Option<Child>> {
        self.child.lock().expect("lock child for test")
    }

    pub fn write_message(&self, value: &Value) -> std::io::Result<()> {
        if !self.handshake.wait(HANDSHAKE_TIMEOUT) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::NotConnected,
                "language host handshake failed",
            ));
        }
        if is_document_open_notification(value) {
            self.readiness.document_opened();
        }
        let mut stdin = self
            .stdin
            .lock()
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::Other, error.to_string()))?;
        write_rpc(&mut *stdin, value)
    }

    pub fn request(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> std::io::Result<Value> {
        // 语义项目加载中先等就绪，避免拿到加载期的本文件 import 子句假结果。
        // `false` 表示宿主已停止或等待超限，调用方按未就绪返回。
        if !self.readiness.await_ready() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::NotConnected,
                "language intelligence not ready",
            ));
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let request_id = json!(id);
        let (sender, receiver) = mpsc::channel();
        {
            let mut pending = self.pending.lock().map_err(|error| {
                std::io::Error::new(std::io::ErrorKind::Other, error.to_string())
            })?;
            pending.insert(request_id.clone(), sender);
        }
        if let Err(error) = self.write_message(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        })) {
            if let Ok(mut pending) = self.pending.lock() {
                pending.remove(&request_id);
            }
            return Err(error);
        }
        match receiver.recv_timeout(timeout) {
            Ok(message) => Ok(message),
            Err(error) => {
                if let Ok(mut pending) = self.pending.lock() {
                    pending.remove(&request_id);
                }
                Err(std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    error.to_string(),
                ))
            }
        }
    }

    pub fn stop(&self) {
        self.readiness.host_stopped();
        self.handshake.mark_failed();
        kill_and_wait_child(&self.child);
    }
}

impl Drop for LanguageHost {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
#[path = "host_tests.rs"]
mod tests;
