use rusqlite::Connection;
use tauri::Emitter;

use crate::types::agent_session::AgentSessionRecord;
use crate::types::completion_progress::{
    CompletionNoMergeReason, CompletionProgressEvent, CompletionProgressPhase,
    CompletionProgressRoute, CompletionProgressScope,
};
use crate::types::errors::CommandError;
use crate::types::issue::IssueRecord;

use super::remote_close::pending_remote_close_target_labels;
use super::state_machine::{CompletionWorld, Effect, RemoteCloseMode, Transition};

pub const COMPLETION_PROGRESS_EVENT: &str = "completion-progress";

pub(crate) type CompletionProgressSink<'a> = dyn Fn(CompletionProgressEvent) + 'a;

pub(crate) fn emit_completion_progress(app: &tauri::AppHandle, event: &CompletionProgressEvent) {
    let _ = app.emit(COMPLETION_PROGRESS_EVENT, event);
}

pub(crate) struct CompletionStepPlan {
    pub(crate) scope: CompletionProgressScope,
    pub(crate) project_id: i64,
    pub(crate) issue_id: Option<i64>,
    pub(crate) session_id: Option<i64>,
    pub(crate) route: CompletionProgressRoute,
    pub(crate) no_merge_reason: Option<CompletionNoMergeReason>,
    pub(crate) steps: Vec<CompletionProgressPhase>,
    pub(crate) remote_close_detail: Option<String>,
}

impl CompletionStepPlan {
    pub(crate) fn has_step(&self, phase: CompletionProgressPhase) -> bool {
        self.steps.contains(&phase)
    }

    pub(crate) fn emit(
        &self,
        sink: Option<&CompletionProgressSink<'_>>,
        phase: CompletionProgressPhase,
        detail: Option<String>,
    ) {
        let Some(sink) = sink else {
            return;
        };
        let no_merge_reason = if phase == CompletionProgressPhase::DetectingWorkspace {
            self.no_merge_reason
        } else {
            None
        };
        sink(CompletionProgressEvent {
            scope: self.scope,
            project_id: self.project_id,
            issue_id: self.issue_id,
            session_id: self.session_id,
            route: self.route,
            phase,
            steps: self.steps.clone(),
            no_merge_reason,
            detail,
        });
    }

    pub(crate) fn issue_no_session_remote_close(
        project_id: i64,
        issue_id: i64,
        remote_close_detail: String,
    ) -> Self {
        Self {
            scope: CompletionProgressScope::IssueNoSession,
            project_id,
            issue_id: Some(issue_id),
            session_id: None,
            route: CompletionProgressRoute::RemoteCloseOnly,
            no_merge_reason: None,
            steps: vec![
                CompletionProgressPhase::ClosingRemoteIssue,
                CompletionProgressPhase::CommittingCompletion,
            ],
            remote_close_detail: Some(remote_close_detail),
        }
    }

