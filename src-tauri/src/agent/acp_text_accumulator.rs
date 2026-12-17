use std::collections::HashMap;
use std::hash::Hash;
use std::time::{Duration, Instant};

pub const DEFAULT_ACP_TEXT_FLUSH_INTERVAL: Duration = Duration::from_millis(80);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AcpPushOutcome<K> {
    pub emit: Vec<(K, String)>,
    pub next_due: Option<Instant>,
}

#[derive(Debug)]
struct Entry {
    buf: String,
    last_emit_at: Instant,
    dirty_due_at: Option<Instant>,
    dirty_seq: u64,
}

/// 面向 ACP 流式文本的前置缓冲累积器。
///
/// 首帧以 leading-edge 立即发射以保持 `ReasoningDurationTracker` 起点，
/// 80ms 窗口内仅向内部 `String` 原地 `push_str` 追加，避免逐帧整串克隆。
#[derive(Debug)]
pub struct AcpTextAccumulator<K> {
    interval: Duration,
    next_dirty_seq: u64,
    entries: HashMap<K, Entry>,
}

impl<K: Eq + Hash + Clone> Default for AcpTextAccumulator<K> {
    fn default() -> Self {
        Self::new()
    }
}

impl<K: Eq + Hash + Clone> AcpTextAccumulator<K> {
    pub fn new() -> Self {
        Self::with_interval(DEFAULT_ACP_TEXT_FLUSH_INTERVAL)
    }

    pub fn with_interval(interval: Duration) -> Self {
        Self {
            interval,
            next_dirty_seq: 1,
            entries: HashMap::new(),
        }
    }

    pub fn push(&mut self, key: K, delta: &str, now: Instant) -> AcpPushOutcome<K> {
        if delta.is_empty() {
            return AcpPushOutcome {
                emit: Vec::new(),
                next_due: self.next_deadline(),
            };
        }
        let mut emit = self.flush_matching(now, |k, _| k != &key);
        if let Some(entry) = self.entries.get_mut(&key) {
            entry.buf.push_str(delta);
            if now.saturating_duration_since(entry.last_emit_at) >= self.interval {
                entry.last_emit_at = now;
                entry.dirty_due_at = None;
                emit.push((key, entry.buf.clone()));
            } else if entry.dirty_due_at.is_none() {
                entry.dirty_due_at = Some(entry.last_emit_at + self.interval);
                entry.dirty_seq = self.next_dirty_seq;
                self.next_dirty_seq = self.next_dirty_seq.saturating_add(1);
            }
        } else {
            let mut buf = String::with_capacity(delta.len());
            buf.push_str(delta);
            emit.push((key.clone(), buf.clone()));
            self.entries.insert(
                key,
                Entry {
                    buf,
                    last_emit_at: now,
                    dirty_due_at: None,
                    dirty_seq: 0,
                },
            );
        }
        AcpPushOutcome {
            emit,
            next_due: self.next_deadline(),
        }
    }

    pub fn flush_all(&mut self, now: Instant) -> Vec<(K, String)> {
        self.flush_matching(now, |_, _| true)
    }

    pub fn flush_due(&mut self, now: Instant) -> (Vec<(K, String)>, Option<Instant>) {
        let flushed = self.flush_matching(now, |_, due| due <= now);
        (flushed, self.next_deadline())
    }

    pub fn next_deadline(&self) -> Option<Instant> {
        self.entries
            .values()
            .filter_map(|entry| entry.dirty_due_at)
            .min()
    }

    pub fn clear(&mut self) {
        self.entries.clear();
    }

    pub fn clear_key(&mut self, key: &K) {
        self.entries.remove(key);
    }

    pub fn text(&self, key: &K) -> Option<&str> {
        self.entries.get(key).map(|entry| entry.buf.as_str())
    }

    fn flush_matching<P>(&mut self, now: Instant, mut predicate: P) -> Vec<(K, String)>
    where
        P: FnMut(&K, Instant) -> bool,
    {
        let mut dirty: Vec<(u64, K)> = self
            .entries
            .iter()
            .filter_map(|(k, entry)| {
                let due = entry.dirty_due_at?;
                predicate(k, due).then(|| (entry.dirty_seq, k.clone()))
            })
            .collect();
        dirty.sort_unstable_by_key(|(seq, _)| *seq);
        let mut out = Vec::with_capacity(dirty.len());
        for (_, k) in dirty {
            if let Some(entry) = self.entries.get_mut(&k) {
                entry.last_emit_at = now;
                entry.dirty_due_at = None;
                out.push((k, entry.buf.clone()));
            }
        }
        out
    }
}

#[cfg(test)]
#[path = "acp_text_accumulator_tests.rs"]
mod tests;
