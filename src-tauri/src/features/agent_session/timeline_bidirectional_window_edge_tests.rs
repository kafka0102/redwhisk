use std::fs;
use std::io::Write;
use std::path::Path;

use super::timeline_bidirectional_window_tests::{
    model, msg, msg_ids, roster, shell_tool, write_events,
};
use crate::features::agent_session::lifecycle::read_timeline_for_session_with_options;
use crate::features::agent_session::session_log_chunked_gzip::with_atomic_chunked_gzip_writer;
use crate::features::agent_session::session_log_gzip::write_gzip_atomic;
use crate::features::agent_session::session_log_window::take_last_prefix_probe_bytes;
use crate::features::agent_session::timeline_filter::{
    TimelineQueryOptions, PREFIX_COLD_SCAN_TAIL_BUDGET_BYTES, PREFIX_HEADER_PROBE_BYTES,
    TIMELINE_PAGE_MAX_BYTES, TIMELINE_PAGE_MAX_ITEMS,
};
use crate::features::agent_session::timeline_window_replay::{
    read_timeline_window, TimelineWindowMode,
};
use crate::types::agent_session::{
    AgentSessionAttention, AgentSessionKind, AgentSessionRecord, AgentSessionStatus, WorkspaceMode,
    WorktreeOwner,
};
use crate::types::agent_session_stream::SubagentRosterStatus;
use crate::types::agent_session_timeline::TimelineViewScope;

fn sample_session(path: &Path, status: AgentSessionStatus) -> AgentSessionRecord {
    AgentSessionRecord {
        id: 644,
        number: 644,
        project_id: 1,
        issue_id: Some(644),
        title: Some("bidirectional".to_string()),
        agent_profile_id: 1,
        workflow_skill_name: None,
        provider_session_id: Some("root-thr".to_string()),
        status,
        attention: AgentSessionAttention::None,
        working_dir: "/tmp/redwhisk".to_string(),
        command_snapshot: String::new(),
        prompt_snapshot: String::new(),
        display_mode: "json".to_string(),
        workspace_mode: WorkspaceMode::CurrentBranch,
        target_branch: None,
        workspace_branch: None,
        workspace_path: None,
        origin_branch: None,
        worktree_owner: WorktreeOwner::External,
        worktree_root_path: None,
        worktree_setup_command: None,
        log_path: path.to_string_lossy().to_string(),
        runtime_log_path: None,
        latest_output: None,
        last_active_at: 1,
        started_at: 1,
        closed_at: None,
        session_kind: AgentSessionKind::SingleExecution,
        parent_session_id: None,
        workflow_run_node_id: None,
    }
}

