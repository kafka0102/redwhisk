//! 会话日志 gzip 窗口扫描辅助（分块索引倒序定位与旧单流单遍/溢出回落）。

#[cfg(test)]
use std::cell::Cell;
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::io;
use std::ops::ControlFlow;
use std::path::Path;

use super::session_log_chunked_gzip::{
    for_each_chunked_gzip_line_range, for_each_chunked_gzip_line_reverse,
};
use super::session_log_gzip::{for_each_gzip_log_line_until, update_latest_effort_and_model};

const GZIP_WINDOW_QUEUE_MAX_BYTES: usize = 64 * 1024 * 1024;

#[cfg(test)]
thread_local! { static GZIP_WINDOW_PASSES: Cell<usize> = const { Cell::new(0) }; }

#[cfg(test)]
pub(super) fn reset_gzip_window_passes() {
    GZIP_WINDOW_PASSES.with(|p| p.set(0));
}

#[cfg(test)]
pub(super) fn gzip_window_passes() -> usize {
    GZIP_WINDOW_PASSES.with(Cell::get)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GzipWindowScanMeta {
    pub window_start: u64,
    pub latest_model: Option<String>,
    pub latest_effort: Option<String>,
}

pub(super) fn for_each_gzip_tool_call_window_until(
    path: &Path,
    tool_call_limit: usize,
    end_offset: Option<u64>,
    extract_call_id: impl for<'a> FnMut(&'a [u8]) -> Option<&'a [u8]>,
    visit: &mut impl FnMut(u64, &[u8]) -> io::Result<()>,
) -> io::Result<u64> {
    for_each_gzip_tool_call_window_with_meta_until(
        path,
        tool_call_limit,
        end_offset,
        extract_call_id,
        visit,
    )
    .map(|meta| meta.window_start)
}

pub fn for_each_gzip_tool_call_window_with_meta_until(
    path: &Path,
    tool_call_limit: usize,
    end_offset: Option<u64>,
    mut extract_call_id: impl for<'a> FnMut(&'a [u8]) -> Option<&'a [u8]>,
    visit: &mut impl FnMut(u64, &[u8]) -> io::Result<()>,
) -> io::Result<GzipWindowScanMeta> {
    if end_offset == Some(0) {
        return Ok(GzipWindowScanMeta {
            window_start: 0,
            latest_model: None,
            latest_effort: None,
        });
    }
    let (mut seen, mut start) = (HashSet::<Vec<u8>>::new(), 0u64);
    let indexed = for_each_chunked_gzip_line_reverse(path, end_offset, |off, line| {
        if extract_call_id(line).is_some_and(|id| seen.insert(id.to_vec()))
            && seen.len() == tool_call_limit
        {
            start = off;
            return Ok(ControlFlow::Break(()));
        }
        Ok(ControlFlow::Continue(()))
    })?;
    if indexed.is_some() {
        let _ = for_each_chunked_gzip_line_range(path, start, end_offset, |off, line| {
            visit(off, line)?;
            Ok(ControlFlow::Continue(()))
        })?;
        return Ok(GzipWindowScanMeta {
            window_start: start,
            latest_model: None,
            latest_effort: None,
        });
    }
    for_each_legacy_gzip_tool_call_window_with_limit(
        path,
        tool_call_limit,
        end_offset,
        GZIP_WINDOW_QUEUE_MAX_BYTES,
        extract_call_id,
        visit,
    )
}

pub(super) fn for_each_legacy_gzip_tool_call_window_with_limit(
    path: &Path,
    tool_call_limit: usize,
    end_offset: Option<u64>,
    max_queue_bytes: usize,
    mut extract_call_id: impl for<'a> FnMut(&'a [u8]) -> Option<&'a [u8]>,
    visit: &mut impl FnMut(u64, &[u8]) -> io::Result<()>,
) -> io::Result<GzipWindowScanMeta> {
    #[cfg(test)]
    GZIP_WINDOW_PASSES.with(|p| p.set(p.get() + 1));
    let (mut latest_effort, mut latest_model) = (None, None);
    if tool_call_limit == 0 {
        for_each_gzip_log_line_until(path, 0, end_offset, |off, line| {
            update_latest_effort_and_model(line, &mut latest_effort, &mut latest_model);
            visit(off, line)
        })?;
        return Ok(GzipWindowScanMeta {
            window_start: 0,
            latest_model,
            latest_effort,
        });
    }
    let mut latest = HashMap::<Vec<u8>, u64>::new();
    let mut order = BTreeMap::<u64, Vec<u8>>::new();
    let (mut queue, mut q_bytes, mut overflow) = (VecDeque::<(u64, Vec<u8>)>::new(), 0usize, false);
    for_each_gzip_log_line_until(path, 0, end_offset, |off, line| {
        update_latest_effort_and_model(line, &mut latest_effort, &mut latest_model);
        if let Some(id) = extract_call_id(line) {
            if let Some(old) = latest.insert(id.to_vec(), off) {
                order.remove(&old);
            }
            order.insert(off, id.to_vec());
            if order.len() > tool_call_limit {
                if let Some((_, evicted)) = order.pop_first() {
                    latest.remove(&evicted);
                }
            }
            if order.len() == tool_call_limit {
                let win = order.keys().next().copied().unwrap_or(0);
                while queue.front().is_some_and(|(h, _)| *h < win) {
                    q_bytes = q_bytes.saturating_sub(queue.pop_front().map_or(0, |(_, b)| b.len()));
                }
            }
        }
        if !overflow {
            if q_bytes.saturating_add(line.len()) <= max_queue_bytes {
                q_bytes = q_bytes.saturating_add(line.len());
                queue.push_back((off, line.to_vec()));
            } else {
                (queue, q_bytes, overflow) = (VecDeque::new(), 0, true);
            }
        }
        Ok(())
    })?;
    let start = if order.len() < tool_call_limit {
        0
    } else {
        order.keys().next().copied().unwrap_or(0)
    };
    if !overflow {
        for (off, line) in queue.into_iter().filter(|(off, _)| *off >= start) {
            visit(off, &line)?;
        }
        return Ok(GzipWindowScanMeta {
            window_start: start,
            latest_model,
            latest_effort,
        });
    }
    #[cfg(test)]
    GZIP_WINDOW_PASSES.with(|p| p.set(p.get() + 1));
    for_each_gzip_log_line_until(path, start, end_offset, |off, line| visit(off, line))?;
    Ok(GzipWindowScanMeta {
        window_start: start,
        latest_model,
        latest_effort,
    })
}
