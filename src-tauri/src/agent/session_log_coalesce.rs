//! 助手 / 推理快照落盘合并。
//!
//! Grok 每一帧都带上当前完整正文。逐帧追加会让一份几十万字节的回复写成十几 GB。
//! 同一条快照只在正文至少增长一个步长、或被下一条别的事件打断时才追加一行。

use std::fs::{File, OpenOptions};
use std::io;
use std::time::Instant;

use crate::agent::session_log_handle::PersistentLogFile;
use crate::agent::session_log_trim::maybe_trim_after_write;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem,
};

#[path = "session_log_tool_truncation.rs"]
mod tool_truncation;

pub(crate) use tool_truncation::truncate_oversize_tool_payload;
#[cfg(test)]
use tool_truncation::{truncate_search_matches, MAX_TOOL_PAYLOAD_BYTES};

/// 同一条快照再次落盘前，正文至少要增长这么多字节。
pub(crate) const SNAPSHOT_PERSIST_STRIDE: usize = 16 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SnapshotKey {
    Assistant {
        message_id: String,
        subagent_id: Option<String>,
    },
    Reasoning {
        subagent_id: Option<String>,
    },
}

#[derive(Debug)]
struct PendingSnapshot {
    key: SnapshotKey,
    persisted_len: usize,
    persisted_has_duration: bool,
    unflushed_envelope: Option<AgentStreamEventEnvelope>,
}

#[derive(Debug, Default)]
pub(crate) struct SnapshotLogState {
    log_path: Option<String>,
    pending: Option<PendingSnapshot>,
    handle: PersistentLogFile,
    #[cfg(test)]
    trim_limits: Option<(u64, u64)>,
}

impl SnapshotLogState {
    pub(crate) fn reset_for_path(&mut self, log_path: String) {
        self.log_path = Some(log_path);
        self.pending = None;
        self.handle.reset();
    }

    pub(crate) fn log_path(&self) -> Option<&str> {
        self.log_path.as_deref()
    }

    pub(crate) fn invalidate_handle(&mut self) {
        self.handle.reset();
    }

    /// 写入 `envelope`。跳过中间帧时返回 `None`；真正落盘时返回该行起始偏移。
    #[cfg(test)]
    pub(crate) fn write_envelope(
        &mut self,
        file: &mut File,
        envelope: &AgentStreamEventEnvelope,
    ) -> io::Result<Option<u64>> {
        self.write_envelope_lazy(|| file.try_clone(), envelope)
    }

    /// 懒开文件版 `write_envelope`：首次按需调用 `open_file` 并复用持久化句柄。
    pub(crate) fn write_envelope_lazy<F>(
        &mut self,
        mut open_file: F,
        envelope: &AgentStreamEventEnvelope,
    ) -> io::Result<Option<u64>>
    where
        F: FnMut() -> io::Result<File>,
    {
        self.write_envelope_with_handle(&mut open_file, envelope, Instant::now())
    }

    /// 刷出未落盘 `pending`（含 `< 16KiB` 尾块）并释放底层文件句柄。
    pub(crate) fn flush_pending_and_close<F>(&mut self, mut open_file: F) -> io::Result<Option<u64>>
    where
        F: FnMut() -> io::Result<File>,
    {
        let offset = self.flush_pending_with_handle(&mut open_file)?;
        self.pending = None;
        self.handle.flush_and_close()?;
        Ok(offset)
    }

    pub(crate) fn flush_pending_and_close_for_path(
        &mut self,
        log_path: &str,
    ) -> io::Result<Option<u64>> {
        self.flush_pending_and_close(|| open_append_log_file(log_path))
    }

    pub(crate) fn append_for_broadcaster(
        &mut self,
        envelope: &mut AgentStreamEventEnvelope,
        log_path: &str,
    ) {
        if self.log_path() != Some(log_path) {
            self.reset_for_path(log_path.to_string());
        }
        if let Ok(Some(offset)) =
            self.write_envelope_lazy(|| open_append_log_file(log_path), envelope)
        {
            if matches!(envelope.event, AgentStreamEvent::Timeline { .. }) {
                envelope.log_offset = Some(offset);
            }
        }
    }

