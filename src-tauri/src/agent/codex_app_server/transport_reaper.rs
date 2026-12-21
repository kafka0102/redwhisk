//! `codex app-server` 子进程回收与 stderr 尾部采集辅助。

use std::io::{BufRead, BufReader};
use std::process::{Child, ChildStderr};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use super::TransportState;

/// stderr 缓冲上限，避免内存膨胀；保留尾部用于诊断。
const STDERR_BUFFER_LIMIT: usize = 8192;
/// 正常 EOF 回收轮询间隔与宽限上限，到期后兜底强制回收以免永久阻塞。
const REAP_POLL_INTERVAL: Duration = Duration::from_millis(5);
const REAP_GRACE_TIMEOUT: Duration = Duration::from_millis(500);

/// 回收子进程：异常读错误立即 `kill()+wait()`；正常 EOF 在宽限期内短持锁轮询 `try_wait()`，
/// 避免提前 `take()` 导致并发 `shutdown()` 误判已回收，并在超时后兜底强制回收。
pub(super) fn reap_child(child: &Arc<Mutex<Option<Child>>>, kill_before_wait: bool) {
    if kill_before_wait {
        kill_and_wait_child(child);
        return;
    }
    let deadline = Instant::now() + REAP_GRACE_TIMEOUT;
    loop {
        let exited = {
            let Ok(mut guard) = child.lock() else {
                return;
            };
            let Some(process) = guard.as_mut() else {
                return;
            };
            match process.try_wait() {
                Ok(Some(_)) | Err(_) => {
                    *guard = None;
                    true
                }
                Ok(None) => false,
            }
        };
        if exited {
            return;
        }
        if Instant::now() >= deadline {
            kill_and_wait_child(child);
            return;
        }
        thread::sleep(REAP_POLL_INTERVAL);
    }
}

/// 持锁执行 `kill()` + `wait()`，确认内核回收完成后才将槽位置 `None`。
pub(super) fn kill_and_wait_child(child: &Arc<Mutex<Option<Child>>>) {
    let Ok(mut guard) = child.lock() else {
        return;
    };
    if let Some(process) = guard.as_mut() {
        let _ = process.kill();
        let _ = process.wait();
        *guard = None;
    }
}

pub(super) fn spawn_stderr_reader(stderr: ChildStderr, state: Arc<TransportState>) {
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
