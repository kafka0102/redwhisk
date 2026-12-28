//! JSON 结构化归档：流式扫描 runtime 日志，在合并前剔除推理与遥测噪声，
//! 规整连续快照、截尾超大工具载荷、收口未结束子代理并写入分块多成员 gzip NDJSON。

use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::path::Path;

use crate::agent::session_log_coalesce::truncate_oversize_tool_payload;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem, SubagentRosterStatus,
};
use crate::types::errors::CommandError;

use super::log_path::IssueSessionArchive;
use super::service::agent_session_start_error;
use super::session_log_archive_filter::should_retain_archive_event;
use super::session_log_chunked_gzip::with_atomic_chunked_gzip_writer;
use super::session_log_gzip::has_gzip_extension;
use super::session_log_line::SESSION_LOG_LINE_MAX_BYTES;
use super::timeline::{latest_output_from_timeline_item, structured_events_from_log_line};

pub(super) fn build_lossless_json_archive(
    archive_path: String,
    project_id: i64,
    session_id: i64,
    display_mode: &str,
    runtime_log_path: &str,
    provider_session_id: Option<&str>,
) -> Result<IssueSessionArchive, CommandError> {
    let target_path = Path::new(&archive_path);
    let is_gz = has_gzip_extension(target_path);
    let runtime_file = if runtime_log_path.trim().is_empty() {
        None
    } else {
        match File::open(runtime_log_path) {
            Ok(file) => Some(file),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(agent_session_start_error(error)),
        }
    };
    let Some(runtime_file) = runtime_file else {
        if is_gz {
            with_atomic_chunked_gzip_writer(target_path, agent_session_start_error, |_| Ok(()))?;
        } else {
            fs::write(target_path, "").map_err(agent_session_start_error)?;
        }
        return Ok(empty_archive(
            session_id,
            display_mode,
            archive_path,
            runtime_log_path,
        ));
    };

    let run = |writer: &mut dyn Write| {
        write_lossless_archive_stream(
            runtime_file,
            writer,
            project_id,
            session_id,
            provider_session_id,
        )
    };
    let latest_output = if is_gz {
        with_atomic_chunked_gzip_writer(target_path, agent_session_start_error, |enc| run(enc))?
    } else {
        let mut out = BufWriter::new(File::create(target_path).map_err(agent_session_start_error)?);
        run(&mut out)?
    };
    Ok(IssueSessionArchive {
        session_id,
        display_mode: display_mode.to_string(),
        archive_path,
        runtime_path: runtime_log_path.to_string(),
        staged_from_runtime_path: None,
        latest_output,
    })
}

fn read_line_skipping_oversize(
    reader: &mut impl BufRead,
    out: &mut Vec<u8>,
    max_bytes: usize,
) -> io::Result<Option<bool>> {
    out.clear();
    let mut read_any = false;
    let mut oversized = false;
    loop {
        let buf = reader.fill_buf()?;
        if buf.is_empty() {
            return Ok(read_any.then_some(oversized));
        }
        read_any = true;
        let (chunk_len, found_nl) = match buf.iter().position(|byte| *byte == b'\n') {
            Some(pos) => (pos + 1, true),
            None => (buf.len(), false),
        };
        if !oversized {
            let payload_len = if found_nl { chunk_len - 1 } else { chunk_len };
            if out.len().saturating_add(payload_len) > max_bytes {
                *out = Vec::new();
                oversized = true;
            } else if payload_len > 0 {
                out.extend_from_slice(&buf[..payload_len]);
            }
        }
        reader.consume(chunk_len);
        if found_nl {
            return Ok(Some(oversized));
        }
    }
}

fn write_lossless_archive_stream<W: Write>(
    runtime_file: File,
    writer: W,
    project_id: i64,
    session_id: i64,
    provider_session_id: Option<&str>,
) -> Result<Option<String>, CommandError> {
    let mut state = LosslessArchiveWriter::new(writer, project_id, session_id, provider_session_id);
    let mut reader = BufReader::new(runtime_file);
    let mut raw_line = Vec::new();
    let mut fallback_seq = 0u64;

    while let Some(oversized) =
        read_line_skipping_oversize(&mut reader, &mut raw_line, SESSION_LOG_LINE_MAX_BYTES)
            .map_err(agent_session_start_error)?
    {
        if oversized {
            continue;
        }
        let Ok(text) = std::str::from_utf8(&raw_line) else {
            continue;
        };
        let trimmed = text.trim();
        if trimmed.is_empty() {
            continue;
        }
        for envelope in parse_archive_envelopes(trimmed, project_id, session_id, &mut fallback_seq)
        {
            state.push_envelope(envelope)?;
        }
    }

    state.finish()
}

fn empty_archive(
    session_id: i64,
    display_mode: &str,
    archive_path: String,
    runtime_log_path: &str,
) -> IssueSessionArchive {
    IssueSessionArchive {
        session_id,
        display_mode: display_mode.to_string(),
        archive_path,
        runtime_path: runtime_log_path.to_string(),
        staged_from_runtime_path: None,
        latest_output: None,
    }
}

