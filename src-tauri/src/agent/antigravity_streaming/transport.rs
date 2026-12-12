//! `agy acp` 子进程传输层（ACP：JSON-RPC 2.0 over stdio）。
//!
//! 只负责线级读写与生命周期：请求 id 关联、通知分发、server→client 反向请求写回、
//! 未支持方法回写 `-32601` 错误、子进程异常退出唤醒挂起请求并触发 `exit_handler`。
//! PATH / spawn 复用 [`crate::agent::provider_spawn`]。

use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Stdio};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;

use serde_json::{json, Value};

use crate::agent::acp_permission::AcpPermissionError;
use crate::agent::provider_spawn::{apply_extra_env, build_provider_command, split_command_line};

const DEFAULT_REQUEST_TIMEOUT_MS: u64 = 14 * 24 * 60 * 60 * 1000;
const STDERR_BUFFER_LIMIT: usize = 8192;

pub const JSONRPC_METHOD_NOT_FOUND: i64 = -32601;
pub const JSONRPC_INTERNAL_ERROR: i64 = -32603;
pub const CLIENT_INITIATED_CLOSE_REASON: &str = "client_shutdown";

const STDOUT_EOF_REASON: &str = "stdout EOF";

impl From<AcpPermissionError> for AntigravityStreamingError {
    fn from(error: AcpPermissionError) -> Self {
        AntigravityStreamingError::Protocol(error.to_string())
    }
}

/// Antigravity ACP 传输层错误。
#[derive(Debug, thiserror::Error)]
pub enum AntigravityStreamingError {
    #[error("agy binary not found: {0}")]
    BinaryNotFound(String),
    #[error("failed to spawn agy acp: {0}")]
    SpawnFailed(String),
    #[error("agy acp request timed out (method={method})")]
    RequestTimeout { method: String },
    #[error("agy acp server error: {message}")]
    ServerError { message: String },
    #[error("Method not found: {0}")]
    MethodNotFound(String),
    #[error("agy acp channel closed: {0}")]
    Closed(String),
    #[error("agy acp protocol error: {0}")]
    Protocol(String),
    #[error("agy acp serialization error: {0}")]
    Serialize(#[from] serde_json::Error),
    #[error("agy acp io error: {0}")]
    Io(#[from] std::io::Error),
}

/// server→client 通知回调：`(method, params)`。
pub type NotificationHandler = Arc<dyn Fn(&str, &Value) + Send + Sync>;

/// server→client 反向请求回调：`(id, method, params)`。
///
/// 返回 `Ok(result)` 写回同 `id` 的 JSON-RPC `result`；
/// 返回 `Err(MethodNotFound(_))` 写回 `-32601`；其余 `Err` 写回 `-32603`。
pub type ServerRequestHandler =
    Arc<dyn Fn(&Value, &str, &Value) -> Result<Value, AntigravityStreamingError> + Send + Sync>;

/// 子进程退出（stdout EOF）回调：参数为关闭原因字符串。
pub type ExitHandler = Arc<dyn Fn(String) + Send + Sync>;

struct PendingRequest {
    sender: Option<mpsc::Sender<Result<Value, AntigravityStreamingError>>>,
}

#[derive(Default)]
struct ExitState {
    handler: Option<ExitHandler>,
    exited_reason: Option<String>,
    notified: bool,
}

struct TransportState {
    pending: Mutex<HashMap<i64, PendingRequest>>,
    notification_handler: Mutex<Option<NotificationHandler>>,
    request_handler: Mutex<Option<ServerRequestHandler>>,
    exit_state: Mutex<ExitState>,
    stderr_buffer: Mutex<String>,
    closed: Mutex<Option<String>>,
    next_id: AtomicI64,
    stdin: Mutex<Option<ChildStdin>>,
}

/// 长驻 `agy acp` 子进程传输层。
#[derive(Clone)]
pub struct AntigravityStreamingTransport {
    state: Arc<TransportState>,
    child: Arc<Mutex<Option<Child>>>,
}

/// 已写入 stdin 的在途 JSON-RPC 请求凭证，将写入校验与等待解耦以支持并发 `session/prompt`。
pub struct PendingRpcResponse {
    state: Arc<TransportState>,
    id: i64,
    method: String,
    receiver: mpsc::Receiver<Result<Value, AntigravityStreamingError>>,
}

impl PendingRpcResponse {
    /// 等待响应（默认超时 14 天）。
    pub fn wait(self) -> Result<Value, AntigravityStreamingError> {
        self.wait_timeout(DEFAULT_REQUEST_TIMEOUT_MS)
    }

    /// 在指定毫秒内等待响应；超时或读通道断开时清理挂起表。
    pub fn wait_timeout(self, timeout_ms: u64) -> Result<Value, AntigravityStreamingError> {
        match self
            .receiver
            .recv_timeout(std::time::Duration::from_millis(timeout_ms))
        {
            Ok(result) => result,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                remove_pending_entry(&self.state, self.id);
                Err(AntigravityStreamingError::RequestTimeout {
                    method: self.method,
                })
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                remove_pending_entry(&self.state, self.id);
                Err(AntigravityStreamingError::Closed(
                    "agy acp reader thread exited".into(),
                ))
            }
        }
    }
}

impl AntigravityStreamingTransport {
    /// 通过 `provider_spawn::build_provider_command` 启动长驻 `agy acp` 子进程。
    pub fn spawn(
        program: &str,
        args: &[String],
        cwd: Option<&str>,
    ) -> Result<Self, AntigravityStreamingError> {
        Self::spawn_with_env(program, args, cwd, &[])
    }

