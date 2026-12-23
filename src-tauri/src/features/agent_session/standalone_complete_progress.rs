use crate::features::issue::CompletionProgressSink;
use crate::types::agent_session::AgentSessionRecord;
use crate::types::completion_progress::{
    CompletionNoMergeReason, CompletionProgressEvent, CompletionProgressPhase,
    CompletionProgressRoute, CompletionProgressScope,
};

pub(super) struct StandaloneProgressPlan {
    project_id: i64,
    session_id: i64,
    route: CompletionProgressRoute,
    no_merge_reason: Option<CompletionNoMergeReason>,
    steps: Vec<CompletionProgressPhase>,
}

impl StandaloneProgressPlan {
    pub(super) fn no_merge(session: &AgentSessionRecord, reason: CompletionNoMergeReason) -> Self {
        Self {
            project_id: session.project_id,
            session_id: session.id,
            route: CompletionProgressRoute::NoMerge,
            no_merge_reason: Some(reason),
            steps: vec![
                CompletionProgressPhase::DetectingWorkspace,
                CompletionProgressPhase::ArchivingAndCompleting,
            ],
        }
    }

    pub(super) fn worktree_reconcile(
        session: &AgentSessionRecord,
        discard_dirty: bool,
        no_new_commits: bool,
    ) -> Self {
        let mut steps = vec![CompletionProgressPhase::DetectingWorkspace];
        if discard_dirty {
            steps.push(CompletionProgressPhase::DiscardingChanges);
        }
        let (route, no_merge_reason) = if no_new_commits {
            (
                CompletionProgressRoute::NoMerge,
                Some(CompletionNoMergeReason::NoNewCommits),
            )
        } else {
            steps.push(CompletionProgressPhase::MergingWorktree);
            (CompletionProgressRoute::StandaloneWorktree, None)
        };
        steps.push(CompletionProgressPhase::CleaningWorktree);
        steps.push(CompletionProgressPhase::ArchivingAndCompleting);
        Self {
            project_id: session.project_id,
            session_id: session.id,
            route,
            no_merge_reason,
            steps,
        }
    }

    pub(super) fn emit(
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
            scope: CompletionProgressScope::StandaloneSession,
            project_id: self.project_id,
            issue_id: None,
            session_id: Some(self.session_id),
            route: self.route,
            phase,
            steps: self.steps.clone(),
            no_merge_reason,
            detail,
        });
    }
}

pub(super) fn emit_no_merge_and_archive(
    session: &AgentSessionRecord,
    sink: Option<&CompletionProgressSink<'_>>,
    reason: CompletionNoMergeReason,
    detecting_detail: Option<String>,
) {
    let plan = StandaloneProgressPlan::no_merge(session, reason);
    plan.emit(
        sink,
        CompletionProgressPhase::DetectingWorkspace,
        detecting_detail,
    );
    plan.emit(sink, CompletionProgressPhase::ArchivingAndCompleting, None);
}
