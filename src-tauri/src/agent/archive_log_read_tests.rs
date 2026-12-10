use std::fs;

use super::{read_archive_snapshot_with_meta, ARCHIVE_LOG_READ_MAX_BYTES};

#[test]
fn missing_and_zero_max_bytes_boundary_cases() {
    let temp = tempfile::tempdir().expect("temp dir");
    let missing = temp.path().join("missing.log");
    assert_eq!(
        read_archive_snapshot_with_meta(&missing, ARCHIVE_LOG_READ_MAX_BYTES)
            .expect("missing archive"),
        (String::new(), false)
    );

    let empty = temp.path().join("empty.log");
    fs::write(&empty, b"").expect("write empty");
    assert_eq!(
        read_archive_snapshot_with_meta(&empty, 0).expect("empty with max_bytes=0"),
        (String::new(), false)
    );
    assert_eq!(
        read_archive_snapshot_with_meta(&empty, ARCHIVE_LOG_READ_MAX_BYTES)
            .expect("empty with default max_bytes"),
        (String::new(), false)
    );

    let non_empty = temp.path().join("non-empty.log");
    fs::write(&non_empty, b"{\"turn\":1}\n").expect("write non-empty");
    assert_eq!(
        read_archive_snapshot_with_meta(&non_empty, 0).expect("non-empty with max_bytes=0"),
        (String::new(), true)
    );

    // 目录路径应返回可读错误，由上层映射为 terminalSnapshotReadFailed。
    assert!(read_archive_snapshot_with_meta(temp.path(), ARCHIVE_LOG_READ_MAX_BYTES).is_err());
}

#[test]
fn reads_over_512kb_multiline_jsonl_completely_when_within_max_bytes() {
    let temp = tempfile::tempdir().expect("temp dir");
    let archive_path = temp.path().join("archive.log");

    let mut content = String::new();
    content.push_str("{\"turn\":1,\"role\":\"user\",\"text\":\"first-turn-marker\"}\n");
    let pad = "a".repeat(2_048);
    for idx in 2..360 {
        content.push_str(&format!(
            "{{\"turn\":{idx},\"role\":\"assistant\",\"text\":\"{pad}\"}}\n"
        ));
    }
    content.push_str("{\"turn\":360,\"role\":\"assistant\",\"text\":\"last-turn-marker\"}\n");
    assert!(
        content.len() > 512 * 1024,
        "fixture must exceed 512 KB, got {}",
        content.len()
    );
    assert!(content.len() < ARCHIVE_LOG_READ_MAX_BYTES);

    fs::write(&archive_path, content.as_bytes()).expect("write archive");
    let (snapshot, is_truncated) =
        read_archive_snapshot_with_meta(&archive_path, ARCHIVE_LOG_READ_MAX_BYTES)
            .expect("read archive");

    assert!(!is_truncated);
    assert_eq!(snapshot, content);
    assert!(snapshot.contains("first-turn-marker"));
    assert!(snapshot.contains("last-turn-marker"));
    for line in snapshot.lines() {
        serde_json::from_str::<serde_json::Value>(line).expect("valid json line");
    }
}

#[test]
fn truncates_over_max_bytes_aligned_to_utf8_and_full_json_line_boundary() {
    let temp = tempfile::tempdir().expect("temp dir");
    let archive_path = temp.path().join("oversized.log");

    let line1 = "{\"turn\":1,\"text\":\"早期轮次-中文\"}\n";
    let line2 = "{\"turn\":2,\"text\":\"boundary-中🚀-split-here\"}\n";
    let line3 = "{\"turn\":3,\"text\":\"complete-line-3-中文\"}\n";
    let line4 = "{\"turn\":4,\"text\":\"complete-line-4-🚀\"}\n";
    let full = format!("{line1}{line2}{line3}{line4}");
    fs::write(&archive_path, full.as_bytes()).expect("write oversized");

    // 精确定位到 line2 中 `'中'`（UTF-8 三字节）的第二个字节，确保既切在 UTF-8 续字节又切在 JSON 行中间。
    let cut_at = line1.len() + line2.find('中').expect("find zh in line2") + 1;
    let max_bytes = full.len() - cut_at;

    let (snapshot, is_truncated) =
        read_archive_snapshot_with_meta(&archive_path, max_bytes).expect("read truncated");

    assert!(is_truncated);
    assert_eq!(snapshot, format!("{line3}{line4}"));
    assert!(!snapshot.contains("split-here"));
    assert!(!snapshot.contains('\u{fffd}'));
    for line in snapshot.lines() {
        serde_json::from_str::<serde_json::Value>(line)
            .expect("every returned line must be valid JSON");
    }
}

#[test]
fn truncates_without_later_newline_keeps_utf8_aligned_slice() {
    let temp = tempfile::tempdir().expect("temp dir");
    let single_trailing_nl = temp.path().join("single-line-nl.log");
    let body = format!("前缀汉字🚀{}", "x".repeat(120));
    let full_nl = format!("{body}\n");
    fs::write(&single_trailing_nl, full_nl.as_bytes()).expect("write single line");

    let emoji_offset = full_nl.find('🚀').expect("find emoji");
    // 切在 4 字节 emoji 的第 2 个字节，且后续唯一的 `\n` 就在最末尾（newline_pos + 1 == slice.len()）。
    let cut_at = emoji_offset + 1;
    let max_bytes = full_nl.len() - cut_at;

    let (snapshot, is_truncated) =
        read_archive_snapshot_with_meta(&single_trailing_nl, max_bytes).expect("read single line");

    assert!(is_truncated);
    assert_eq!(snapshot, format!("{}\n", "x".repeat(120)));

    let no_nl = temp.path().join("no-nl.log");
    let raw = "汉字🚀tail";
    fs::write(&no_nl, raw.as_bytes()).expect("write no nl");
    let raw_emoji_offset = raw.find('🚀').expect("find emoji");
    let (no_nl_snapshot, no_nl_truncated) =
        read_archive_snapshot_with_meta(&no_nl, raw.len() - (raw_emoji_offset + 1))
            .expect("read no nl");
    assert!(no_nl_truncated);
    assert_eq!(no_nl_snapshot, "tail");

    // max_bytes=1 探活读取严格不超过 1 字节。
    let (probe_snapshot, probe_truncated) =
        read_archive_snapshot_with_meta(&single_trailing_nl, 1).expect("read 1 byte");
    assert!(probe_truncated);
    assert!(probe_snapshot.len() <= 1);
}