    pub fn spawn_with_env(
        program: &str,
        args: &[String],
        cwd: Option<&str>,
        extra_env: &[(String, String)],
    ) -> Result<Self, AntigravityStreamingError> {
        let (program, preset) = split_command_line(program);
        if program.is_empty() {
            return Err(AntigravityStreamingError::SpawnFailed(
                "agy binary cannot be empty".into(),
            ));
        }
        let mut all_args = preset.into_iter().map(str::to_string).collect::<Vec<_>>();
        all_args.extend(args.iter().cloned());

        let mut command = build_provider_command(program, &all_args);
        apply_extra_env(&mut command, extra_env);
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(cwd) = cwd {
            command.current_dir(cwd);
        }

        let mut child = command.spawn().map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                AntigravityStreamingError::BinaryNotFound(format!("{program}: {error}"))
            } else {
                AntigravityStreamingError::SpawnFailed(error.to_string())
            }
        })?;

        let stdin = child.stdin.take().ok_or_else(|| {
            AntigravityStreamingError::SpawnFailed("child process missing stdin".into())
        })?;
        let stdout = child.stdout.take().ok_or_else(|| {
            AntigravityStreamingError::SpawnFailed("child process missing stdout".into())
        })?;
        let stderr = child.stderr.take().ok_or_else(|| {
            AntigravityStreamingError::SpawnFailed("child process missing stderr".into())
        })?;

        let state = Arc::new(TransportState {
            pending: Mutex::new(HashMap::new()),
            notification_handler: Mutex::new(None),
            request_handler: Mutex::new(None),
            exit_state: Mutex::new(ExitState::default()),
            stderr_buffer: Mutex::new(String::new()),
            closed: Mutex::new(None),
            next_id: AtomicI64::new(1),
            stdin: Mutex::new(Some(stdin)),
        });
        let child = Arc::new(Mutex::new(Some(child)));

        spawn_stdout_reader(stdout, Arc::clone(&state), Arc::clone(&child));
        spawn_stderr_reader(stderr, Arc::clone(&state));

        Ok(Self { state, child })
    }

    /// 注册 notification 回调（覆盖式）。
    pub fn set_notification_handler(&self, handler: NotificationHandler) {
        if let Ok(mut guard) = self.state.notification_handler.lock() {
            *guard = Some(handler);
        }
    }

    /// 注册 server→client 反向请求回调（覆盖式）。
    ///
    /// 未注册时传输层会对所有反向请求回写 `-32601 Method not found`，绝不静默丢弃。
    pub fn set_request_handler(&self, handler: ServerRequestHandler) {
        if let Ok(mut guard) = self.state.request_handler.lock() {
            *guard = Some(handler);
        }
    }

    /// 注册子进程退出回调；若注册前已退出，立即回调一次。
    pub fn set_exit_handler(&self, handler: ExitHandler) {
        let immediate = if let Ok(mut guard) = self.state.exit_state.lock() {
            if let Some(reason) = guard.exited_reason.clone() {
                if !guard.notified {
                    guard.notified = true;
                    Some(reason)
                } else {
                    None
                }
            } else {
                guard.handler = Some(handler.clone());
                None
            }
        } else {
            None
        };
        if let Some(reason) = immediate {
            handler(reason);
        }
    }

    pub fn stderr_tail(&self) -> String {
        self.state
            .stderr_buffer
            .lock()
            .map(|buffer| buffer.clone())
            .unwrap_or_default()
    }

    pub fn is_closed(&self) -> bool {
        self.state
            .closed
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(true)
    }

    /// 同步校验通道并发送 JSON-RPC 请求，返回在途响应凭证而不阻塞等待响应。
    pub fn start_request(
        &self,
        method: &str,
        params: Value,
    ) -> Result<PendingRpcResponse, AntigravityStreamingError> {
        if let Some(message) = closed_reason(&self.state) {
            return Err(AntigravityStreamingError::Closed(format!(
                "agy acp exited: {message}"
            )));
        }

        let id = self.state.next_id.fetch_add(1, Ordering::SeqCst);
        let payload = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        });
        let (tx, rx) = mpsc::channel::<Result<Value, AntigravityStreamingError>>();
        {
            let mut pending =
                self.state.pending.lock().map_err(|_| {
                    AntigravityStreamingError::Protocol("pending lock poisoned".into())
                })?;
            if let Some(message) = closed_reason(&self.state) {
                return Err(AntigravityStreamingError::Closed(format!(
                    "agy acp exited: {message}"
                )));
            }
            pending.insert(id, PendingRequest { sender: Some(tx) });
        }

        if let Err(error) = self.write_line(&payload) {
            remove_pending_entry(&self.state, id);
            return Err(error);
        }

        Ok(PendingRpcResponse {
            state: Arc::clone(&self.state),
            id,
            method: method.to_string(),
            receiver: rx,
        })
    }

    /// 发送 JSON-RPC 请求并等待响应（默认超时 14 天）。
    pub fn request(&self, method: &str, params: Value) -> Result<Value, AntigravityStreamingError> {
        self.request_with_timeout(method, params, DEFAULT_REQUEST_TIMEOUT_MS)
    }

    pub fn request_with_timeout(
        &self,
        method: &str,
        params: Value,
        timeout_ms: u64,
    ) -> Result<Value, AntigravityStreamingError> {
        self.start_request(method, params)?.wait_timeout(timeout_ms)
    }

    /// 发送 JSON-RPC 通知（无 `id`，不等待响应）。
    pub fn notify(&self, method: &str, params: Value) -> Result<(), AntigravityStreamingError> {
        if self.is_closed() {
            return Err(AntigravityStreamingError::Closed(
                "agy acp closed, notification dropped".into(),
            ));
        }
        self.write_line(&json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params
        }))
    }

    /// 主动关闭子进程并唤醒全部挂起请求。
    pub fn shutdown(&self) {
        if let Ok(mut closed) = self.state.closed.lock() {
            if closed.is_none() {
                *closed = Some(CLIENT_INITIATED_CLOSE_REASON.to_string());
            }
        }
        if let Ok(mut stdin_guard) = self.state.stdin.lock() {
            stdin_guard.take();
        }
        fail_all_pending(&self.state, "agy acp shutdown");
        if let Ok(mut child_guard) = self.child.lock() {
            if let Some(mut child) = child_guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    fn write_line(&self, value: &Value) -> Result<(), AntigravityStreamingError> {
        write_state_line(&self.state, value)
    }
}

fn closed_reason(state: &TransportState) -> Option<String> {
    state.closed.lock().ok().and_then(|guard| guard.clone())
}

fn remove_pending_entry(state: &TransportState, id: i64) {
    if let Ok(mut pending) = state.pending.lock() {
        pending.remove(&id);
    }
}

impl Drop for AntigravityStreamingTransport {
    fn drop(&mut self) {
        if Arc::strong_count(&self.child) == 1 {
            self.shutdown();
        }
    }
}

fn spawn_stdout_reader(
    stdout: ChildStdout,
    state: Arc<TransportState>,
    child: Arc<Mutex<Option<Child>>>,
) {
    thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            let Ok(line) = line else { break };
            if line.trim().is_empty() {
                continue;
            }
            let Ok(value) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            dispatch_message(&state, value);
        }
        mark_closed(&state);
        if let Ok(mut guard) = child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.wait();
            }
        }
    });
}

