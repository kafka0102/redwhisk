//! JSON 无损结构化归档：流式扫描 runtime 日志，规整连续快照、截尾超大工具载荷、
//! 补算缺失推理耗时、剔除临时审批事件、收口未结束子代理并写入标准 NDJSON。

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
use super::session_log_gzip::{has_gzip_extension, with_atomic_gzip_writer, write_gzip_atomic};
use super::timeline::{
    latest_output_from_timeline_item, merge_reasoning_timeline_item,
    structured_events_from_log_line,
};

const MAX_DEFERRED_CONTROL_EVENTS: usize = 32;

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
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(agent_session_start_error(error)),
        }
    };
    let Some(runtime_file) = runtime_file else {
        let res = if is_gz {
            write_gzip_atomic(target_path, b"")
        } else {
            fs::write(target_path, "")
        };
        res.map_err(agent_session_start_error)?;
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
        with_atomic_gzip_writer(target_path, agent_session_start_error, |enc| run(enc))?
    } else {
        let mut out = BufWriter::new(File::create(target_path).map_err(agent_session_start_error)?);
        run(&mut out)?
    };
    Ok(IssueSessionArchive {
        session_id,
        display_mode: display_mode.to_string(),
        archive_path,
        runtime_path: runtime_log_path.to_string(),
        latest_output,
    })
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

    loop {
        raw_line.clear();
        let read = reader
            .read_until(b'\n', &mut raw_line)
            .map_err(agent_session_start_error)?;
        if read == 0 {
            break;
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
    Reasoning {
        subagent_id: Option<String>,
    },
    Todo,
}

struct PendingSnapshot {
    key: SnapshotKey,
    envelope: AgentStreamEventEnvelope,
    reasoning_started_at: Option<i64>,
}

struct LosslessArchiveWriter<W: Write> {
    writer: W,
    project_id: i64,
    session_id: i64,
    parent_thread_id: Option<String>,
    pending: Option<PendingSnapshot>,
    deferred_controls: Vec<AgentStreamEventEnvelope>,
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
            deferred_controls: Vec::new(),
            roster: Vec::new(),
            max_seq: 0,
            latest_output: None,
        }
    }

    fn push_envelope(
        &mut self,
        mut envelope: AgentStreamEventEnvelope,
    ) -> Result<(), CommandError> {
        if !should_keep_archive_event(&envelope.event) {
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

        if let AgentStreamEvent::Timeline {
            item, timestamp, ..
        } = &envelope.event
        {
            let ts = *timestamp;
            self.record_roster(item);
            if let Some(key) = snapshot_key(item) {
                self.push_snapshot(key, envelope, ts)?;
                return Ok(());
            }
            self.flush_pending(Some(ts))?;
            self.write_envelope_line(&envelope)?;
            return Ok(());
        }

        let is_turn_boundary = matches!(
            envelope.event,
            AgentStreamEvent::TurnStarted { .. }
                | AgentStreamEvent::TurnCompleted { .. }
                | AgentStreamEvent::TurnCanceled { .. }
                | AgentStreamEvent::TurnFailed { .. }
        );
        if !is_turn_boundary
            && self
                .pending
                .as_ref()
                .is_some_and(|pending| pending.reasoning_started_at.is_some())
            && self.deferred_controls.len() < MAX_DEFERRED_CONTROL_EVENTS
        {
            self.deferred_controls.push(envelope);
            return Ok(());
        }

        self.flush_pending(None)?;
        self.write_envelope_line(&envelope)
    }

    fn push_snapshot(
        &mut self,
        key: SnapshotKey,
        mut envelope: AgentStreamEventEnvelope,
        ts: i64,
    ) -> Result<(), CommandError> {
        let same_pending = self
            .pending
            .as_ref()
            .is_some_and(|pending| pending.key == key);
        if same_pending {
            let pending = self.pending.as_mut().expect("checked same_pending");
            if matches!(key, SnapshotKey::Reasoning { .. }) {
                merge_pending_reasoning(&mut pending.envelope, &mut envelope);
                pending.reasoning_started_at =
                    next_reasoning_start(pending.reasoning_started_at, &envelope.event, ts);
            }
            pending.envelope = envelope;
            return Ok(());
        }

        let flush_ts = (!matches!(key, SnapshotKey::Reasoning { .. })).then_some(ts);
        self.flush_pending(flush_ts)?;
        let reasoning_started_at = next_reasoning_start(None, &envelope.event, ts);
        self.pending = Some(PendingSnapshot {
            key,
            envelope,
            reasoning_started_at,
        });
        Ok(())
    }

    fn flush_pending(&mut self, next_non_reasoning_ts: Option<i64>) -> Result<(), CommandError> {
        if let Some(mut pending) = self.pending.take() {
            if let Some(next_ts) = next_non_reasoning_ts {
                backfill_reasoning_duration(
                    &mut pending.envelope.event,
                    pending.reasoning_started_at,
                    next_ts,
                );
            }
            self.write_envelope_line(&pending.envelope)?;
        }
        let controls = std::mem::take(&mut self.deferred_controls);
        for control in controls {
            self.write_envelope_line(&control)?;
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
        self.flush_pending(None)?;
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

fn should_keep_archive_event(event: &AgentStreamEvent) -> bool {
    matches!(
        event,
        AgentStreamEvent::TurnStarted { .. }
            | AgentStreamEvent::TurnCompleted { .. }
            | AgentStreamEvent::TurnCanceled { .. }
            | AgentStreamEvent::TurnFailed { .. }
            | AgentStreamEvent::ModelChanged { .. }
            | AgentStreamEvent::EffortChanged { .. }
            | AgentStreamEvent::UsageUpdated { .. }
            | AgentStreamEvent::ThreadStarted { .. }
            | AgentStreamEvent::Timeline { .. }
    )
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
        AgentTimelineItem::Reasoning { subagent_id, .. } => Some(SnapshotKey::Reasoning {
            subagent_id: subagent_id.clone(),
        }),
        AgentTimelineItem::Todo { .. } => Some(SnapshotKey::Todo),
        _ => None,
    }
}

fn merge_pending_reasoning(
    previous_envelope: &mut AgentStreamEventEnvelope,
    incoming_envelope: &mut AgentStreamEventEnvelope,
) {
    let (
        AgentStreamEvent::Timeline {
            item: prev_item, ..
        },
        AgentStreamEvent::Timeline {
            item: incoming_item,
            ..
        },
    ) = (&mut previous_envelope.event, &mut incoming_envelope.event)
    else {
        return;
    };
    let prev_owned = std::mem::replace(
        prev_item,
        AgentTimelineItem::Error {
            message: String::new(),
        },
    );
    let next_owned = std::mem::replace(
        incoming_item,
        AgentTimelineItem::Error {
            message: String::new(),
        },
    );
    *incoming_item = merge_reasoning_timeline_item(prev_owned, next_owned);
}

fn next_reasoning_start(
    existing_start: Option<i64>,
    event: &AgentStreamEvent,
    ts: i64,
) -> Option<i64> {
    match event {
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning { duration_ms, .. },
            ..
        } => {
            if duration_ms.is_some() {
                None
            } else {
                existing_start.or_else(|| (ts > 0).then_some(ts))
            }
        }
        _ => None,
    }
}

fn backfill_reasoning_duration(
    event: &mut AgentStreamEvent,
    started_at: Option<i64>,
    end_timestamp: i64,
) {
    let Some(start_ts) = started_at else {
        return;
    };
    if end_timestamp <= start_ts {
        return;
    }
    if let AgentStreamEvent::Timeline {
        item: AgentTimelineItem::Reasoning { duration_ms, .. },
        ..
    } = event
    {
        if duration_ms.is_none() {
            *duration_ms = Some((end_timestamp - start_ts) as u64);
        }
    }
}
