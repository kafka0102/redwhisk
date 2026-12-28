//! 异步 JSON 归档管线：同步原子 stage 到明文归档路径，写端关闭后后台去推理分块压缩并 CAS 切换。

use std::collections::HashSet;
use std::fs;
use std::io::{self, ErrorKind, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, OnceLock};
use std::thread;

use rusqlite::params;

use crate::db::agent_session_log_queries::update_archive_log_path_if_matches;
use crate::db::connection::{open_initialized, DatabaseConfig, DATABASE_FILE_NAME};
use crate::types::agent_session::AgentSessionRecord;
use crate::types::agent_session_stream::AgentStreamEvent;
use crate::types::errors::CommandError;
use crate::types::issue::IssueRecord;

use super::codex_tui_archive::TuiSessionLogSource;
use super::log_path::{build_issue_session_archive, IssueSessionArchive};
use super::service::{agent_session_database_error, agent_session_start_error};
use super::session_log_archive::build_lossless_json_archive;
use super::session_log_gzip::is_gzip_log_path;
use super::storage_cleanup::{is_managed_session_log_path, resolve_safe_path};
use super::timeline::{latest_output_from_timeline_item, structured_events_from_log_line};

const STAGE_LATEST_OUTPUT_TAIL_BYTES: u64 = 64 * 1024;

#[derive(Default)]
struct ActiveAsyncArchiveRegistry {
    active: Mutex<HashSet<PathBuf>>,
    idle: Condvar,
}

impl ActiveAsyncArchiveRegistry {
    fn normalize(path: &Path) -> PathBuf {
        resolve_safe_path(path).unwrap_or_else(|| path.to_path_buf())
    }

    fn try_register(&'static self, path: &Path) -> Option<ActiveAsyncArchiveGuard> {
        let key = Self::normalize(path);
        let mut guard = self.active.lock().unwrap_or_else(|err| err.into_inner());
        if !guard.insert(key.clone()) {
            return None;
        }
        Some(ActiveAsyncArchiveGuard {
            registry: self,
            key,
        })
    }

    fn snapshot(&self) -> HashSet<PathBuf> {
        self.active
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .clone()
    }

    #[cfg(test)]
    fn wait_idle(&self) {
        let mut guard = self.active.lock().unwrap_or_else(|err| err.into_inner());
        while !guard.is_empty() {
            guard = self.idle.wait(guard).unwrap_or_else(|err| err.into_inner());
        }
    }
}

pub struct ActiveAsyncArchiveGuard {
    registry: &'static ActiveAsyncArchiveRegistry,
    key: PathBuf,
}

impl Drop for ActiveAsyncArchiveGuard {
    fn drop(&mut self) {
        let mut guard = self
            .registry
            .active
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        guard.remove(&self.key);
        if guard.is_empty() {
            self.registry.idle.notify_all();
        }
    }
}

fn global_registry() -> &'static ActiveAsyncArchiveRegistry {
    static REGISTRY: OnceLock<ActiveAsyncArchiveRegistry> = OnceLock::new();
    REGISTRY.get_or_init(ActiveAsyncArchiveRegistry::default)
}

pub(crate) fn active_archive_paths() -> HashSet<PathBuf> {
    global_registry().snapshot()
}

pub(super) fn try_register_active_archive(path: &Path) -> Option<ActiveAsyncArchiveGuard> {
    global_registry().try_register(path)
}

#[cfg(test)]
pub(crate) fn register_active_archive_for_test(path: &Path) -> Option<ActiveAsyncArchiveGuard> {
    global_registry().try_register(path)
}

#[cfg(test)]
pub fn wait_for_async_archives_for_test() {
    global_registry().wait_idle();
}

fn ensure_archive_project_dir(data_dir: &Path, project_id: i64) -> Result<PathBuf, CommandError> {
    let dir = data_dir
        .join("session-logs/archive")
        .join(format!("project-{project_id}"));
    fs::create_dir_all(&dir).map_err(agent_session_start_error)?;
    Ok(dir)
}

pub fn build_issue_plain_archive_path(
    data_dir: &Path,
    project_id: i64,
    issue_number: i64,
    session_number: i64,
) -> Result<String, CommandError> {
    let dir = ensure_archive_project_dir(data_dir, project_id)?;
    let path = dir.join(format!(
        "archive-project-{project_id}-issue-{issue_number}-session-{session_number}.jsonl"
    ));
    Ok(path.to_string_lossy().to_string())
}

pub(crate) fn build_standalone_plain_archive_path(
    data_dir: &Path,
    project_id: i64,
    session_number: i64,
) -> Result<String, CommandError> {
    let dir = ensure_archive_project_dir(data_dir, project_id)?;
    let path = dir.join(format!(
        "archive-project-{project_id}-standalone-session-{session_number}.jsonl"
    ));
    Ok(path.to_string_lossy().to_string())
}

pub(crate) fn is_plain_jsonl_path(path: &str) -> bool {
    path.trim().to_ascii_lowercase().ends_with(".jsonl")
}

