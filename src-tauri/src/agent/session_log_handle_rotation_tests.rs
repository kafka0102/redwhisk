use super::SnapshotLogState;
use crate::agent::session_log_handle::MetadataSyncPolicy;
use crate::types::agent_session_stream::{AgentStreamEvent, AgentStreamEventEnvelope};
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, ErrorKind, Seek, SeekFrom};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

impl SnapshotLogState {
    pub(crate) fn has_unflushed_envelope(&self) -> bool {
        self.pending
            .as_ref()
            .is_some_and(|pending| pending.unflushed_envelope.is_some())
    }

    pub(crate) fn set_metadata_sync_policy(&mut self, policy: MetadataSyncPolicy) {
        self.handle.set_metadata_sync_policy(policy);
    }

    pub(crate) fn metadata_sync_count(&self) -> usize {
        self.handle.metadata_sync_count()
    }

    pub(crate) fn set_trim_limits(&mut self, max_bytes: u64, keep_tail_bytes: u64) {
        self.trim_limits = Some((max_bytes, keep_tail_bytes));
    }

    pub(crate) fn write_envelope_lazy_at<F: FnMut() -> std::io::Result<File>>(
        &mut self,
        mut open_file: F,
        envelope: &AgentStreamEventEnvelope,
        now: Instant,
    ) -> std::io::Result<Option<u64>> {
        self.write_envelope_with_handle(&mut open_file, envelope, now)
    }
}

fn turn_started_env(seq: u64) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 9,
        seq,
        epoch: "epoch".to_string(),
        event: AgentStreamEvent::TurnStarted {
            turn_id: Some("turn".to_string()),
        },
        log_offset: None,
    }
}

fn read_envelope_at(path: &Path, offset: u64) -> AgentStreamEventEnvelope {
    let mut file = File::open(path).expect("open for read");
    file.seek(SeekFrom::Start(offset)).expect("seek offset");
    let mut line = String::new();
    let read = BufReader::new(file)
        .read_line(&mut line)
        .expect("read line");
    assert!(read > 0, "expected non-empty line at offset {offset}");
    assert!(line.starts_with('{'), "offset {offset} mid-line: {line}");
    assert!(line.ends_with('\n'), "line missing trailing newline");
    serde_json::from_str(line.trim_end()).expect("deserialize envelope")
}

fn assert_envelope_eq(actual: &AgentStreamEventEnvelope, expected: &AgentStreamEventEnvelope) {
    assert_eq!(actual.project_id, expected.project_id);
    assert_eq!(actual.session_id, expected.session_id);
    assert_eq!(actual.seq, expected.seq);
    assert_eq!(actual.epoch, expected.epoch);
    assert_eq!(actual.event, expected.event);
    assert_eq!(actual.log_offset, expected.log_offset);
}

fn state_for_path(dir: &tempfile::TempDir, name: &str) -> (std::path::PathBuf, SnapshotLogState) {
    let path = dir.path().join(name);
    let mut state = SnapshotLogState::default();
    state.set_metadata_sync_policy(crate::agent::session_log_handle::MetadataSyncPolicy::always());
    state.reset_for_path(path.to_string_lossy().into_owned());
    (path, state)
}

fn open_counting(path: &Path, opens: &AtomicUsize) -> std::io::Result<File> {
    opens.fetch_add(1, Ordering::SeqCst);
    OpenOptions::new().create(true).write(true).open(path)
}

#[cfg(unix)]
fn write_same_length_placeholder(path: &Path, target_len: u64) {
    let prefix = "{\"placeholder\":\"";
    let suffix = "\"}\n";
    let pad_len = (target_len as usize)
        .checked_sub(prefix.len() + suffix.len())
        .expect("target length must exceed JSON wrapper");
    let content = format!("{prefix}{}{suffix}", "p".repeat(pad_len));
    assert_eq!(content.len() as u64, target_len);
    std::fs::write(path, content).expect("write placeholder");
}

