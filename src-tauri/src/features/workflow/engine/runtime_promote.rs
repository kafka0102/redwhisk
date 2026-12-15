use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::issue::IssueService;
use crate::types::agent_session::WorkspaceMode;
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::issue::{CreateIssueInput, IssueStatus};
use crate::types::workflow::WorkflowReportMode;
use crate::types::workflow_run::{
    ListWorkflowRunEventsInput, ListWorkflowRunsInput, PromoteSessionToWorkflowInput,
    StartWorkflowRunInput, WorkflowRunDetail, WorkflowRunEventListResponse, WorkflowRunListFilter,
    WorkflowRunListResponse, WorkflowRunNodeStatus, WorkflowWorkspaceMode,
};

use super::effects::EngineState;
use super::recovery::recover_runs_on_startup as plan_startup_recovery;
use super::runtime_events::{
    emit_transition_events, emit_workflow_project_list_changed, emit_workflow_session_list_changed,
};
use super::runtime_service::WorkflowEngineService;
use super::runtime_support::{
    bind_standalone_worktree_to_issue, current_epoch_millis, issue_not_found, load_run_detail,
    open_db, persistence_err, post_node_comment, require_issue, require_project,
    resolve_execution_snapshot, validation_err,
};
use crate::features::workflow::telemetry::collector::collect_transition_telemetry;

