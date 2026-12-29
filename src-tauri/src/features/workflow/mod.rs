pub mod commands;
pub mod directive_commands;
pub mod engine;
pub mod eval_commands;
pub mod gate_mcp;
pub mod run_commands;
pub mod service;
pub mod telemetry;
pub mod template_suites;
pub mod templates;
mod validation;
pub mod wizard_service;

#[cfg(test)]
mod child_issue_barrier_tests;
#[cfg(test)]
mod directive_and_circuit_breaker_tests;
#[cfg(test)]
mod directive_circuit_breaker_edge_tests;
#[cfg(test)]
#[path = "directive_review_rerun_edge_tests.rs"]
mod directive_review_rerun_edge_tests;
#[cfg(test)]
#[path = "directive_review_rerun_tests.rs"]
mod directive_review_rerun_tests;
#[cfg(test)]
mod directive_socket_tests;
#[cfg(test)]
mod eval_commands_tests;
#[cfg(test)]
mod plan_revision_edge_tests;
#[cfg(test)]
mod plan_revision_service_tests;
#[cfg(test)]
mod service_tests;
#[cfg(test)]
mod snapshot_tests;
#[cfg(test)]
mod subworkflow_and_barrier_tests;
#[cfg(test)]
mod subworkflow_callback_tests;
#[cfg(test)]
mod t10_e2e_fixtures;
#[cfg(test)]
mod t10_e2e_http_mock;
#[cfg(test)]
mod t10_full_loop_e2e_tests;
#[cfg(test)]
mod validation_tests;
#[cfg(test)]
mod wizard_service_tests;
#[cfg(test)]
mod wizard_validation_tests;
