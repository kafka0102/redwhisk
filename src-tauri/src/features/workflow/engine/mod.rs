mod baseline_rules;
mod circuit_breaker;
mod directive_rerun;
mod directive_service;
mod directive_tools_handler;
mod dispatch;
pub mod effects;
mod gate_precheck;
mod gate_submit;
mod human_gate;
mod init;
mod node_prompt;
mod plan_revision_apply;
mod plan_revision_service;
pub mod recovery;
mod rework;
mod runtime_callbacks;
mod runtime_effects;
pub mod runtime_events;
mod runtime_launch;
pub mod runtime_manager;
mod runtime_promote;
pub mod runtime_service;
mod runtime_steer;
mod runtime_support;
pub(crate) mod sanitize;
pub mod script_runner;
pub mod state_machine;
mod subworkflow_barrier;
mod subworkflow_runtime;

#[cfg(test)]
pub use effects::{
    EngineEffect, EngineError, EngineErrorKind, EngineState, EngineTransition,
    GateBlockingCategory, GateBlockingItem, GateDecisionInput, GateFinding, GateFindingSeverity,
    HumanGateAction, SubmitGateResultInput,
};
#[cfg(test)]
pub use recovery::recover_runs_on_startup;
#[cfg(test)]
pub use state_machine::{
    apply_human_gate_decision, cancel_run, complete_interactive_node, handle_agent_session_ended,
    handle_child_barrier_resolved, handle_script_finished, handle_subworkflow_finished,
    initialize_run, submit_gate_result, AgentSessionEndKind, AgentSessionEndedInput,
    CancelRunInput, CompleteInteractiveNodeInput, InitializeRunInput, ScriptFinishedInput,
    ScriptOutcome,
};

#[cfg(test)]
mod baseline_rules_runtime_tests;
#[cfg(test)]
mod baseline_rules_tests;
#[cfg(test)]
mod gate_precheck_edge_tests;
#[cfg(test)]
mod gate_precheck_tests;
#[cfg(test)]
mod runtime_blocking_socket_tests;
#[cfg(test)]
mod runtime_command_and_event_tests;
#[cfg(test)]
mod runtime_failure_and_bridge_tests;
#[cfg(test)]
mod runtime_integration_tests;
#[cfg(test)]
mod runtime_isolation_and_rollback_tests;
#[cfg(test)]
mod runtime_launch_cleanup_tests;
#[cfg(test)]
mod runtime_manager_tests;
#[cfg(test)]
mod runtime_promote_isolation_tests;
#[cfg(test)]
mod runtime_registry_cleanup_tests;
#[cfg(test)]
mod runtime_script_and_hooks_tests;
#[cfg(test)]
mod runtime_start_progress_tests;
#[cfg(test)]
mod runtime_steer_fallback_tests;
#[cfg(test)]
mod runtime_steer_tests;
#[cfg(test)]
pub(super) mod runtime_test_fixtures;
#[cfg(test)]
mod state_machine_blocking_tests;
#[cfg(test)]
mod state_machine_boundary_tests;
#[cfg(test)]
mod state_machine_edge_tests;
#[cfg(test)]
mod state_machine_gate_isolation_tests;
#[cfg(test)]
mod state_machine_isolation_extra_tests;
#[cfg(test)]
mod state_machine_rework_recovery_tests;
#[cfg(test)]
mod state_machine_sanitize_tests;
#[cfg(test)]
pub(super) mod state_machine_test_fixtures;
#[cfg(test)]
mod state_machine_tests;
