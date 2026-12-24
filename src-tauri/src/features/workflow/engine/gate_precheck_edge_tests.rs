use std::path::Path;
use std::thread;

use super::gate_precheck::{
    join_reader_output, parse_porcelain_path, run_gate_evidence_precheck, sanitize_relative_output,
};
use super::runtime_test_fixtures::{make_node, setup_env_with_nodes};
use crate::types::workflow::{WorkflowGateEvidenceMode, WorkflowNodeType};
use crate::types::workflow_run::WorkflowWorkspaceMode;

#[test]
fn sanitize_relative_output_ignores_root_workspace_prefix() {
    assert_eq!(
        sanitize_relative_output("failed in src/main.rs", Path::new("/")),
        "failed in src/main.rs"
    );
}

#[test]
fn gate_precheck_reports_negative_one_code_when_command_killed_by_signal() {
    let env = setup_env_with_nodes(|m| {
        let mut dev = make_node("dev", "Dev", WorkflowNodeType::Agent, Some(m));
        dev.gate_evidence_mode = WorkflowGateEvidenceMode::Required;
        dev.pre_submit_check_command = Some("kill -TERM $$".to_string());
        vec![dev]
    });
    let detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);

    let err = run_gate_evidence_precheck(&detail, "dev")
        .expect_err("signal-terminated command must fail");
    assert_eq!(err.reason.as_deref(), Some("gateEvidenceCheckFailed"));
    assert!(
        err.message.contains("code -1"),
        "expected code -1 in msg={}",
        err.message
    );
}

#[test]
fn parse_porcelain_path_handles_normal_and_short_lines() {
    assert_eq!(parse_porcelain_path("?? src/a.rs"), "src/a.rs");
    assert_eq!(parse_porcelain_path("M "), "M");
    assert_eq!(parse_porcelain_path("x"), "x");
}

#[test]
fn join_reader_output_returns_bytes_or_empty_on_panic() {
    let ok_handle = thread::spawn(|| b"output".to_vec());
    assert_eq!(join_reader_output(ok_handle), b"output".to_vec());

    let panic_handle = thread::spawn(|| -> Vec<u8> { panic!("boom") });
    assert!(join_reader_output(panic_handle).is_empty());
}
