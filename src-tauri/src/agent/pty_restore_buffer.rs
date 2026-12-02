use std::collections::VecDeque;

use serde::Serialize;

use crate::agent::terminal_log_tail::take_terminal_log_tail;

pub(crate) const RESTORE_BUFFER_MAX_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyRestoreSnapshot {
    pub session_id: i64,
    pub sequence: u64,
    pub chunks: Vec<Vec<u8>>,
    pub is_complete: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PtyRestoreDelta {
    pub session_id: i64,
    pub sequence: u64,
    pub is_complete: bool,
    pub delta: Option<Vec<u8>>,
}

struct RestoreChunk {
    sequence: u64,
    data: Vec<u8>,
}

pub(crate) struct PtyRestoreBuffer {
    chunks: VecDeque<RestoreChunk>,
    total_bytes: usize,
    latest_sequence: u64,
    evicted_through_sequence: u64,
    is_complete: bool,
}

impl PtyRestoreBuffer {
    pub(crate) fn new() -> Self {
        Self {
            chunks: VecDeque::new(),
            total_bytes: 0,
            latest_sequence: 0,
            evicted_through_sequence: 0,
            is_complete: true,
        }
    }

    pub(crate) fn push(&mut self, sequence: u64, data: &[u8]) {
        self.latest_sequence = sequence;
        if data.is_empty() {
            return;
        }

        // 单 chunk 超过上限时只保留安全尾部，并标记起点历史已丢失。
        if data.len() > RESTORE_BUFFER_MAX_BYTES {
            let tail = take_terminal_log_tail(data, RESTORE_BUFFER_MAX_BYTES);
            self.chunks.clear();
            self.chunks.push_back(RestoreChunk {
                sequence,
                data: tail.to_vec(),
            });
            self.total_bytes = tail.len();
            self.evicted_through_sequence = sequence;
            self.is_complete = false;
            return;
        }

        self.chunks.push_back(RestoreChunk {
            sequence,
            data: data.to_vec(),
        });
        self.total_bytes = self.total_bytes.saturating_add(data.len());

        // 环形裁剪：丢掉最旧 chunk，始终保留最近 RESTORE_BUFFER_MAX_BYTES。
        while self.total_bytes > RESTORE_BUFFER_MAX_BYTES {
            let Some(removed) = self.chunks.pop_front() else {
                break;
            };
            self.total_bytes = self.total_bytes.saturating_sub(removed.data.len());
            self.evicted_through_sequence = self.evicted_through_sequence.max(removed.sequence);
            self.is_complete = false;
        }
    }

    pub(crate) fn snapshot(&self, session_id: i64) -> PtyRestoreSnapshot {
        PtyRestoreSnapshot {
            session_id,
            sequence: self.latest_sequence,
            chunks: self.chunks.iter().map(|chunk| chunk.data.clone()).collect(),
            is_complete: self.is_complete,
        }
    }

    pub(crate) fn delta_since(
        &self,
        session_id: i64,
        since_sequence: Option<u64>,
    ) -> PtyRestoreDelta {
        let delta = match since_sequence {
            None | Some(0) => None,
            Some(since)
                if since > self.latest_sequence || since < self.evicted_through_sequence =>
            {
                None
            }
            Some(since) if since == self.latest_sequence => Some(Vec::new()),
            Some(since) => {
                let mut bytes = Vec::new();
                for chunk in &self.chunks {
                    if chunk.sequence > since {
                        bytes.extend_from_slice(&chunk.data);
                    }
                }
                Some(bytes)
            }
        };

        PtyRestoreDelta {
            session_id,
            sequence: self.latest_sequence,
            is_complete: self.is_complete,
            delta,
        }
    }

    pub(crate) fn all_bytes(&self) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(self.total_bytes);
        for chunk in &self.chunks {
            bytes.extend_from_slice(&chunk.data);
        }
        bytes
    }
}

#[cfg(test)]
mod tests {
    use super::{PtyRestoreBuffer, RESTORE_BUFFER_MAX_BYTES};

    #[test]
    fn restore_buffer_starts_complete_and_empty() {
        let buffer = PtyRestoreBuffer::new();
        let snapshot = buffer.snapshot(1);
        assert!(snapshot.is_complete);
        assert_eq!(snapshot.sequence, 0);
        assert!(snapshot.chunks.is_empty());

        let delta = buffer.delta_since(1, None);
        assert_eq!(delta.sequence, 0);
        assert!(delta.is_complete);
        assert!(delta.delta.is_none());

        let zero_delta = buffer.delta_since(1, Some(0));
        assert!(zero_delta.delta.is_none());
    }

