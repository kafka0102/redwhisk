use tauri::Emitter;

use crate::types::delete_progress::{
    DeleteProgressEvent, DeleteProgressPhase, DeleteProgressScope,
};

pub const DELETE_PROGRESS_EVENT: &str = "delete-progress";

pub(crate) type DeleteProgressSink<'a> = dyn Fn(DeleteProgressEvent) + 'a;

pub(crate) fn emit_delete_progress(app: &tauri::AppHandle, event: &DeleteProgressEvent) {
    let _ = app.emit(DELETE_PROGRESS_EVENT, event);
}

pub(crate) struct DeleteStepPlan {
    pub(crate) scope: DeleteProgressScope,
    pub(crate) project_id: i64,
    pub(crate) issue_id: Option<i64>,
    pub(crate) session_id: Option<i64>,
    pub(crate) steps: Vec<DeleteProgressPhase>,
}

impl DeleteStepPlan {
    pub(crate) fn standalone_session(
        project_id: i64,
        session_id: i64,
        has_runtime: bool,
        has_worktree_cleanup: bool,
    ) -> Self {
        let mut steps = Vec::with_capacity(4);
        if has_runtime {
            steps.push(DeleteProgressPhase::StoppingRuntime);
        }
        if has_worktree_cleanup {
            steps.push(DeleteProgressPhase::CleaningWorktree);
        }
        steps.push(DeleteProgressPhase::DeletingRecord);
        steps.push(DeleteProgressPhase::CleaningStorage);
        Self {
            scope: DeleteProgressScope::StandaloneSession,
            project_id,
            issue_id: None,
            session_id: Some(session_id),
            steps,
        }
    }

    pub(crate) fn issue(
        project_id: i64,
        issue_id: i64,
        has_remote_host: bool,
        has_sessions: bool,
        has_worktree_cleanup: bool,
    ) -> Self {
        let mut steps = Vec::with_capacity(5);
        if has_remote_host {
            steps.push(DeleteProgressPhase::DeletingRemoteHost);
        }
        steps.push(DeleteProgressPhase::DeletingRecord);
        if has_sessions {
            steps.push(DeleteProgressPhase::StoppingRuntime);
        }
        if has_worktree_cleanup {
            steps.push(DeleteProgressPhase::CleaningWorktree);
        }
        steps.push(DeleteProgressPhase::CleaningStorage);
        Self {
            scope: DeleteProgressScope::Issue,
            project_id,
            issue_id: Some(issue_id),
            session_id: None,
            steps,
        }
    }

    pub(crate) fn emit(
        &self,
        sink: Option<&DeleteProgressSink<'_>>,
        phase: DeleteProgressPhase,
        detail: Option<String>,
    ) {
        let Some(sink) = sink else {
            return;
        };
        sink(DeleteProgressEvent {
            scope: self.scope,
            project_id: self.project_id,
            issue_id: self.issue_id,
            session_id: self.session_id,
            phase,
            steps: self.steps.clone(),
            detail,
        });
    }
}
