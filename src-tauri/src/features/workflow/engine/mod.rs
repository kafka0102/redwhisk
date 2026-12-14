mod dispatch;
pub mod effects;
mod gate_submit;
mod human_gate;
mod init;
pub mod recovery;
mod rework;
mod sanitize;
pub mod state_machine;

#[cfg(test)]
pub use effects::{
    EngineEffect, EngineError, EngineErrorKind, EngineState, EngineTransition, GateDecisionInput,
    GateFinding, GateFindingSeverity, HumanGateAction, SubmitGateResultInput,
};
#[cfg(test)]
pub use recovery::recover_runs_on_startup;
#[cfg(test)]
pub use state_machine::{
    apply_human_gate_decision, cancel_run, complete_interactive_node, handle_agent_session_ended,
    handle_script_finished, initialize_run, submit_gate_result, AgentSessionEndKind,
    AgentSessionEndedInput, CancelRunInput, CompleteInteractiveNodeInput, InitializeRunInput,
    ScriptFinishedInput, ScriptOutcome,
};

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
mod state_machine_test_fixtures;
#[cfg(test)]
mod state_machine_tests;