fn mark_closed(state: &TransportState) {
    let reason = {
        let mut closed = match state.closed.lock() {
            Ok(guard) => guard,
            Err(_) => return,
        };
        if closed.is_none() {
            *closed = Some(STDOUT_EOF_REASON.to_string());
        }
        closed
            .clone()
            .unwrap_or_else(|| STDOUT_EOF_REASON.to_string())
    };
    fail_all_pending(state, "agy acp stdout closed");
    let handler = if let Ok(mut guard) = state.exit_state.lock() {
        guard.exited_reason = Some(reason.clone());
        if !guard.notified {
            let taken = guard.handler.take();
            if taken.is_some() {
                guard.notified = true;
            }
            taken
        } else {
            None
        }
    } else {
        None
    };
    if let Some(handler) = handler {
        handler(reason);
    }
}

fn fail_all_pending(state: &TransportState, reason: &str) {
    if let Ok(mut pending) = state.pending.lock() {
        for (_, mut entry) in pending.drain() {
            if let Some(sender) = entry.sender.take() {
                let _ = sender.send(Err(AntigravityStreamingError::Closed(reason.to_string())));
            }
        }
    }
}

fn spawn_stderr_reader(stderr: ChildStderr, state: Arc<TransportState>) {
    thread::spawn(move || {
        let reader = BufReader::new(stderr);
        for chunk in reader.lines() {
            let Ok(chunk) = chunk else { break };
            if let Ok(mut buffer) = state.stderr_buffer.lock() {
                buffer.push_str(&chunk);
                buffer.push('\n');
                if buffer.len() > STDERR_BUFFER_LIMIT {
                    let start = buffer.len() - STDERR_BUFFER_LIMIT;
                    buffer.drain(..start);
                }
            }
        }
    });
}

#[path = "transport_dispatch.rs"]
mod dispatch;

use dispatch::{dispatch_message, write_state_line};

#[cfg(test)]
#[path = "transport_tests.rs"]
mod transport_tests;