#[cfg(unix)]
#[test]
fn session_log_handle_reopens_after_same_length_rotation_by_inode_identity() {
    let dir = tempfile::tempdir().expect("temp dir");
    let (path, mut state) = state_for_path(&dir, "session.jsonl");
    let rotated = dir.path().join("session.jsonl.1");
    let opens = AtomicUsize::new(0);
    let open = || open_counting(&path, &opens);

    assert_eq!(
        state
            .write_envelope_lazy(open, &turn_started_env(1))
            .expect("first write"),
        Some(0)
    );
    assert_eq!(opens.load(Ordering::SeqCst), 1);
    let rotated_len = std::fs::metadata(&path).expect("first meta").len();

    std::fs::rename(&path, &rotated).expect("rename rotated");
    write_same_length_placeholder(&path, rotated_len);
    assert_eq!(
        std::fs::metadata(&path).expect("new meta").len(),
        rotated_len,
        "新文件必须与旧文件字节长度完全一致，排他隔离 (dev, ino) 分支"
    );

    let second_offset = state
        .write_envelope_lazy(open, &turn_started_env(2))
        .expect("reopen after same-length rotation")
        .expect("second offset");

    assert_eq!(opens.load(Ordering::SeqCst), 2, "同长度轮转必须触发重开");
    assert_eq!(
        second_offset, rotated_len,
        "新打开句柄应通过 seek(End) 对齐到新文件末尾"
    );
    assert_eq!(
        std::fs::metadata(&rotated).expect("rotated meta").len(),
        rotated_len,
        "旧重命名文件不得继续增长"
    );
    assert_envelope_eq(
        &read_envelope_at(&path, second_offset),
        &turn_started_env(2),
    );
    let lines: Vec<String> = std::fs::read_to_string(&path)
        .expect("read new path")
        .lines()
        .map(str::to_owned)
        .collect();
    assert_eq!(lines.len(), 2, "新文件应仅含占位行与新写入行");
}

#[test]
fn session_log_handle_metadata_err_reopen_failure_calls_open_once() {
    let dir = tempfile::tempdir().expect("temp dir");
    let (path, mut state) = state_for_path(&dir, "meta-err.jsonl");
    let opens = AtomicUsize::new(0);
    let open = || {
        let count = opens.fetch_add(1, Ordering::SeqCst);
        if count == 0 {
            OpenOptions::new().create(true).write(true).open(&path)
        } else {
            Err(std::io::Error::new(
                ErrorKind::PermissionDenied,
                "reopen denied",
            ))
        }
    };

    assert_eq!(
        state
            .write_envelope_lazy(open, &turn_started_env(1))
            .expect("initial write"),
        Some(0)
    );
    std::fs::remove_file(&path).expect("remove log file");

    let err = state
        .write_envelope_lazy(open, &turn_started_env(2))
        .expect_err("reopen failure must propagate");
    assert_eq!(err.kind(), ErrorKind::PermissionDenied);
    assert_eq!(
        opens.load(Ordering::SeqCst),
        2,
        "已有句柄遇 metadata 错误触发重开失败时，总调用次数应为 2（初始 1 + 重开 1）"
    );
}

#[cfg(unix)]
#[test]
fn session_log_handle_identity_changed_reopen_failure_calls_open_once() {
    let dir = tempfile::tempdir().expect("temp dir");
    let (path, mut state) = state_for_path(&dir, "ino-err.jsonl");
    let rotated = dir.path().join("ino-err.jsonl.1");
    let opens = AtomicUsize::new(0);
    let open = || {
        let count = opens.fetch_add(1, Ordering::SeqCst);
        if count == 0 {
            OpenOptions::new().create(true).write(true).open(&path)
        } else {
            Err(std::io::Error::new(
                ErrorKind::PermissionDenied,
                "reopen denied",
            ))
        }
    };

    assert_eq!(
        state
            .write_envelope_lazy(open, &turn_started_env(1))
            .expect("initial write"),
        Some(0)
    );
    let rotated_len = std::fs::metadata(&path).expect("meta").len();
    std::fs::rename(&path, &rotated).expect("rename");
    write_same_length_placeholder(&path, rotated_len);

    let err = state
        .write_envelope_lazy(open, &turn_started_env(2))
        .expect_err("reopen failure must propagate");
    assert_eq!(err.kind(), ErrorKind::PermissionDenied);
    assert_eq!(
        opens.load(Ordering::SeqCst),
        2,
        "已有句柄遇 identity_changed 触发重开失败时，总调用次数应为 2（初始 1 + 重开 1）"
    );
}

#[test]
fn session_log_handle_write_error_reopens_and_retries_only_once() {
    let dir = tempfile::tempdir().expect("temp dir");
    let (path, mut state) = state_for_path(&dir, "write-err.jsonl");
    std::fs::write(&path, "").expect("precreate");

    let opens = AtomicUsize::new(0);
    let open = || {
        let count = opens.fetch_add(1, Ordering::SeqCst);
        if count == 0 {
            OpenOptions::new().read(true).open(&path)
        } else {
            Err(std::io::Error::new(
                ErrorKind::PermissionDenied,
                "retry open denied",
            ))
        }
    };

    let err = state
        .write_envelope_lazy(open, &turn_started_env(1))
        .expect_err("write error followed by failed reopen must return Err");
    assert_eq!(err.kind(), ErrorKind::PermissionDenied);
    assert_eq!(
        opens.load(Ordering::SeqCst),
        2,
        "写出错时应重开重试一次且仅尝试重开 1 次（总调用 2 次）"
    );
}
