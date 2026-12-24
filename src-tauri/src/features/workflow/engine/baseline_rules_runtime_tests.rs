use std::fs;

use rusqlite::params;
use serde_json::{json, Value};

use super::baseline_rules::{build_baseline_isolation_for_node, is_downstream_agent_node};
use super::baseline_rules_tests::{git_head, write_and_commit};
use super::runtime_test_fixtures::{
    call_gate_mcp_submit, make_node, run_git, setup_env_with_nodes, TestRuntimeEnv,
};
use super::sanitize::sanitize_text;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::workflow::gate_mcp::socket::workflow_gate_socket_path;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{
    DecideWorkflowGateInput, HumanGateAction, WorkflowRunNodeStatus, WorkflowWorkspaceMode,
};

fn query_session_prompt(env: &TestRuntimeEnv, session_id: i64) -> String {
    env.conn
        .query_row(
            "SELECT prompt_snapshot FROM agent_sessions WHERE id = ?1",
            params![session_id],
            |r| r.get(0),
        )
        .expect("prompt_snapshot")
}

fn setup_dev_cr_env() -> TestRuntimeEnv {
    setup_env_with_nodes(|m| {
        let mut cr = make_node("cr", "Review", WorkflowNodeType::Agent, Some(m));
        cr.reject_to_node_id = Some("dev".to_string());
        cr.max_reworks = 2;
        vec![
            make_node("dev", "Dev", WorkflowNodeType::Agent, Some(m)),
            cr,
        ]
    })
}

fn commit_baseline_rule(env: &TestRuntimeEnv) {
    write_and_commit(
        &env.repo_dir,
        "docs/agents/review-standards.md",
        "baseline line 1\nbaseline line 2\n",
        "baseline rule",
    );
}

fn strip_base_commit_sha(env: &TestRuntimeEnv, run_id: i64) {
    let raw: String = env
        .conn
        .query_row(
            "SELECT snapshot_json FROM workflow_runs WHERE id = ?1",
            params![run_id],
            |r| r.get(0),
        )
        .expect("raw snapshot");
    let mut val: Value = serde_json::from_str(&raw).expect("parse snapshot json");
    val.as_object_mut().unwrap().remove("baseCommitSha");
    env.conn
        .execute(
            "UPDATE workflow_runs SET snapshot_json = ?1 WHERE id = ?2",
            params![serde_json::to_string(&val).unwrap(), run_id],
        )
        .expect("strip baseCommitSha");
}

#[test]
fn snapshot_codec_decodes_legacy_json_without_base_commit_sha_and_roundtrips_some() {
    let env = setup_dev_cr_env();
    let started = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let sha = git_head(&env.repo_dir);
    assert_eq!(
        started.run.snapshot.base_commit_sha.as_deref(),
        Some(sha.as_str())
    );

    let reloaded = WorkflowRunRepository::new(&env.conn)
        .get_run_detail(started.run.id)
        .expect("get_run_detail")
        .expect("run exists");
    assert_eq!(
        reloaded.run.snapshot.base_commit_sha.as_deref(),
        Some(sha.as_str())
    );

    strip_base_commit_sha(&env, started.run.id);
    let legacy = WorkflowRunRepository::new(&env.conn)
        .get_run_detail(started.run.id)
        .expect("legacy get_run_detail")
        .expect("legacy run exists");
    assert_eq!(legacy.run.snapshot.base_commit_sha, None);
}