    #[test]
    fn restore_buffer_marks_incomplete_but_keeps_recent_tail() {
        let mut buffer = PtyRestoreBuffer::new();
        // 超过 2MiB 后应裁掉前缀，并继续接受新数据。
        let chunk = vec![b'a'; 1_200_000];
        buffer.push(1, &chunk);
        buffer.push(2, &chunk);
        buffer.push(3, b"tail");
        assert!(!buffer.is_complete);
        assert_eq!(buffer.latest_sequence, 3);
        assert!(buffer.total_bytes <= RESTORE_BUFFER_MAX_BYTES);
        assert!(buffer.total_bytes > 0);
        let snapshot = buffer.snapshot(9);
        assert!(!snapshot.is_complete);
        assert_eq!(snapshot.sequence, 3);
        assert!(!snapshot.chunks.is_empty());
        let joined: Vec<u8> = snapshot.chunks.iter().flatten().copied().collect();
        assert!(joined.ends_with(b"tail"));
    }

    #[test]
    fn delta_since_returns_exact_concatenated_bytes_for_valid_cursor() {
        let mut buffer = PtyRestoreBuffer::new();
        // Split a 3-byte UTF-8 character across chunk 2 and chunk 3 to ensure raw bytes stay intact.
        buffer.push(1, b"first-");
        buffer.push(2, b"\xE4\xBD");
        buffer.push(3, b"\xA0-last");

        let delta = buffer.delta_since(7, Some(1));
        assert_eq!(delta.session_id, 7);
        assert_eq!(delta.sequence, 3);
        assert!(delta.is_complete);
        assert_eq!(
            delta.delta.as_deref(),
            Some(b"\xE4\xBD\xA0-last".as_slice())
        );
    }

    #[test]
    fn delta_since_handles_none_zero_equal_and_out_of_range_cursors() {
        let mut buffer = PtyRestoreBuffer::new();
        buffer.push(1, b"one");
        buffer.push(2, b"two");

        assert_eq!(buffer.delta_since(4, None).delta, None);
        assert_eq!(buffer.delta_since(4, Some(0)).delta, None);
        assert_eq!(buffer.delta_since(4, Some(2)).delta, Some(Vec::new()));
        assert_eq!(buffer.delta_since(4, Some(3)).delta, None);
    }

    #[test]
    fn delta_since_handles_eviction_boundary_precisely() {
        let mut buffer = PtyRestoreBuffer::new();
        let half_plus = vec![b'a'; 1_200_000];
        buffer.push(1, &half_plus);
        buffer.push(2, &half_plus);
        buffer.push(3, b"tail");

        // Chunk 1 was evicted, so evicted_through_sequence == 1.
        // Cursor 1 already received chunk 1, so delta starts at chunk 2.
        let at_boundary = buffer.delta_since(5, Some(1));
        assert!(!at_boundary.is_complete);
        let expected_from_2 = [half_plus.as_slice(), b"tail"].concat();
        assert_eq!(at_boundary.delta, Some(expected_from_2));

        // Now push another big chunk that evicts chunk 2 as well.
        buffer.push(4, &half_plus);
        let stale = buffer.delta_since(5, Some(1));
        assert_eq!(stale.delta, None);

        let at_new_boundary = buffer.delta_since(5, Some(2));
        let expected_from_3 = [b"tail".as_slice(), half_plus.as_slice()].concat();
        assert_eq!(at_new_boundary.delta, Some(expected_from_3));
    }

    #[test]
    fn oversized_single_chunk_marks_gap_then_resumes_delta_on_next_push() {
        let mut buffer = PtyRestoreBuffer::new();
        buffer.push(1, b"before");
        let oversized = vec![b'z'; RESTORE_BUFFER_MAX_BYTES + 1024];
        buffer.push(2, &oversized);

        assert_eq!(buffer.delta_since(8, Some(1)).delta, None);
        assert_eq!(buffer.delta_since(8, Some(2)).delta, Some(Vec::new()));

        buffer.push(3, b"after");
        assert_eq!(buffer.delta_since(8, Some(1)).delta, None);
        assert_eq!(
            buffer.delta_since(8, Some(2)).delta.as_deref(),
            Some(b"after".as_slice())
        );
    }
}
