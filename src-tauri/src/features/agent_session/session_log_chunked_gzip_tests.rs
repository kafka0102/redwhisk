use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::ops::ControlFlow;
use std::path::Path;
use std::process::Command;

use flate2::read::MultiGzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;

use super::session_log_chunked_gzip::{
    for_each_chunked_gzip_line_forward, for_each_chunked_gzip_line_reverse, read_chunk_index,
    read_chunked_gzip_line_at, with_atomic_chunked_gzip_writer, ChunkedGzipWriter,
    CHUNK_TARGET_UNCOMPRESSED_BYTES, MAX_INDEX_CHUNKS,
};
use super::session_log_gzip::{
    for_each_gzip_tool_call_window_until, gzip_window_passes, reset_gzip_window_passes,
};
use super::session_log_line::read_session_log_line_at;
use super::timeline_compact::{push_compacted_timeline_item, TimelineCompactor};
use crate::types::agent_session::TimelineHistoryItem;
use crate::types::agent_session_stream::{
    AgentTimelineItem as Item, ToolCallDetail, ToolCallStatus as St,
};

const IDX_HDR: [u8; 10] = [0x1f, 0x8b, 0x08, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff];
const IDX_TRL: [u8; 10] = [0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
const IDX_MAGIC: &[u8; 8] = b"RWIDX001";

fn gz(plain: &[u8]) -> Vec<u8> {
    let mut e = GzEncoder::new(Vec::new(), Compression::default());
    e.write_all(plain).unwrap();
    e.finish().unwrap()
}

fn idx_member(ver: u8, entries: &[(u32, u32)], len_override: Option<u32>) -> Vec<u8> {
    let plen = 17 + entries.len() * 8;
    let mut out = [&IDX_HDR[..], &(plen as u16).to_le_bytes(), &[ver]].concat();
    out.extend_from_slice(&(entries.len() as u32).to_le_bytes());
    for &(c, u) in entries {
        out.extend_from_slice(&[c.to_le_bytes(), u.to_le_bytes()].concat());
    }
    out.extend_from_slice(&len_override.unwrap_or(plen as u32).to_le_bytes());
    out.extend_from_slice(&[IDX_MAGIC.as_slice(), &IDX_TRL].concat());
    out
}

fn write_raw(path: &Path, parts: &[&[u8]]) -> (Vec<u8>, Vec<(usize, usize)>) {
    let (mut raw, mut entries, mut ranges) = (vec![], vec![], vec![]);
    for p in parts {
        let c = gz(p);
        ranges.push((raw.len(), c.len()));
        entries.push((c.len() as u32, p.len() as u32));
        raw.extend_from_slice(&c);
    }
    raw.extend_from_slice(&idx_member(1, &entries, None));
    fs::write(path, &raw).unwrap();
    (raw, ranges)
}

fn gunzip_all(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    MultiGzDecoder::new(bytes).read_to_end(&mut out).unwrap();
    out
}

fn line_offsets(plain: &[u8]) -> Vec<(u64, String)> {
    let mut off = 0u64;
    plain
        .split(|&b| b == b'\n')
        .filter_map(|s| {
            let cur = off;
            off += s.len() as u64 + 1;
            (!s.is_empty()).then(|| (cur, String::from_utf8(s.into()).unwrap()))
        })
        .collect()
}

fn corrupt(bytes: &mut [u8], r: (usize, usize)) {
    bytes[r.0..r.0 + r.1].iter_mut().for_each(|b| *b ^= 0xff);
}

fn msg(i: usize) -> String {
    format!(
        r#"{{"event":{{"type":"timeline","item":{{"type":"assistant_message","text":"消-{i}-汉","messageId":"m-{i}"}}}}}}"#
    )
}

fn tool(seq: usize, id: &str) -> String {
    format!(
        r#"{{"event":{{"type":"timeline","seq":{seq},"item":{{"type":"tool_call","callId":"{id}","name":"shell","status":"completed","detail":{{"type":"shell","command":"c","output":"o","exitCode":0}}}}}}}}"#
    )
}

fn call_id(line: &[u8]) -> Option<&[u8]> {
    let s = line.windows(10).position(|w| w == br#""callId":""#)? + 10;
    Some(&line[s..s + line[s..].iter().position(|&b| b == b'"')?])
}

fn collect(
    out: &mut Vec<(u64, String)>,
    stop: bool,
) -> impl FnMut(u64, &[u8]) -> io::Result<ControlFlow<()>> + '_ {
    move |o, l| {
        out.push((o, String::from_utf8(l.into()).unwrap()));
        Ok(if stop {
            ControlFlow::Break(())
        } else {
            ControlFlow::Continue(())
        })
    }
}

#[test]
fn chunked_gzip_roundtrip_doubles_and_handles_empty() {
    assert_eq!(
        (CHUNK_TARGET_UNCOMPRESSED_BYTES, MAX_INDEX_CHUNKS),
        (256 * 1024, 8_000)
    );
    let dir = tempfile::tempdir().unwrap();
    let plain = format!("{}\n", (0..40).map(msg).collect::<Vec<_>>().join("\n")).into_bytes();
    let p1 = dir.path().join("ok.gz");
    let mut w = ChunkedGzipWriter::with_limits(File::create(&p1).unwrap(), 150, 8_000);
    w.write_all(&plain).unwrap();
    w.finish().unwrap();
    let raw = fs::read(&p1).unwrap();
    assert_eq!(gunzip_all(&raw), plain);
    if let Ok(out) = Command::new("gunzip").arg("-c").arg(&p1).output() {
        assert!(out.status.success());
        assert_eq!(out.stdout, plain);
    }
    let idx = read_chunk_index(&mut File::open(&p1).unwrap())
        .unwrap()
        .unwrap();
    let mstart = raw.len() - 22 - (17 + idx.chunks.len() * 8);
    assert!(idx.chunks.len() >= 3 && idx.total_uncompressed_bytes == plain.len() as u64);
    assert_eq!(
        &raw[raw.len() - 18..],
        [IDX_MAGIC.as_slice(), &IDX_TRL].concat().as_slice()
    );
    assert_eq!(
        (&raw[mstart..mstart + 10], raw[mstart + 12]),
        (&IDX_HDR[..], 1)
    );

    let p2 = dir.path().join("many.gz");
    let mut w2 = ChunkedGzipWriter::with_limits(File::create(&p2).unwrap(), 40, 4);
    w2.write_all(&plain).unwrap();
    w2.finish().unwrap();
    let idx2 = read_chunk_index(&mut File::open(&p2).unwrap())
        .unwrap()
        .unwrap();
    assert!(idx2.chunks.len() <= 4 && gunzip_all(&fs::read(&p2).unwrap()) == plain);
    for (off, exp) in line_offsets(&plain) {
        assert_eq!(
            read_chunked_gzip_line_at(&p2, off, 4096).unwrap(),
            Some(exp)
        );
    }

    let p3 = dir.path().join("empty.gz");
    ChunkedGzipWriter::with_limits(File::create(&p3).unwrap(), 256, 8_000)
        .finish()
        .unwrap();
    assert!(gunzip_all(&fs::read(&p3).unwrap()).is_empty());
    assert_eq!(
        read_chunk_index(&mut File::open(&p3).unwrap())
            .unwrap()
            .unwrap()
            .chunks
            .len(),
        0
    );
    assert_eq!(
        read_chunked_gzip_line_at(&p3, 0, 1024).unwrap(),
        Some(String::new())
    );
    assert_eq!(
        read_chunked_gzip_line_at(&p3, 1, 1024).unwrap_err().kind(),
        io::ErrorKind::InvalidInput
    );
}

#[test]
fn read_chunk_index_returns_none_for_legacy_and_corrupted_trailers() {
    let dir = tempfile::tempdir().unwrap();
    let (pa, pb) = (br#"{"a":1}"#, br#"{"b":2}"#);
    let (ca, cb) = (gz(pa), gz(pb));
    let es = [
        (ca.len() as u32, pa.len() as u32),
        (cb.len() as u32, pb.len() as u32),
    ];
    let base = [ca.as_slice(), cb.as_slice(), &idx_member(1, &es, None)].concat();
    let ip = ca.len() + cb.len();
    let mut cases = vec![("legacy", gz(b"{}\n")), ("short", b"x".to_vec())];
    for (n, pos, x) in [
        ("magic", base.len() - 11, 1),
        ("trl", base.len() - 1, 1),
        ("hdr", ip + 9, 0xff),
        ("xlen", ip + 10, 1),
        ("ver", ip + 12, 3),
        ("cnt", ip + 13, 1),
    ] {
        let mut b = base.clone();
        b[pos] ^= x;
        cases.push((n, b));
    }
    let mut pad = idx_member(1, &es, Some(41));
    pad[10..12].copy_from_slice(&41u16.to_le_bytes());
    pad.splice(33..33, [0u8; 8]);
    let bad_sum = idx_member(1, &[(ca.len() as u32 + 1, pa.len() as u32), es[1]], None);
    cases.extend([
        (
            "len",
            [&ca[..], &cb[..], &idx_member(1, &es, Some(16))].concat(),
        ),
        ("sum", [&ca[..], &cb[..], &bad_sum].concat()),
        ("pad", [&ca[..], &cb[..], &pad].concat()),
    ]);
    for (n, bytes) in cases {
        let p = dir.path().join(format!("{n}.gz"));
        fs::write(&p, bytes).unwrap();
        assert_eq!(
            read_chunk_index(&mut File::open(&p).unwrap()).unwrap(),
            None,
            "{n}"
        );
    }
}

#[test]
fn read_chunked_gzip_line_at_seeks_single_chunk_and_cross_chunk() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("seek.gz");
    let (l0, l1, l2) = (format!("{}\n", msg(0)), format!("{}\n", msg(1)), msg(2));
    let (mut raw, rs) = write_raw(&path, &[l0.as_bytes(), l1.as_bytes(), l2.as_bytes()]);
    corrupt(&mut raw, rs[0]);
    corrupt(&mut raw, rs[2]);
    fs::write(&path, &raw).unwrap();
    let (off, tot) = (l0.len() as u64, (l0.len() + l1.len() + l2.len()) as u64);
    assert_eq!(
        read_chunked_gzip_line_at(&path, off, 4096)
            .unwrap()
            .as_deref(),
        Some(l1.trim_end_matches('\n'))
    );
    assert_eq!(
        read_chunked_gzip_line_at(&path, off + 3, 4096)
            .unwrap_err()
            .kind(),
        io::ErrorKind::InvalidData
    );
    assert_eq!(
        read_chunked_gzip_line_at(&path, tot, 4096).unwrap(),
        Some(String::new())
    );
    assert_eq!(
        read_chunked_gzip_line_at(&path, tot + 1, 4096)
            .unwrap_err()
            .kind(),
        io::ErrorKind::InvalidInput
    );
    let cross = dir.path().join("cross.gz");
    let full = r#"{"text":"跨块中文长行-ABCDEFGHIJ"}"#;
    let b = full.as_bytes();
    write_raw(
        &cross,
        &[
            &b[..b.len() / 3],
            &b[b.len() / 3..b.len() * 2 / 3],
            &b[b.len() * 2 / 3..],
        ],
    );
    assert_eq!(
        read_chunked_gzip_line_at(&cross, 0, b.len())
            .unwrap()
            .as_deref(),
        Some(full)
    );
    assert_eq!(
        read_chunked_gzip_line_at(&cross, 0, b.len() - 1)
            .unwrap_err()
            .kind(),
        io::ErrorKind::InvalidData
    );
}

#[test]
fn for_each_chunked_gzip_line_reverse_and_forward_and_break() {
    let dir = tempfile::tempdir().unwrap();
    let (p0, p1) = (
        b"\n{\"n\":0}\n{\"part\":\"\xe4\xb8",
        b"\xad\xe6\x96\x87\"}\n\n{\"n\":2}",
    );
    let exp = line_offsets(&[p0.as_slice(), p1.as_slice()].concat());
    let path = dir.path().join("iter.gz");
    write_raw(&path, &[p0, p1]);
    let (mut rev, mut lim, mut fwd) = (vec![], vec![], vec![]);
    for_each_chunked_gzip_line_reverse(&path, None, collect(&mut rev, false)).unwrap();
    for_each_chunked_gzip_line_reverse(&path, Some(exp[2].0), collect(&mut lim, false)).unwrap();
    for_each_chunked_gzip_line_forward(&path, exp[1].0, collect(&mut fwd, false)).unwrap();
    assert_eq!(rev, exp.iter().cloned().rev().collect::<Vec<_>>());
    assert_eq!(
        (lim, fwd),
        (
            vec![exp[1].clone(), exp[0].clone()],
            vec![exp[1].clone(), exp[2].clone()]
        )
    );
    for (name, bad, is_rev, want) in [("rb.gz", 0, true, &exp[2]), ("fb.gz", 1, false, &exp[0])] {
        let bp = dir.path().join(name);
        let (mut raw, rs) = write_raw(&bp, &[p0, p1]);
        corrupt(&mut raw, rs[bad]);
        fs::write(&bp, &raw).unwrap();
        let mut s = vec![];
        if is_rev {
            for_each_chunked_gzip_line_reverse(&bp, None, collect(&mut s, true)).unwrap();
        } else {
            for_each_chunked_gzip_line_forward(&bp, 0, collect(&mut s, true)).unwrap();
        }
        assert_eq!(s, vec![want.clone()]);
    }
}

#[test]
fn atomic_writer_line_at_and_tool_window_fast_and_legacy_single_pass() {
    let dir = tempfile::tempdir().unwrap();
    let ok = dir.path().join("ok.jsonl.gz");
    with_atomic_chunked_gzip_writer(&ok, io::Error::other, |w| w.write_all(b"{\"ok\":true}\n"))
        .unwrap();
    assert_eq!(gunzip_all(&fs::read(&ok).unwrap()), b"{\"ok\":true}\n");
    let fail = dir.path().join("fail.jsonl.gz");
    assert_eq!(
        with_atomic_chunked_gzip_writer(&fail, |e| e.to_string(), |_| Err::<(), _>("no".into()))
            .unwrap_err(),
        "no"
    );
    assert!(
        !fail.exists()
            && !fs::read_dir(dir.path()).unwrap().any(|e| e
                .unwrap()
                .file_name()
                .to_string_lossy()
                .ends_with(".tmp"))
    );

    let (l0, l1) = (format!("{}\n", msg(0)), format!("{}\n", msg(1)));
    let ch = dir.path().join("ch.jsonl.gz");
    let (mut raw, rs) = write_raw(&ch, &[l0.as_bytes(), l1.as_bytes()]);
    corrupt(&mut raw, rs[0]);
    fs::write(&ch, &raw).unwrap();
    let leg_f = dir.path().join("leg.jsonl.gz");
    fs::write(&leg_f, gz(format!("{l0}{l1}").as_bytes())).unwrap();
    let plain = dir.path().join("plain.jsonl");
    let wrapped = format!("{{\"t\":\"{}\"}}\n{l1}", "a".repeat(20_000));
    fs::write(&plain, &wrapped).unwrap();
    let want = l1.trim_end_matches('\n');
    assert_eq!(
        read_session_log_line_at(&ch, l0.len() as u64).unwrap(),
        want
    );
    assert_eq!(
        read_session_log_line_at(&leg_f, l0.len() as u64).unwrap(),
        want
    );
    assert_eq!(
        read_session_log_line_at(&plain, wrapped.find('\n').unwrap() as u64 + 1).unwrap(),
        want
    );

    let lines: Vec<String> = (0..5)
        .map(|i| format!("{}\n", tool(i, &format!("c-{i}"))))
        .collect();
    let win = dir.path().join("win.jsonl.gz");
    let (mut wraw, wr) = write_raw(
        &win,
        &lines.iter().map(String::as_bytes).collect::<Vec<_>>(),
    );
    corrupt(&mut wraw, wr[0]);
    fs::write(&win, &wraw).unwrap();
    let mut got = vec![];
    let st = for_each_gzip_tool_call_window_until(&win, 2, None, call_id, &mut |o, l| {
        got.push((o, l.len()));
        Ok(())
    })
    .unwrap();
    assert_eq!(
        (st, got.len()),
        (lines[..3].iter().map(|s| s.len() as u64).sum::<u64>(), 2)
    );

    let ll: Vec<String> = ["c-0", "c-1", "c-2", "c-0", "c-3"]
        .into_iter()
        .enumerate()
        .map(|(i, id)| format!("{}\n", tool(i, id)))
        .collect();
    let lw = dir.path().join("lw.jsonl.gz");
    fs::write(&lw, gz(ll.concat().as_bytes())).unwrap();
    reset_gzip_window_passes();
    let mut lout = vec![];
    let ls = for_each_gzip_tool_call_window_until(&lw, 2, None, call_id, &mut |o, _| {
        lout.push(o);
        Ok(())
    })
    .unwrap();
    assert_eq!(
        (gzip_window_passes(), ls, lout.len()),
        (1, ll[..3].iter().map(|s| s.len() as u64).sum::<u64>(), 2)
    );
    assert_eq!(
        for_each_gzip_tool_call_window_until(&lw, 2, Some(0), call_id, &mut |_, _| Ok(())).unwrap(),
        0
    );
}

#[test]
fn timeline_compactor_handles_reorder_and_matches_legacy_push() {
    let asst = |id: &str, t: &str| Item::AssistantMessage {
        text: t.into(),
        message_id: Some(id.into()),
        subagent_id: None,
    };
    let usr = |id: &str, t: &str| Item::UserMessage {
        text: t.into(),
        message_id: Some(id.into()),
        attachments: vec![],
    };
    let tc = |id: &str, status, out: Option<&str>, sub: Option<&str>| Item::ToolCall {
        call_id: id.into(),
        name: "shell".into(),
        status,
        error: None,
        subagent_id: sub.map(str::to_string),
        detail: ToolCallDetail::Shell {
            command: "c".into(),
            output: out.map(str::to_string),
            exit_code: None,
        },
    };
    let seq = [
        (asst("a1", "d"), 1),
        (usr("u1", "q1"), 2),
        (tc("c1", St::Running, None, None), 3),
        (asst("a2", "m"), 4),
        (asst("a1", "f"), 5),
        (usr("u1", "q2"), 6),
        (tc("c1", St::Completed, Some("ok"), None), 7),
        (asst("a2", "m2"), 8),
        (tc("c1", St::Running, None, Some("s")), 9),
        (
            Item::Reasoning {
                text: "r".into(),
                duration_ms: Some(9),
                subagent_id: None,
            },
            10,
        ),
        (
            Item::Reasoning {
                text: "r".into(),
                duration_ms: None,
                subagent_id: None,
            },
            11,
        ),
        (Item::Todo { items: vec![] }, 12),
        (Item::Todo { items: vec![] }, 13),
    ];
    let (mut c, mut legacy) = (TimelineCompactor::new(), Vec::new());
    for (item, off) in seq {
        let entry = TimelineHistoryItem {
            item,
            log_offset: Some(off),
            turn_id: Some("t".into()),
        };
        c.push(entry.clone());
        push_compacted_timeline_item(&mut legacy, entry);
    }
    let items = c.into_items();
    assert_eq!(items, legacy);
    assert_eq!(items.len(), 7);
    assert!(
        matches!(&items[2].item, Item::AssistantMessage { message_id: Some(id), text, .. } if id == "a1" && text == "f")
    );
    assert!(matches!(
        &items[5].item,
        Item::Reasoning {
            duration_ms: Some(9),
            ..
        }
    ));
}
