// Agent session 业务纵切：原 core/agent_session_service + session_workspace_service +
// commands/agent_session_commands + session_monitor_commands + session_workspace_commands。
// 详见 docs/architecture-design/backend-feature-first-refactor.md §四.1 与 ADR-0013。

mod active_time;
pub mod active_time_heartbeat;
mod antigravity_session_id_capture;
mod antigravity_tui_archive;
mod archive_rollback_guard;
pub mod async_archive;
mod attachment_storage;
pub mod attention_commands;
pub mod attention_hub;
pub(crate) mod cancel_turn;
mod claude_tui_archive;
mod claude_tui_session_id;
mod codex_session_id_capture;
mod codex_session_log;
mod codex_tui_archive;
mod command_snapshot;
mod display_mode_switch;
mod display_mode_switch_backfill;
mod display_mode_switch_relaunch;
pub(crate) use display_mode_switch::NativeSessionHomes;
pub mod commands;
mod content_search;
mod cross_project_list;
mod grok_session_id_capture;
mod grok_tui_archive;
pub(crate) mod hibernation_reaper;
mod issue_activity;
mod issue_sessions;
pub mod issue_sessions_commands;
mod launch;
mod launch_preference;
pub mod launch_preference_commands;
pub(crate) mod lifecycle;
mod log_path;
mod log_path_lexical;
mod multi_session_launch;
mod opencode_session_id_capture;
mod opencode_tui_archive;
mod original_session;
pub mod original_session_commands;
mod service;
mod session_image_dimensions;
mod session_image_preview;
mod session_log_archive;
mod session_log_archive_filter;
mod session_log_assistant;
pub mod session_log_chunked_gzip;
pub mod session_log_gc;
mod session_log_gzip;
mod session_log_gzip_window;
mod session_log_latest_output;
mod session_log_line;
mod session_log_lookup;
mod session_log_tail;
pub(crate) mod session_log_window;
pub mod session_monitor_commands;
mod seven_stage_resume;
mod skill_materialization;
pub mod skill_materialization_commands;
mod skill_materialization_launch;
mod skill_usage;
pub mod slash_command_commands;
pub mod standalone_commands;
mod standalone_complete;
mod standalone_complete_archive;
pub mod standalone_complete_commands;
mod standalone_complete_git;
mod standalone_complete_progress;
mod standalone_delete;
mod standalone_launch;
mod standalone_prepare;
mod start_progress;
mod startup_model;
mod startup_model_display;
pub(crate) mod steer_command;
mod storage_cleanup;
mod terminal_archive_clean;
mod terminal_archive_render;
pub mod termination_hooks;
pub(crate) mod timeline;
pub mod timeline_compact;
pub(crate) mod timeline_filter;
pub(crate) mod timeline_window_replay;
pub(crate) mod transparent_wake;
mod tui_antigravity_question;
mod tui_antigravity_turn_sync;
mod tui_hook_dispatch;
mod tui_hook_env;
mod tui_hook_install;
mod tui_hook_settings;
mod tui_hook_socket;
pub use tui_hook_dispatch::run_tui_hook_command_from_process;
pub(crate) use tui_hook_dispatch::spawn_tui_hook_listener;
#[cfg(test)]
pub(crate) use tui_hook_install::parse_codex_hooks_feature;
pub(crate) use tui_hook_install::{query_codex_hooks_feature, CodexHooksFeature};
pub(crate) use tui_hook_settings::{
    apply_tui_hook_registration, channel_unavailable_error,
    detect_tui_hook_registration_with_feature, enable_codex_hooks_feature_file,
    uninstall_tui_hook_registration, upgrade_stale_tui_hook_files, TuiHookAgentKind,
    TuiHookRegistrationStatus,
};
pub(crate) use tui_hook_socket::{
    remove_owned_socket_file as remove_owned_tui_hook_socket_file, tui_hook_socket_path,
    TuiHookSocketIdentity,
};
mod tui_hook_turn;
mod tui_provider_session_capture;
mod tui_session_metrics_sync;
mod tui_terminal;
pub mod tui_terminal_commands;
mod validation;
pub(crate) mod workflow_launch;
mod workspace;
mod workspace_checkout_filter;
mod workspace_checkout_ops;
pub mod workspace_commands;
mod workspace_commit_avatars;
mod workspace_commit_avatars_github;
mod workspace_commit_avatars_gitlab;
mod workspace_commit_history;
mod workspace_diff;
mod workspace_diff_commit;
mod workspace_diff_preview;
mod workspace_file_stat;
pub mod workspace_file_stat_commands;
mod workspace_github;
mod workspace_merge_ops;
mod workspace_path_ops;
mod workspace_path_transfer;
mod workspace_preview;
mod workspace_remote_ops;
mod workspace_remote_progress;
mod workspace_status;
pub(crate) mod worktree_cleanup_gate;
mod worktree_setup;

