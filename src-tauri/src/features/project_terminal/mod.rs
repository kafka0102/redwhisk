#[cfg(test)]
#[path = "close_lifecycle_tests.rs"]
mod close_lifecycle_tests;
pub mod commands;
mod lifecycle;
#[cfg(test)]
mod lifecycle_tests;
mod log;
mod registry;
#[cfg(test)]
mod registry_cleanup_tests;
mod service;
mod shell_kind;
mod shortcut;
#[cfg(test)]
#[path = "start_lifecycle_tests.rs"]
mod start_lifecycle_tests;
mod temporary_terminal;

pub use log::{purge_terminal_log_dir, purge_terminal_log_snapshot, snapshot_terminal_log_dir};
pub use registry::ProjectTerminalRegistry;
pub use service::ProjectTerminalService;