#[test]
fn start_run_freezes_base_commit_sha_prefers_reusable_worktree_and_allows_non_git() {
    let env = setup_dev_cr_env();
    let repo_sha = git_head(&env.repo_dir);
    let wt_dir = env._root.path().join("reusable-wt");
    let wt_str = wt_dir.to_string_lossy().to_string();
    run_git(
        &env.repo_dir,
        &["worktree", "add", "-b", "feat/reuse", &wt_str],
    );
    write_and_commit(&wt_dir, "wt.txt", "wt\n", "wt commit");
    let wt_sha = git_head(&wt_dir);
    assert_ne!(repo_sha, wt_sha);

    env.conn
        .execute(
            "INSERT INTO managed_worktrees (project_id, issue_id, workspace_path, workspace_branch, target_branch, worktree_owner, ref_count, status, created_at, updated_at)
             VALUES (1, 10, ?1, 'feat/reuse', 'main', 'redwhisk', 1, 'active', 1, 1)",
            params![&wt_str],
        )
        .expect("insert reusable worktree");
    let started_wt = env.start_default_run(WorkflowWorkspaceMode::Worktree);
    assert_eq!(
        started_wt.run.snapshot.base_commit_sha.as_deref(),
        Some(wt_sha.as_str())
    );

    env.insert_issue(19, "Fresh worktree issue");
    let started_fresh_wt = env
        .svc()
        .start_workflow_run(env.start_input(19, WorkflowWorkspaceMode::Worktree))
        .expect("fresh worktree start should fall back to repo HEAD");
    assert_eq!(
        started_fresh_wt.run.snapshot.base_commit_sha.as_deref(),
        Some(repo_sha.as_str())
    );

    let non_git_env = setup_env_with_nodes(|m| {
        vec![make_node(
            "gate",
            "Gate",
            WorkflowNodeType::Approval,
            Some(m),
        )]
    });
    let non_git = non_git_env._root.path().join("non-git-repo");
    fs::create_dir_all(&non_git).unwrap();
    non_git_env
        .conn
        .execute(
            "UPDATE projects SET repo_path = ?1 WHERE id = 1",
            params![non_git.to_string_lossy().to_string()],
        )
        .unwrap();
    let started_non_git = non_git_env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    assert_eq!(started_non_git.run.snapshot.base_commit_sha, None);
}

#[test]
fn downstream_agent_prompt_injects_baseline_section_with_new_rule_exemptions() {
    let env = setup_dev_cr_env();
    commit_baseline_rule(&env);
    let base_sha = git_head(&env.repo_dir);
    let _sock = env.bind_gate_socket();
    let sp = workflow_gate_socket_path(&env.data_dir);
    let started = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    assert_eq!(
        started.run.snapshot.base_commit_sha.as_deref(),
        Some(base_sha.as_str())
    );

    let dev_sid = started.nodes[0].session_id.expect("dev session");
    let dev_prompt = query_session_prompt(&env, dev_sid);
    assert!(!dev_prompt.contains("Baseline review standard (Auto Retro isolation):"));
    assert!(!is_downstream_agent_node(&started.run, "dev"));
    assert!(!is_downstream_agent_node(&started.run, "unknown"));
    assert!(is_downstream_agent_node(&started.run, "cr"));
    let mut second_no_reject = started.run.clone();
    second_no_reject.snapshot.execution.workflow.nodes[1].reject_to_node_id = None;
    assert!(is_downstream_agent_node(&second_no_reject, "cr"));
    let mut first_with_reject = started.run.clone();
    first_with_reject.snapshot.execution.workflow.nodes[0].reject_to_node_id =
        Some("x".to_string());
    assert!(is_downstream_agent_node(&first_with_reject, "dev"));

    let mut no_sha_run = started.run.clone();
    no_sha_run.snapshot.base_commit_sha = None;
    assert_eq!(
        build_baseline_isolation_for_node(&no_sha_run, "cr", None),
        None
    );
    let no_ws = build_baseline_isolation_for_node(&started.run, "cr", None)
        .expect("downstream with sha and no ws");
    assert!(no_ws.contains("none"));

    write_and_commit(
        &env.repo_dir,
        "docs/agents/review-standards.md",
        "baseline line 1\nbaseline line 2\nnew retro rule 3\n",
        "add retro rule",
    );
    assert!(
        call_gate_mcp_submit(
            &sp,
            started.run.id,
            "dev",
            1,
            json!({"decision":"pass","summary":"dev done"})
        )
        .accepted
    );
    let after_dev = env.svc().get_workflow_run(started.run.id).unwrap();
    let cr_sid = after_dev.nodes[1].session_id.expect("cr session");
    let cr_prompt = query_session_prompt(&env, cr_sid);
    assert!(cr_prompt.contains("Baseline review standard (Auto Retro isolation):"));
    assert!(cr_prompt.contains(&base_sha));
    assert!(cr_prompt.contains(&format!("git show {base_sha}:<path>")));
    assert!(cr_prompt.contains("docs/agents/review-standards.md: L3"));

    // Verify runtime_launch falls back to ProjectRepository repo_path when run.workspace_path is None
    let fb_env = setup_env_with_nodes(|m| {
        vec![
            make_node("gate", "Gate", WorkflowNodeType::Approval, Some(m)),
            make_node("cr", "Review", WorkflowNodeType::Agent, Some(m)),
        ]
    });
    commit_baseline_rule(&fb_env);
    let fb_started = fb_env.start_default_run(WorkflowWorkspaceMode::Worktree);
    assert_eq!(fb_started.run.workspace_path, None);
    write_and_commit(
        &fb_env.repo_dir,
        "docs/agents/review-standards.md",
        "baseline line 1\nbaseline line 2\nfallback rule 3\n",
        "fallback rule",
    );
    let after_gate = fb_env
        .svc()
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: fb_started.run.id,
            action: HumanGateAction::Approve,
            node_id: Some("gate".to_string()),
            target_node_id: None,
            reason: None,
        })
        .expect("approve gate");
    let fb_cr_sid = after_gate.nodes[1].session_id.expect("fb cr session");
    assert!(
        query_session_prompt(&fb_env, fb_cr_sid).contains("docs/agents/review-standards.md: L3")
    );
}

