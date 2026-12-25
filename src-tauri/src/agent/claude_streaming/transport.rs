//! `claude -p --output-format stream-json` 子进程传输层。
//!
//! 负责子进程生命周期与 NDJSON over stdio 帧协议：
//! - stdout 每行是一个紧凑 JSON 对象（`SDKMessage`）+ `\n`
//! - 单向流：子进程持续输出事件，本端只读不写（单轮模型下 prompt 经
//!   `-p` 参数传入；未来长驻模式可经 `write_line` 写 stdin）
//!
//! 与 `codex_app_server/transport.rs` 的差异：
//! - 去掉 JSON-RPC 的 request/response id 配对（pending map、request_with_timeout）
//! - 去掉 server→client request 处理（Claude stream-json 无审批应答通道）
//! - 只保留：spawn 子进程 + stdout reader（逐行解析）+ stderr 环形缓冲 +
//!   message handler 回调 + shutdown
//!
//! PATH/alias 探测复用 `command_detector`（与 codex 一致），保证从 Tauri
//! 启动时能找到用户 `.zshrc` 里配置的 `claude` 路径。

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;

use serde_json::Value;

use crate::agent::child_process_reaper;
use crate::agent::provider_spawn::{apply_extra_env, build_provider_command, split_command_line};

/// stderr 缓冲上限，避免内存膨胀；保留尾部用于诊断。
const STDERR_BUFFER_LIMIT: usize = 8192;
/// claude 后台子代理等待上限 env 名（毫秒，`0` = 无限等待）。
///
/// claude 自 v2.1.182 起对后台子代理（background subagent）默认设 10 分钟
/// 等待 cap，超时自动终止子代理并标记为「用户中断」（`[Request interrupted
/// by user]`）。RedWhisk 作为本地工具、用户在场，设为 `0` 放开该限制，避免
/// 长任务子代理（如多步工作流的单张 ticket 实现）被静默打断；失控时由子代理
/// 中断提示与手动 cancel 兜底。
const CLAUDE_PRINT_BG_WAIT_CEILING_ENV: &str = "CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS";
/// 传输层错误。
#[derive(Debug, thiserror::Error)]
pub enum ClaudeStreamingError {
    #[error("claude 二进制未找到：{0}")]
    BinaryNotFound(String),
    #[error("启动 claude 进程失败：{0}")]
    SpawnFailed(String),
    #[error("claude 通道已关闭：{0}")]
    Closed(String),
    #[error("claude 协议错误：{0}")]
    Protocol(String),
    #[error("claude 请求序列化失败：{0}")]
    Serialize(#[from] serde_json::Error),
    #[error("claude IO 错误：{0}")]
    Io(#[from] std::io::Error),
}

/// SDKMessage 回调。每读到一行 NDJSON 就以原始 `Value` 调用一次。
pub type MessageHandler = Arc<dyn Fn(&Value) + Send + Sync>;

struct TransportState {
    /// 单一消息消费者（覆盖式设置）。
    message_handler: Mutex<Option<MessageHandler>>,
    /// stderr 尾部缓冲，进程退出时拼进错误消息。
    stderr_buffer: Arc<Mutex<String>>,
    /// stdout reader 线程读到 EOF 后通知主线程。
    closed: Mutex<Option<String>>,
    /// stdout EOF 事件订阅（session 层据此补发 TurnFailed / 清理状态）。
    eof_sender: Mutex<Option<mpsc::Sender<String>>>,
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

/// `claude -p --output-format stream-json` 子进程传输层。
///
/// 持有子进程与读线程。`clone()` 共享底层状态（Arc），供多线程调用。
#[derive(Clone)]
pub struct ClaudeTransport {
    state: Arc<TransportState>,
    /// 子进程句柄，供 stdout 读线程 EOF 回收与主动 shutdown/drop 共享。
    child: Arc<Mutex<Option<Child>>>,
    /// 仅统计拥有者引用数，避免读线程持有 `child` 阻止最后一个实例 drop 时收尾。
    owner: Arc<()>,
}

impl ClaudeTransport {
    /// 启动 claude 子进程。
    ///
    /// `binary` 为 claude 可执行路径（通常 `claude`）；`args` 为传给 claude
    /// 的额外参数（如 `-p`、`--output-format stream-json`、prompt 等）；
    /// `cwd` 透传给子进程。
    pub fn spawn(
        binary: &str,
        args: &[String],
        cwd: Option<&str>,
    ) -> Result<Self, ClaudeStreamingError> {
        Self::spawn_with_env(binary, args, cwd, &[])
    }

    pub fn spawn_with_env(
        binary: &str,
        args: &[String],
        cwd: Option<&str>,
        extra_env: &[(String, String)],
    ) -> Result<Self, ClaudeStreamingError> {
        let (program, preset_args) = split_command_line(binary);
        if program.is_empty() {
            return Err(ClaudeStreamingError::SpawnFailed(
                "claude binary 不能为空".to_string(),
            ));
        }
        let mut all_args = preset_args
            .into_iter()
            .map(str::to_string)
            .collect::<Vec<_>>();
        all_args.extend(args.iter().cloned());
        let mut command = build_provider_command(program, &all_args);
        child_process_reaper::configure_process_group(&mut command);
        // 放开 claude 后台子代理 10 分钟等待 cap，避免长任务子代理被静默
        // 中断（见 CLAUDE_PRINT_BG_WAIT_CEILING_ENV 注释）。
        command.env(CLAUDE_PRINT_BG_WAIT_CEILING_ENV, "0");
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
                ClaudeStreamingError::BinaryNotFound(format!("{binary}: {error}"))
            } else {
                ClaudeStreamingError::SpawnFailed(error.to_string())
            }
        })?;

        let (stdin, stdout, stderr) = child_process_reaper::take_piped_stdio(&mut child)
            .map_err(|error| ClaudeStreamingError::SpawnFailed(error.to_string()))?;

        let state = Arc::new(TransportState {
            message_handler: Mutex::new(None),
            stderr_buffer: Arc::new(Mutex::new(String::new())),
            closed: Mutex::new(None),
            eof_sender: Mutex::new(None),
            stdin: Mutex::new(Some(stdin)),
        });
        let child = Arc::new(Mutex::new(Some(child)));

        // child 也交给 stdout reader：进程自然退出（stdout EOF）时由 reader
        // 线程轮询回收，避免父进程未及时 reap 而残留僵尸。
        spawn_stdout_reader(stdout, Arc::clone(&state), Arc::clone(&child));
        spawn_stderr_reader(stderr, Arc::clone(&state));

        Ok(Self {
            state,
            child,
            owner: Arc::new(()),
        })
    }