#[test]
fn budgets_and_bidirectional_paging_stitch_cleanly_on_plain_and_gzip_logs() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("runtime/project-1/page.jsonl");
    let events: Vec<_> = (0..(TIMELINE_PAGE_MAX_ITEMS + 20))
        .map(|i| msg((i + 1) as u64, &format!("m-{i}"), "hi", None))
        .collect();
    let offs = write_events(&p, &events);
    let (p1, r1) = read_timeline_window(
        &p,
        TimelineWindowMode::Open,
        &TimelineQueryOptions::default(),
        false,
        true,
    )
    .unwrap();
    assert!(!r1 && p1.items.len() == TIMELINE_PAGE_MAX_ITEMS && p1.has_earlier && !p1.has_later);
    assert_eq!(msg_ids(&p1.items)[0], "m-20");
    let (p0, r0) = read_timeline_window(
        &p,
        TimelineWindowMode::Before(p1.window_start_offset.unwrap()),
        &TimelineQueryOptions::default(),
        false,
        true,
    )
    .unwrap();
    assert!(!r0 && p0.items.len() == 20 && !p0.has_earlier && p0.has_later);
    let p0_end = p0.items.iter().filter_map(|e| e.log_offset).max().unwrap();
    let (p1_again, _) = read_timeline_window(
        &p,
        TimelineWindowMode::After(p0_end),
        &TimelineQueryOptions::default(),
        false,
        true,
    )
    .unwrap();
    assert_eq!(msg_ids(&p1_again.items), msg_ids(&p1.items));
    assert!(p1_again.has_earlier && !p1_again.has_later);
    let (_, bad_after) = read_timeline_window(
        &p,
        TimelineWindowMode::After(offs[0] + 3),
        &TimelineQueryOptions::default(),
        false,
        true,
    )
    .unwrap();
    assert!(bad_after);

    let tool_p = dir.path().join("runtime/project-1/tools.jsonl");
    let tools: Vec<_> = (0..60)
        .map(|i| shell_tool(i + 1, &format!("c-{i}"), "ls", "ok", None))
        .collect();
    write_events(&tool_p, &tools);
    let (th, _) = read_timeline_window(
        &tool_p,
        TimelineWindowMode::Open,
        &TimelineQueryOptions::default(),
        false,
        true,
    )
    .unwrap();
    assert_eq!(th.items.len(), 60);
    assert!(!th.has_earlier && !th.has_later);

    let big_one = dir.path().join("runtime/project-1/huge-one.jsonl");
    write_events(
        &big_one,
        &[
            msg(1, "old", "a", None),
            msg(
                2,
                "huge",
                &"h".repeat(TIMELINE_PAGE_MAX_BYTES as usize + 1024),
                None,
            ),
        ],
    );
    let (bh, _) = read_timeline_window(
        &big_one,
        TimelineWindowMode::Open,
        &TimelineQueryOptions::default(),
        false,
        true,
    )
    .unwrap();
    assert_eq!(msg_ids(&bh.items), vec!["huge"]);
    assert!(bh.has_earlier);

    let raw = fs::read(&p).unwrap();
    let chunked_gz = dir.path().join("archive/project-1/chunked.jsonl.gz");
    with_atomic_chunked_gzip_writer(&chunked_gz, |e| e, |w| w.write_all(&raw)).unwrap();
    let (ch, _) = read_timeline_window(
        &chunked_gz,
        TimelineWindowMode::Open,
        &TimelineQueryOptions::default(),
        true,
        false,
    )
    .unwrap();
    assert_eq!(ch.log_size_bytes, Some(raw.len() as u64));
    assert_eq!(ch.items.len(), TIMELINE_PAGE_MAX_ITEMS);

    let legacy_gz = dir.path().join("archive/project-1/legacy.jsonl.gz");
    write_gzip_atomic(&legacy_gz, &raw).unwrap();
    let (lh, _) = read_timeline_window(
        &legacy_gz,
        TimelineWindowMode::Open,
        &TimelineQueryOptions::default(),
        true,
        false,
    )
    .unwrap();
    assert!(lh.log_size_bytes.is_some());
    assert_eq!(lh.items.len(), TIMELINE_PAGE_MAX_ITEMS);
    assert!(lh.has_earlier);
}