pub(crate) use crate::agent_skill::materialization::rollback_session_materialization;
pub(crate) use archive_rollback_guard::ArchiveRollbackGuard;
#[cfg(test)]
pub use async_archive::build_issue_plain_archive_path;
pub(crate) use async_archive::rollback_staged_or_temp_archive;
pub use async_archive::{
    enqueue_async_json_archive_compression, enqueue_async_json_archives_for_sessions,
    stage_json_session_archive_sync, stage_or_build_issue_session_archive,
};
pub(crate) use codex_session_id_capture::resolve_codex_home;
pub use codex_tui_archive::TuiSessionLogSource;
#[cfg(test)]
pub(crate) use grok_tui_archive::TuiArchiveSource;
pub use hibernation_reaper::SessionHibernationWorkerHandle;
#[cfg(test)]
pub(crate) use log_path::{build_issue_archive_log_path, build_issue_session_archive};
pub use log_path::{
    build_standalone_archive_log_path, build_standalone_session_archive,
    purge_legacy_replay_log_dir, IssueSessionArchive,
};
pub(crate) use log_path::{
    is_archived_issue_log_path, remove_project_storage_dirs, remove_session_attachments_dir,
    remove_session_log_file,
};
pub(crate) use service::agent_session_error_to_command_error;
#[cfg(test)]
pub(crate) use service::spawn_agent_process;
pub use service::AgentSessionService;
pub(crate) use service::IssueSessionStartProgressSink;
pub use session_log_gzip::{
    compress_plain_archive_to_gzip_keep_source, for_each_gzip_tool_call_window_with_meta_until,
    GzipWindowScanMeta,
};
pub(crate) use session_log_lookup::{
    read_assistant_texts_for_turn, read_last_assistant_text, read_timeline_item_at_log_offset,
};
pub use storage_cleanup::cleanup_replaced_runtime_log;
pub(crate) use storage_cleanup::{
    cleanup_backlog_session_storage, cleanup_completed_session_storage,
    cleanup_pruned_sessions_disk_storage, prune_active_projects_in_data_dir,
    remove_managed_session_log_file,
};
pub(crate) use timeline::close_running_subagents_in_log;
#[cfg(test)]
pub(crate) use timeline::read_timeline_from_log_path_since;
pub(crate) use tui_provider_session_capture::prepare_tui_archive_source_with_backfill;

pub(super) fn register_replacing(
    registry: &crate::agent::session_registry::AgentSessionRegistry,
    project_id: i64,
    session_id: i64,
    handle: std::sync::Arc<dyn crate::agent::session_handle::AgentSessionHandle>,
) {
    if let Some(previous) = registry.register(project_id, session_id, handle) {
        previous.shutdown();
    }
    hibernation_reaper::notify_active_hibernation_workers();
}

