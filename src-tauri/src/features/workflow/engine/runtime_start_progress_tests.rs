use std::time::Duration;

use super::runtime_events::RecordedWorkflowEvent;
use super::runtime_test_fixtures::{make_node, run_git, setup_env_with_nodes, wait_until};
use crate::features::workflow::service::save_workflow_definition_in_connection;
use crate::types::agent_session::IssueSessionStartProgressPhase;
use crate::types::workflow::{SaveWorkflowDefinitionInput, WorkflowNodeConfig, WorkflowNodeType};
use crate::types::workflow_run::WorkflowWorkspaceMode;

#[test]
fn root_workflow_first_node_emits_issue_session_start_progress_and_second_node_does_not() {
    let env = setup_env_with_nodes(|mid| {
        vec![
            make_node("n0", "Plan", WorkflowNodeType::Interactive, Some(mid)),
            make_node("n1", "Implement", WorkflowNodeType::Interactive, Some(mid)),
        ]
    });
    let svc = env.svc();

    let mut wt_input = env.start_input(10, WorkflowWorkspaceMode::Worktree);
    wt_input.target_branch = Some("main".to_string());
    wt_input.worktree_setup_command = Some("  touch wf_setup.txt  ".to_string());
    let run = svc
        .start_workflow_run(wt_input)
        .expect("start root workflow");

    let recorded = env.runtime.take_recorded_events();
    let progress_events: Vec<_> = recorded
        .into_iter()
        .filter_map(|evt| match evt {
            RecordedWorkflowEvent::IssueSessionStartProgress(p) => Some(p),
            _ => None,
        })
        .collect();
    assert_eq!(progress_events.len(), 3);
    assert_eq!(progress_events[0].project_id, 1);
    assert_eq!(progress_events[0].issue_id, 10);
    assert_eq!(
        progress_events[0].phase,
        IssueSessionStartProgressPhase::CreatingWorktree
    );
    let wt_cmd = progress_events[0]
        .command
        .as_deref()
        .expect("creating_worktree command");
    assert!(wt_cmd.starts_with("git worktree add -B "));
    assert!(wt_cmd.contains(run.run.workspace_path.as_deref().expect("workspace_path")));
    assert!(wt_cmd.ends_with(" main"));

    assert_eq!(
        progress_events[1].phase,
        IssueSessionStartProgressPhase::RunningSetupCommand
    );
    assert_eq!(
        progress_events[1].command.as_deref(),
        Some("touch wf_setup.txt")
    );

    assert_eq!(
        progress_events[2].phase,
        IssueSessionStartProgressPhase::StartingSession
    );
    assert_eq!(progress_events[2].command, None);

    // 推进到第二个节点（此时已有 anchor_session_id）：不得再发射 issue-session-start-progress。
    svc.complete_interactive_node(run.run.id, "n0", None)
        .expect("complete n0");
    wait_until(Duration::from_secs(5), || {
        (env.captured.lock().unwrap().len() >= 2).then_some(())
    });
    let second_node_progress: Vec<_> = env
        .runtime
        .take_recorded_events()
        .into_iter()
        .filter_map(|evt| match evt {
            RecordedWorkflowEvent::IssueSessionStartProgress(p) => Some(p),
            _ => None,
        })
        .collect();
    assert!(
        second_node_progress.is_empty(),
        "subsequent node with anchor_session_id must not emit start progress: {second_node_progress:?}"
    );

    // 当前分支模式不发射 worktree / setup 进度事件。
    env.insert_issue(11, "Current branch workflow");
    svc.start_workflow_run(env.start_input(11, WorkflowWorkspaceMode::CurrentBranch))
        .expect("start current branch workflow");
    let cb_progress: Vec<_> = env
        .runtime
        .take_recorded_events()
        .into_iter()
        .filter_map(|evt| match evt {
            RecordedWorkflowEvent::IssueSessionStartProgress(p) => Some(p),
            _ => None,
        })
        .collect();
    assert!(cb_progress.is_empty());
}

#[test]
fn subworkflow_child_run_does_not_emit_issue_session_start_progress() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "child_n0",
            "ChildInteractive",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let child_wf_id = env.workflow_id;
    let parent_wf = save_workflow_definition_in_connection(
        &env.conn,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "Parent Workflow".to_string(),
            default_team_id: env.team_id,
            template_key: None,
            nodes: vec![WorkflowNodeConfig {
                sub_workflow_id: Some(child_wf_id),
                ..make_node("p_sub", "RunChild", WorkflowNodeType::SubWorkflow, None)
            }],
        },
    )
    .expect("save parent workflow");

    let mut start_in = env.start_input(10, WorkflowWorkspaceMode::Worktree);
    start_in.workflow_id = Some(parent_wf.id);
    start_in.target_branch = Some("main".to_string());
    env.svc()
        .start_workflow_run(start_in)
        .expect("start parent workflow with subworkflow");

    wait_until(Duration::from_secs(5), || {
        (!env.captured.lock().unwrap().is_empty()).then_some(())
    });

    let progress_events: Vec<_> = env
        .runtime
        .take_recorded_events()
        .into_iter()
        .filter_map(|evt| match evt {
            RecordedWorkflowEvent::IssueSessionStartProgress(p) => Some(p),
            _ => None,
        })
        .collect();
    assert!(
        progress_events.is_empty(),
        "child subworkflow run (parent_run_id = Some) must not emit issue-session-start-progress: {progress_events:?}"
    );
}

#[test]
fn root_workflow_with_worktreeinclude_emits_copying_worktree_includes_before_setup() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Plan",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    std::fs::write(env.repo_dir.join(".gitignore"), ".env\n").unwrap();
    std::fs::write(env.repo_dir.join(".worktreeinclude"), ".env\n").unwrap();
    run_git(&env.repo_dir, &["add", ".gitignore", ".worktreeinclude"]);
    run_git(&env.repo_dir, &["commit", "-m", "add worktreeinclude"]);
    std::fs::write(env.repo_dir.join(".env"), "WF_ENV=1\n").unwrap();

    let mut wt_input = env.start_input(10, WorkflowWorkspaceMode::Worktree);
    wt_input.target_branch = Some("main".to_string());
    wt_input.worktree_setup_command = Some("test -f .env".to_string());
    env.svc()
        .start_workflow_run(wt_input)
        .expect("start root workflow with worktreeinclude");

    let progress_events: Vec<_> = env
        .runtime
        .take_recorded_events()
        .into_iter()
        .filter_map(|evt| match evt {
            RecordedWorkflowEvent::IssueSessionStartProgress(p) => Some((p.phase, p.command)),
            _ => None,
        })
        .collect();
    assert_eq!(progress_events.len(), 4);
    assert_eq!(
        progress_events[0].0,
        IssueSessionStartProgressPhase::CreatingWorktree
    );
    assert_eq!(
        progress_events[1],
        (
            IssueSessionStartProgressPhase::CopyingWorktreeIncludes,
            Some(".worktreeinclude".to_string())
        )
    );
    assert_eq!(
        progress_events[2],
        (
            IssueSessionStartProgressPhase::RunningSetupCommand,
            Some("test -f .env".to_string())
        )
    );
    assert_eq!(
        progress_events[3],
        (IssueSessionStartProgressPhase::StartingSession, None)
    );
}