    /// 注册 SDKMessage 回调。覆盖式设置，整个 turn 只有一个消费者。
    pub fn set_message_handler(&self, handler: MessageHandler) {
        if let Ok(mut guard) = self.state.message_handler.lock() {
            *guard = Some(handler);
        }
    }

    /// 订阅 stdout EOF 事件。进程退出（读到 EOF）时通过返回的 receiver 收到原因。
    pub fn subscribe_eof(&self) -> mpsc::Receiver<String> {
        let (tx, rx) = mpsc::channel();
        if let Ok(mut eof_sender) = self.state.eof_sender.lock() {
            *eof_sender = Some(tx);
        }
        rx
    }

    /// 读取 stderr 尾部缓冲（best-effort），用于诊断。
    pub fn stderr_tail(&self) -> String {
        self.stderr_tail_handle().stderr_tail()
    }

    pub(crate) fn stderr_tail_handle(&self) -> StderrTailHandle {
        StderrTailHandle(Arc::clone(&self.state.stderr_buffer))
    }

    /// 写一行 JSON 到 stdin（图片多模态输入走 stream-json 时使用）。
    pub fn write_line(&self, value: &Value) -> Result<(), ClaudeStreamingError> {
        let mut line = serde_json::to_string(value)?;
        line.push('\n');
        let mut stdin_guard = self
            .state
            .stdin
            .lock()
            .map_err(|_| ClaudeStreamingError::Protocol("stdin 锁中毒".to_string()))?;
        let stdin = stdin_guard
            .as_mut()
            .ok_or_else(|| ClaudeStreamingError::Closed("claude stdin 已关闭".to_string()))?;
        stdin.write_all(line.as_bytes())?;
        stdin.flush()?;
        Ok(())
    }

