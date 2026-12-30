mod archive;
mod attachment;
mod attachment_draft_cleanup;
pub mod child_issue_commands;
pub mod child_issue_service;
pub mod commands;
pub mod comment_commands;
pub mod completion;
mod completion_comment;
mod cross_project_board;
mod delete_issue_progress;
mod delete_progress;
pub(crate) mod delivery_sync;
mod detail_read;
pub(crate) mod github_issue_mirror;
pub mod host_attachment;
mod host_attachment_body;
pub mod link_commands;
mod link_existing_service;
mod link_publish_service;
mod link_service;
mod link_service_helpers;
pub(crate) mod multica;
mod outbox_ops;
mod outbox_queue;
mod outbox_state_ops;
mod outbox_tracker;
pub(crate) mod outbox_worker;
pub(crate) mod progress_card;
pub(crate) mod progress_sync;
pub mod query_commands;
mod remote_avatar_url;
pub(crate) mod remote_create;
mod remote_label_attach;
mod remote_timeline;
mod remote_timeline_sync;
mod remote_update;
mod service;
mod session_runtime_cleanup;
mod stage_transition;
mod stage_transition_execution;
mod stage_transition_sessions;
mod sync_delete_host;
mod sync_service;
mod time;
pub mod unavailable_recovery;
mod validation;

#[cfg(test)]
mod antigravity_tui_archive_tests;
#[cfg(test)]
mod attachment_draft_cleanup_tests;
#[cfg(test)]
mod attachment_same_name_tests;
#[cfg(test)]
mod backlog_and_complete_cleanup_tests;
#[cfg(test)]
mod child_issue_service_tests;
#[cfg(test)]
mod complete_attachment_cleanup_tests;
#[cfg(test)]
mod host_attachment_fixture;
#[cfg(test)]
mod host_attachment_test;
#[cfg(test)]
mod host_attachment_upload_test;
#[cfg(test)]
mod remote_create_test;
#[cfg(test)]
mod remote_created_at_immutability_tests;
#[cfg(test)]
mod remote_created_at_tests;
#[cfg(test)]
mod remote_update_test_support;
#[cfg(test)]
mod remote_update_tests;
#[cfg(test)]
mod sync_delete_host_test;

#[cfg(test)]
mod closed_unmerged_reopen_tests;
#[cfg(test)]
mod remote_closed_single_paths_tests;

#[cfg(test)]
mod cross_project_board_tests;

#[cfg(test)]
mod delete_cleanup_tests;
#[cfg(test)]
mod delete_issue_progress_tests;
#[cfg(test)]
mod delete_progress_tests;

#[cfg(test)]
mod issue_activity_negative_tests;

#[cfg(test)]
mod issue_activity_tests;
#[cfg(test)]
mod issue_label_links_tests;
#[cfg(test)]
mod link_commands_mirror_writeback_tests;
#[cfg(test)]
mod link_commands_recovery_tests;
#[cfg(test)]
mod link_commands_tests;
#[cfg(test)]
mod link_commands_writeback_tests;
#[cfg(test)]
mod local_create_tests;
#[cfg(test)]
mod multi_session_completion_cleanup_tests;
#[cfg(test)]
mod multi_session_stage_cleanup_tests;
#[cfg(test)]
mod outbox_recovery_tests;
#[cfg(test)]
mod outbox_worker_concurrency_tests;
#[cfg(test)]
mod outbox_worker_tests;
#[cfg(test)]
mod progress_card_tests;
#[cfg(test)]
mod progress_isolation_tests;
#[cfg(test)]
mod progress_sync_tests;
#[cfg(test)]
mod seven_stage_board_and_sync_tests;
#[cfg(test)]
mod seven_stage_cancelled_tests;
#[cfg(test)]
mod seven_stage_create_tests;
#[cfg(test)]
mod seven_stage_transition_tests;
#[cfg(test)]
mod t09_completion_e2e_tests;
#[cfg(test)]
mod t09_e2e_fixtures;
#[cfg(test)]
mod t09_outbox_e2e_tests;
#[cfg(test)]
mod t09_outbox_resilience_e2e_tests;
#[cfg(test)]
mod t09_publish_link_sync_e2e_tests;
#[cfg(test)]
mod tracker_port_sync_tests;
#[cfg(test)]
mod tracker_port_tests;
#[cfg(test)]
mod tracker_timeline_retry_tests;
#[cfg(test)]
mod tui_archive_backfill_tests;
#[cfg(test)]
mod tui_archive_provider_backfill_tests;
#[cfg(test)]
mod user_comment_tests;
#[cfg(test)]
mod worktree_skill_cleanup_tests;

pub(crate) use attachment::{analyze_attachment, sanitize_attachment_file_name};
pub(crate) use attachment_draft_cleanup::cleanup_consumed_attachment_drafts;
pub use attachment_draft_cleanup::{purge_expired_attachment_drafts, ATTACHMENT_DRAFT_TTL_SECS};
#[cfg(test)]
pub(crate) use remote_create::create_in_data_dir_with_forge;
pub use service::IssueService;
pub(crate) use session_runtime_cleanup::shutdown_runtime_session;

pub(crate) use github_issue_mirror::capture_forge_output;
pub(crate) use github_issue_mirror::capture_forge_stdout;
pub(crate) use github_issue_mirror::classify_host_stderr;
pub(crate) use github_issue_mirror::ChangeRequestWriteError;
#[cfg(test)]
pub(crate) use github_issue_mirror::{open_issue, FixedForge};
#[cfg(test)]
pub(crate) use github_issue_mirror::{with_captured_forge_invocations, ForgeInvocation};
pub use github_issue_mirror::{
    ForgeIssueError, GithubCliForge, GitlabCliForge, ProjectIssueForge, RemoteCommentPage,
    RemoteEventPage, RemotePostedComment, RemoteTargetState, RemoteTimelineComment,
    RemoteTimelineEvent, TrackerCapabilities, TrackerPort,
};
pub(crate) use github_issue_mirror::{
    ForgeIssuePort, RemoteChangeRequest, RemoteChangeRequestDetails,
};

pub(crate) use completion::progress::{emit_completion_progress, CompletionProgressSink};
pub(crate) use completion_comment::emit_issue_timeline_changed;
pub use completion_comment::handle_turn_completed;
pub use delete_progress::DELETE_PROGRESS_EVENT;
pub(crate) use delete_progress::{emit_delete_progress, DeleteProgressSink, DeleteStepPlan};
pub(crate) use delivery_sync::handle_turn_completed_for_outbox;
pub use multica::{ensure_progress_card_header, MulticaClient, MulticaTrackerClient};
#[cfg(test)]
pub(crate) use outbox_tracker::resolve_tracker_port_for_link_with_secrets;
pub use outbox_worker::OutboxWorkerHandle;
pub use remote_timeline::{
    upsert_remote_comments, upsert_remote_events, RemoteCommentWrite, RemoteEventWrite,
};
#[cfg(test)]
pub(crate) use stage_transition_sessions::advance_issue_status_with_runtime_cleanup;
