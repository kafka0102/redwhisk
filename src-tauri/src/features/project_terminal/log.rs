use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::project_terminal::{ReadProjectTerminalInput, ReadProjectTerminalResult};

use crate::agent::pty_session_manager::{PtyRestoreSnapshot, PtySessionManager};

use super::registry::ProjectTerminalRegistry;

pub(super) enum SnapshotLoadError {
    Command(CommandError),
    Io(String),
}

pub(super) const PROJECT_TERMINAL_LOG_DIR_NAME: &str = "project-terminal-logs";

#[derive(Clone, Debug, PartialEq, Eq)]
struct SnapshotFileStamp {
    len: u64,
    modified: Option<std::time::SystemTime>,
    #[cfg(unix)]
    dev: u64,
    #[cfg(unix)]
    ino: u64,
}

impl SnapshotFileStamp {
    fn from_metadata(metadata: &fs::Metadata) -> Self {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        Self {
            len: metadata.len(),
            modified: metadata.modified().ok(),
            #[cfg(unix)]
            dev: metadata.dev(),
            #[cfg(unix)]
            ino: metadata.ino(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TerminalLogSnapshotEntry {
    path: PathBuf,
    stamp: SnapshotFileStamp,
}

pub(super) fn terminal_log_path(
    data_dir: &Path,
    project_id: i64,
    session_id: i64,
) -> Result<PathBuf, CommandError> {
    let log_dir = data_dir.join(PROJECT_TERMINAL_LOG_DIR_NAME);
    std::fs::create_dir_all(&log_dir).map_err(|error| {
        CommandError::new(
            CommandErrorCode::ProjectTerminalPersistenceFailed,
            "Project Terminal 保存失败。",
        )
        .with_reason("saveFailed")
        .with_detail(
            ErrorDetail::new("Path").with_value("path", log_dir.to_string_lossy().to_string()),
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;

    Ok(log_dir.join(format!(
        "project-{project_id}-terminal-{}.log",
        session_id.abs()
    )))
}

/// 删除 Project Terminal 日志文件。路径为空、不存在或删除失败时静默跳过。
pub(super) fn remove_terminal_log_file(log_path: &str) {
    if log_path.is_empty() {
        return;
    }
    let path = Path::new(log_path);
    if !path.exists() {
        return;
    }
    let _ = fs::remove_file(path);
}

/// 启动时清空终端日志目录：删除 project-terminal-logs 下所有文件。
/// 目录不存在或单文件删除失败时静默跳过，不阻断启动；目录本身保留，
/// 后续创建终端时仍由 terminal_log_path 的 create_dir_all 兜底。
///
/// 另一个仍在运行的 RedWhisk（例如 release 与 `pnpm tauri dev` 同时开）会握着
/// 同一批日志 fd。这里若按路径删掉，对端的 catch-up 会读到空文件，终端就停在
/// 最后一屏，直到用户再按键才有新的 live 输出。仍被打开的文件留下。
const TERMINAL_LOG_LSOF_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// 启动主线程轻量快照：仅收集常规文件与 stamp，不触发 `lsof`。
pub fn snapshot_terminal_log_dir(data_dir: impl AsRef<Path>) -> Vec<TerminalLogSnapshotEntry> {
    let log_dir = data_dir.as_ref().join(PROJECT_TERMINAL_LOG_DIR_NAME);
    let Ok(entries) = fs::read_dir(&log_dir) else {
        return Vec::new();
    };
    let mut snapshot = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(metadata) = fs::metadata(&path) else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        snapshot.push(TerminalLogSnapshotEntry {
            path,
            stamp: SnapshotFileStamp::from_metadata(&metadata),
        });
    }
    snapshot
}

/// 后台清理启动前快照：空快照直接跳过 `lsof`；仅删除快照中未变更且未打开的文件。
pub fn purge_terminal_log_snapshot(
    data_dir: impl AsRef<Path>,
    snapshot: Vec<TerminalLogSnapshotEntry>,
) {
    purge_terminal_log_snapshot_with_open_paths(data_dir, snapshot, open_log_paths);
}

fn purge_terminal_log_snapshot_with_open_paths<F>(
    data_dir: impl AsRef<Path>,
    snapshot: Vec<TerminalLogSnapshotEntry>,
    resolve_open_paths: F,
) where
    F: FnOnce(&Path) -> Option<std::collections::HashSet<PathBuf>>,
{
    if snapshot.is_empty() {
        return;
    }
    let log_dir = data_dir.as_ref().join(PROJECT_TERMINAL_LOG_DIR_NAME);
    // lsof 超时或失败时无法判断哪些日志还活着，宁可不删，避免误伤正在写的日志。
    let Some(open_paths) = resolve_open_paths(&log_dir) else {
        return;
    };
    for entry in snapshot {
        let Ok(metadata) = fs::metadata(&entry.path) else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        if SnapshotFileStamp::from_metadata(&metadata) != entry.stamp {
            continue;
        }
        if !open_paths.contains(&canonical_log_path(&entry.path)) {
            let _ = fs::remove_file(&entry.path);
        }
    }
}

pub fn purge_terminal_log_dir(data_dir: impl AsRef<Path>) {
    let data_dir = data_dir.as_ref();
    let snapshot = snapshot_terminal_log_dir(data_dir);
    purge_terminal_log_snapshot(data_dir, snapshot);
}

/// 磁盘日志被摘掉或还是空文件时，用 PTY 内存缓冲补 catch-up。
/// 缓冲只保留最近一段；有磁盘内容时仍以磁盘 tail 为准。
pub(super) fn read_project_terminal_snapshot(
    input: ReadProjectTerminalInput,
    registry: &ProjectTerminalRegistry,
    pty_sessions: &PtySessionManager,
) -> Result<ReadProjectTerminalResult, SnapshotLoadError> {
    let session = registry
        .find(input.project_id, input.session_id)
        .map_err(SnapshotLoadError::Command)?;
    let is_active = session.is_active && pty_sessions.contains(input.session_id);
    if is_active {
        let _ = pty_sessions.flush_log(input.session_id);
    }
    let max_bytes = input.max_bytes.unwrap_or(32_768);
    let restore_snapshot = if is_active {
        pty_sessions.restore_snapshot(input.session_id).ok()
    } else {
        None
    };
    let (snapshot, is_truncated) = catch_up_terminal_snapshot(
        Path::new(&session.log_path),
        max_bytes,
        restore_snapshot.as_ref(),
    )
    .map_err(SnapshotLoadError::Io)?;

    Ok(ReadProjectTerminalResult {
        session_id: input.session_id,
        snapshot,
        is_active,
        is_truncated: Some(is_truncated),
    })
}

pub(super) fn catch_up_terminal_snapshot(
    log_path: &Path,
    max_bytes: usize,
    restore_snapshot: Option<&PtyRestoreSnapshot>,
) -> Result<(String, bool), String> {
    let (from_disk, is_truncated) =
        crate::agent::pty_session_manager::read_terminal_snapshot_with_meta(log_path, max_bytes)?;
    if !from_disk.is_empty() {
        return Ok((from_disk, is_truncated));
    }
    let Some(snapshot) = restore_snapshot else {
        return Ok((from_disk, is_truncated));
    };
    if snapshot.chunks.is_empty() {
        return Ok((from_disk, is_truncated));
    }
    let bytes = snapshot.chunks.concat();
    let start = crate::agent::terminal_log_tail::safe_terminal_log_tail_start(&bytes, max_bytes);
    let tail = &bytes[start..];
    Ok((
        String::from_utf8_lossy(tail).into_owned(),
        !snapshot.is_complete || start > 0,
    ))
}

fn open_log_paths(log_dir: &Path) -> Option<std::collections::HashSet<PathBuf>> {
    let mut command = Command::new("lsof");
    command.args(["-n", "-P", "-Fn", "+D"]).arg(log_dir);
    open_log_paths_with(command, TERMINAL_LOG_LSOF_TIMEOUT)
}

fn open_log_paths_with(
    command: Command,
    timeout: std::time::Duration,
) -> Option<std::collections::HashSet<PathBuf>> {
    let output =
        crate::agent::command_lookup_process::output_with_timeout(command, timeout).ok()?;
    match output.status.code() {
        Some(0) => {}
        // macOS `lsof +D` 在正常无匹配或跨权限跳过时退出码也为 1，此时 stderr 为空。
        Some(1) if output.stderr.is_empty() => {}
        _ => return None,
    }
    let mut open_paths = std::collections::HashSet::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let Some(raw) = line.strip_prefix('n') else {
            continue;
        };
        if raw.is_empty() {
            continue;
        }
        open_paths.insert(canonical_log_path(Path::new(raw)));
    }
    Some(open_paths)
}

fn canonical_log_path(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::process::Command;
    use std::time::{Duration, Instant};

    use super::{
        catch_up_terminal_snapshot, open_log_paths_with, purge_terminal_log_dir,
        purge_terminal_log_snapshot, purge_terminal_log_snapshot_with_open_paths,
        snapshot_terminal_log_dir, PROJECT_TERMINAL_LOG_DIR_NAME,
    };

    #[test]
    fn purge_snapshot_skips_empty_snapshot_and_preserves_post_startup_files() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let log_dir = temp_dir.path().join(PROJECT_TERMINAL_LOG_DIR_NAME);
        std::fs::create_dir_all(&log_dir).expect("log dir");

        let snapshot = snapshot_terminal_log_dir(temp_dir.path());
        assert!(snapshot.is_empty());

        let post_startup_log = log_dir.join("project-1-terminal-1.log");
        std::fs::write(&post_startup_log, b"fresh startup output").expect("write post-startup");

        purge_terminal_log_snapshot(temp_dir.path(), snapshot);

        assert!(
            post_startup_log.exists(),
            "post-startup log created after empty snapshot must not be deleted"
        );
    }

    #[test]
    fn purge_snapshot_removes_unmodified_closed_file_and_keeps_open_or_modified_files() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let log_dir = temp_dir.path().join(PROJECT_TERMINAL_LOG_DIR_NAME);
        std::fs::create_dir_all(&log_dir).expect("log dir");

        let live_path = log_dir.join("project-8-terminal-28.log");
        let stale_path = log_dir.join("project-8-terminal-29.log");
        let modified_path = log_dir.join("project-8-terminal-30.log");
        let mut live_file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&live_path)
            .expect("open live log");
        live_file.write_all(b"prompt\n").expect("write live log");
        live_file.flush().expect("flush live log");
        std::fs::write(&stale_path, b"old").expect("write stale log");
        std::fs::write(&modified_path, b"old").expect("write modified log");

        let snapshot = snapshot_terminal_log_dir(temp_dir.path());
        assert_eq!(snapshot.len(), 3);

        // 模拟启动后同一路径被新输出覆写，stamp 发生变化。
        std::fs::write(&modified_path, b"updated-after-startup").expect("overwrite modified log");

        purge_terminal_log_snapshot(temp_dir.path(), snapshot);

        assert!(live_path.exists(), "open file in snapshot must be kept");
        assert!(
            modified_path.exists(),
            "file modified after snapshot must be kept"
        );
        assert!(
            !stale_path.exists(),
            "unmodified closed file in snapshot must be removed"
        );
    }

    #[test]
    fn purge_snapshot_skips_lsof_on_empty_snapshot_and_preserves_files_when_lsof_returns_none() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let log_dir = temp_dir.path().join(PROJECT_TERMINAL_LOG_DIR_NAME);
        std::fs::create_dir_all(&log_dir).expect("log dir");

        let mut lsof_invoked = false;
        purge_terminal_log_snapshot_with_open_paths(temp_dir.path(), Vec::new(), |_| {
            lsof_invoked = true;
            None
        });
        assert!(!lsof_invoked, "empty snapshot must not invoke lsof");

        let stale_path = log_dir.join("project-8-terminal-31.log");
        std::fs::write(&stale_path, b"old").expect("write stale log");
        let snapshot = snapshot_terminal_log_dir(temp_dir.path());
        assert_eq!(snapshot.len(), 1);

        purge_terminal_log_snapshot_with_open_paths(temp_dir.path(), snapshot, |_| None);
        assert!(
            stale_path.exists(),
            "files must not be removed when lsof probe returns None"
        );
    }

    #[test]
    fn open_log_paths_with_returns_none_on_timeout_missing_binary_and_error_exit() {
        let mut timeout_cmd = Command::new("sh");
        timeout_cmd.args(["-c", "sleep 2"]);
        let started = Instant::now();
        assert!(open_log_paths_with(timeout_cmd, Duration::from_millis(60)).is_none());
        assert!(started.elapsed() < Duration::from_secs(1));

        let missing_cmd = Command::new("definitely-missing-lsof-binary-redwhisk-test");
        assert!(open_log_paths_with(missing_cmd, Duration::from_secs(1)).is_none());

        let mut nonzero_cmd = Command::new("sh");
        nonzero_cmd.args(["-c", "exit 2"]);
        assert!(open_log_paths_with(nonzero_cmd, Duration::from_secs(1)).is_none());

        let mut stderr_exit_one_cmd = Command::new("sh");
        stderr_exit_one_cmd.args(["-c", "echo 'lsof: warning' >&2; exit 1"]);
        assert!(open_log_paths_with(stderr_exit_one_cmd, Duration::from_secs(1)).is_none());

        let mut empty_exit_one_cmd = Command::new("sh");
        empty_exit_one_cmd.args(["-c", "exit 1"]);
        assert_eq!(
            open_log_paths_with(empty_exit_one_cmd, Duration::from_secs(1)),
            Some(std::collections::HashSet::new())
        );

        let mut ok_cmd = Command::new("sh");
        ok_cmd.args(["-c", "printf 'p1\nn/tmp/example.log\n'"]);
        let parsed = open_log_paths_with(ok_cmd, Duration::from_secs(1)).expect("parsed paths");
        assert_eq!(parsed.len(), 1);
    }

    #[test]
    fn purge_keeps_log_files_still_open_in_a_live_process() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let log_dir = temp_dir.path().join(PROJECT_TERMINAL_LOG_DIR_NAME);
        std::fs::create_dir_all(&log_dir).expect("log dir");
        let live_path = log_dir.join("project-8-terminal-28.log");
        let stale_path = log_dir.join("project-8-terminal-29.log");
        let mut live_file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&live_path)
            .expect("open live log");
        live_file.write_all(b"prompt\n").expect("write live log");
        live_file.flush().expect("flush live log");
        std::fs::write(&stale_path, b"old").expect("write stale log");