#[test]
fn prefix_scan_is_skipped_for_archive_and_capped_for_running_and_observe_never_appends() {
    let dir = tempfile::tempdir().unwrap();
    let arc = dir.path().join("archive/project-1/big-arc.jsonl");
    let events = vec![
        model(1, "m-head"),
        msg(2, "pad", &"x".repeat(5 * 1024 * 1024), None),
        msg(3, "tail", "end", None),
        roster(4, 40, "sub-orphan", SubagentRosterStatus::Running),
    ];
    write_events(&arc, &events);
    let arc_opts = TimelineQueryOptions {
        view_scope: TimelineViewScope::Main,
        max_items: 1,
        ..TimelineQueryOptions::default()
    };
    let (ah, _) =
        read_timeline_window(&arc, TimelineWindowMode::Open, &arc_opts, true, false).unwrap();
    let probed = take_last_prefix_probe_bytes();
    assert!(probed <= PREFIX_HEADER_PROBE_BYTES + PREFIX_COLD_SCAN_TAIL_BUDGET_BYTES);
    assert_eq!(ah.model.as_deref(), Some("m-head"));

    let before = fs::read(&arc).unwrap();
    let session = sample_session(&arc, AgentSessionStatus::Closed);
    let res =
        read_timeline_for_session_with_options(&session, None, None, None, None, &arc_opts, None)
            .unwrap();
    assert_eq!(
        fs::read(&arc).unwrap(),
        before,
        "observe must not append to closed/archive log"
    );
    assert_eq!(
        res.subagent_summaries[0].status,
        SubagentRosterStatus::Ended
    );

    let rt = dir.path().join("runtime/project-1/big-rt.jsonl");
    let rt_events = vec![
        model(1, "m-rt-head"),
        msg(2, "pad", &"y".repeat(5 * 1024 * 1024), None),
        msg(3, "tail", "end", None),
    ];
    write_events(&rt, &rt_events);
    let _ = read_timeline_window(&rt, TimelineWindowMode::Open, &arc_opts, false, true).unwrap();
    let rt_probed = take_last_prefix_probe_bytes();
    assert!(rt_probed <= PREFIX_HEADER_PROBE_BYTES + PREFIX_COLD_SCAN_TAIL_BUDGET_BYTES);
}

#[test]
#[ignore]
fn bench_real_issue_493_session_517_archive_readonly() {
    let src_env =
        std::env::var_os("BENCH_ARCHIVE_PATH").expect("set BENCH_ARCHIVE_PATH to archive file");
    let src = Path::new(&src_env);
    assert!(src.exists(), "archive source missing: {}", src.display());
    let opts = TimelineQueryOptions {
        view_scope: TimelineViewScope::Main,
        ..TimelineQueryOptions::default()
    };
    let report = |label: &str, path: &Path| {
        let t0 = std::time::Instant::now();
        let (h, reset) = read_timeline_window(path, TimelineWindowMode::Open, &opts, true, false)
            .expect("readonly open");
        let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
        let reasoning_count = h
            .items
            .iter()
            .filter(|e| {
                matches!(
                    e.item,
                    crate::types::agent_session_stream::AgentTimelineItem::Reasoning { .. }
                )
            })
            .count();
        let json_bytes = serde_json::to_vec(&h.items).map_or(0, |v| v.len());
        println!(
            "BENCH[{label}] file_bytes={} elapsed_ms={elapsed_ms:.2} reset={reset} items={} reasoning={reasoning_count} json_bytes={} summaries={} has_earlier={} has_later={} reasoning_omitted={} log_size_bytes={:?}",
            fs::metadata(path).map_or(0, |m| m.len()),
            h.items.len(),
            json_bytes,
            h.subagent_summaries.len(),
            h.has_earlier,
            h.has_later,
            h.reasoning_omitted,
            h.log_size_bytes
        );
    };
    if !crate::features::agent_session::session_log_gzip::is_gzip_log_path(src) {
        report("plain-src", src);
        return;
    }
    report("legacy-gz-src", src);
    let tmp = tempfile::tempdir().expect("tempdir");
    let tmp_plain = tmp.path().join("archive/project-8/s517.jsonl");
    fs::create_dir_all(tmp_plain.parent().unwrap()).unwrap();
    let mut reader =
        crate::features::agent_session::session_log_gzip::open_session_log_reader(src).unwrap();
    let mut out = fs::File::create(&tmp_plain).unwrap();
    std::io::copy(&mut reader, &mut out).unwrap();
    drop(out);
    report("decompressed-plain-894mb", &tmp_plain);
    let tmp_chunked = tmp.path().join("archive/project-8/s517-chunked.jsonl.gz");
    let mut reader2 = fs::File::open(&tmp_plain).unwrap();
    with_atomic_chunked_gzip_writer(
        &tmp_chunked,
        |e| e,
        |w| std::io::copy(&mut reader2, w).map(|_| ()),
    )
    .unwrap();
    report("chunked-gz", &tmp_chunked);
}
