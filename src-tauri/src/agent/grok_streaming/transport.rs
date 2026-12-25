//! `grok agent stdio` 子进程传输层（ACP：JSON-RPC 2.0 over stdio）。
//!
//! 与 `codex app-server` 同形态：长驻进程 + 按行分隔 JSON，三种消息按字段区分：
//! - Response：含 `id`（数字）+ `result` 或 `error`
//! - Request（server→client，如权限反向请求）：含 `id` + `method`，转 handler 回复
//! - Notification：含 `method`，无 `id`
//!
//! 本模块只做 wire-level 工作：请求 id 关联、响应分发、通知回调、
//! 子进程生命周期与 stderr 诊断尾巴。业务语义由 `session` 归一化。
//!
//! PATH / spawn 复用 [`crate::agent::provider_spawn`]（唯一来源 `command_detector`）。

use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Stdio};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;

use serde_json::{json, Value};

use crate::agent::acp_permission::AcpPermissionError;
use crate::agent::child_process_reaper;
use crate::agent::provider_spawn::{apply_extra_env, build_provider_command, split_command_line};

/// 默认请求超时（14 天）：ACP 的 `session/prompt` 可能长时间不返回，
/// 该值仅兜底死循环，不用于业务超时。
const DEFAULT_REQUEST_TIMEOUT_MS: u64 = 14 * 24 * 60 * 60 * 1000;
const STDERR_BUFFER_LIMIT: usize = 8192;
pub(crate) const CLIENT_INITIATED_CLOSE_REASON: &str = "客户端主动关闭";
const STDOUT_EOF_REASON: &str = "stdout EOF";

impl From<AcpPermissionError> for GrokStreamingError {
    fn from(error: AcpPermissionError) -> Self {
        GrokStreamingError::Protocol(error.to_string())
    }
}

/// 传输层错误。
#[derive(Debug, thiserror::Error)]
pub enum GrokStreamingError {
    #[error("grok 二进制未找到：{0}")]
    BinaryNotFound(String),
    #[error("启动 grok agent stdio 失败：{0}")]
    SpawnFailed(String),
    #[error("grok agent stdio 请求超时（method={method}）")]
    RequestTimeout { method: String },
    #[error("grok agent stdio 返回错误：{message}")]
    ServerError { message: String },
    #[error("grok agent stdio 通道已关闭：{0}")]
    Closed(String),
    #[error("grok agent stdio 协议错误：{0}")]
    Protocol(String),
    #[error("grok agent stdio 请求序列化失败：{0}")]
    Serialize(#[from] serde_json::Error),
    #[error("grok agent stdio IO 错误：{0}")]
    Io(#[from] std::io::Error),
}

/// notification 回调：`(method, params)`。
pub type NotificationHandler = Arc<dyn Fn(&str, &Value) + Send + Sync>;

/// 回复 agent→client 反向请求（`(id, method, params)`）。返回 JSON-RPC `result`，
/// 由传输层负责把同一个 `id` 写回；返回 `Err` 则写回 JSON-RPC error。
pub type ServerRequestHandler =
    Arc<dyn Fn(&Value, &str, &Value) -> Result<Value, GrokStreamingError> + Send + Sync>;

type OnSuccessCallback = Box<dyn FnOnce(&Value) + Send>;

struct PendingRequest {
    sender: Option<mpsc::Sender<Result<Value, GrokStreamingError>>>,
    on_success: Option<OnSuccessCallback>,
}

struct TransportState {
    pending: Mutex<HashMap<i64, PendingRequest>>,
    notification_handler: Mutex<Option<NotificationHandler>>,
    server_request_handler: Mutex<Option<ServerRequestHandler>>,
    stderr_buffer: Arc<Mutex<String>>,
    closed: Mutex<Option<String>>,
    eof_sender: Mutex<Option<mpsc::Sender<String>>>,
    next_id: AtomicI64,
    stdin: Mutex<Option<ChildStdin>>,
}

/// 仅持共享 `stderr_buffer` 的只读非 `owner` 句柄，供后台线程读取 stderr 而不阻塞 `Drop`。
#[derive(Clone)]
pub(crate) struct StderrTailHandle(Arc<Mutex<String>>);

impl StderrTailHandle {
    pub(crate) fn stderr_tail(&self) -> String {
        self.0
            .lock()
            .map(|buffer| buffer.clone())
            .unwrap_or_default()
    }
}

/// `grok agent stdio` 长驻子进程传输层。
#[derive(Clone)]
pub struct GrokStreamingTransport {
    state: Arc<TransportState>,
    child: Arc<Mutex<Option<Child>>>,
    /// 仅统计拥有者引用数，避免读线程持有 `child` 阻止最后一个实例 drop 时收尾。
    owner: Arc<()>,
}

impl GrokStreamingTransport {
    /// 启动 `grok agent stdio` 子进程。
    ///
    /// `program` 为可执行首段（结构化参数由 adapter 重建后经 `args` 传入）；
    /// `cwd` 透传给子进程。
    pub fn spawn(
        program: &str,
        args: &[String],
        cwd: Option<&str>,
    ) -> Result<Self, GrokStreamingError> {
        Self::spawn_with_env(program, args, cwd, &[])
    }

    pub fn spawn_with_env(
        program: &str,
        args: &[String],
        cwd: Option<&str>,
        extra_env: &[(String, String)],
    ) -> Result<Self, GrokStreamingError> {
        let (program, preset) = split_command_line(program);
        if program.is_empty() {
            return Err(GrokStreamingError::SpawnFailed(
                "grok binary 不能为空".into(),
            ));
        }
        let mut all_args = preset.into_iter().map(str::to_string).collect::<Vec<_>>();
        all_args.extend(args.iter().cloned());

        let mut command = build_provider_command(program, &all_args);
        child_process_reaper::configure_process_group(&mut command);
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
                GrokStreamingError::BinaryNotFound(format!("{program}: {error}"))
            } else {
                GrokStreamingError::SpawnFailed(error.to_string())
            }
        })?;