        purge_terminal_log_dir(temp_dir.path());

        assert!(
            live_path.exists(),
            "a log still held open by a running app must not be deleted"
        );
        assert_eq!(
            std::fs::read(&live_path).expect("read live log"),
            b"prompt\n"
        );
        assert!(
            !stale_path.exists(),
            "a closed log from a previous run is still removed"
        );
    }

    #[test]
    fn catch_up_uses_restore_buffer_when_log_file_is_missing() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let missing = temp_dir.path().join("project-8-terminal-28.log");
        let restore = super::PtyRestoreSnapshot {
            session_id: 28,
            sequence: 2,
            chunks: vec![
                b"llm.request.start\n".to_vec(),
                "llm.request.finish\ncommand done\n".as_bytes().to_vec(),
            ],
            is_complete: true,
        };

        let (snapshot, is_truncated) =
            catch_up_terminal_snapshot(&missing, 1024, Some(&restore)).expect("snapshot");

        assert!(snapshot.contains("llm.request.finish"));
        assert!(snapshot.contains("command done"));
        assert!(!is_truncated);

        let incomplete_restore = super::PtyRestoreSnapshot {
            is_complete: false,
            ..restore
        };
        let (_, incomplete_truncated) =
            catch_up_terminal_snapshot(&missing, 1024, Some(&incomplete_restore))
                .expect("incomplete snapshot");
        assert!(incomplete_truncated);
    }

    #[test]
    fn catch_up_prefers_disk_tail_when_log_file_exists() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let log_path = temp_dir.path().join("terminal.log");
        std::fs::write(&log_path, b"from-disk\n").expect("write log");
        let restore = super::PtyRestoreSnapshot {
            session_id: 1,
            sequence: 1,
            chunks: vec![b"from-memory\n".to_vec()],
            is_complete: true,
        };

        let (snapshot, is_truncated) =
            catch_up_terminal_snapshot(&log_path, 1024, Some(&restore)).expect("snapshot");

        assert!(snapshot.contains("from-disk"));
        assert!(!snapshot.contains("from-memory"));
        assert!(!is_truncated);

        let (small_snapshot, small_truncated) =
            catch_up_terminal_snapshot(&log_path, 4, Some(&restore)).expect("small snapshot");
        assert_eq!(small_snapshot, "isk\n");
        assert!(small_truncated);
    }
}
