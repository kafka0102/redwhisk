use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

use rusqlite::params;
use serde_json::json;

use super::gate_precheck::{
    run_gate_evidence_precheck, run_gate_evidence_precheck_with_timeout,
    should_run_gate_evidence_precheck, PRECHECK_TIMEOUT,
};
use super::runtime_test_fixtures::{
    call_gate_mcp_submit, make_node, run_git, setup_env_with_nodes, wait_until, TestRuntimeEnv,
};
use super::sanitize::sanitize_text;
use crate::db::workflow_node_codec::{decode_workflow_nodes, encode_workflow_nodes};
use crate::features::workflow::gate_mcp::socket::workflow_gate_socket_path;
use crate::features::workflow::service::save_workflow_definition_in_connection;
use crate::types::workflow::{
    SaveWorkflowDefinitionInput, WorkflowGateEvidenceMode, WorkflowNodeConfig, WorkflowNodeType,
};
use crate::types::workflow_run::{WorkflowRunNodeStatus, WorkflowWorkspaceMode};

fn write_exec(path: &Path, content: &str) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create script parent");
    }
    fs::write(path, content).expect("write script");
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).expect("chmod script");
}

fn commit_all(repo_dir: &Path, message: &str) {
    run_git(repo_dir, &["add", "-A"]);
    run_git(repo_dir, &["commit", "-q", "-m", message]);
}

fn git_head(repo_dir: &Path) -> String {
    let out = Command::new("git")
        .args(["rev-parse", "HEAD"])
        .current_dir(repo_dir)
        .output()
        .expect("git rev-parse HEAD");
    String::from_utf8(out.stdout)
        .expect("utf8")
        .trim()
        .to_string()
}

fn setup_dev_cr_env(
    mode: WorkflowGateEvidenceMode,
    pre_submit_cmd: Option<&str>,
) -> TestRuntimeEnv {
    setup_env_with_nodes(|m| {
        let mut dev = make_node("dev", "Dev", WorkflowNodeType::Agent, Some(m));
        dev.gate_evidence_mode = mode;
        dev.pre_submit_check_command = pre_submit_cmd.map(str::to_string);
        let mut cr = make_node("cr", "Review", WorkflowNodeType::Agent, Some(m));
        cr.reject_to_node_id = Some("dev".to_string());
        cr.max_reworks = 2;
        vec![dev, cr]
    })
}

fn pid_is_alive(pid: u32) -> bool {
    Command::new("kill")
        .args(["-0", &pid.to_string()])
        .status()
        .is_ok_and(|s| s.success())
}

#[test]
fn should_run_gate_evidence_precheck_respects_mode_node_type_and_reject_targets() {
    let env = setup_dev_cr_env(WorkflowGateEvidenceMode::Auto, None);
    let mut detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);

    assert_eq!(PRECHECK_TIMEOUT, Duration::from_secs(8));
    assert!(should_run_gate_evidence_precheck(&detail, "dev"));
    assert!(!should_run_gate_evidence_precheck(&detail, "cr"));
    assert!(!should_run_gate_evidence_precheck(&detail, "missing"));

    // Skipped downstream reject source must not trigger auto check without custom command.
    detail.nodes[1].status = WorkflowRunNodeStatus::Skipped;
    assert!(!should_run_gate_evidence_precheck(&detail, "dev"));

    // Non-empty custom command triggers auto check even without active reject source.
    detail.run.snapshot.execution.workflow.nodes[0].pre_submit_check_command =
        Some("echo check".to_string());
    assert!(should_run_gate_evidence_precheck(&detail, "dev"));

    // Whitespace-only command does not trigger auto check.
    detail.run.snapshot.execution.workflow.nodes[0].pre_submit_check_command =
        Some("   ".to_string());
    assert!(!should_run_gate_evidence_precheck(&detail, "dev"));

    // Disabled skips even with active reject source and custom command.
    detail.nodes[1].status = WorkflowRunNodeStatus::Pending;
    detail.run.snapshot.execution.workflow.nodes[0].pre_submit_check_command =
        Some("echo check".to_string());
    detail.run.snapshot.execution.workflow.nodes[0].gate_evidence_mode =
        WorkflowGateEvidenceMode::Disabled;
    assert!(!should_run_gate_evidence_precheck(&detail, "dev"));

    // Auto skips non-Agent node even with active reject source and custom command.
    detail.run.snapshot.execution.workflow.nodes[0].gate_evidence_mode =
        WorkflowGateEvidenceMode::Auto;
    detail.run.snapshot.execution.workflow.nodes[0].node_type = WorkflowNodeType::Interactive;
    assert!(!should_run_gate_evidence_precheck(&detail, "dev"));

    // Required always runs even for non-Agent node without reject source or command.
    detail.nodes[1].status = WorkflowRunNodeStatus::Skipped;
    detail.run.snapshot.execution.workflow.nodes[0].pre_submit_check_command = None;
    detail.run.snapshot.execution.workflow.nodes[0].gate_evidence_mode =
        WorkflowGateEvidenceMode::Required;
    assert!(should_run_gate_evidence_precheck(&detail, "dev"));
}