#[cfg(test)]
mod archive_rollback_guard_tests;
#[cfg(test)]
mod async_archive_filter_tests;
#[cfg(test)]
mod async_archive_gc_tests;
#[cfg(test)]
mod async_archive_race_rollback_tests;
#[cfg(test)]
mod async_archive_tests;
#[cfg(test)]
mod attention_hub_tests;
#[cfg(test)]
mod claude_tui_archive_tests;
#[cfg(test)]
mod claude_tui_launch_tests;
#[cfg(test)]
mod claude_tui_session_id_tests;
#[cfg(test)]
mod cross_project_list_readonly_tests;
#[cfg(test)]
mod cross_project_list_tests;
#[cfg(test)]
mod issue_activity_skill_tests;
#[cfg(test)]
mod issue_activity_tests;
#[cfg(test)]
mod issue_sessions_edge_tests;
#[cfg(test)]
mod issue_sessions_tests;
#[cfg(test)]
mod list_perf_tests;
#[cfg(test)]
mod list_status_perf_tests;
#[cfg(test)]
mod multi_session_launch_tests;
#[cfg(test)]
mod multi_session_rollback_tests;
#[cfg(test)]
mod multi_session_worktree_reuse_tests;
#[cfg(test)]
mod opencode_session_id_capture_tests;
#[cfg(test)]
mod original_session_list_fields_tests;
#[cfg(test)]
mod original_session_standalone_tests;
#[cfg(test)]
mod original_session_tests;
#[cfg(test)]
mod planning_launch_tests;
#[cfg(test)]
mod reopen_start_progress_tests;
#[cfg(test)]
mod session_log_archive_branch_tests;
#[cfg(test)]
mod session_log_archive_coalesce_tests;
#[cfg(test)]
mod session_log_archive_lossless_tests;
#[cfg(test)]
mod session_log_archive_replay_tests;
#[cfg(test)]
mod session_log_chunked_gzip_tests;
#[cfg(test)]
mod session_log_gc_tests;
#[cfg(test)]
mod session_log_gc_throttle_tests;
#[cfg(test)]
mod session_log_gzip_replay_tests;
#[cfg(test)]
mod session_log_gzip_tests;
#[cfg(test)]
mod session_log_gzip_window_tests;
#[cfg(test)]
mod session_log_latest_output_tests;
#[cfg(test)]
mod seven_stage_session_tests;
#[cfg(test)]
mod skill_materialization_lifecycle_tests;
#[cfg(test)]
mod skill_materialization_reconcile_tests;
#[cfg(test)]
mod skill_materialization_tests;
#[cfg(test)]
mod skill_usage_tests;
#[cfg(test)]
mod slash_command_commands_edge_tests;
#[cfg(test)]
mod slash_command_commands_tests;
#[cfg(test)]
mod standalone_complete_branch_tests;
#[cfg(test)]
mod standalone_complete_dirty_tests;
#[cfg(test)]
mod standalone_complete_external_tests;
#[cfg(test)]
mod standalone_complete_no_commit_guards_tests;
#[cfg(test)]
mod standalone_complete_no_commit_tests;
#[cfg(test)]
mod standalone_complete_path_tests;
#[cfg(test)]
mod standalone_complete_progress_edge_tests;
#[cfg(test)]
mod standalone_complete_progress_tests;
#[cfg(test)]
mod standalone_complete_test_support;
#[cfg(test)]
mod standalone_complete_tests;
#[cfg(test)]
mod standalone_complete_worktree_tests;
#[cfg(test)]
mod standalone_launch_progress_tests;
#[cfg(test)]
mod standalone_resume_tests;
#[cfg(test)]
#[path = "standalone_tui_attachments_tests.rs"]
mod standalone_tui_attachments;
#[cfg(test)]
mod start_progress_tests;
#[cfg(test)]
mod storage_prune_throttle_tests;
#[cfg(test)]
mod structured_starting_race_tests;
#[cfg(test)]
mod timeline_bidirectional_window_edge_tests;
#[cfg(test)]
mod timeline_bidirectional_window_guard_tests;
#[cfg(test)]
mod timeline_bidirectional_window_tests;
#[cfg(test)]
#[path = "timeline_capped_prefix_state_tests.rs"]
mod timeline_capped_prefix_state_tests;
#[cfg(test)]
mod timeline_cursor_tests;
#[cfg(test)]
mod timeline_earlier_tests;
#[cfg(test)]
mod timeline_incremental_edge_tests;
#[cfg(test)]
mod timeline_incremental_tests;
#[cfg(test)]
mod timeline_orphan_subagents_tests;
#[cfg(test)]
mod timeline_replay_subagent_tests;
#[cfg(test)]
mod timeline_replay_tests;
#[cfg(test)]
mod timeline_roster_window_tests;
#[cfg(test)]
mod timeline_tests;
#[cfg(test)]
mod timeline_window_accuracy_tests;
#[cfg(test)]
mod tui_antigravity_question_sync_tests;
#[cfg(test)]
mod tui_antigravity_question_tests;
#[cfg(test)]
mod tui_antigravity_running_ask_sync_tests;
#[cfg(test)]
mod tui_antigravity_turn_sync_tests;
#[cfg(test)]
mod tui_archive_backfill_tests;
#[cfg(test)]
mod tui_archive_isolation_tests;
#[cfg(test)]
mod tui_archive_jsonl_tolerance_tests;
#[cfg(test)]
mod tui_hook_antigravity_tests;
#[cfg(test)]
mod tui_hook_env_tests;
#[cfg(test)]
mod tui_hook_install_tests;
#[cfg(test)]
mod tui_hook_settings_tests;
#[cfg(test)]
mod tui_hook_socket_tests;
#[cfg(test)]
mod tui_hook_turn_fallback_tests;
#[cfg(test)]
pub(crate) mod tui_hook_turn_tests;
#[cfg(test)]
mod tui_resume_skill_rebuild_tests;
#[cfg(test)]
mod tui_start_tests;
#[cfg(test)]
mod workflow_launch_edge_tests;
#[cfg(test)]
mod workflow_launch_tests;
#[cfg(test)]
mod workspace_cleanup_changes_tests;
#[cfg(test)]
mod workspace_commit_avatars_github_tests;
#[cfg(test)]
mod workspace_commit_avatars_gitlab_tests;
#[cfg(test)]
mod workspace_commit_avatars_tests;
#[cfg(test)]
mod workspace_remote_progress_service_tests;
#[cfg(test)]
mod workspace_remote_progress_tests;
#[cfg(test)]
mod workspace_status_v2_tests;
#[cfg(test)]
mod workspace_worktree_cache_tests;
#[cfg(test)]
mod worktree_refcount_cleanup_tests;
#[cfg(test)]
mod worktree_skill_cleanup_tests;
