pub mod change_request_commands;
pub mod commands;
mod commands_guard;
mod completion_defaults;
mod create_issue_source;
mod issue_source;
pub mod issue_source_commands;
pub mod issue_source_multi_commands;
mod issue_source_multi_remote;
mod issue_source_multi_service;
pub(crate) mod repo_icon;
mod service;

#[cfg(test)]
mod commands_guard_tests;
#[cfg(test)]
mod completion_card_tests;
#[cfg(test)]
mod completion_host_class_tests;
#[cfg(test)]
mod completion_settings_tests;
#[cfg(test)]
mod completion_suggestion_tests;
#[cfg(test)]
mod create_project_issues_tests;
#[cfg(test)]
mod default_workflow_tests;
#[cfg(test)]
mod delete_storage_tests;
#[cfg(test)]
mod issue_source_count_tests;
#[cfg(test)]
mod issue_source_display_mode_tests;
#[cfg(test)]
mod issue_source_multi_commands_tests;
#[cfg(test)]
mod issue_source_multi_edge_tests;
#[cfg(test)]
mod issue_source_progress_mode_tests;
#[cfg(test)]
mod issue_source_settings_tests;
#[cfg(test)]
mod project_management_tests;

pub(crate) use create_issue_source::backfill_forge_connection_from_repo;
pub use service::ProjectService;

#[cfg(test)]
pub(crate) use issue_source::update_project_issue_source_settings_in_data_dir;
