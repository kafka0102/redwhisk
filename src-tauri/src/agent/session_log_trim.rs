//! 运行态结构化会话日志单文件上限与原子保留尾部截断。

use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::agent::session_log_handle::PersistentLogFile;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem, SubagentRosterStatus,
};

/// 写入后若句柄内存偏移超上限则执行截断并复位句柄。
pub(crate) fn maybe_trim_after_write(
    log_path: Option<&str>,
    handle: &mut PersistentLogFile,
    #[cfg_attr(not(test), allow(unused_variables))] trim_limits: Option<(u64, u64)>,
) {
    let Some(path) = log_path else {
        return;
    };
    let result = match trim_limits {
        #[cfg(test)]
        Some((max_bytes, keep_tail)) => {
            if handle.current_offset() <= max_bytes {
                return;
            }
            trim_runtime_log_file_with_limits(Path::new(path), max_bytes, keep_tail)
        }
        _ => {
            if handle.current_offset() <= RUNTIME_STRUCTURED_LOG_MAX_BYTES {
                return;
            }
            trim_runtime_log_file(Path::new(path))
        }
    };
    if result.is_ok() {
        handle.reset();
    }
}

/// 运行态 JSONL 日志触发截断的字节上限（32 MiB）。
pub(crate) const RUNTIME_STRUCTURED_LOG_MAX_BYTES: u64 = 32 * 1024 * 1024;
/// 截断后保留的尾部字节预算（16 MiB）。
pub(crate) const RUNTIME_STRUCTURED_LOG_KEEP_TAIL_BYTES: u64 = 16 * 1024 * 1024;

const MODEL_CHANGED_MARKER: &[u8] = b"\"model_changed\"";
const EFFORT_CHANGED_MARKER: &[u8] = b"\"effort_changed\"";
const SUBAGENT_ROSTER_MARKER: &[u8] = b"\"subagent_roster\"";
const PERMISSION_MARKER: &[u8] = b"\"permission_";

static TRIM_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Default)]
struct CompactLogSummary {
    latest_model: Option<AgentStreamEventEnvelope>,
    latest_effort: Option<AgentStreamEventEnvelope>,
    running_subagents: Vec<(String, AgentStreamEventEnvelope)>,
    pending_permissions: Vec<(String, AgentStreamEventEnvelope)>,
}

impl CompactLogSummary {
    fn observe_line(&mut self, line: &[u8]) {
        if !line_may_contain_summary_state(line) {
            return;
        }
        let Ok(envelope) = serde_json::from_slice::<AgentStreamEventEnvelope>(line) else {
            return;
        };
        match &envelope.event {
            AgentStreamEvent::ModelChanged { .. } => {
                self.latest_model = Some(envelope);
            }
            AgentStreamEvent::EffortChanged { .. } => {
                self.latest_effort = Some(envelope);
            }
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::SubagentRoster {
                        subagent_id,
                        status,
                    },
                ..
            } => {
                let id = subagent_id.clone();
                match status {
                    SubagentRosterStatus::Running => {
                        if let Some((_, existing)) =
                            self.running_subagents.iter_mut().find(|(k, _)| k == &id)
                        {
                            *existing = envelope;
                        } else {
                            self.running_subagents.push((id, envelope));
                        }
                    }
                    SubagentRosterStatus::Ended => {
                        self.running_subagents.retain(|(k, _)| k != &id);
                    }
                }
            }
            AgentStreamEvent::PermissionRequested { request } => {
                if !self
                    .pending_permissions
                    .iter()
                    .any(|(id, _)| id == &request.id)
                {
                    let id = request.id.clone();
                    self.pending_permissions.push((id, envelope));
                }
            }
            AgentStreamEvent::PermissionResolved { request_id, .. } => {
                self.pending_permissions.retain(|(id, _)| id != request_id);
            }
            _ => {}
        }
    }

    fn write_to<W: Write>(&self, writer: &mut W) -> io::Result<()> {
        let write_env = |w: &mut W, env: &AgentStreamEventEnvelope| -> io::Result<()> {
            serde_json::to_writer(&mut *w, env)
                .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
            w.write_all(b"\n")
        };
        if let Some(model) = &self.latest_model {
            write_env(writer, model)?;
        }
        if let Some(effort) = &self.latest_effort {
            write_env(writer, effort)?;
        }
        for (_, roster) in &self.running_subagents {
            write_env(writer, roster)?;
        }
        for (_, perm) in &self.pending_permissions {
            write_env(writer, perm)?;
        }
        Ok(())
    }
}

/// 超过默认上限时执行原子保留尾部截断。
pub(crate) fn trim_runtime_log_file(path: &Path) -> io::Result<bool> {
    trim_runtime_log_file_with_limits(
        path,
        RUNTIME_STRUCTURED_LOG_MAX_BYTES,
        RUNTIME_STRUCTURED_LOG_KEEP_TAIL_BYTES,
    )
}

/// 使用指定阈值执行原子保留尾部截断；返回是否实际替换了文件。
pub(crate) fn trim_runtime_log_file_with_limits(
    path: &Path,
    max_bytes: u64,
    keep_tail_bytes: u64,
) -> io::Result<bool> {
    let file_len = fs::metadata(path)?.len();
    if file_len <= max_bytes {
        return Ok(false);
    }

    let raw_tail_start = file_len.saturating_sub(keep_tail_bytes);
    let source = File::open(path)?;
    let mut reader = BufReader::new(source);
    let mut summary = CompactLogSummary::default();
    let mut line = Vec::new();
    let mut offset = 0u64;

    while offset < raw_tail_start {
        line.clear();
        let read = reader.read_until(b'\n', &mut line)?;
        if read == 0 {
            break;
        }
        summary.observe_line(&line);
        offset += read as u64;
    }

    let tmp_path = trim_temp_path(path);
    let write_result = (|| -> io::Result<()> {
        let tmp_file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp_path)?;
        let mut writer = BufWriter::new(tmp_file);
        summary.write_to(&mut writer)?;
        io::copy(&mut reader, &mut writer)?;
        writer.flush()?;
        let inner = writer.into_inner().map_err(|err| err.into_error())?;
        drop(inner);
        drop(reader);
        fs::rename(&tmp_path, path)
    })();

    if write_result.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    write_result.map(|()| true)
}

fn trim_temp_path(path: &Path) -> PathBuf {
    let seq = TRIM_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let mut name = path.as_os_str().to_os_string();
    name.push(format!(".trim.{}.{seq}.tmp", std::process::id()));
    PathBuf::from(name)
}

fn line_may_contain_summary_state(line: &[u8]) -> bool {
    bytes_contain(line, MODEL_CHANGED_MARKER)
        || bytes_contain(line, EFFORT_CHANGED_MARKER)
        || bytes_contain(line, SUBAGENT_ROSTER_MARKER)
        || bytes_contain(line, PERMISSION_MARKER)
}

fn bytes_contain(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle)
}

#[cfg(test)]
#[path = "session_log_trim_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "session_log_handle_sync_tests.rs"]
mod handle_sync_tests;
