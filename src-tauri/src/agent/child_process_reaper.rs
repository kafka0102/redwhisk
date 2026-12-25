//! 共享子进程进程组配置、管道安全提取与无阻塞回收辅助。

use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const REAP_POLL_INTERVAL: Duration = Duration::from_millis(5);
const SHUTDOWN_GRACE_TIMEOUT: Duration = Duration::from_millis(150);
const EOF_REAP_GRACE_TIMEOUT: Duration = Duration::from_millis(500);

/// 配置子进程建立独立会话与进程组（Unix 下 `setsid()` 使 `pgid == pid` 并脱离控制终端），非 Unix 为 no-op。
pub(crate) fn configure_process_group(command: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: setsid is async-signal-safe (POSIX), creates a new session and process group
        // (pgid == pid), and detaches from the controlling tty so interactive shells do not stop
        // on SIGTTIN/SIGTTOU.
        unsafe {
            command.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    #[cfg(not(unix))]
    {
        let _ = command;
    }
}

/// 依次提取 `stdin` / `stdout` / `stderr`；任一缺失时先释放已取管道再强杀并回收整个进程组。
pub(crate) fn take_piped_stdio(
    child: &mut Child,
) -> Result<(ChildStdin, ChildStdout, ChildStderr), &'static str> {
    let Some(stdin) = child.stdin.take() else {
        force_kill_and_wait_child_group(child);
        return Err("child process missing stdin");
    };
    let Some(stdout) = child.stdout.take() else {
        drop(stdin);
        force_kill_and_wait_child_group(child);
        return Err("child process missing stdout");
    };
    let Some(stderr) = child.stderr.take() else {
        drop(stdin);
        drop(stdout);
        force_kill_and_wait_child_group(child);
        return Err("child process missing stderr");
    };
    Ok((stdin, stdout, stderr))
}

/// 依次提取 `stdout` / `stderr`（无 stdin 管道命令）；任一缺失时先释放已取管道再强杀并回收进程组。
pub(crate) fn take_piped_stdout_stderr(
    child: &mut Child,
) -> Result<(ChildStdout, ChildStderr), &'static str> {
    let Some(stdout) = child.stdout.take() else {
        force_kill_and_wait_child_group(child);
        return Err("child process missing stdout");
    };
    let Some(stderr) = child.stderr.take() else {
        drop(stdout);
        force_kill_and_wait_child_group(child);
        return Err("child process missing stderr");
    };
    Ok((stdout, stderr))
}