#[test]
fn gate_precheck_rejects_dirty_workspace_with_relative_paths_only() {
    let env = setup_dev_cr_env(WorkflowGateEvidenceMode::Auto, None);
    let detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);

    for idx in 0..6 {
        fs::write(env.repo_dir.join(format!("dirty-{idx}.txt")), "wip\n").expect("write dirty");
    }
    let err = run_gate_evidence_precheck(&detail, "dev").expect_err("dirty workspace must fail");
    assert_eq!(err.reason.as_deref(), Some("gateEvidenceDirtyWorkspace"));
    assert!(err.message.contains("dirty-0.txt"), "msg={}", err.message);
    assert!(err.message.contains("(+1 more)"), "msg={}", err.message);
    assert!(
        !err.message
            .contains(&env.repo_dir.to_string_lossy().to_string()),
        "msg={}",
        err.message
    );
    assert!(
        !sanitize_text(&err.message).contains("[REDACTED_PATH]"),
        "msg={}",
        err.message
    );
}

#[test]
fn gate_precheck_degrades_to_dirty_check_only_when_no_command_or_script() {
    let env = setup_dev_cr_env(WorkflowGateEvidenceMode::Auto, None);
    let detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    run_gate_evidence_precheck(&detail, "dev").expect("clean workspace without scripts passes");
}

#[test]
fn gate_precheck_prefers_custom_command_over_probed_scripts_and_passes_base_sha() {
    let env = setup_dev_cr_env(
        WorkflowGateEvidenceMode::Auto,
        Some("test -n \"$REDWHISK_RUN_BASE_SHA\" && echo \"$REDWHISK_RUN_BASE_SHA\""),
    );
    write_exec(
        &env.repo_dir.join(".redwhisk/check-gate-evidence.sh"),
        "#!/usr/bin/env bash\necho redwhisk-fail >&2\nexit 1\n",
    );
    write_exec(
        &env.repo_dir
            .join("scripts/check-final-tree-gate-evidence.sh"),
        "#!/usr/bin/env bash\necho scripts-fail >&2\nexit 1\n",
    );
    let base_sha = git_head(&env.repo_dir);
    commit_all(&env.repo_dir, "add scripts");

    let mut detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    detail.run.snapshot.base_commit_sha = Some(base_sha);
    run_gate_evidence_precheck(&detail, "dev")
        .expect("custom command overrides failing probed scripts and receives base SHA");

    detail.run.snapshot.execution.workflow.nodes[0].pre_submit_check_command = Some(format!(
        "test \"$REDWHISK_RUN_BASE_SHA\" = \"{}\" && exit 0 || exit 2",
        "0".repeat(40)
    ));
    let err = run_gate_evidence_precheck(&detail, "dev").expect_err("wrong sha must fail");
    assert_eq!(err.reason.as_deref(), Some("gateEvidenceCheckFailed"));
}

