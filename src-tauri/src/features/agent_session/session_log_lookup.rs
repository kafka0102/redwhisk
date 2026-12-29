//! 打开回放窗口上的定点读取：交付评论正文，以及按字节偏移回读一行。

use std::path::Path;

use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};
use crate::types::errors::CommandError;

use super::service::agent_session_start_error;
use super::session_log_assistant::assistant_snapshot_meta;
use super::session_log_line::read_session_log_line_at;
use super::session_log_tail::{for_each_session_log_line_in_turn_window, OPEN_REPLAY_TURN_LIMIT};
use super::timeline::structured_events_from_log_line;

/// 按 `turn_id` 从最近 50 个 Turn 的打开回放窗口读取助手答复正文。
/// 同一 `messageId` 只留最后一次完整正文。窗口内找不到该 Turn 时返回空 Vec。
struct AssistantTextSlot {
    message_id: Option<String>,
    subagent_id: Option<String>,
    offset: u64,
    text: Option<String>,
}

pub(crate) fn read_assistant_texts_for_turn(log_path: &str, turn_id: &str) -> Vec<String> {
    if log_path.trim().is_empty() {
        return Vec::new();
    }
    let mut slots = Vec::new();
    let streamed = for_each_session_log_line_in_turn_window(
        Path::new(log_path),
        OPEN_REPLAY_TURN_LIMIT,
        |offset, line| {
            if let Some(meta) = assistant_snapshot_meta(line) {
                if meta.turn_id.as_deref() == Some(turn_id) {
                    remember_assistant_slot(
                        &mut slots,
                        Some(meta.message_id),
                        meta.subagent_id,
                        offset,
                        None,
                    );
                }
                return Ok(());
            }
            let Ok(text) = std::str::from_utf8(line) else {
                return Ok(());
            };
            let Some(events) = structured_events_from_log_line(text) else {
                return Ok(());
            };
            for event in events {
                remember_parsed_assistant(&mut slots, event, turn_id, offset);
            }
            Ok(())
        },
    );
    if streamed.is_err() {
        return Vec::new();
    }
    let mut texts = Vec::with_capacity(slots.len());
    for slot in slots {
        if let Some(text) = slot.text {
            texts.push(text);
            continue;
        }
        let Ok(line) = read_session_log_line_at(Path::new(log_path), slot.offset) else {
            return Vec::new();
        };
        texts.push(assistant_text_from_line(line.trim()).unwrap_or_default());
    }
    texts
}

fn remember_assistant_slot(
    slots: &mut Vec<AssistantTextSlot>,
    message_id: Option<String>,
    subagent_id: Option<String>,
    offset: u64,
    text: Option<String>,
) {
    if let Some(message_id) = message_id.as_ref() {
        if let Some(existing) = slots.iter_mut().rev().find(|slot| {
            slot.message_id.as_deref() == Some(message_id.as_str())
                && slot.subagent_id == subagent_id
        }) {
            existing.offset = offset;
            existing.text = text;
            return;
        }
    }
    slots.push(AssistantTextSlot {
        message_id,
        subagent_id,
        offset,
        text,
    });
}

fn remember_parsed_assistant(
    slots: &mut Vec<AssistantTextSlot>,
    event: AgentStreamEvent,
    turn_id: &str,
    offset: u64,
) {
    let AgentStreamEvent::Timeline {
        item,
        turn_id: Some(event_turn_id),
        ..
    } = event
    else {
        return;
    };
    if event_turn_id != turn_id {
        return;
    }
    let AgentTimelineItem::AssistantMessage {
        text,
        message_id,
        subagent_id,
    } = item
    else {
        return;
    };
    remember_assistant_slot(
        slots,
        message_id,
        subagent_id,
        offset,
        Some(text.to_string()),
    );
}

fn assistant_text_from_line(line: &str) -> Option<String> {
    structured_events_from_log_line(line).and_then(|events| {
        events.into_iter().find_map(|event| match event {
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage { text, .. },
                ..
            } => Some(text.to_string()),
            _ => None,
        })
    })
}

struct LastAssistantCandidate {
    turn_id: Option<String>,
    offset: u64,
    text: Option<String>,
}