impl WorkflowEngineService<'_> {
    pub fn list_workflow_runs(
        &self,
        input: ListWorkflowRunsInput,
    ) -> Result<WorkflowRunListResponse, CommandError> {
        let db = open_db(self.data_dir)?;
        if let Some(pid) = input.project_id {
            require_project(&db.connection, pid)?;
        }
        if let Some(iid) = input.issue_id {
            if iid <= 0 {
                return Err(issue_not_found(iid));
            }
        }
        let runs = WorkflowRunRepository::new(&db.connection)
            .list_run_details(&WorkflowRunListFilter {
                project_id: input.project_id,
                issue_id: input.issue_id,
                statuses: input.statuses,
            })
            .map_err(persistence_err)?;
        Ok(WorkflowRunListResponse { runs })
    }

    pub fn get_workflow_run(&self, run_id: i64) -> Result<WorkflowRunDetail, CommandError> {
        let db = open_db(self.data_dir)?;
        load_run_detail(&db.connection, run_id)
    }

    pub fn list_workflow_run_events(
        &self,
        input: ListWorkflowRunEventsInput,
    ) -> Result<WorkflowRunEventListResponse, CommandError> {
        if input.limit.is_some_and(|limit| limit < 0) {
            return Err(validation_err(
                "workflowEventsLimitInvalid",
                "Workflow run event limit must be non-negative.",
            ));
        }
        let db = open_db(self.data_dir)?;
        let _ = load_run_detail(&db.connection, input.run_id)?;
        let limit = input.limit.map(|v| v as usize);
        let events = WorkflowRunRepository::new(&db.connection)
            .list_events(input.run_id, input.after_seq, limit)
            .map_err(persistence_err)?;
        Ok(WorkflowRunEventListResponse { events })
    }

    pub fn recover_runs_on_startup(&self) -> Result<Vec<WorkflowRunDetail>, CommandError> {
        let db = open_db(self.data_dir)?;
        let repo = WorkflowRunRepository::new(&db.connection);
        let active = repo
            .find_active_runs_for_recovery()
            .map_err(persistence_err)?;
        let states: Vec<EngineState> = active
            .iter()
            .map(|d| EngineState {
                run: d.run.clone(),
                nodes: d.nodes.clone(),
            })
            .collect();
        let now_ms = current_epoch_millis()?;
        let plan = plan_startup_recovery(states, now_ms);
        let mut results = Vec::new();
        for tr in plan.updated_runs {
            let run_id = tr.state.run.id;
            let prev_nodes = active
                .iter()
                .find(|d| d.run.id == run_id)
                .map(|d| d.nodes.clone())
                .unwrap_or_default();
            let sessions_to_close: Vec<i64> = tr
                .state
                .nodes
                .iter()
                .filter(|n| {
                    n.status == WorkflowRunNodeStatus::Failed
                        && n.waiting_reason.as_deref() == Some("app_restarted")
                })
                .filter_map(|n| n.session_id)
                .collect();
            let persisted_events =
                self.commit_transition_db(&db.connection, &tr, &sessions_to_close, now_ms)?;
            collect_transition_telemetry(
                &db.connection,
                self.runtime.tool_counter(),
                &prev_nodes,
                &tr,
                now_ms,
            );
            for sid in sessions_to_close {
                emit_workflow_session_list_changed(
                    self.runtime.app_handle(),
                    Some(self.runtime),
                    tr.state.run.project_id,
                    Some(sid),
                    "session_closed",
                );
            }
            for node in &tr.state.nodes {
                if node.report_mode == WorkflowReportMode::Comment
                    && node.waiting_reason.as_deref() == Some("app_restarted")
                {
                    post_node_comment(&db.connection, self.runtime, &tr.state.run, node);
                }
            }
            emit_transition_events(
                self.runtime.app_handle(),
                Some(self.runtime),
                &tr.state.run,
                &prev_nodes,
                &tr.state.nodes,
                &persisted_events,
            );
            results.push(self.finalize_terminal_run_hooks(&db.connection, run_id)?);
        }
        for run_id in plan.preserved_run_ids {
            results.push(load_run_detail(&db.connection, run_id)?);
        }
        Ok(results)
    }

    pub fn promote_session_to_workflow(
        &self,
        input: PromoteSessionToWorkflowInput,
    ) -> Result<WorkflowRunDetail, CommandError> {
        let db = open_db(self.data_dir)?;
        let project = require_project(&db.connection, input.project_id)?;
        let session = AgentSessionRepository::new(&db.connection)
            .find_by_id(input.source_session_id)
            .map_err(persistence_err)?
            .ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::IssueNotFound,
                    "Agent session was not found.",
                )
                .with_reason("sessionNotFound")
            })?;
        if session.project_id != input.project_id {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Agent session does not belong to this project.",
            )
            .with_reason("sessionNotInProject"));
        }

        enum PromoteTarget {
            ExistingIssue(i64),
            CreateLocalIssue(String),
        }

        let target = if let Some(bound_issue_id) = session.issue_id {
            if let Some(target_id) = input.target_issue_id.filter(|&id| id != bound_issue_id) {
                return Err(validation_err(
                    "workflowPromoteTargetInvalid",
                    &format!(
                        "Single-agent session is already bound to issue #{bound_issue_id}, cannot target #{target_id}."
                    ),
                ));
            }
            PromoteTarget::ExistingIssue(
                require_issue(&db.connection, input.project_id, bound_issue_id)?.id,
            )
        } else if let Some(target_id) = input.target_issue_id {
            let issue = require_issue(&db.connection, input.project_id, target_id)?;
            if !matches!(
                issue.status,
                IssueStatus::Planning
                    | IssueStatus::Backlog
                    | IssueStatus::Running
                    | IssueStatus::Review
            ) {
                return Err(CommandError::new(
                    CommandErrorCode::AgentSessionValidationFailed,
                    "Selected issue cannot start a workflow run in its current status.",
                )
                .with_reason("onlyBacklogCanStart"));
            }
            PromoteTarget::ExistingIssue(issue.id)
        } else {
            let title = input
                .new_issue_title
                .as_deref()
                .map(str::trim)
                .filter(|t| !t.is_empty())
                .ok_or_else(|| {
                    validation_err(
                        "workflowPromoteIssueTitleRequired",
                        "Issue title is required when creating a local issue.",
                    )
                })?
                .to_string();
            PromoteTarget::CreateLocalIssue(title)
        };

        let _ = resolve_execution_snapshot(&db.connection, input.workflow_id, input.team_id)?;

        let issue_id = match target {
            PromoteTarget::ExistingIssue(id) => id,
            PromoteTarget::CreateLocalIssue(title) => {
                let issue_svc = IssueService::new(
                    IssueRepository::new(&db.connection),
                    ProjectRepository::new(&db.connection),
                );
                let created = issue_svc.create_local_issue(CreateIssueInput {
                    project_id: input.project_id,
                    title,
                    description: input.new_issue_description.unwrap_or_default(),
                    status: Some(IssueStatus::Backlog),
                    label_ids: Vec::new(),
                    attachments: Vec::new(),
                })?;
                emit_workflow_project_list_changed(
                    self.runtime.app_handle(),
                    input.project_id,
                    "issue_activity",
                );
                created.id
            }
        };

        let workspace_mode = input
            .workspace_mode
            .unwrap_or(match session.workspace_mode {
                WorkspaceMode::Worktree => WorkflowWorkspaceMode::Worktree,
                WorkspaceMode::CurrentBranch => WorkflowWorkspaceMode::CurrentBranch,
            });
        if workspace_mode == WorkflowWorkspaceMode::Worktree && session.issue_id.is_none() {
            bind_standalone_worktree_to_issue(
                &db.connection,
                &project.repo_path,
                input.project_id,
                issue_id,
                &session,
            )?;
        }
        let summary = input
            .source_context_summary
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                session
                    .latest_output
                    .clone()
                    .filter(|s| !s.trim().is_empty())
            });
        self.start_workflow_run(StartWorkflowRunInput {
            project_id: input.project_id,
            issue_id,
            workflow_id: input.workflow_id,
            team_id: input.team_id,
            overrides: input.overrides,
            skipped_node_ids: input.skipped_node_ids,
            workspace_mode,
            target_branch: input.target_branch.or(session.target_branch),
            worktree_setup_command: input
                .worktree_setup_command
                .or(session.worktree_setup_command),
            source_session_id: Some(session.id),
            source_context_summary: summary,
        })
    }
}