    pub(crate) fn build_issue_flow_plan(
        conn: &Connection,
        issue: &IssueRecord,
        session: &AgentSessionRecord,
        world: &CompletionWorld,
        transition: &Transition,
        awaiting_remote_close_retry: bool,
        from_closeout_decision: bool,
    ) -> Result<Option<(Self, Option<String>)>, CommandError> {
        if transition
            .effects
            .iter()
            .any(|effect| matches!(effect, Effect::PublishPullRequest { .. }))
        {
            let steps = if from_closeout_decision {
                vec![
                    CompletionProgressPhase::PushingBranch,
                    CompletionProgressPhase::PublishingChangeRequest,
                    CompletionProgressPhase::ArchivingAndCompleting,
                ]
            } else {
                vec![
                    CompletionProgressPhase::DetectingWorkspace,
                    CompletionProgressPhase::PushingBranch,
                    CompletionProgressPhase::PublishingChangeRequest,
                    CompletionProgressPhase::ArchivingAndCompleting,
                ]
            };
            return Ok(Some((
                Self {
                    scope: CompletionProgressScope::IssueFlow,
                    project_id: issue.project_id,
                    issue_id: Some(issue.id),
                    session_id: Some(session.id),
                    route: CompletionProgressRoute::OpenPullRequest,
                    no_merge_reason: None,
                    steps,
                    remote_close_detail: None,
                },
                None,
            )));
        }

        let has_reconcile = transition
            .effects
            .iter()
            .any(|effect| matches!(effect, Effect::AttemptRebaseAndCleanup { .. }));
        let remote_close_mode = transition.effects.iter().find_map(|effect| match effect {
            Effect::CommitCompletion {
                remote_close_mode, ..
            } => Some(*remote_close_mode),
            _ => None,
        });
        if !has_reconcile && remote_close_mode.is_none() {
            return Ok(None);
        }

        let remote_labels = if remote_close_mode == Some(RemoteCloseMode::Attempt) {
            pending_remote_close_target_labels(
                conn,
                issue.project_id,
                issue.id,
                transition.new_state.closeout_action,
            )?
        } else {
            Vec::new()
        };
        let remote_close_detail = (!remote_labels.is_empty()).then(|| remote_labels.join(", "));

        if awaiting_remote_close_retry {
            let Some(detail) = remote_close_detail else {
                return Ok(None);
            };
            return Ok(Some((
                Self {
                    scope: CompletionProgressScope::IssueFlow,
                    project_id: issue.project_id,
                    issue_id: Some(issue.id),
                    session_id: Some(session.id),
                    route: CompletionProgressRoute::RemoteCloseOnly,
                    no_merge_reason: None,
                    steps: vec![
                        CompletionProgressPhase::ClosingRemoteIssue,
                        CompletionProgressPhase::ArchivingAndCompleting,
                    ],
                    remote_close_detail: Some(detail),
                },
                None,
            )));
        }

        if has_reconcile {
            let mut steps = vec![CompletionProgressPhase::DetectingWorkspace];
            if transition.new_state.dirty_already_skipped() {
                steps.push(CompletionProgressPhase::DiscardingChanges);
            }
            let (route, no_merge_reason, initial_detail) = if world.worktree_has_no_new_commits {
                (
                    CompletionProgressRoute::NoMerge,
                    Some(CompletionNoMergeReason::NoNewCommits),
                    None,
                )
            } else {
                steps.push(CompletionProgressPhase::MergingWorktree);
                let target_branch = session
                    .origin_branch
                    .as_deref()
                    .or(session.target_branch.as_deref());
                let detail =
                    session.workspace_branch.as_deref().zip(target_branch).map(
                        |(workspace_branch, target)| format!("{workspace_branch} -> {target}"),
                    );
                (CompletionProgressRoute::MergeToBase, None, detail)
            };
            steps.push(CompletionProgressPhase::CleaningWorktree);
            if remote_close_detail.is_some() {
                steps.push(CompletionProgressPhase::ClosingRemoteIssue);
            }
            steps.push(CompletionProgressPhase::ArchivingAndCompleting);
            return Ok(Some((
                Self {
                    scope: CompletionProgressScope::IssueFlow,
                    project_id: issue.project_id,
                    issue_id: Some(issue.id),
                    session_id: Some(session.id),
                    route,
                    no_merge_reason,
                    steps,
                    remote_close_detail,
                },
                initial_detail,
            )));
        }

        let no_merge_reason = if world.workspace_missing {
            CompletionNoMergeReason::AlreadyMerged
        } else if transition.new_state.worktree_cleanup_decision == Some(false) {
            CompletionNoMergeReason::KeepExternalWorktree
        } else {
            CompletionNoMergeReason::CurrentBranch
        };
        let initial_detail = match no_merge_reason {
            CompletionNoMergeReason::CurrentBranch => {
                world.current_branch.clone().filter(|b| !b.is_empty())
            }
            _ => None,
        };
        let mut steps = vec![CompletionProgressPhase::DetectingWorkspace];
        if remote_close_detail.is_some() {
            steps.push(CompletionProgressPhase::ClosingRemoteIssue);
        }
        steps.push(CompletionProgressPhase::ArchivingAndCompleting);
        Ok(Some((
            Self {
                scope: CompletionProgressScope::IssueFlow,
                project_id: issue.project_id,
                issue_id: Some(issue.id),
                session_id: Some(session.id),
                route: CompletionProgressRoute::NoMerge,
                no_merge_reason: Some(no_merge_reason),
                steps,
                remote_close_detail,
            },
            initial_detail,
        )))
    }
}