        let (stdin, stdout, stderr) = child_process_reaper::take_piped_stdio(&mut child)
            .map_err(|error| GrokStreamingError::SpawnFailed(error.to_string()))?;

        let state = Arc::new(TransportState {
            pending: Mutex::new(HashMap::new()),
            notification_handler: Mutex::new(None),
            server_request_handler: Mutex::new(None),
            stderr_buffer: Arc::new(Mutex::new(String::new())),
            closed: Mutex::new(None),
            eof_sender: Mutex::new(None),
            next_id: AtomicI64::new(1),
            stdin: Mutex::new(Some(stdin)),
        });
        let child = Arc::new(Mutex::new(Some(child)));

        spawn_stdout_reader(stdout, Arc::clone(&state), Arc::clone(&child));
        spawn_stderr_reader(stderr, Arc::clone(&state));

        Ok(Self {
            state,
            child,
            owner: Arc::new(()),
        })
    }

    /// 注册 notification 回调（覆盖式；整 session 只有一个消费者）。
    pub fn set_notification_handler(&self, handler: NotificationHandler) {
        if let Ok(mut guard) = self.state.notification_handler.lock() {
            *guard = Some(handler);
        }
    }

    /// 注册 agent→client 反向请求回调（覆盖式；整 session 只有一个消费者）。
    ///
    /// 反向请求是阻塞式的：handler 返回前不会写回响应。未注册时传输层仍会写回
    /// 一条 JSON-RPC error——静默丢弃会让 agent 永久阻塞在这条请求上。
    pub fn set_server_request_handler(&self, handler: ServerRequestHandler) {
        if let Ok(mut guard) = self.state.server_request_handler.lock() {
            *guard = Some(handler);
        }
    }

    /// 订阅子进程 stdout EOF，用于异常退出收尾。
    pub fn subscribe_eof(&self) -> mpsc::Receiver<String> {
        let (tx, rx) = mpsc::channel();
        if let Ok(mut guard) = self.state.eof_sender.lock() {
            *guard = Some(tx);
        }
        rx
    }

    pub fn stderr_tail(&self) -> String {
        self.stderr_tail_handle().stderr_tail()
    }

    pub(crate) fn stderr_tail_handle(&self) -> StderrTailHandle {
        StderrTailHandle(Arc::clone(&self.state.stderr_buffer))
    }

    pub fn is_closed(&self) -> bool {
        self.state
            .closed
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(true)
    }

    /// 发送 JSON-RPC 请求并等待响应（默认超时 14 天）。
    pub fn request(&self, method: &str, params: Value) -> Result<Value, GrokStreamingError> {
        self.request_with_timeout(method, params, DEFAULT_REQUEST_TIMEOUT_MS)
    }

    /// 发送 JSON-RPC 请求并在读线程分发成功响应前同步执行 `on_success`。
    ///
    /// `on_success` 在 `spawn_stdout_reader` 线程、读取下一行 stdout 之前执行，
    /// 保证先于同一批到来的后续通知更新调用方状态。
    pub fn request_with_on_success(
        &self,
        method: &str,
        params: Value,
        on_success: impl FnOnce(&Value) + Send + 'static,
    ) -> Result<Value, GrokStreamingError> {
        self.request_inner(
            method,
            params,
            DEFAULT_REQUEST_TIMEOUT_MS,
            Some(Box::new(on_success)),
        )
    }

    pub fn request_with_timeout(
        &self,
        method: &str,
        params: Value,
        timeout_ms: u64,
    ) -> Result<Value, GrokStreamingError> {
        self.request_inner(method, params, timeout_ms, None)
    }

    fn request_inner(
        &self,
        method: &str,
        params: Value,
        timeout_ms: u64,
        on_success: Option<OnSuccessCallback>,
    ) -> Result<Value, GrokStreamingError> {
        if let Ok(closed) = self.state.closed.lock() {
            if let Some(message) = closed.as_ref() {
                return Err(GrokStreamingError::Closed(format!(
                    "grok agent stdio 已退出：{message}"
                )));
            }
        }

        let id = self.state.next_id.fetch_add(1, Ordering::SeqCst);
        let payload = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        let (tx, rx) = mpsc::channel::<Result<Value, GrokStreamingError>>();
        {
            let mut pending = self
                .state
                .pending
                .lock()
                .map_err(|_| GrokStreamingError::Protocol("pending 锁中毒".into()))?;
            pending.insert(
                id,
                PendingRequest {
                    sender: Some(tx),
                    on_success,
                },
            );
        }

        if let Err(error) = self.write_line(&payload) {
            self.remove_pending(id);
            return Err(error);
        }

        match rx.recv_timeout(std::time::Duration::from_millis(timeout_ms)) {
            Ok(result) => result,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                self.remove_pending(id);
                Err(GrokStreamingError::RequestTimeout {
                    method: method.to_string(),
                })
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                self.remove_pending(id);
                Err(GrokStreamingError::Closed(
                    "grok agent stdio 读线程已退出".into(),
                ))
            }
        }
    }

    /// 发送 JSON-RPC 通知（无 id，不等待响应）。
    pub fn notify(&self, method: &str, params: Value) -> Result<(), GrokStreamingError> {
        if self.is_closed() {
            return Err(GrokStreamingError::Closed(
                "grok agent stdio 已关闭，notify 被丢弃".into(),
            ));
        }
        self.write_line(&json!({ "jsonrpc": "2.0", "method": method, "params": params }))
    }

    /// 关闭会话：关闭 stdin → kill 子进程 → 唤醒等待中的请求。
    pub fn shutdown(&self) {
        if let Ok(mut closed) = self.state.closed.lock() {
            if closed.is_none() {
                *closed = Some(CLIENT_INITIATED_CLOSE_REASON.to_string());
            }
        }
        if let Ok(mut stdin_guard) = self.state.stdin.lock() {
            stdin_guard.take();
        }
        if let Ok(mut pending) = self.state.pending.lock() {
            for (_, mut entry) in pending.drain() {
                if let Some(sender) = entry.sender.take() {
                    let _ = sender.send(Err(GrokStreamingError::Closed(
                        "grok agent stdio 主动关闭".into(),
                    )));
                }
            }
        }
        child_process_reaper::shutdown_child_group(&self.child);
    }

    fn write_line(&self, value: &Value) -> Result<(), GrokStreamingError> {
        write_state_line(&self.state, value)
    }

    fn remove_pending(&self, id: i64) {
        if let Ok(mut pending) = self.state.pending.lock() {
            pending.remove(&id);
        }
    }
}