#[test]
fn gate_precheck_probes_redwhisk_script_before_scripts_dir() {
    let env = setup_dev_cr_env(WorkflowGateEvidenceMode::Auto, None);
    let redwhisk_script = env.repo_dir.join(".redwhisk/check-gate-evidence.sh");
    let default_script = env
        .repo_dir
        .join("scripts/check-final-tree-gate-evidence.sh");
    write_exec(&redwhisk_script, "#!/usr/bin/env bash\nexit 0\n");
    write_exec(
        &default_script,
        "#!/usr/bin/env bash\necho fallback-script-failed >&2\nexit 1\n",
    );
    commit_all(&env.repo_dir, "add both probe scripts");

    let detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    run_gate_evidence_precheck(&detail, "dev").expect(".redwhisk script takes precedence");

    fs::remove_file(&redwhisk_script).expect("remove redwhisk script");
    commit_all(&env.repo_dir, "drop redwhisk script");

    let err = run_gate_evidence_precheck(&detail, "dev").expect_err("fallback script should fail");
    assert_eq!(err.reason.as_deref(), Some("gateEvidenceCheckFailed"));
    assert!(err.message.contains("fallback-script-failed"));
}

#[test]
fn gate_precheck_rejects_failing_command_with_concise_relative_and_utf8_safe_output() {
    let cmd = "printf 'failed in %s/src/main.rs %s\\n' \"$(pwd)\" \"$(printf '中%.0s' $(seq 1 200))\" >&2; exit 3";
    let env = setup_dev_cr_env(WorkflowGateEvidenceMode::Auto, Some(cmd));
    let detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let err = run_gate_evidence_precheck(&detail, "dev").expect_err("failing command");
    assert_eq!(err.reason.as_deref(), Some("gateEvidenceCheckFailed"));
    assert!(err.message.contains("src/main.rs"), "msg={}", err.message);
    assert!(
        !err.message
            .contains(&env.repo_dir.to_string_lossy().to_string()),
        "msg={}",
        err.message
    );
    if let Ok(canon) = fs::canonicalize(&env.repo_dir) {
        assert!(
            !err.message.contains(&canon.to_string_lossy().to_string()),
            "canonical path leaked: {}",
            err.message
        );
    }
    assert!(
        err.message.len() < 520,
        "output not truncated: {}",
        err.message.len()
    );
}

#[test]
fn gate_precheck_times_out_and_kills_process_group() {
    let pid_dir = tempfile::tempdir().expect("tempdir");
    let pid_file = pid_dir.path().join("child.pid");
    let cmd = format!("sleep 30 & echo $! > '{}'; wait", pid_file.display());
    let env = setup_dev_cr_env(WorkflowGateEvidenceMode::Auto, Some(&cmd));
    let detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);

    let start = Instant::now();
    let err = run_gate_evidence_precheck_with_timeout(&detail, "dev", Duration::from_millis(250))
        .expect_err("timeout must fail");
    assert!(start.elapsed() < Duration::from_secs(3), "took too long");
    assert_eq!(err.reason.as_deref(), Some("gateEvidenceCheckFailed"));
    assert!(err.message.to_ascii_lowercase().contains("timed out"));

    if let Ok(raw_pid) = fs::read_to_string(&pid_file) {
        if let Ok(child_pid) = raw_pid.trim().parse::<u32>() {
            wait_until(Duration::from_secs(2), || {
                (!pid_is_alive(child_pid)).then_some(())
            });
        }
    }
}

#[test]
fn gate_precheck_skips_when_workspace_missing_and_clears_base_sha_when_none() {
    let env = setup_dev_cr_env(
        WorkflowGateEvidenceMode::Required,
        Some("test -z \"${REDWHISK_RUN_BASE_SHA+x}\""),
    );
    let mut detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    detail.run.snapshot.base_commit_sha = None;
    run_gate_evidence_precheck(&detail, "dev").expect("base SHA unset when None");

    detail.run.workspace_path = None;
    run_gate_evidence_precheck(&detail, "dev").expect("None workspace skips");

    detail.run.workspace_path = Some(
        env._root
            .path()
            .join("non-existent")
            .to_string_lossy()
            .into(),
    );
    run_gate_evidence_precheck(&detail, "dev").expect("non-existent workspace skips");
}

