use std::fs;
use std::io::{BufReader, Cursor};
use std::path::Path;

use super::timeline_incremental_tests::{
    has_r, len, mdl, msg, perm, pids, put, read_s, roster, shell, tl, tool_ids, ZERO,
};
use crate::features::agent_session::timeline::{
    discard_line_until_newline, read_bounded_line,
    read_structured_timeline_log_with_archive_threshold, read_timeline_from_log_path_before,
    take_last_incremental_read_stats, test_file_identity, StateCache, TimelineState,
};
use crate::types::agent_session_stream::{AgentTimelineItem, SubagentRosterStatus};

#[test]
fn invalid_cursor_truncation_and_inode_swap_invalidate_cache() {
    let dir = tempfile::tempdir().expect("dir");
    let p = dir.path().join("swap.jsonl");
    put(
        &p,
        &[
            roster(1, "so", SubagentRosterStatus::Ended),
            mdl(2, "mo"),
            msg(3, "1", &"y".repeat(200)),
        ],
        false,
    );
    let old_len = len(&p);
    let _ = read_s(&p, None);

    let (mid, mr) = read_s(&p, Some(5));
    assert!(mr && mid.items.is_empty() && take_last_incremental_read_stats() == ZERO);
    let _ = read_s(&p, Some(old_len));
    assert_eq!(take_last_incremental_read_stats(), ZERO);

    put(&p, &[mdl(1, "mt"), msg(2, "t", "s")], false);
    let (tr, trr) = read_s(&p, Some(old_len));
    assert!(trr && tr.items.is_empty() && take_last_incremental_read_stats() == ZERO);
    let (fr, _) = read_s(&p, Some(0));
    assert!(
        fr.model.as_deref() == Some("mt") && !has_r(&fr.items, "so", SubagentRosterStatus::Ended)
    );

    put(
        &p,
        &[
            roster(1, "so", SubagentRosterStatus::Ended),
            mdl(2, "mo"),
            msg(3, "1", &"y".repeat(200)),
        ],
        false,
    );
    let _ = read_s(&p, None);
    put(&p, &[mdl(1, "mt2"), msg(2, "t2", "s")], false);
    let (fr2, fr2_reset) = read_s(&p, Some(0));
    assert!(
        !fr2_reset
            && fr2.model.as_deref() == Some("mt2")
            && !has_r(&fr2.items, "so", SubagentRosterStatus::Ended)
    );

    let tmp = dir.path().join("swap.tmp");
    let tlen = len(&p) as usize;
    put(
        &tmp,
        &[
            roster(1, "sn", SubagentRosterStatus::Ended),
            mdl(2, "mn"),
            msg(3, "n", &"x".repeat(tlen)),
        ],
        false,
    );
    fs::rename(&tmp, &p).expect("rename");
    let nlen = len(&p);
    let (sw, sr) = read_s(&p, Some(nlen));
    assert!(sr && sw.items.is_empty());
    let (reloaded, reloaded_reset) = read_s(&p, None);
    assert!(
        !reloaded_reset
            && reloaded.model.as_deref() == Some("mn")
            && has_r(&reloaded.items, "sn", SubagentRosterStatus::Ended)
    );

    put(&tmp, &[mdl(1, "ms")], false);
    fs::rename(&tmp, &p).expect("rename small");
    let _ = read_s(&p, None);
    let (sm, _) = read_s(&p, Some(len(&p)));
    assert!(sm.model.as_deref() == Some("ms") && take_last_incremental_read_stats() == ZERO);

    fs::write(&p, "").expect("empty");
    let (zr, zrr) = read_s(&p, Some(nlen));
    assert!(zrr && zr.items.is_empty() && take_last_incremental_read_stats() == ZERO);
}

#[test]
fn unstructured_terminal_log_with_cursor_falls_back_without_reset() {
    let dir = tempfile::tempdir().expect("dir");
    let p = dir.path().join("plain.log");
    fs::write(&p, "hello terminal\nworld\n").expect("write");
    for c in [0u64, 3, 999] {
        let (h, r) = read_s(&p, Some(c));
        assert!(!r && h.items.iter().any(|e| matches!(&e.item, AgentTimelineItem::AssistantMessage { text, .. } if text.contains("hello terminal"))));
    }
}

#[test]
fn incremental_tail_over_50_main_tools_truncates_to_last_50() {
    let dir = tempfile::tempdir().expect("dir");
    let p = dir.path().join("ovf.jsonl");
    let off = put(
        &p,
        &[
            roster(1, "si", SubagentRosterStatus::Ended),
            mdl(2, "mi"),
            msg(3, "s", "st"),
        ],
        false,
    );
    let _ = read_s(&p, None);
    let batch: Vec<_> = (0..60).map(|i| shell(10 + i, &format!("c-{i}"))).collect();
    put(&p, &batch, true);
    let (h, r) = read_s(&p, Some(off[2]));
    let ids = tool_ids(&h.items);
    assert!(!r && ids.len() == 50 && ids[0] == "c-10" && ids[49] == "c-59");
    assert!(has_r(&h.items, "si", SubagentRosterStatus::Ended) && h.model.as_deref() == Some("mi"));
}

