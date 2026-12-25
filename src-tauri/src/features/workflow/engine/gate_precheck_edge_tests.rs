use std::fs;
use std::path::Path;
use std::thread;

use super::gate_precheck::{
    join_reader_output, run_gate_evidence_precheck, sanitize_relative_output,
};
use super::runtime_test_fixtures::{make_node, run_git, setup_env_with_nodes};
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
fn join_reader_output_returns_bytes_or_empty_on_panic() {
    let ok_handle = thread::spawn(|| b"output".to_vec());
    assert_eq!(join_reader_output(ok_handle), b"output".to_vec());

    let panic_handle = thread::spawn(|| -> Vec<u8> { panic!("boom") });
    assert!(join_reader_output(panic_handle).is_empty());
}

#[test]
fn gate_precheck_reports_readable_utf8_dirty_paths_rename_and_more_count() {
    let env = setup_env_with_nodes(|m| {
        let mut dev = make_node("dev", "Dev", WorkflowNodeType::Agent, Some(m));
        dev.gate_evidence_mode = WorkflowGateEvidenceMode::Required;
        vec![dev]
    });
    run_git(&env.repo_dir, &["config", "core.quotePath", "true"]);
    fs::create_dir_all(env.repo_dir.join("docs")).expect("create docs");
    fs::write(env.repo_dir.join("docs/旧名.md"), "old\n").expect("write old");
    run_git(&env.repo_dir, &["add", "docs/旧名.md"]);
    run_git(&env.repo_dir, &["commit", "-m", "add utf8 file"]);

    run_git(&env.repo_dir, &["mv", "docs/旧名.md", "docs/新名.md"]);
    fs::write(env.repo_dir.join("docs/中文 \"a\".md"), "dirty\n").expect("write quoted utf8 file");

    let detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let err = run_gate_evidence_precheck(&detail, "dev")
        .expect_err("dirty utf8 workspace must fail precheck");
    assert_eq!(err.reason.as_deref(), Some("gateEvidenceDirtyWorkspace"));
    let repo_abs = env.repo_dir.to_string_lossy();
    assert!(
        err.message.contains("docs/旧名.md -> docs/新名.md")
            && err.message.contains("docs/中文 \"a\".md"),
        "expected unescaped utf8 paths and rename arrow, msg={}",
        err.message
    );
    assert!(
        !err.message.contains("\\344")
            && !err.message.contains("\\345")
            && !err.message.contains("\\346"),
        "unexpected octal escape in msg={}",
        err.message
    );
    assert!(
        !err.message.contains(repo_abs.as_ref()),
        "workspace absolute path leaked in msg={}",
        err.message
    );
    assert!(
        !err.message.contains("(+"),
        "unexpected overflow suffix in msg={}",
        err.message
    );

    for idx in 1..=5 {
        fs::write(
            env.repo_dir.join(format!("docs/附加-{idx}.md")),
            format!("extra {idx}\n"),
        )
        .expect("write extra utf8 file");
    }
    let overflow_err = run_gate_evidence_precheck(&detail, "dev")
        .expect_err("overflow dirty utf8 workspace must fail precheck");
    assert_eq!(
        overflow_err.reason.as_deref(),
        Some("gateEvidenceDirtyWorkspace")
    );
    assert!(
        overflow_err.message.contains("(+2 more)"),
        "expected (+2 more) in msg={}",
        overflow_err.message
    );
    assert!(
        !overflow_err.message.contains("\\344")
            && !overflow_err.message.contains("\\345")
            && !overflow_err.message.contains("\\346"),
        "unexpected octal escape in overflow msg={}",
        overflow_err.message
    );
    assert!(
        !overflow_err.message.contains(repo_abs.as_ref()),
        "workspace absolute path leaked in overflow msg={}",
        overflow_err.message
    );
}