fn parse_archive_envelopes(
    trimmed: &str,
    project_id: i64,
    session_id: i64,
    fallback_seq: &mut u64,
) -> Vec<AgentStreamEventEnvelope> {
    if let Ok(envelope) = serde_json::from_str::<AgentStreamEventEnvelope>(trimmed) {
        *fallback_seq = (*fallback_seq).max(envelope.seq);
        return vec![envelope];
    }
    let Some(events) = structured_events_from_log_line(trimmed) else {
        return Vec::new();
    };
    events
        .into_iter()
        .map(|event| {
            *fallback_seq = fallback_seq.saturating_add(1);
            AgentStreamEventEnvelope {
                project_id,
                session_id,
                seq: *fallback_seq,
                epoch: "archive".to_string(),
                event,
                log_offset: None,
            }
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum SnapshotKey {
    Assistant {
        message_id: String,
        subagent_id: Option<String>,
    },
    Todo,
}

struct PendingSnapshot {
    key: SnapshotKey,
    envelope: AgentStreamEventEnvelope,
}

struct LosslessArchiveWriter<W: Write> {
    writer: W,
    project_id: i64,
    session_id: i64,
    parent_thread_id: Option<String>,
    pending: Option<PendingSnapshot>,
    roster: Vec<(String, SubagentRosterStatus)>,
    max_seq: u64,
    latest_output: Option<String>,
}

impl<W: Write> LosslessArchiveWriter<W> {
    fn new(writer: W, project_id: i64, session_id: i64, provider_session_id: Option<&str>) -> Self {
        Self {
            writer,
            project_id,
            session_id,
            parent_thread_id: provider_session_id
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(str::to_string),
            pending: None,
            roster: Vec::new(),
            max_seq: 0,
            latest_output: None,
        }
    }

    fn push_envelope(
        &mut self,
        mut envelope: AgentStreamEventEnvelope,
    ) -> Result<(), CommandError> {
        // 先过滤噪声事件，确保被 UsageUpdated/Reasoning 打断的连续助手快照仍能合并。
        if !should_retain_archive_event(&envelope.event) {
            return Ok(());
        }
        envelope.log_offset = None;
        self.max_seq = self.max_seq.max(envelope.seq);

        if let AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall { .. },
            ..
        } = &envelope.event
        {
            envelope = truncate_oversize_tool_payload(&envelope).into_owned();
        }

        if let AgentStreamEvent::Timeline { item, .. } = &envelope.event {
            self.record_roster(item);
            if let Some(key) = snapshot_key(item) {
                self.push_snapshot(key, envelope)?;
                return Ok(());
            }
            self.flush_pending()?;
            return self.write_envelope_line(&envelope);
        }

        self.flush_pending()?;
        self.write_envelope_line(&envelope)
    }

    fn push_snapshot(
        &mut self,
        key: SnapshotKey,
        envelope: AgentStreamEventEnvelope,
    ) -> Result<(), CommandError> {
        let same_pending = self
            .pending
            .as_ref()
            .is_some_and(|pending| pending.key == key);
        if same_pending {
            if let Some(pending) = self.pending.as_mut() {
                pending.envelope = envelope;
            }
            return Ok(());
        }

        self.flush_pending()?;
        self.pending = Some(PendingSnapshot { key, envelope });
        Ok(())
    }

    fn flush_pending(&mut self) -> Result<(), CommandError> {
        if let Some(pending) = self.pending.take() {
            self.write_envelope_line(&pending.envelope)?;
        }
        Ok(())
    }

    fn record_roster(&mut self, item: &AgentTimelineItem) {
        let AgentTimelineItem::SubagentRoster {
            subagent_id,
            status,
        } = item
        else {
            return;
        };
        if self
            .parent_thread_id
            .as_deref()
            .is_some_and(|parent| parent == subagent_id)
        {
            return;
        }
        if let Some(existing) = self.roster.iter_mut().find(|(id, _)| id == subagent_id) {
            existing.1 = *status;
        } else {
            self.roster.push((subagent_id.clone(), *status));
        }
    }

    fn write_envelope_line(
        &mut self,
        envelope: &AgentStreamEventEnvelope,
    ) -> Result<(), CommandError> {
        if let AgentStreamEvent::Timeline { item, .. } = &envelope.event {
            if let Some(summary) = latest_output_from_timeline_item(item) {
                self.latest_output = Some(summary);
            }
        }
        let serialized = serde_json::to_string(envelope)
            .map_err(|error| agent_session_start_error(io::Error::other(error.to_string())))?;
        writeln!(self.writer, "{serialized}").map_err(agent_session_start_error)
    }

    fn finish(mut self) -> Result<Option<String>, CommandError> {
        self.flush_pending()?;
        let running = self
            .roster
            .iter()
            .filter(|(_, status)| *status == SubagentRosterStatus::Running)
            .map(|(id, _)| id.clone())
            .collect::<Vec<_>>();
        for subagent_id in running {
            self.max_seq = self.max_seq.saturating_add(1);
            let close_event = AgentStreamEventEnvelope {
                project_id: self.project_id,
                session_id: self.session_id,
                seq: self.max_seq,
                epoch: "archive".to_string(),
                event: AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::SubagentRoster {
                        subagent_id,
                        status: SubagentRosterStatus::Ended,
                    },
                    turn_id: None,
                    seq: self.max_seq,
                    timestamp: 0,
                },
                log_offset: None,
            };
            self.write_envelope_line(&close_event)?;
        }
        self.writer.flush().map_err(agent_session_start_error)?;
        Ok(self.latest_output)
    }
}

fn snapshot_key(item: &AgentTimelineItem) -> Option<SnapshotKey> {
    match item {
        AgentTimelineItem::AssistantMessage {
            message_id: Some(message_id),
            subagent_id,
            ..
        } => Some(SnapshotKey::Assistant {
            message_id: message_id.clone(),
            subagent_id: subagent_id.clone(),
        }),
        AgentTimelineItem::Todo { .. } => Some(SnapshotKey::Todo),
        _ => None,
    }
}
