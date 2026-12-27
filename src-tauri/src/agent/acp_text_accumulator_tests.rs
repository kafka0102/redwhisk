use std::time::{Duration, Instant};

use super::{AcpPushOutcome, AcpTextAccumulator, AcpTextDelta, DEFAULT_ACP_TEXT_FLUSH_INTERVAL};

fn ms(value: u64) -> Duration {
    Duration::from_millis(value)
}

fn delta(base_utf16_len: usize, text: &str) -> AcpTextDelta {
    AcpTextDelta {
        base_utf16_len,
        delta: text.to_string(),
    }
}

#[test]
fn leading_edge_emits_first_chunk_buffers_window_and_flushes_only_delta_at_deadline() {
    assert_eq!(DEFAULT_ACP_TEXT_FLUSH_INTERVAL, ms(80));
    let mut acc = AcpTextAccumulator::new();
    let t0 = Instant::now();

    assert_eq!(
        acc.push("m1", "a", t0),
        AcpPushOutcome {
            emit: vec![("m1", delta(0, "a"))],
            next_due: None,
        }
    );

    for _ in 0..500 {
        let out = acc.push("m1", "b", t0 + ms(10));
        assert!(out.emit.is_empty());
        assert_eq!(out.next_due, Some(t0 + ms(80)));
    }
    let buffered_tail = "b".repeat(500);
    let expected = format!("a{buffered_tail}");
    assert_eq!(acc.text(&"m1"), Some(expected.as_str()));
    assert_eq!(acc.next_deadline(), Some(t0 + ms(80)));

    assert_eq!(acc.flush_due(t0 + ms(79)), (Vec::new(), Some(t0 + ms(80))));
    assert_eq!(
        acc.flush_due(t0 + ms(80)),
        (vec![("m1", delta(1, &buffered_tail))], None)
    );
    assert_eq!(acc.flush_due(t0 + ms(80)), (Vec::new(), None));
    assert_eq!(acc.next_deadline(), None);

    assert_eq!(
        acc.push("m1", "z", t0 + ms(160)),
        AcpPushOutcome {
            emit: vec![("m1", delta(501, "z"))],
            next_due: None,
        }
    );
    let after = format!("{expected}z");
    assert_eq!(acc.text(&"m1"), Some(after.as_str()));
}

#[test]
fn utf16_base_offset_tracks_cjk_and_surrogate_pair_emoji() {
    let mut acc = AcpTextAccumulator::new();
    let t0 = Instant::now();

    // "你好😀" is 10 UTF-8 bytes but 4 UTF-16 code units (1 + 1 + 2).
    assert_eq!(
        acc.push("m1", "你好😀", t0).emit,
        vec![("m1", delta(0, "你好😀"))]
    );
    assert!(acc.push("m1", "世界", t0 + ms(10)).emit.is_empty());
    assert!(acc.push("m1", "🚀!", t0 + ms(20)).emit.is_empty());

    assert_eq!(
        acc.flush_due(t0 + ms(80)).0,
        vec![("m1", delta(4, "世界🚀!"))]
    );
    assert_eq!(acc.text(&"m1"), Some("你好😀世界🚀!"));

    // 4 + 2 + 2 + 1 = 9 UTF-16 code units (NOT 21 UTF-8 bytes).
    assert_eq!(
        acc.push("m1", "终", t0 + ms(170)).emit,
        vec![("m1", delta(9, "终"))]
    );
    assert_eq!(acc.text(&"m1"), Some("你好😀世界🚀!终"));
}

#[test]
fn empty_delta_never_emits_or_disturbs_pending_deadline() {
    let mut acc = AcpTextAccumulator::new();
    let t0 = Instant::now();

    assert_eq!(acc.push("m1", "a", t0).emit.len(), 1);
    let buffered = acc.push("m1", "b", t0 + ms(10));
    assert!(buffered.emit.is_empty());
    assert_eq!(buffered.next_due, Some(t0 + ms(80)));

    assert_eq!(
        acc.push("m1", "", t0 + ms(20)),
        AcpPushOutcome {
            emit: Vec::new(),
            next_due: Some(t0 + ms(80)),
        }
    );
    assert_eq!(
        acc.push("m2", "", t0 + ms(25)),
        AcpPushOutcome {
            emit: Vec::new(),
            next_due: Some(t0 + ms(80)),
        }
    );
    assert_eq!(acc.text(&"m2"), None);
    assert_eq!(acc.text(&"m1"), Some("ab"));
}

