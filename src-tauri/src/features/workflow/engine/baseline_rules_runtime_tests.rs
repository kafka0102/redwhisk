use std::fs;

use rusqlite::params;
use serde_json::{json, Value};

use super::baseline_rules_tests::{git_head, write_and_commit};
use super::runtime_test_fixtures::{
    call_gate_mcp_submit, make_node, run_git, setup_env_with_nodes, TestRuntimeEnv,
};
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::workflow::gate_mcp::socket::workflow_gate_socket_path;
use crate::features::workflow::templates::builtin_workflow_templates;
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
fn downstream_agent_prompt_omits_baseline_isolation_section() {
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
    assert!(
        !cr_prompt.contains("Baseline review standard (Auto Retro isolation):"),
        "unexpected baseline isolation header in cr prompt: {cr_prompt}"
    );

    // Approval -> downstream agent node must also omit the isolation section.
    let fb_env = setup_env_with_nodes(|m| {
        vec![
            make_node("gate", "Gate", WorkflowNodeType::Approval, Some(m)),
            make_node("cr", "Review", WorkflowNodeType::Agent, Some(m)),
        ]
    });
    commit_baseline_rule(&fb_env);
    let fb_started = fb_env.start_default_run(WorkflowWorkspaceMode::Worktree);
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
    let fb_cr_prompt = query_session_prompt(&fb_env, fb_cr_sid);
    assert!(!fb_cr_prompt.contains("Baseline review standard (Auto Retro isolation):"));
}

#[test]
fn submit_gate_rework_accepts_new_rule_citations_in_agents_md_and_docs() {
    let env = setup_dev_cr_env();
    commit_baseline_rule(&env);
    write_and_commit(
        &env.repo_dir,
        "AGENTS.md",
        "rule 1\nrule 2\n",
        "base AGENTS",
    );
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
        "AGENTS.md",
        "rule 1\nrule 2\nnew run rule 3\n",
        "modify AGENTS during run",
    );
    write_and_commit(
        &env.repo_dir,
        "docs/agents/review-standards.md",
        "baseline line 1\nbaseline line 2\nnew doc rule 3\n",
        "modify review standards during run",
    );

    let out = call_gate_mcp_submit(
        &sp,
        rid,
        "cr",
        1,
        json!({
            "decision": "rework",
            "summary": "rework cites updated AGENTS.md and review standards",
            "blocking": [
                {
                    "category": "spec",
                    "location": "AGENTS.md:3",
                    "blocking": true,
                    "message": "violates updated AGENTS.md:3",
                    "fixRequirement": "follow docs/agents/review-standards.md#L3"
                }
            ]
        }),
    );
    assert!(out.accepted, "expected rework accepted, got: {out:?}");
    assert_eq!(out.error_code, None);

    let after = env.svc().get_workflow_run(rid).unwrap();
    assert_eq!(after.nodes[0].status, WorkflowRunNodeStatus::Running);
    assert_eq!(after.nodes[0].attempt, 2);
    assert_eq!(after.nodes[1].rework_count, 1);
}

#[test]
fn builtin_templates_omit_isolation_wording_and_use_three_section_format() {
    let templates = builtin_workflow_templates().expect("templates.json should deserialize");
    assert_eq!(templates.len(), 4);

    for tpl in &templates {
        assert!(
            !tpl.description.contains("豁免本轮新增规则")
                && !tpl.description.contains("Auto Retro"),
            "template {} description contains removed wording: {}",
            tpl.key,
            tpl.description
        );
        for node in &tpl.nodes {
            assert!(
                !node.instruction.contains("豁免本轮新增规则")
                    && !node.instruction.contains("Auto Retro"),
                "template {}/{} instruction contains removed wording: {}",
                tpl.key,
                node.id,
                node.instruction
            );
            if matches!(tpl.key.as_str(), "fullstack" | "bugfix" | "single")
                && matches!(
                    node.node_type,
                    WorkflowNodeType::Agent | WorkflowNodeType::Interactive
                )
            {
                for heading in ["【目标与输入】", "【执行要点】", "【产出与交接】"]
                {
                    assert!(
                        node.instruction.contains(heading),
                        "template {}/{} missing heading {heading}: {}",
                        tpl.key,
                        node.id,
                        node.instruction
                    );
                }
            }
        }
    }
}