/// 读取最近 50 个 Turn 的打开回放窗口内最后一条非空主 Agent `AssistantMessage`。
/// 过滤全部 `subagent_id.is_some()` 记录；传入 `Some(turn_id)` 时优先匹配该 turn，未命中或无主回复时回退窗口末尾。
pub(crate) fn read_last_assistant_text(log_path: &str, turn_id: Option<&str>) -> Option<String> {
    if log_path.trim().is_empty() {
        return None;
    }
    let path = Path::new(log_path);
    let mut candidates: Vec<LastAssistantCandidate> = Vec::new();
    let streamed =
        for_each_session_log_line_in_turn_window(path, OPEN_REPLAY_TURN_LIMIT, |offset, line| {
            if let Some(meta) = assistant_snapshot_meta(line) {
                if meta.subagent_id.is_none() {
                    candidates.push(LastAssistantCandidate {
                        turn_id: meta.turn_id,
                        offset,
                        text: None,
                    });
                }
                return Ok(());
            }
            let Ok(raw) = std::str::from_utf8(line) else {
                return Ok(());
            };
            let Some(events) = structured_events_from_log_line(raw) else {
                return Ok(());
            };
            for event in events {
                let AgentStreamEvent::Timeline {
                    item:
                        AgentTimelineItem::AssistantMessage {
                            text,
                            subagent_id: None,
                            ..
                        },
                    turn_id: event_turn_id,
                    ..
                } = event
                else {
                    continue;
                };
                if !text.trim().is_empty() {
                    candidates.push(LastAssistantCandidate {
                        turn_id: event_turn_id,
                        offset,
                        text: Some(text.to_string()),
                    });
                }
            }
            Ok(())
        });
    if streamed.is_err() {
        return None;
    }
    if let Some(target_turn) = turn_id {
        if let Some(found) = resolve_last_non_empty_candidate(
            path,
            candidates
                .iter()
                .rev()
                .filter(|c| c.turn_id.as_deref() == Some(target_turn)),
        ) {
            return Some(found);
        }
        return resolve_last_non_empty_candidate(
            path,
            candidates
                .iter()
                .rev()
                .filter(|c| c.turn_id.as_deref() != Some(target_turn)),
        );
    }
    resolve_last_non_empty_candidate(path, candidates.iter().rev())
}

fn resolve_last_non_empty_candidate<'a>(
    path: &Path,
    candidates: impl Iterator<Item = &'a LastAssistantCandidate>,
) -> Option<String> {
    for candidate in candidates {
        if let Some(text) = &candidate.text {
            return Some(text.clone());
        }
        let Ok(line) = read_session_log_line_at(path, candidate.offset) else {
            return None;
        };
        if let Some(text) = main_assistant_text_from_line(line.trim()) {
            return Some(text);
        }
    }
    None
}

fn main_assistant_text_from_line(line: &str) -> Option<String> {
    structured_events_from_log_line(line).and_then(|events| {
        events.into_iter().rev().find_map(|event| match event {
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::AssistantMessage {
                        text,
                        subagent_id: None,
                        ..
                    },
                ..
            } => (!text.trim().is_empty()).then(|| text.to_string()),
            _ => None,
        })
    })
}

/// 折叠项回读：按会话日志行的起始字节只读这一行，解析成时间轴项。
pub(crate) fn read_timeline_item_at_log_offset(
    log_path: &str,
    offset: u64,
) -> Result<AgentTimelineItem, CommandError> {
    let line =
        read_session_log_line_at(Path::new(log_path), offset).map_err(agent_session_start_error)?;
    timeline_item_from_line(line.trim()).ok_or_else(|| {
        agent_session_start_error(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "session log line is not a timeline item",
        ))
    })
}