#[test]
fn switching_keys_flushes_dirty_previous_delta_before_emitting_new_key() {
    let mut acc = AcpTextAccumulator::new();
    let t0 = Instant::now();

    assert_eq!(acc.push("m1", "A", t0).emit, vec![("m1", delta(0, "A"))]);
    assert!(acc.push("m1", "B", t0 + ms(10)).emit.is_empty());

    // 切换到新键 m2：先刷出 m1 脏增量切片，再以 leading-edge 发射 m2 首帧
    let switched = acc.push("m2", "X", t0 + ms(20));
    assert_eq!(
        switched,
        AcpPushOutcome {
            emit: vec![("m1", delta(1, "B")), ("m2", delta(0, "X"))],
            next_due: None,
        }
    );

    // m2 未到期且再次切回 m1（m1 在 t0+20ms 刚刷出）：仅刷 m2，m1 进入节流等待
    assert!(acc.push("m2", "Y", t0 + ms(30)).emit.is_empty());
    let switched_back = acc.push("m1", "C", t0 + ms(40));
    assert_eq!(
        switched_back,
        AcpPushOutcome {
            emit: vec![("m2", delta(1, "Y"))],
            next_due: Some(t0 + ms(100)),
        }
    );
    assert_eq!(acc.flush_all(t0 + ms(50)), vec![("m1", delta(2, "C"))]);
}

#[test]
fn flush_due_respects_boundary_and_flush_all_is_idempotent() {
    let mut acc = AcpTextAccumulator::with_interval(ms(50));
    let t0 = Instant::now();

    assert_eq!(acc.push("k1", "1", t0).emit.len(), 1);
    assert!(acc.push("k1", "a", t0 + ms(10)).emit.is_empty());

    assert_eq!(acc.flush_due(t0 + ms(49)), (Vec::new(), Some(t0 + ms(50))));
    assert_eq!(
        acc.flush_due(t0 + ms(50)),
        (vec![("k1", delta(1, "a"))], None)
    );
    assert_eq!(acc.flush_due(t0 + ms(50)), (Vec::new(), None));

    // 验证 flush_all 推进时钟并保持幂等
    acc.clear();
    assert_eq!(acc.push("k1", "p", t0).emit.len(), 1);
    assert!(acc.push("k1", "q", t0 + ms(10)).emit.is_empty());
    assert_eq!(acc.flush_all(t0 + ms(20)), vec![("k1", delta(1, "q"))]);
    assert!(acc.flush_all(t0 + ms(20)).is_empty());

    // flush_all 把 last_emit_at 推到 t0+20ms，因此 t0+30ms 再推处于 50ms 窗口内被缓冲
    let follow = acc.push("k1", "r", t0 + ms(30));
    assert!(follow.emit.is_empty());
    assert_eq!(follow.next_due, Some(t0 + ms(70)));
    assert_eq!(acc.flush_all(t0 + ms(70)), vec![("k1", delta(2, "r"))]);
}

#[test]
fn clear_and_clear_key_reset_text_and_window_state() {
    let mut acc = AcpTextAccumulator::new();
    let t0 = Instant::now();

    acc.push("k1", "hello", t0);
    acc.push("k1", "!", t0 + ms(10));
    assert_eq!(acc.next_deadline(), Some(t0 + ms(80)));

    acc.clear_key(&"k1");
    assert_eq!(acc.text(&"k1"), None);
    assert_eq!(acc.next_deadline(), None);
    assert_eq!(
        acc.push("k1", "fresh", t0 + ms(15)).emit,
        vec![("k1", delta(0, "fresh"))]
    );

    acc.push("k1", "2", t0 + ms(20));
    assert_eq!(acc.next_deadline(), Some(t0 + ms(95)));
    acc.clear();
    assert_eq!(acc.text(&"k1"), None);
    assert_eq!(acc.next_deadline(), None);
}
