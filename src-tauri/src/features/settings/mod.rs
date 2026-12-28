pub mod agent_skill_commands;
mod agent_skill_swr;
pub mod commands;
pub mod issue_board_stage_settings;
mod label_links;
mod label_links_helpers;
pub mod managed_skill_commands;
pub mod skill_usage_commands;
pub mod studio_agent_commands;
mod studio_agent_service;
pub mod tui_hook_commands;

mod agent_command_check;
mod agent_profile_capacity;
mod builtin_agents;

#[cfg(test)]
mod issue_board_stage_migration_tests;
#[cfg(test)]
mod issue_board_stage_settings_tests;
mod service;
#[cfg(test)]
mod service_label_links_tests;
#[cfg(test)]
mod studio_agent_service_tests;
#[cfg(test)]
mod studio_agent_team_impact_tests;
#[cfg(test)]
mod tui_hook_commands_tests;
mod user_profile;

pub use service::SettingsService;
pub use user_profile::UserProfileService;