impl Drop for GrokStreamingTransport {
    fn drop(&mut self) {
        if Arc::strong_count(&self.owner) == 1 {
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
        let mut kill_before_wait = false;
        for line in reader.lines() {
            let line = match line {
                Ok(line) => line,
                Err(_) => {
                    kill_before_wait = true;
                    break;
                }
            };
            if line.trim().is_empty() {
                continue;
            }
            let value: Value = match serde_json::from_str(&line) {
                Ok(value) => value,
                // 未知/畸形行按宽容处理：跳过而非中断整个流。
                Err(_) => continue,
            };
            dispatch_message(&state, value);
        }
        mark_closed(&state);
        child_process_reaper::reap_child_on_eof(&child, kill_before_wait);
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
    if let Ok(mut pending) = state.pending.lock() {
        for (_, mut entry) in pending.drain() {
            if let Some(sender) = entry.sender.take() {
                let _ = sender.send(Err(GrokStreamingError::Closed(
                    "grok agent stdio stdout 关闭".into(),
                )));
            }
        }
    }
    if let Ok(mut eof_sender) = state.eof_sender.lock() {
        if let Some(sender) = eof_sender.take() {
            let _ = sender.send(reason);
        }
    }
}

fn spawn_stderr_reader(stderr: ChildStderr, state: Arc<TransportState>) {
    thread::spawn(move || {
        let reader = BufReader::new(stderr);
        for chunk in reader.lines() {
            let chunk = match chunk {
                Ok(chunk) => chunk,
                Err(_) => break,
            };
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

#[cfg(test)]
#[path = "transport_lifecycle_tests.rs"]
mod lifecycle_tests;