fn is_cross_device_error(error: &io::Error) -> bool {
    if error.kind() == ErrorKind::CrossesDevices {
        return true;
    }
    #[cfg(unix)]
    if error.raw_os_error() == Some(18) {
        return true;
    }
    #[cfg(windows)]
    if error.raw_os_error() == Some(17) {
        return true;
    }
    false
}

pub(crate) fn move_file_with_rename_fn(
    src: &Path,
    dst: &Path,
    rename_fn: impl FnOnce(&Path, &Path) -> io::Result<()>,
) -> io::Result<()> {
    match rename_fn(src, dst) {
        Ok(()) => Ok(()),
        Err(error) if is_cross_device_error(&error) => copy_verify_and_remove(src, dst),
        Err(error) => Err(error),
    }
}

fn copy_verify_and_remove(src: &Path, dst: &Path) -> io::Result<()> {
    let expected_len = fs::metadata(src)?.len();
    let copied = fs::copy(src, dst)?;
    let dst_len = fs::metadata(dst)?.len();
    if copied != expected_len || dst_len != expected_len {
        let _ = fs::remove_file(dst);
        return Err(io::Error::new(
            ErrorKind::WriteZero,
            "cross-device archive copy byte count mismatch",
        ));
    }
    fs::remove_file(src)
}

fn paths_match(left: &str, right: &str) -> bool {
    if left == right {
        return true;
    }
    matches!(
        (
            resolve_safe_path(Path::new(left)),
            resolve_safe_path(Path::new(right))
        ),
        (Some(lhs), Some(rhs)) if lhs == rhs
    )
}

fn read_latest_output_tail_64k(path: &Path) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    let file_len = file.metadata().ok()?.len();
    if file_len == 0 {
        return None;
    }
    let read_size = file_len.min(STAGE_LATEST_OUTPUT_TAIL_BYTES);
    let start = file_len - read_size;
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = vec![0u8; read_size as usize];
    file.read_exact(&mut buf).ok()?;
    let slice = if start > 0 {
        // 丢弃可能被截断的首行，仅在尾部 64 KiB 完整行内提取 latest_output。
        let first_nl = buf.iter().position(|&byte| byte == b'\n')?;
        &buf[first_nl + 1..]
    } else {
        &buf[..]
    };
    for line in slice.rsplit(|&byte| byte == b'\n') {
        let Ok(trimmed) = std::str::from_utf8(line).map(str::trim) else {
            continue;
        };
        if trimmed.is_empty() {
            continue;
        }
        let Some(events) = structured_events_from_log_line(trimmed) else {
            continue;
        };
        if let Some(output) = events.iter().rev().find_map(|event| match event {
            AgentStreamEvent::Timeline { item, .. } => latest_output_from_timeline_item(item),
            _ => None,
        }) {
            return Some(output);
        }
    }
    None
}

pub fn stage_json_session_archive_sync(
    archive_plain_path: String,
    runtime_log_path: &str,
    session_id: i64,
    display_mode: &str,
) -> Result<IssueSessionArchive, CommandError> {
    let dst = Path::new(&archive_plain_path);
    if let Some(parent) = dst.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent).map_err(agent_session_start_error)?;
    }

    let (latest_output, staged_from_runtime_path) = if runtime_log_path.trim().is_empty() {
        fs::write(dst, b"").map_err(agent_session_start_error)?;
        (None, None)
    } else if paths_match(runtime_log_path, &archive_plain_path) {
        (
            read_latest_output_tail_64k(Path::new(runtime_log_path)),
            None,
        )
    } else {
        let src = Path::new(runtime_log_path);
        match fs::metadata(src) {
            Err(error) if error.kind() == ErrorKind::NotFound => {
                fs::write(dst, b"").map_err(agent_session_start_error)?;
                (None, None)
            }
            Err(error) => return Err(agent_session_start_error(error)),
            Ok(meta) => {
                let output = if meta.len() > 0 {
                    read_latest_output_tail_64k(src)
                } else {
                    None
                };
                move_file_with_rename_fn(src, dst, |from, to| fs::rename(from, to))
                    .map_err(agent_session_start_error)?;
                (output, Some(runtime_log_path.to_string()))
            }
        }
    };

    // runtime_path 与 archive_path 设为相同，确保完成清理跳过 paths_resolve_same 不误删明文归档。
    Ok(IssueSessionArchive {
        session_id,
        display_mode: display_mode.to_string(),
        archive_path: archive_plain_path.clone(),
        runtime_path: archive_plain_path,
        staged_from_runtime_path,
        latest_output,
    })
}

pub(crate) fn rollback_staged_or_temp_archive(archive: &IssueSessionArchive) {
    if let Some(orig_runtime) = archive.staged_from_runtime_path.as_deref() {
        let orig = Path::new(orig_runtime);
        let staged = Path::new(&archive.archive_path);
        if !orig.exists() && staged.exists() {
            if let Some(parent) = orig.parent().filter(|p| !p.as_os_str().is_empty()) {
                let _ = fs::create_dir_all(parent);
            }
            let _ = move_file_with_rename_fn(staged, orig, |from, to| fs::rename(from, to));
        }
        return;
    }
    if archive.runtime_path != archive.archive_path {
        let _ = fs::remove_file(&archive.archive_path);
    }
}