#[test]
fn submit_gate_pass_e2e_rejects_dirty_and_failed_check_without_closing_session_or_consuming_attempt(
) {
    let env = setup_dev_cr_env(WorkflowGateEvidenceMode::Auto, None);
    let check_script = env
        .repo_dir
        .join("scripts/check-final-tree-gate-evidence.sh");
    write_exec(
        &check_script,
        "#!/usr/bin/env bash\nif [[ -f allow-pass ]]; then exit 0; fi\necho missing-stamp >&2\nexit 1\n",
    );
    commit_all(&env.repo_dir, "add gate script");

    let _sock = env.bind_gate_socket();
    let sp = workflow_gate_socket_path(&env.data_dir);
    let started = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let rid = started.run.id;
    let dev_sid = started.nodes[0].session_id.expect("dev session");

    fs::write(env.repo_dir.join("untracked.rs"), "fn x() {}\n").expect("write untracked");
    let dirty_out = call_gate_mcp_submit(
        &sp,
        rid,
        "dev",
        1,
        json!({"decision":"pass","summary":"done"}),
    );
    assert!(!dirty_out.accepted);
    assert_eq!(
        dirty_out.error_code.as_deref(),
        Some("gateEvidenceDirtyWorkspace")
    );
    let still = env.svc().get_workflow_run(rid).expect("get run");
    assert_eq!(still.nodes[0].status, WorkflowRunNodeStatus::Running);
    assert_eq!(still.nodes[0].attempt, 1);
    assert_eq!(still.nodes[0].session_id, Some(dev_sid));

    fs::remove_file(env.repo_dir.join("untracked.rs")).expect("remove untracked");
    let fail_out = call_gate_mcp_submit(
        &sp,
        rid,
        "dev",
        1,
        json!({"decision":"pass","summary":"done"}),
    );
    assert!(!fail_out.accepted);
    assert_eq!(
        fail_out.error_code.as_deref(),
        Some("gateEvidenceCheckFailed")
    );
    let still2 = env.svc().get_workflow_run(rid).expect("get run");
    assert_eq!(still2.nodes[0].status, WorkflowRunNodeStatus::Running);
    assert_eq!(still2.nodes[0].attempt, 1);
    assert_eq!(still2.nodes[0].session_id, Some(dev_sid));

    fs::write(env.repo_dir.join("allow-pass"), "ok\n").expect("write allow-pass");
    commit_all(&env.repo_dir, "allow pass");
    let ok_out = call_gate_mcp_submit(
        &sp,
        rid,
        "dev",
        1,
        json!({"decision":"pass","summary":"done"}),
    );
    assert!(ok_out.accepted, "{ok_out:?}");
    let after = env.svc().get_workflow_run(rid).expect("get run");
    assert_eq!(after.nodes[0].status, WorkflowRunNodeStatus::Succeeded);
    assert_eq!(after.nodes[1].status, WorkflowRunNodeStatus::Running);

    fs::write(env.repo_dir.join("cr-dirty.txt"), "dirty\n").expect("write cr dirty");
    let cr_out = call_gate_mcp_submit(
        &sp,
        rid,
        "cr",
        1,
        json!({"decision":"pass","summary":"lgtm"}),
    );
    assert!(cr_out.accepted, "{cr_out:?}");
}

#[test]
fn submit_gate_pass_e2e_respects_disabled_mode_on_dirty_workspace() {
    let env = setup_dev_cr_env(WorkflowGateEvidenceMode::Disabled, Some("exit 1"));
    let _sock = env.bind_gate_socket();
    let sp = workflow_gate_socket_path(&env.data_dir);
    let started = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    fs::write(env.repo_dir.join("dirty.txt"), "wip\n").expect("write dirty");

    let out = call_gate_mcp_submit(
        &sp,
        started.run.id,
        "dev",
        1,
        json!({"decision":"pass","summary":"skip check"}),
    );
    assert!(out.accepted, "{out:?}");
}