fn timeline_item_from_line(line: &str) -> Option<AgentTimelineItem> {
    structured_events_from_log_line(line).and_then(|events| {
        events.into_iter().find_map(|event| match event {
            AgentStreamEvent::Timeline { item, .. } => Some(item),
            _ => None,
        })
    })
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::read_last_assistant_text;
    use crate::types::agent_session_stream::{
        AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem,
    };

    fn assistant_env(
        seq: u64,
        turn_id: Option<&str>,
        message_id: Option<&str>,
        subagent_id: Option<&str>,
        text: &str,
    ) -> AgentStreamEventEnvelope {
        AgentStreamEventEnvelope {
            project_id: 1,
            session_id: 9,
            seq,
            epoch: "epoch-test".to_string(),
            event: AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage {
                    text: text.to_string().into(),
                    message_id: message_id.map(str::to_string),
                    subagent_id: subagent_id.map(str::to_string),
                },
                turn_id: turn_id.map(str::to_string),
                seq,
                timestamp: seq as i64,
            },
            log_offset: None,
        }
    }

    fn write_log(path: &std::path::Path, events: &[AgentStreamEventEnvelope]) {
        let content = events
            .iter()
            .map(|e| serde_json::to_string(e).expect("serialize envelope"))
            .collect::<Vec<_>>()
            .join("\n");
        fs::write(path, format!("{content}\n")).expect("write log");
    }

    #[test]
    fn read_last_assistant_text_returns_none_for_empty_missing_blank_or_subagent_only_logs() {
        assert_eq!(read_last_assistant_text("", None), None);
        assert_eq!(read_last_assistant_text("   ", Some("t1")), None);

        let dir = tempfile::tempdir().expect("tempdir");
        let missing = dir.path().join("missing.jsonl");
        assert_eq!(
            read_last_assistant_text(&missing.to_string_lossy(), None),
            None
        );

        let empty_file = dir.path().join("empty.jsonl");
        fs::write(&empty_file, "").expect("write empty");
        assert_eq!(
            read_last_assistant_text(&empty_file.to_string_lossy(), None),
            None
        );

        let subagent_only = dir.path().join("subagent-only.jsonl");
        write_log(
            &subagent_only,
            &[
                assistant_env(1, Some("t1"), Some("m1"), Some("sub-1"), "subagent reply"),
                assistant_env(2, Some("t1"), Some("m2"), None, "   \n\t "),
            ],
        );
        assert_eq!(
            read_last_assistant_text(&subagent_only.to_string_lossy(), Some("t1")),
            None
        );
        assert_eq!(
            read_last_assistant_text(&subagent_only.to_string_lossy(), None),
            None
        );
    }

    #[test]
    fn read_last_assistant_text_prefers_matching_turn_snapshot_and_skips_subagent_and_blank() {
        let dir = tempfile::tempdir().expect("tempdir");
        let log_path = dir.path().join("turns.jsonl");
        write_log(
            &log_path,
            &[
                assistant_env(1, Some("t1"), Some("m1"), None, "t1 first"),
                assistant_env(2, Some("t1"), Some("m2"), None, "t1 final"),
                assistant_env(3, Some("t1"), Some("m3"), Some("sub-1"), "t1 subagent"),
                assistant_env(4, Some("t1"), Some("m4"), None, "   "),
                assistant_env(5, Some("t2"), Some("m5"), None, "t2 main"),
            ],
        );
        assert_eq!(
            read_last_assistant_text(&log_path.to_string_lossy(), Some("t1")).as_deref(),
            Some("t1 final")
        );
    }

    #[test]
    fn read_last_assistant_text_falls_back_to_window_tail_when_turn_misses_or_has_no_main_reply() {
        let dir = tempfile::tempdir().expect("tempdir");
        let log_path = dir.path().join("fallback.jsonl");
        write_log(
            &log_path,
            &[
                assistant_env(1, Some("t1"), Some("m1"), None, "t1 main"),
                assistant_env(2, None, None, None, "window tail without turn"),
                assistant_env(3, Some("t2"), Some("m2"), Some("sub-9"), "t2 subagent only"),
                assistant_env(4, Some("t2"), Some("m3"), None, "  "),
            ],
        );
        // Unmatched turn_id falls back to open replay window tail (including turn_id: None)
        assert_eq!(
            read_last_assistant_text(&log_path.to_string_lossy(), Some("t-missing")).as_deref(),
            Some("window tail without turn")
        );
        // Turn with only subagent/blank messages falls back to open replay window tail
        assert_eq!(
            read_last_assistant_text(&log_path.to_string_lossy(), Some("t2")).as_deref(),
            Some("window tail without turn")
        );
        // None returns latest non-empty main-agent text in window
        assert_eq!(
            read_last_assistant_text(&log_path.to_string_lossy(), None).as_deref(),
            Some("window tail without turn")
        );
    }

    #[test]
    fn read_last_assistant_text_handles_non_snapshot_messages_without_message_id() {
        let dir = tempfile::tempdir().expect("tempdir");
        let log_path = dir.path().join("no-msg-id.jsonl");
        write_log(
            &log_path,
            &[
                assistant_env(1, Some("t1"), None, None, "t1 plain"),
                assistant_env(2, Some("t1"), None, Some("sub-1"), "t1 sub"),
                assistant_env(3, Some("t2"), None, None, "t2 plain"),
            ],
        );
        assert_eq!(
            read_last_assistant_text(&log_path.to_string_lossy(), Some("t1")).as_deref(),
            Some("t1 plain")
        );
        assert_eq!(
            read_last_assistant_text(&log_path.to_string_lossy(), None).as_deref(),
            Some("t2 plain")
        );
    }
}