    fn write_envelope_with_handle(
        &mut self,
        open_file: &mut dyn FnMut() -> io::Result<File>,
        envelope: &AgentStreamEventEnvelope,
        now: Instant,
    ) -> io::Result<Option<u64>> {
        let same_key = self
            .pending
            .as_ref()
            .is_some_and(|pending| snapshot_key_matches(&pending.key, &envelope.event));
        if !same_key {
            let Some(key) = snapshot_key(&envelope.event) else {
                self.flush_pending_with_handle(open_file)?;
                let bounded = truncate_oversize_tool_payload(envelope);
                return self
                    .append_with_handle(open_file, bounded.as_ref(), now)
                    .map(Some);
            };
            self.flush_pending_with_handle(open_file)?;
            self.pending = Some(PendingSnapshot {
                key,
                persisted_len: 0,
                persisted_has_duration: false,
                unflushed_envelope: None,
            });
        }
        let text_len = snapshot_text_len(&envelope.event);
        let incoming_has_duration = event_has_reasoning_duration(&envelope.event);
        let persisted_len = self
            .pending
            .as_ref()
            .expect("pending initialized")
            .persisted_len;
        if persisted_len == 0 || text_len.saturating_sub(persisted_len) >= SNAPSHOT_PERSIST_STRIDE {
            let offset = self.append_with_handle(open_file, envelope, now)?;
            if let Some(pending) = self.pending.as_mut() {
                pending.persisted_len = text_len;
                pending.persisted_has_duration = incoming_has_duration;
                pending.unflushed_envelope = None;
            }
            return Ok(Some(offset));
        }
        if let Some(pending) = self.pending.as_mut() {
            pending.unflushed_envelope = Some(envelope.clone());
        }
        Ok(None)
    }

    fn flush_pending_with_handle(
        &mut self,
        open_file: &mut dyn FnMut() -> io::Result<File>,
    ) -> io::Result<Option<u64>> {
        let Some((envelope, persisted_len, persisted_has_duration)) =
            self.pending.as_mut().and_then(|p| {
                p.unflushed_envelope
                    .take()
                    .map(|e| (e, p.persisted_len, p.persisted_has_duration))
            })
        else {
            return Ok(None);
        };
        let text_len = snapshot_text_len(&envelope.event);
        let incoming_has_duration = event_has_reasoning_duration(&envelope.event);
        if persisted_len > 0
            && text_len <= persisted_len
            && !(!persisted_has_duration && incoming_has_duration)
        {
            return Ok(None);
        }
        let offset = match self.append_with_handle(open_file, &envelope, Instant::now()) {
            Ok(offset) => offset,
            Err(err) => {
                if let Some(pending) = self.pending.as_mut() {
                    pending.unflushed_envelope = Some(envelope);
                }
                return Err(err);
            }
        };
        if let Some(pending) = self.pending.as_mut() {
            pending.persisted_len = text_len;
            pending.persisted_has_duration = incoming_has_duration;
        }
        Ok(Some(offset))
    }

    fn append_with_handle(
        &mut self,
        open_file: &mut dyn FnMut() -> io::Result<File>,
        envelope: &AgentStreamEventEnvelope,
        now: Instant,
    ) -> io::Result<u64> {
        let offset =
            self.handle
                .append_envelope_at(self.log_path.as_deref(), open_file, envelope, now)?;
        #[cfg(test)]
        let trim_limits = self.trim_limits;
        #[cfg(not(test))]
        let trim_limits = None;
        maybe_trim_after_write(self.log_path.as_deref(), &mut self.handle, trim_limits);
        Ok(offset)
    }
}

fn open_append_log_file(log_path: &str) -> io::Result<File> {
    OpenOptions::new().create(true).write(true).open(log_path)
}

pub(crate) fn snapshot_key_matches(key: &SnapshotKey, event: &AgentStreamEvent) -> bool {
    match (key, event) {
        (
            SnapshotKey::Assistant {
                message_id,
                subagent_id,
            },
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::AssistantMessage {
                        message_id: Some(in_id),
                        subagent_id: in_sub,
                        ..
                    },
                ..
            },
        ) => message_id == in_id && subagent_id == in_sub,
        (
            SnapshotKey::Reasoning { subagent_id },
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::Reasoning {
                        subagent_id: in_sub,
                        ..
                    },
                ..
            },
        ) => subagent_id == in_sub,
        _ => false,
    }
}

fn snapshot_key(event: &AgentStreamEvent) -> Option<SnapshotKey> {
    match event {
        AgentStreamEvent::Timeline {
            item:
                AgentTimelineItem::AssistantMessage {
                    message_id: Some(message_id),
                    subagent_id,
                    ..
                },
            ..
        } => Some(SnapshotKey::Assistant {
            message_id: message_id.clone(),
            subagent_id: subagent_id.clone(),
        }),
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning { subagent_id, .. },
            ..
        } => Some(SnapshotKey::Reasoning {
            subagent_id: subagent_id.clone(),
        }),
        _ => None,
    }
}

fn snapshot_text_len(event: &AgentStreamEvent) -> usize {
    match event {
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text, .. },
            ..
        }
        | AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning { text, .. },
            ..
        } => text.as_str().len(),
        _ => 0,
    }
}

fn event_has_reasoning_duration(event: &AgentStreamEvent) -> bool {
    matches!(
        event,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning {
                duration_ms: Some(_),
                ..
            },
            ..
        }
    )
}

#[cfg(test)]
#[path = "session_log_coalesce_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "session_log_coalesce_tool_truncation_tests.rs"]
mod tool_truncation_tests;

#[cfg(test)]
#[path = "session_log_coalesce_handle_tests.rs"]
mod handle_tests;

#[cfg(test)]
#[path = "session_log_handle_rotation_tests.rs"]
mod rotation_tests;
