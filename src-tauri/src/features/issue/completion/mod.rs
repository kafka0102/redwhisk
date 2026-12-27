pub mod closeout;
pub(crate) mod commit_prompt_wake;
pub mod effect_interpreter;
pub(crate) mod flow;
pub(crate) mod formatting;
pub(crate) mod git_reconcile;
pub(crate) mod merge_writeback;
pub(crate) mod progress;
pub mod publish;
pub(crate) mod remote_close;
pub mod state_machine;
pub(crate) mod summary;
pub(crate) mod transaction;
pub(crate) mod use_case;
pub(crate) mod writeback;
pub(crate) mod writeback_legacy;
pub(crate) mod writeback_store;

#[cfg(test)]
mod confirm_saved_action_tests;
#[cfg(test)]
mod create_link_tests;
#[cfg(test)]
mod merge_writeback_tests;
#[cfg(test)]
mod no_commit_cleanup_tests;
#[cfg(test)]
mod no_commit_guard_tests;
#[cfg(test)]
mod no_commit_test_support;
#[cfg(test)]
mod pr_progress_tests;
#[cfg(test)]
mod progress_test_support;
#[cfg(test)]
mod progress_tests;
#[cfg(test)]
mod remote_close_flow_guards_tests;
#[cfg(test)]
mod remote_close_flow_tests;
#[cfg(test)]
mod remote_close_tests;
#[cfg(test)]
mod state_machine_advance_tests;
#[cfg(test)]
mod workflow_run_handoff_tests;
#[cfg(test)]
mod writeback_tests;