#[test]
fn archive_log_windows_above_threshold_and_replays_full_at_or_below() {
    let dir = tempfile::tempdir().expect("dir");
    let p = dir.path().join("session-logs/archive/project-1/a.jsonl");
    let mut events = vec![tl(
        1,
        AgentTimelineItem::UserMessage {
            text: "orig".into(),
            message_id: Some("u".into()),
            attachments: Vec::new(),
        },
    )];
    events.extend((0..65).map(|i| shell(2 + i, &format!("c-{i}"))));
    put(&p, &events, false);
    let flen = len(&p);
    let lg = read_structured_timeline_log_with_archive_threshold(&p, None, true, flen - 1)
        .expect("lg")
        .expect("st");
    let lids = tool_ids(&lg.items);
    assert_eq!(
        (lids.len(), lids[0], lids[49], lg.has_earlier),
        (50, "c-15", "c-64", true)
    );
    let (mut before, mut saw_orig, mut saw_c0) = (lg.window_start_offset, false, false);
    assert!(before.is_some());
    while let Some(off) = before {
        let (pg, r) =
            read_timeline_from_log_path_before(p.to_str().expect("utf8"), off).expect("pg");
        assert!(!r);
        saw_orig |= pg.items.iter().any(
            |e| matches!(&e.item, AgentTimelineItem::UserMessage { text, .. } if text == "orig"),
        );
        saw_c0 |= tool_ids(&pg.items).contains(&"c-0");
        before = pg.has_earlier.then_some(pg.window_start_offset).flatten();
    }
    assert!(saw_orig && saw_c0);
    let sm = read_structured_timeline_log_with_archive_threshold(&p, None, true, flen)
        .expect("sm")
        .expect("st");
    assert_eq!(
        (
            tool_ids(&sm.items).len(),
            sm.has_earlier,
            sm.window_start_offset
        ),
        (65, false, None)
    );
}

#[test]
fn cache_evicts_oldest_entry_above_64_paths() {
    let dir = tempfile::tempdir().expect("dir");
    let ps: Vec<_> = (0..=64)
        .map(|i| {
            let p = dir.path().join(format!("c-{i}.jsonl"));
            put(&p, &[msg(1, "m", "ok")], false);
            let _ = read_s(&p, None);
            p
        })
        .collect();
    let l0 = len(&ps[0]);
    let (ev0, ev0_reset) = read_s(&ps[0], Some(l0));
    assert!(!ev0_reset && ev0.items.is_empty());
    assert_eq!(take_last_incremental_read_stats().prefix_bytes_read, l0);
    let _ = read_s(&ps[64], Some(len(&ps[64])));
    assert_eq!(take_last_incremental_read_stats().prefix_bytes_read, 0);
}

#[test]
fn bounded_line_helpers_skip_and_cap_oversized_lines() {
    let mut skip_input = format!("{}\nnext\n", "s".repeat(1024)).into_bytes();
    let mut skip_reader = BufReader::with_capacity(8, Cursor::new(&mut skip_input));
    assert_eq!(
        discard_line_until_newline(&mut skip_reader).expect("skip"),
        1025
    );
    let mut out = Vec::new();
    let next = read_bounded_line(&mut skip_reader, &mut out, 16).expect("next");
    assert!(!next.overflowed && next.bytes_read == 5 && out == b"next");

    let huge = format!("{}\n12345\r\n12345\rX\n", "x".repeat(4096));
    let mut reader = BufReader::with_capacity(6, Cursor::new(huge.as_bytes()));
    let mut line = Vec::new();
    let first = read_bounded_line(&mut reader, &mut line, 16).expect("first");
    assert!(
        first.overflowed && first.bytes_read == 4097 && line.is_empty() && line.capacity() <= 16
    );
    let crlf = read_bounded_line(&mut reader, &mut line, 5).expect("crlf");
    assert!(!crlf.overflowed && crlf.bytes_read == 7 && line == b"12345");
    let bad = read_bounded_line(&mut reader, &mut line, 5).expect("bad");
    assert!(bad.overflowed && bad.bytes_read == 8 && line.is_empty());
}

#[test]
fn back_cursor_preserves_pending_permission_arrival_order() {
    let dir = tempfile::tempdir().expect("dir");
    let p = dir.path().join("perm-order.jsonl");
    let off = put(
        &p,
        &[
            perm(1, "id1", false),
            perm(2, "id2", false),
            perm(3, "id1", true),
            perm(4, "id1", false),
            perm(5, "id3", false),
        ],
        false,
    );
    let _ = read_s(&p, None);
    let (h, reset) = read_s(&p, Some(off[1]));
    assert!(!reset);
    assert_eq!(pids(&h), vec!["id2", "id1", "id3"]);
}

#[test]
fn state_cache_store_ignores_regressed_offset_for_same_identity() {
    let mut cache = StateCache::default();
    let path = Path::new("session.jsonl");
    let id = test_file_identity(1, 2);
    let newer = TimelineState {
        saw_structured_line: true,
        effort: Some("high".into()),
        model: Some("new-model".into()),
        ..TimelineState::default()
    };
    let older = TimelineState {
        saw_structured_line: true,
        effort: Some("low".into()),
        model: Some("old-model".into()),
        ..TimelineState::default()
    };
    cache.store(path, id, 200, newer);
    cache.store(path, id, 100, older);
    let entry = cache.lookup(path, id, 200).expect("cached entry");
    assert_eq!(entry.scanned_offset, 200);
    assert_eq!(entry.state.effort.as_deref(), Some("high"));
    assert_eq!(entry.state.model.as_deref(), Some("new-model"));
}
