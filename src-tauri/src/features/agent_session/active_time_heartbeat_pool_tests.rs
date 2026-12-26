use tempfile::TempDir;

use super::{run_active_time_heartbeat_tick_in_data_dir, HeartbeatTickContext};
use crate::db::connection::{pool_stats_for_dir, reset_pool_stats_for_dir, DatabaseConfig};
use crate::features::agent_session::tui_antigravity_turn_sync::AntigravityTuiTurnSync;
use crate::features::agent_session::tui_session_metrics_sync::TuiSessionMetricsSync;
use crate::local_data_service::LocalDataService;

#[test]
fn heartbeat_tick_skips_uninitialized_dir_without_creating_db() {
    let dir = TempDir::new().expect("temp dir");
    let mut agy_sync = AntigravityTuiTurnSync::new();
    let mut metrics_sync = TuiSessionMetricsSync::new();
    let mut context = HeartbeatTickContext {
        data_dir: dir.path(),
        antigravity_summaries_db: None,
        codex_home: None,
        antigravity_turn_sync: &mut agy_sync,
        tui_metrics_sync: &mut metrics_sync,
    };

    run_active_time_heartbeat_tick_in_data_dir(&mut context, 5_000, 1_000_000, |_, _, _| {
        panic!("uninitialized tick must not emit")
    });

    assert!(
        !DatabaseConfig::new(dir.path()).path().exists(),
        "heartbeat tick must skip uninitialized dir without creating database file"
    );
    let stats = pool_stats_for_dir(dir.path());
    assert_eq!(stats.cold_opens, 0);
    assert_eq!(stats.pool_hits, 0);
}

#[test]
fn heartbeat_tick_reuses_connection_pool_across_consecutive_ticks() {
    let dir = TempDir::new().expect("temp dir");
    LocalDataService::new()
        .initialize(dir.path())
        .expect("initialize local data");
    reset_pool_stats_for_dir(dir.path());

    let mut agy_sync = AntigravityTuiTurnSync::new();
    let mut metrics_sync = TuiSessionMetricsSync::new();
    let mut context = HeartbeatTickContext {
        data_dir: dir.path(),
        antigravity_summaries_db: None,
        codex_home: None,
        antigravity_turn_sync: &mut agy_sync,
        tui_metrics_sync: &mut metrics_sync,
    };

    run_active_time_heartbeat_tick_in_data_dir(&mut context, 5_000, 1_000_000, |_, _, _| {});
    let after_first = pool_stats_for_dir(dir.path());
    assert_eq!(after_first.cold_opens, 1);
    assert_eq!(after_first.returns, 1);

    run_active_time_heartbeat_tick_in_data_dir(&mut context, 5_000, 1_005_000, |_, _, _| {});
    let after_second = pool_stats_for_dir(dir.path());
    assert_eq!(after_second.cold_opens, after_first.cold_opens);
    assert_eq!(after_second.pool_hits, 1);
    assert_eq!(after_second.returns, 2);
}