/// 优雅关闭子进程所在进程组：短持锁获取 pid 后在锁外发 `SIGTERM`，宽限期内轮询，到期兜底 `SIGKILL`。
/// 若主进程已退出但进程组仍有存活孙进程，在剩余宽限预算内继续轮询并在到期后发 `SIGKILL`。
pub(crate) fn shutdown_child_group(child: &Arc<Mutex<Option<Child>>>) {
    let deadline = Instant::now() + SHUTDOWN_GRACE_TIMEOUT;
    let initial_pid = {
        let Ok(mut guard) = child.lock() else {
            return;
        };
        let Some(process) = guard.as_mut() else {
            return;
        };
        let pid = process.id();
        match process.try_wait() {
            Ok(Some(_)) | Err(_) => {
                *guard = None;
                // 主进程已完成 wait() 回收，释放锁后再探测是否遗留存活孙进程。
                drop(guard);
                #[cfg(unix)]
                if let Some(pgid) = positive_pgid(pid) {
                    reap_remaining_group(pgid, deadline, true);
                }
                return;
            }
            Ok(None) => pid,
        }
    };

    #[cfg(not(unix))]
    {
        let _ = initial_pid;
        let _ = deadline;
        force_kill_and_wait_slot(child);
    }

    #[cfg(unix)]
    {
        let pgid = positive_pgid(initial_pid);
        if let Some(pgid) = pgid {
            send_signal_to_group(pgid, libc::SIGTERM);
        }
        loop {
            let exited = {
                let Ok(mut guard) = child.lock() else {
                    return;
                };
                let Some(process) = guard.as_mut() else {
                    drop(guard);
                    if let Some(pgid) = pgid {
                        reap_remaining_group(pgid, deadline, false);
                    }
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
                if let Some(pgid) = pgid {
                    reap_remaining_group(pgid, deadline, false);
                }
                return;
            }
            if Instant::now() >= deadline {
                break;
            }
            thread::sleep(REAP_POLL_INTERVAL);
        }
        let killed_slot = force_kill_and_wait_slot(child);
        if !killed_slot {
            if let Some(pgid) = pgid {
                if process_group_has_members(pgid) {
                    send_signal_to_group(pgid, libc::SIGKILL);
                }
            }
        }
    }
}

/// 读线程 EOF 回收：读错立即强杀进程组并 `wait()`；正常 EOF 在 `500ms` 宽限期内短持锁轮询，超时强杀。
pub(crate) fn reap_child_on_eof(child: &Arc<Mutex<Option<Child>>>, kill_before_wait: bool) {
    if kill_before_wait {
        force_kill_and_wait_slot(child);
        return;
    }
    let deadline = Instant::now() + EOF_REAP_GRACE_TIMEOUT;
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
            force_kill_and_wait_slot(child);
            return;
        }
        thread::sleep(REAP_POLL_INTERVAL);
    }
}

fn force_kill_and_wait_slot(child: &Arc<Mutex<Option<Child>>>) -> bool {
    let Ok(mut guard) = child.lock() else {
        return false;
    };
    let Some(process) = guard.as_mut() else {
        return false;
    };
    force_kill_and_wait_child_group(process);
    *guard = None;
    true
}

pub(crate) fn force_kill_and_wait_child_group(child: &mut Child) {
    #[cfg(unix)]
    if let Some(pgid) = positive_pgid(child.id()) {
        send_signal_to_group(pgid, libc::SIGKILL);
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(unix)]
fn positive_pgid(pid: u32) -> Option<libc::pid_t> {
    i32::try_from(pid).ok().filter(|&pgid| pgid > 0)
}

#[cfg(unix)]
fn send_signal_to_group(pgid: libc::pid_t, signal: libc::c_int) {
    if pgid <= 0 {
        return;
    }
    // SAFETY: 已校验 pgid > 0，仅向目标子进程所在进程组发信号，绝不传 0 或 -1。
    unsafe {
        let _ = libc::killpg(pgid, signal);
    }
}

#[cfg(unix)]
fn killpg_probe_indicates_members(rc: libc::c_int, raw_os_error: Option<i32>) -> bool {
    rc == 0 || raw_os_error == Some(libc::EPERM)
}

#[cfg(unix)]
fn process_group_has_members(pgid: libc::pid_t) -> bool {
    if pgid <= 0 {
        return false;
    }
    // SAFETY: 已校验 pgid > 0；信号 0 仅探测进程组是否仍有存活成员。
    let rc = unsafe { libc::killpg(pgid, 0) };
    let raw_os_error = if rc == 0 {
        None
    } else {
        std::io::Error::last_os_error().raw_os_error()
    };
    killpg_probe_indicates_members(rc, raw_os_error)
}

#[cfg(unix)]
fn reap_remaining_group(pgid: libc::pid_t, deadline: Instant, send_term_first: bool) {
    if !process_group_has_members(pgid) {
        return;
    }
    if send_term_first {
        send_signal_to_group(pgid, libc::SIGTERM);
    }
    while process_group_has_members(pgid) {
        if Instant::now() >= deadline {
            send_signal_to_group(pgid, libc::SIGKILL);
            return;
        }
        thread::sleep(REAP_POLL_INTERVAL);
    }
}

#[cfg(test)]
#[path = "child_process_reaper_tests.rs"]
mod tests;
