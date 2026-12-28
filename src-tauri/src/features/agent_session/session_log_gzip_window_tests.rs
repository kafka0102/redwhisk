use std::fs;
use std::io::Write;
use std::path::Path;

use flate2::write::GzEncoder;
use flate2::Compression;

use super::session_log_gzip::{
    for_each_gzip_tool_call_window_with_meta_until,
    for_each_legacy_gzip_tool_call_window_with_limit, gzip_window_passes, reset_gzip_window_passes,
    GzipWindowScanMeta,
};
use super::timeline_compact::{push_compacted_timeline_item, TimelineCompactor};
use crate::types::agent_session::TimelineHistoryItem;
use crate::types::agent_session_stream::AgentTimelineItem as Item;

const IDX_HDR: [u8; 10] = [0x1f, 0x8b, 0x08, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff];
const IDX_TRL: [u8; 10] = [0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
const IDX_MAGIC: &[u8; 8] = b"RWIDX001";

fn gz(plain: &[u8]) -> Vec<u8> {
    let mut enc = GzEncoder::new(Vec::new(), Compression::default());
    enc.write_all(plain).unwrap();
    enc.finish().unwrap()
}

fn write_chunked_gz(path: &Path, parts: &[&[u8]]) {
    let (mut raw, mut entries) = (Vec::new(), Vec::new());
    for part in parts {
        let compressed = gz(part);
        entries.push((compressed.len() as u32, part.len() as u32));
        raw.extend_from_slice(&compressed);
    }
    let payload_len = 17 + entries.len() * 8;
    raw.extend_from_slice(&IDX_HDR);
    raw.extend_from_slice(&(payload_len as u16).to_le_bytes());
    raw.push(1);
    raw.extend_from_slice(&(entries.len() as u32).to_le_bytes());
    for (comp_len, uncomp_len) in entries {
        raw.extend_from_slice(&comp_len.to_le_bytes());
        raw.extend_from_slice(&uncomp_len.to_le_bytes());
    }
    raw.extend_from_slice(&(payload_len as u32).to_le_bytes());
    raw.extend_from_slice(IDX_MAGIC);
    raw.extend_from_slice(&IDX_TRL);
    fs::write(path, raw).unwrap();
}

fn msg(i: usize) -> String {
    format!(
        r#"{{"event":{{"type":"timeline","item":{{"type":"assistant_message","text":"msg-{i}","messageId":"m-{i}"}}}}}}"#
    )
}

fn tool(seq: usize, id: &str) -> String {
    format!(
        r#"{{"event":{{"type":"timeline","seq":{seq},"item":{{"type":"tool_call","callId":"{id}","name":"shell","status":"completed","detail":{{"type":"shell","command":"c","output":"o","exitCode":0}}}}}}}}"#
    )
}

fn model_line(model_id: &str) -> String {
    format!(r#"{{"event":{{"type":"model_changed","modelId":"{model_id}"}}}}"#)
}

fn effort_line(effort: &str) -> String {
    format!(r#"{{"event":{{"type":"effort_changed","effort":"{effort}"}}}}"#)
}

fn call_id(line: &[u8]) -> Option<&[u8]> {
    let start = line.windows(10).position(|w| w == br#""callId":""#)? + 10;
    Some(&line[start..start + line[start..].iter().position(|&b| b == b'"')?])
}

#[test]
fn legacy_gzip_window_tracks_model_effort_single_pass_and_overflow_fallback() {
    let dir = tempfile::tempdir().unwrap();

    let prefix_only_lines = [
        format!("{}\n", model_line("m-prefix")),
        format!("{}\n", effort_line("low")),
        format!("{}\n", tool(0, "c-0")),
        format!("{}\n", effort_line("medium")),
        format!("{}\n", tool(1, "c-1")),
        format!("{}\n", tool(2, "c-2")),
        format!("{}\n", msg(1)),
        format!("{}\n", tool(3, "c-3")),
    ];
    let after_end_lines = [
        format!("{}\n", model_line("m-after")),
        format!("{}\n", effort_line("high")),
        format!("{}\n", tool(4, "c-4")),
    ];
    let prefix_only_path = dir.path().join("legacy-prefix-only.jsonl.gz");
    let end_offset: u64 = prefix_only_lines.iter().map(|s| s.len() as u64).sum();
    let expected_start: u64 = prefix_only_lines[..5].iter().map(|s| s.len() as u64).sum();
    let full_prefix_only = [prefix_only_lines.concat(), after_end_lines.concat()].concat();
    fs::write(&prefix_only_path, gz(full_prefix_only.as_bytes())).unwrap();

    reset_gzip_window_passes();
    let mut single_rows = Vec::new();
    let single_meta = for_each_legacy_gzip_tool_call_window_with_limit(
        &prefix_only_path,
        2,
        Some(end_offset),
        1024 * 1024,
        call_id,
        &mut |off, line| {
            single_rows.push((off, String::from_utf8(line.to_vec()).unwrap()));
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(gzip_window_passes(), 1);
    assert_eq!(
        single_meta,
        GzipWindowScanMeta {
            window_start: expected_start,
            latest_model: Some("m-prefix".into()),
            latest_effort: Some("medium".into()),
        }
    );
    assert_eq!(single_rows.len(), 3);

    reset_gzip_window_passes();
    let mut public_rows = Vec::new();
    let public_meta = for_each_gzip_tool_call_window_with_meta_until(
        &prefix_only_path,
        2,
        Some(end_offset),
        call_id,
        &mut |off, line| {
            public_rows.push((off, String::from_utf8(line.to_vec()).unwrap()));
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(gzip_window_passes(), 1);
    assert_eq!(public_meta, single_meta);
    assert_eq!(public_rows, single_rows);

    let win_update_lines = [
        format!("{}\n", model_line("m-prefix")),
        format!("{}\n", effort_line("medium")),
        format!("{}\n", tool(0, "c-0")),
        format!("{}\n", tool(1, "c-1")),
        format!("{}\n", tool(2, "c-2")),
        format!("{}\n", model_line("m-win")),
        format!("{}\n", msg(2)),
        format!("{}\n", tool(3, "c-3")),
    ];
    let win_end_offset: u64 = win_update_lines.iter().map(|s| s.len() as u64).sum();
    let win_expected_start: u64 = win_update_lines[..4].iter().map(|s| s.len() as u64).sum();
    let win_path = dir.path().join("legacy-overflow.jsonl.gz");
    let full_win = [win_update_lines.concat(), after_end_lines.concat()].concat();
    fs::write(&win_path, gz(full_win.as_bytes())).unwrap();

    reset_gzip_window_passes();
    let mut big_rows = Vec::new();
    let big_meta = for_each_legacy_gzip_tool_call_window_with_limit(
        &win_path,
        2,
        Some(win_end_offset),
        1024 * 1024,
        call_id,
        &mut |off, line| {
            big_rows.push((off, String::from_utf8(line.to_vec()).unwrap()));
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(gzip_window_passes(), 1);

    reset_gzip_window_passes();
    let mut overflow_rows = Vec::new();
    let overflow_meta = for_each_legacy_gzip_tool_call_window_with_limit(
        &win_path,
        2,
        Some(win_end_offset),
        32,
        call_id,
        &mut |off, line| {
            overflow_rows.push((off, String::from_utf8(line.to_vec()).unwrap()));
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(gzip_window_passes(), 2);
    assert_eq!(overflow_meta, big_meta);
    assert_eq!(overflow_rows, big_rows);
    assert_eq!(
        overflow_meta,
        GzipWindowScanMeta {
            window_start: win_expected_start,
            latest_model: Some("m-win".into()),
            latest_effort: Some("medium".into()),
        }
    );
}

#[test]
fn chunked_gzip_window_dedups_repeated_call_ids_and_keeps_non_tool_lines() {
    let dir = tempfile::tempdir().unwrap();
    let lines = [
        format!("{}\n", tool(0, "c-2")),
        format!("{}\n", msg(0)),
        format!("{}\n", tool(1, "c-2")),
        format!("{}\n", msg(1)),
        format!("{}\n", tool(2, "c-1")),
        format!("{}\n", msg(2)),
        format!("{}\n", tool(3, "c-1")),
    ];
    let path = dir.path().join("chunked-dedup.jsonl.gz");
    write_chunked_gz(
        &path,
        &lines.iter().map(String::as_bytes).collect::<Vec<_>>(),
    );

    let mut expected_rows = Vec::new();
    let mut offset = 0u64;
    for (idx, line) in lines.iter().enumerate() {
        if idx >= 2 {
            expected_rows.push((offset, line.trim_end_matches('\n').to_string()));
        }
        offset += line.len() as u64;
    }
    let expected_start = lines[..2].iter().map(|s| s.len() as u64).sum::<u64>();

    let mut got_rows = Vec::new();
    let meta = for_each_gzip_tool_call_window_with_meta_until(
        &path,
        2,
        None,
        call_id,
        &mut |off, line| {
            got_rows.push((off, String::from_utf8(line.to_vec()).unwrap()));
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(meta.window_start, expected_start);
    assert_eq!(got_rows, expected_rows);
}

#[test]
fn timeline_compactor_keeps_assistant_messages_with_different_subagent_ids() {
    let entries = [
        TimelineHistoryItem {
            item: Item::AssistantMessage {
                text: "parent-text".into(),
                message_id: Some("msg-1".into()),
                subagent_id: None,
            },
            log_offset: Some(1),
            turn_id: Some("t-1".into()),
        },
        TimelineHistoryItem {
            item: Item::AssistantMessage {
                text: "sub-text".into(),
                message_id: Some("msg-1".into()),
                subagent_id: Some("sub-1".into()),
            },
            log_offset: Some(2),
            turn_id: Some("t-1".into()),
        },
    ];
    let mut compactor = TimelineCompactor::new();
    let mut legacy = Vec::new();
    for entry in &entries {
        compactor.push(entry.clone());
        push_compacted_timeline_item(&mut legacy, entry.clone());
    }
    let compacted = compactor.into_items();
    assert_eq!(compacted, legacy);
    assert_eq!(compacted.len(), 2);
    assert_eq!(compacted, entries);
}
