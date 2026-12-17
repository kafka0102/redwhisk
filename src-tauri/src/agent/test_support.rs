use std::sync::{Mutex, MutexGuard};

use super::pty_session_manager::PtySessionManager;

/// 串行化会启动 PTY 或修改进程级环境的测试。
///
/// PTY 启动会读取 `HOME`、`SHELL`、`ZDOTDIR` 和 `PATH`，跨模块并发测试可能读到
/// 另一项测试尚未来得及恢复的临时环境。
pub(crate) fn pty_test_lock() -> MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 等待 PTY / shell 探针文件落盘或输出的统一超时上限（抵抗 `nice -n 10` 与并行调度抖动；成功路径轮询早退）。
pub(crate) const PTY_PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

/// 等待 PTY restore buffer 中出现指定 marker。
pub(crate) fn wait_for_pty_marker(manager: &PtySessionManager, session_id: i64, marker: &[u8]) {
    let deadline = std::time::Instant::now() + PTY_PROBE_TIMEOUT;
    while std::time::Instant::now() < deadline {
        let snapshot = manager
            .restore_snapshot(session_id)
            .expect("restore snapshot");
        if snapshot
            .chunks
            .iter()
            .any(|chunk| chunk.windows(marker.len()).any(|window| window == marker))
        {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    panic!("session {session_id} did not emit marker");
}