pub fn stage_or_build_issue_session_archive(
    data_dir: &Path,
    issue: &IssueRecord,
    session: &AgentSessionRecord,
    source: TuiSessionLogSource<'_>,
) -> Result<IssueSessionArchive, CommandError> {
    if session.display_mode == "tui" {
        return build_issue_session_archive(
            data_dir,
            issue.project_id,
            issue.number,
            session.number,
            session.id,
            &session.log_path,
            &session.display_mode,
            source,
        );
    }
    let plain =
        build_issue_plain_archive_path(data_dir, issue.project_id, issue.number, session.number)?;
    stage_json_session_archive_sync(plain, &session.log_path, session.id, &session.display_mode)
}

fn validate_async_archive_source(data_dir: &Path, plain_archive_path: &str) -> Option<PathBuf> {
    if !is_plain_jsonl_path(plain_archive_path) {
        return None;
    }
    if !is_managed_session_log_path(data_dir, plain_archive_path, &["archive"]) {
        return None;
    }
    let src_path = PathBuf::from(plain_archive_path);
    let meta = fs::symlink_metadata(&src_path).ok()?;
    if !meta.file_type().is_file() || is_gzip_log_path(&src_path) {
        return None;
    }
    Some(src_path)
}

fn run_compression_with_guard(
    data_dir: &Path,
    session_id: i64,
    project_id: i64,
    plain_archive_path: &str,
    provider_session_id: Option<&str>,
) -> Result<bool, CommandError> {
    let Some(src_path) = validate_async_archive_source(data_dir, plain_archive_path) else {
        return Ok(false);
    };
    let target_gz_path = format!("{plain_archive_path}.gz");
    let target_path = Path::new(&target_gz_path);
    if fs::symlink_metadata(target_path).is_ok() {
        return Ok(false);
    }

    build_lossless_json_archive(
        target_gz_path.clone(),
        project_id,
        session_id,
        "json",
        plain_archive_path,
        provider_session_id,
    )?;

    let db = match open_initialized(&DatabaseConfig::new(data_dir)) {
        Ok(db) => db,
        Err(error) => {
            let _ = fs::remove_file(target_path);
            return Err(CommandError::from(error));
        }
    };
    match update_archive_log_path_if_matches(
        &db.connection,
        session_id,
        plain_archive_path,
        &target_gz_path,
    ) {
        Ok(true) => {
            let _ = fs::remove_file(&src_path);
            Ok(true)
        }
        Ok(false) => {
            let _ = fs::remove_file(target_path);
            Ok(false)
        }
        Err(error) => {
            let _ = fs::remove_file(target_path);
            Err(agent_session_database_error(error))
        }
    }
}

pub fn run_async_json_archive_compression_now(
    data_dir: &Path,
    session_id: i64,
    project_id: i64,
    plain_archive_path: &str,
    provider_session_id: Option<&str>,
) -> Result<bool, CommandError> {
    let Some(src_path) = validate_async_archive_source(data_dir, plain_archive_path) else {
        return Ok(false);
    };
    let Some(_guard) = global_registry().try_register(&src_path) else {
        return Ok(false);
    };
    run_compression_with_guard(
        data_dir,
        session_id,
        project_id,
        plain_archive_path,
        provider_session_id,
    )
}

pub fn enqueue_async_json_archive_compression(
    data_dir: &Path,
    session_id: i64,
    project_id: i64,
    plain_archive_path: &str,
    provider_session_id: Option<&str>,
) -> bool {
    let Some(src_path) = validate_async_archive_source(data_dir, plain_archive_path) else {
        return false;
    };
    // 在派生线程前完成注册，杜绝并发重复入队与 GC 空窗期竞态。
    let Some(guard) = global_registry().try_register(&src_path) else {
        return false;
    };
    let dir = data_dir.to_path_buf();
    let plain = plain_archive_path.to_string();
    let provider = provider_session_id.map(str::to_string);
    thread::Builder::new()
        .name("session-async-archive".to_string())
        .spawn(move || {
            let _guard = guard;
            let _ = run_compression_with_guard(
                &dir,
                session_id,
                project_id,
                &plain,
                provider.as_deref(),
            );
        })
        .is_ok()
}

pub fn enqueue_async_json_archives_for_sessions(data_dir: &Path, session_ids: &[i64]) {
    if session_ids.is_empty() || !data_dir.join(DATABASE_FILE_NAME).exists() {
        return;
    }
    let Ok(db) = open_initialized(&DatabaseConfig::new(data_dir)) else {
        return;
    };
    for &session_id in session_ids {
        let Ok((project_id, display_mode, log_path, provider_session_id)) = db.connection.query_row(
            "SELECT project_id, display_mode, log_path, provider_session_id FROM agent_sessions WHERE id = ?1 AND del = 0",
            params![session_id],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            },
        ) else {
            continue;
        };
        if display_mode != "tui" && is_plain_jsonl_path(&log_path) {
            let _ = enqueue_async_json_archive_compression(
                data_dir,
                session_id,
                project_id,
                &log_path,
                provider_session_id.as_deref(),
            );
        }
    }
}
