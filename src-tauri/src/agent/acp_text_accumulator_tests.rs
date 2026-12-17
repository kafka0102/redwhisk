use std::time::{Duration, Instant};

use super::{AcpPushOutcome, AcpTextAccumulator, DEFAULT_ACP_TEXT_FLUSH_INTERVAL};

fn ms(value: u64) -> Duration {
    Duration::from_millis(value)
}

#[test]
fn leading_edge_emits_first_chunk_buffers_window_and_flushes_at_deadline() {
    assert_eq!(DEFAULT_ACP_TEXT_FLUSH_INTERVAL, ms(80));
    let mut acc = AcpTextAccumulator::new();
    let t0 = Instant::now();

    assert_eq!(
        acc.push("m1", "a", t0),
        AcpPushOutcome {
            emit: vec![("m1", "a".to_string())],
            next_due: None,
        }
    );

    for _ in 0..500 {
        let out = acc.push("m1", "b", t0 + ms(10));
        assert!(out.emit.is_empty());
        assert_eq!(out.next_due, Some(t0 + ms(80)));
    }
    let expected = format!("a{}", "b".repeat(500));
    assert_eq!(acc.text(&"m1"), Some(expected.as_str()));
    assert_eq!(acc.next_deadline(), Some(t0 + ms(80)));

    assert_eq!(acc.flush_due(t0 + ms(79)), (Vec::new(), Some(t0 + ms(80))));
    assert_eq!(
        acc.flush_due(t0 + ms(80)),
        (vec![("m1", expected.clone())], None)
    );
    assert_eq!(acc.flush_due(t0 + ms(80)), (Vec::new(), None));
    assert_eq!(acc.next_deadline(), None);

    let after = format!("{expected}z");
    assert_eq!(
        acc.push("m1", "z", t0 + ms(160)),
        AcpPushOutcome {
            emit: vec![("m1", after)],
            next_due: None,
        }
    );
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
fn switching_keys_flushes_dirty_previous_key_before_emitting_new_key() {
    let mut acc = AcpTextAccumulator::new();
    let t0 = Instant::now();

    assert_eq!(acc.push("m1", "A", t0).emit, vec![("m1", "A".to_string())]);
    assert!(acc.push("m1", "B", t0 + ms(10)).emit.is_empty());

    // 切换到新键 m2：先刷出 m1 脏缓冲，再以 leading-edge 发射 m2 首帧
    let switched = acc.push("m2", "X", t0 + ms(20));
    assert_eq!(
        switched,
        AcpPushOutcome {
            emit: vec![("m1", "AB".to_string()), ("m2", "X".to_string())],
            next_due: None,
        }
    );

    // m2 未到期且再次切回 m1（m1 在 t0+20ms 刚刷出）：仅刷 m2，m1 进入节流等待
    assert!(acc.push("m2", "Y", t0 + ms(30)).emit.is_empty());
    let switched_back = acc.push("m1", "C", t0 + ms(40));
    assert_eq!(
        switched_back,
        AcpPushOutcome {
            emit: vec![("m2", "XY".to_string())],
            next_due: Some(t0 + ms(100)),
        }
    );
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
        (vec![("k1", "1a".to_string())], None)
    );
    assert_eq!(acc.flush_due(t0 + ms(50)), (Vec::new(), None));

    // 验证 flush_all 推进时钟并保持幂等
    acc.clear();
    assert_eq!(acc.push("k1", "p", t0).emit.len(), 1);
    assert!(acc.push("k1", "q", t0 + ms(10)).emit.is_empty());
    assert_eq!(acc.flush_all(t0 + ms(20)), vec![("k1", "pq".to_string())]);
    assert!(acc.flush_all(t0 + ms(20)).is_empty());

    // flush_all 把 last_emit_at 推到 t0+20ms，因此 t0+30ms 再推处于 50ms 窗口内被缓冲
    let follow = acc.push("k1", "r", t0 + ms(30));
    assert!(follow.emit.is_empty());
    assert_eq!(follow.next_due, Some(t0 + ms(70)));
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
        vec![("k1", "fresh".to_string())]
    );

    acc.push("k1", "2", t0 + ms(20));
    assert_eq!(acc.next_deadline(), Some(t0 + ms(95)));
    acc.clear();
    assert_eq!(acc.text(&"k1"), None);
    assert_eq!(acc.next_deadline(), None);
}