#[test]
fn downstream_agent_prompt_prefers_run_workspace_path_over_project_repo_path() {
    let env = setup_dev_cr_env();
    commit_baseline_rule(&env);
    let base_sha = git_head(&env.repo_dir);
    let wt_dir = env._root.path().join("reusable-wt");
    let wt_str = wt_dir.to_string_lossy().to_string();
    run_git(
        &env.repo_dir,
        &["worktree", "add", "-b", "feat/reuse-diff", &wt_str],
    );
    env.conn
        .execute(
            "INSERT INTO managed_worktrees (project_id, issue_id, workspace_path, workspace_branch, target_branch, worktree_owner, ref_count, status, created_at, updated_at)
             VALUES (1, 10, ?1, 'feat/reuse-diff', 'main', 'redwhisk', 1, 'active', 1, 1)",
            params![&wt_str],
        )
        .expect("insert reusable worktree");
    let _sock = env.bind_gate_socket();
    let sp = workflow_gate_socket_path(&env.data_dir);
    let started = env.start_default_run(WorkflowWorkspaceMode::Worktree);
    assert_eq!(started.run.workspace_path.as_deref(), Some(wt_str.as_str()));
    assert_eq!(
        started.run.snapshot.base_commit_sha.as_deref(),
        Some(base_sha.as_str())
    );

    write_and_commit(
        &wt_dir,
        "docs/agents/review-standards.md",
        "baseline line 1\nbaseline line 2\nworktree retro rule 3\n",
        "add rule in reusable worktree only",
    );
    assert_eq!(git_head(&env.repo_dir), base_sha);
    assert!(
        call_gate_mcp_submit(
            &sp,
            started.run.id,
            "dev",
            1,
            json!({"decision":"pass","summary":"dev done"})
        )
        .accepted
    );
    let after_dev = env.svc().get_workflow_run(started.run.id).unwrap();
    let cr_sid = after_dev.nodes[1].session_id.expect("cr session");
    let cr_prompt = query_session_prompt(&env, cr_sid);
    assert!(cr_prompt.contains("docs/agents/review-standards.md: L3"));
}

#[test]
fn submit_gate_rework_rejects_new_rule_citation_without_closing_session() {
    let env = setup_dev_cr_env();
    commit_baseline_rule(&env);
    let _sock = env.bind_gate_socket();
    let sp = workflow_gate_socket_path(&env.data_dir);
    let started = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let rid = started.run.id;
    assert!(
        call_gate_mcp_submit(
            &sp,
            rid,
            "dev",
            1,
            json!({"decision":"pass","summary":"dev done"})
        )
        .accepted
    );
    write_and_commit(
        &env.repo_dir,
        "docs/agents/review-standards.md",
        "baseline line 1\nbaseline line 2\nnew retro rule 3\n",
        "add retro rule",
    );
    let cr_sid = env.svc().get_workflow_run(rid).unwrap().nodes[1]
        .session_id
        .expect("cr session");

    for payload in [
        json!({"decision":"rework","summary":"cite loc","blocking":[{"category":"spec","location":"docs/agents/review-standards.md:3","blocking":true,"message":"violates"}]}),
        json!({"decision":"rework","summary":"cite msg","blocking":[{"category":"spec","location":"src/a.rs:1","blocking":true,"message":"see docs/agents/review-standards.md:L3"}]}),
        json!({"decision":"rework","summary":"cite fix","blocking":[{"category":"spec","location":"src/a.rs:1","blocking":true,"message":"fix","fixRequirement":"docs/agents/review-standards.md#L3"}]}),
    ] {
        let out = call_gate_mcp_submit(&sp, rid, "cr", 1, payload);
        assert!(!out.accepted, "expected reject: {out:?}");
        assert_eq!(
            out.error_code.as_deref(),
            Some("gateBlockingCitesNewRunRule")
        );
        let msg = out.message.expect("error message");
        assert!(
            msg.contains("docs/agents/review-standards.md:3"),
            "msg={msg}"
        );
        assert!(!msg.contains(&env.repo_dir.to_string_lossy().to_string()));
        assert!(
            !sanitize_text(&msg).contains("[REDACTED_PATH]"),
            "msg={msg}"
        );
    }
    let still = env.svc().get_workflow_run(rid).unwrap();
    assert_eq!(still.nodes[1].status, WorkflowRunNodeStatus::Running);
    assert_eq!(still.nodes[1].attempt, 1);
    assert_eq!(still.nodes[1].session_id, Some(cr_sid));

    let accepted = call_gate_mcp_submit(
        &sp,
        rid,
        "cr",
        1,
        json!({
            "decision": "rework",
            "summary": "valid baseline rework",
            "blocking": [
                {"category":"spec","location":"docs/agents/review-standards.md:1","blocking":true,"message":"old baseline rule"},
                {"category":"correctness","location":"src/lib.rs:3","blocking":true,"message":"biz bug"},
                {"category":"docs","location":"docs/agents/review-standards.md:3","blocking":false,"message":"advisory"}
            ]
        }),
    );
    assert!(accepted.accepted, "expected accept: {accepted:?}");
}