#[test]
fn validation_trims_and_rejects_overlong_pre_submit_check_command() {
    let env = setup_dev_cr_env(WorkflowGateEvidenceMode::Auto, None);
    let save_with = |cmd: Option<String>, name: &str| {
        let mut node = make_node("dev", "Dev", WorkflowNodeType::Agent, Some(env.member_id));
        node.pre_submit_check_command = cmd;
        save_workflow_definition_in_connection(
            &env.conn,
            SaveWorkflowDefinitionInput {
                id: None,
                name: name.to_string(),
                default_team_id: env.team_id,
                template_key: None,
                nodes: vec![node],
            },
        )
    };
    assert_eq!(
        save_with(Some("   ".into()), "Trim Empty").unwrap().nodes[0].pre_submit_check_command,
        None
    );
    assert_eq!(
        save_with(Some(format!("  {}  ", "a".repeat(500))), "Max 500")
            .unwrap()
            .nodes[0]
            .pre_submit_check_command
            .as_deref()
            .map(str::len),
        Some(500)
    );
    let err = save_with(Some("a".repeat(501)), "Over 500").expect_err("501 chars must fail");
    assert_eq!(
        err.reason.as_deref(),
        Some("workflowPreSubmitCheckCommandTooLong")
    );
}

#[test]
fn workflow_node_config_defaults_and_legacy_codec_decode() {
    let minimal: WorkflowNodeConfig =
        serde_json::from_str(r#"{"id":"n1","name":"Dev","nodeType":"agent"}"#).unwrap();
    assert_eq!(minimal.gate_evidence_mode, WorkflowGateEvidenceMode::Auto);
    assert_eq!(minimal.pre_submit_check_command, None);

    let legacy = r#"[{"id":"n1","name":"Dev","nodeType":"agent","enabled":true,"optional":false,"rejectToNodeId":null}]"#;
    let decoded = decode_workflow_nodes(legacy).expect("decode legacy nodes_json");
    assert_eq!(
        decoded[0].gate_evidence_mode,
        WorkflowGateEvidenceMode::Auto
    );
    assert_eq!(decoded[0].pre_submit_check_command, None);

    let mut custom = decoded[0].clone();
    custom.gate_evidence_mode = WorkflowGateEvidenceMode::Required;
    custom.pre_submit_check_command = Some("bash scripts/check-final-tree-gate-evidence.sh".into());
    let roundtrip = decode_workflow_nodes(&encode_workflow_nodes(&[custom]).unwrap()).unwrap();
    assert_eq!(
        roundtrip[0].gate_evidence_mode,
        WorkflowGateEvidenceMode::Required
    );
    assert_eq!(
        roundtrip[0].pre_submit_check_command.as_deref(),
        Some("bash scripts/check-final-tree-gate-evidence.sh")
    );

    let env = setup_dev_cr_env(WorkflowGateEvidenceMode::Required, Some("echo ok"));
    let started = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let raw: String = env
        .conn
        .query_row(
            "SELECT snapshot_json FROM workflow_runs WHERE id = ?1",
            params![started.run.id],
            |r| r.get(0),
        )
        .unwrap();
    let mut val: serde_json::Value = serde_json::from_str(&raw).unwrap();
    let obj = val["execution"]["workflow"]["nodes"][0]
        .as_object_mut()
        .unwrap();
    obj.remove("gateEvidenceMode");
    obj.remove("preSubmitCheckCommand");
    env.conn
        .execute(
            "UPDATE workflow_runs SET snapshot_json = ?1 WHERE id = ?2",
            params![serde_json::to_string(&val).unwrap(), started.run.id],
        )
        .unwrap();
    let legacy_run = env.svc().get_workflow_run(started.run.id).unwrap();
    let node = &legacy_run.run.snapshot.execution.workflow.nodes[0];
    assert_eq!(node.gate_evidence_mode, WorkflowGateEvidenceMode::Auto);
    assert_eq!(node.pre_submit_check_command, None);
}