    /// 关闭 stdin，通知 Claude 本轮 stream-json 输入结束。
    pub fn close_stdin(&self) {
        if let Ok(mut stdin_guard) = self.state.stdin.lock() {
            stdin_guard.take();
        }
    }

    /// 进程是否已关闭（读到 EOF 或被主动 shutdown）。
    pub fn is_closed(&self) -> bool {
        self.state
            .closed
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(true)
    }

    /// 优雅关闭：关闭 stdin → kill 子进程 → wait。
    pub fn shutdown(&self) {
        // 标记关闭，阻止新写入。
        if let Ok(mut closed) = self.state.closed.lock() {
            if closed.is_none() {
                *closed = Some("客户端主动关闭".to_string());
            }
        }
        // 关闭 stdin。
        if let Ok(mut stdin_guard) = self.state.stdin.lock() {
            stdin_guard.take();
        }
        // 终止子进程及其进程组。
        child_process_reaper::shutdown_child_group(&self.child);
    }
}

impl Drop for ClaudeTransport {
    fn drop(&mut self) {
        // 仅当最后一个拥有者释放时执行关闭，不受读线程或外部克隆 child Arc 影响。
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
                Err(_) => continue,
            };
            dispatch_message(&state, value);
        }
        // 读到 EOF，标记关闭并通知订阅者。
        if let Ok(mut closed) = state.closed.lock() {
            if closed.is_none() {
                *closed = Some("stdout EOF".to_string());
            }
        }
        if let Ok(mut eof_sender) = state.eof_sender.lock() {
            if let Some(sender) = eof_sender.take() {
                let reason = state
                    .closed
                    .lock()
                    .ok()
                    .and_then(|guard| guard.clone())
                    .unwrap_or_else(|| "stdout EOF".to_string());
                let _ = sender.send(reason);
            }
        }
        child_process_reaper::reap_child_on_eof(&child, kill_before_wait);
    });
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

fn dispatch_message(state: &TransportState, value: Value) {
    if let Ok(guard) = state.message_handler.lock() {
        if let Some(handler) = guard.as_ref() {
            handler(&value);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_command_line_preserves_program_and_args() {
        let (program, args) = split_command_line("claude --some-flag");
        assert_eq!(program, "claude");
        assert_eq!(args, vec!["--some-flag"]);
    }

    #[test]
    fn dispatch_message_invokes_handler() {
        let state = TransportState {
            message_handler: Mutex::new(None),
            stderr_buffer: Arc::new(Mutex::new(String::new())),
            closed: Mutex::new(None),
            eof_sender: Mutex::new(None),
            stdin: Mutex::new(None),
        };
        let state = Arc::new(state);

        let captured: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let captured_for_handler = Arc::clone(&captured);
        let handler: MessageHandler = Arc::new(move |value| {
            captured_for_handler.lock().unwrap().push(value.clone());
        });
        state.message_handler.lock().unwrap().replace(handler);

        dispatch_message(&state, serde_json::json!({ "type": "result" }));

        let captured = captured.lock().unwrap();
        assert_eq!(captured.len(), 1);
        assert_eq!(captured[0]["type"], "result");
    }

    #[test]
    fn stdout_eof_reaps_child_to_avoid_zombie() {
        // 找一个会立即退出、stdout 随即 EOF 的命令（true）；reader 线程应 take +
        // wait 回收 child，否则子进程退出但父进程未 wait，残留僵尸。
        // 不同系统 true 路径不同（macOS 多在 /usr/bin/true），找不到则跳过。
        let true_path = ["/usr/bin/true", "/bin/true"]
            .into_iter()
            .find(|path| std::path::Path::new(path).exists());
        let Some(true_path) = true_path else {
            eprintln!("跳过：未找到 true 命令");
            return;
        };

        let transport = ClaudeTransport::spawn(true_path, &[], None).expect("spawn true");

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        loop {
            let reaped = transport
                .child
                .lock()
                .map(|guard| guard.is_none())
                .unwrap_or(false);
            if reaped || std::time::Instant::now() > deadline {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }

        let reaped = transport
            .child
            .lock()
            .map(|guard| guard.is_none())
            .unwrap_or(false);
        assert!(reaped, "进程退出后 child 应被 reap，避免僵尸");
    }
}

#[cfg(test)]
#[path = "transport_lifecycle_tests.rs"]
mod lifecycle_tests;