#[test]
fn submit_gate_rework_allows_rule_citation_when_base_sha_or_workspace_missing_and_pass_ignores() {
    let env = setup_dev_cr_env();
    commit_baseline_rule(&env);
    let _sock = env.bind_gate_socket();
    let sp = workflow_gate_socket_path(&env.data_dir);
    let rid = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    assert!(
        call_gate_mcp_submit(
            &sp,
            rid,
            "dev",
            1,
            json!({"decision":"pass","summary":"dev done"})
        )
        .accepted
    );
    write_and_commit(
        &env.repo_dir,
        "docs/agents/review-standards.md",
        "baseline line 1\nbaseline line 2\nnew retro rule 3\n",
        "add retro rule",
    );
    let pass_out = call_gate_mcp_submit(
        &sp,
        rid,
        "cr",
        1,
        json!({
            "decision": "pass",
            "summary": "pass with note",
            "blocking": [{"category":"docs","location":"docs/agents/review-standards.md:3","blocking":true,"message":"ignored on pass"}]
        }),
    );
    assert!(pass_out.accepted, "{pass_out:?}");

    let env2 = setup_dev_cr_env();
    commit_baseline_rule(&env2);
    let _sock2 = env2.bind_gate_socket();
    let sp2 = workflow_gate_socket_path(&env2.data_dir);
    let rid2 = env2
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    assert!(
        call_gate_mcp_submit(
            &sp2,
            rid2,
            "dev",
            1,
            json!({"decision":"pass","summary":"ok"})
        )
        .accepted
    );
    write_and_commit(
        &env2.repo_dir,
        "docs/agents/review-standards.md",
        "baseline line 1\nbaseline line 2\nnew 3\n",
        "rule",
    );
    strip_base_commit_sha(&env2, rid2);
    let out_no_sha = call_gate_mcp_submit(
        &sp2,
        rid2,
        "cr",
        1,
        json!({"decision":"rework","summary":"ok","blocking":[{"category":"spec","location":"docs/agents/review-standards.md:3","blocking":true,"message":"no sha"}]}),
    );
    assert!(out_no_sha.accepted, "{out_no_sha:?}");

    let env3 = setup_dev_cr_env();
    commit_baseline_rule(&env3);
    let _sock3 = env3.bind_gate_socket();
    let sp3 = workflow_gate_socket_path(&env3.data_dir);
    let rid3 = env3
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    assert!(
        call_gate_mcp_submit(
            &sp3,
            rid3,
            "dev",
            1,
            json!({"decision":"pass","summary":"ok"})
        )
        .accepted
    );
    write_and_commit(
        &env3.repo_dir,
        "docs/agents/review-standards.md",
        "baseline line 1\nbaseline line 2\nnew 3\n",
        "rule",
    );
    env3.conn
        .execute(
            "UPDATE workflow_runs SET workspace_path = NULL WHERE id = ?1",
            params![rid3],
        )
        .unwrap();
    let out_no_ws = call_gate_mcp_submit(
        &sp3,
        rid3,
        "cr",
        1,
        json!({"decision":"rework","summary":"ok","blocking":[{"category":"spec","location":"docs/agents/review-standards.md:3","blocking":true,"message":"no ws"}]}),
    );
    assert!(out_no_ws.accepted, "{out_no_ws:?}");
}
