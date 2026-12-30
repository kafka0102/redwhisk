//! Delete progress event contract and plan unit tests.

use std::sync::Mutex;

use super::delete_progress::{DeleteStepPlan, DELETE_PROGRESS_EVENT};
use crate::types::delete_progress::{
    DeleteProgressEvent, DeleteProgressPhase, DeleteProgressScope,
};

use DeleteProgressPhase as P;
use DeleteProgressScope as S;

#[test]
fn delete_progress_event_constant_matches_contract() {
    assert_eq!(DELETE_PROGRESS_EVENT, "delete-progress");
}

#[test]
fn delete_progress_event_serde_uses_camel_case_snake_case_and_omits_none() {
    let ev = DeleteProgressEvent {
        scope: S::StandaloneSession,
        project_id: 7,
        issue_id: None,
        session_id: Some(42),
        phase: P::CleaningWorktree,
        steps: vec![
            P::StoppingRuntime,
            P::CleaningWorktree,
            P::DeletingRecord,
            P::CleaningStorage,
        ],
        detail: Some("feat/standalone-demo".into()),
    };
    let value = serde_json::to_value(&ev).expect("serialize");
    assert_eq!(value["scope"], "standalone_session");
    assert_eq!(value["projectId"], 7);
    assert!(value.get("issueId").is_none());
    assert_eq!(value["sessionId"], 42);
    assert_eq!(value["phase"], "cleaning_worktree");
    assert_eq!(
        value["steps"],
        serde_json::json!([
            "stopping_runtime",
            "cleaning_worktree",
            "deleting_record",
            "cleaning_storage"
        ])
    );
    assert_eq!(value["detail"], "feat/standalone-demo");

    let decoded: DeleteProgressEvent = serde_json::from_value(value).expect("deserialize");
    assert_eq!(decoded, ev);
}

#[test]
fn delete_progress_event_issue_scope_and_remote_host_phase_roundtrip_without_optional_fields() {
    let ev = DeleteProgressEvent {
        scope: S::Issue,
        project_id: 3,
        issue_id: Some(19),
        session_id: None,
        phase: P::DeletingRemoteHost,
        steps: vec![P::DeletingRemoteHost, P::DeletingRecord, P::CleaningStorage],
        detail: None,
    };
    let value = serde_json::to_value(&ev).expect("serialize");
    assert_eq!(value["scope"], "issue");
    assert_eq!(value["projectId"], 3);
    assert_eq!(value["issueId"], 19);
    assert!(value.get("sessionId").is_none());
    assert_eq!(value["phase"], "deleting_remote_host");
    assert!(value.get("detail").is_none());

    let decoded: DeleteProgressEvent = serde_json::from_value(value).expect("deserialize");
    assert_eq!(decoded, ev);
}

#[test]
fn delete_step_plan_standalone_session_emits_expected_sequence_and_noop_without_sink() {
    let plan = DeleteStepPlan::standalone_session(11, 22, true, true);
    assert_eq!(
        plan.steps,
        vec![
            P::StoppingRuntime,
            P::CleaningWorktree,
            P::DeletingRecord,
            P::CleaningStorage,
        ]
    );

    plan.emit(None, P::StoppingRuntime, None);

    let captured = Mutex::new(Vec::<DeleteProgressEvent>::new());
    let sink = |event: DeleteProgressEvent| {
        captured.lock().expect("lock").push(event);
    };
    plan.emit(Some(&sink), P::StoppingRuntime, None);
    plan.emit(
        Some(&sink),
        P::CleaningWorktree,
        Some("rw/standalone-22".into()),
    );
    plan.emit(Some(&sink), P::DeletingRecord, None);
    plan.emit(Some(&sink), P::CleaningStorage, None);

    let events = captured.into_inner().expect("inner");
    assert_eq!(events.len(), 4);
    assert_eq!(events[0].scope, S::StandaloneSession);
    assert_eq!(events[0].project_id, 11);
    assert_eq!(events[0].issue_id, None);
    assert_eq!(events[0].session_id, Some(22));
    assert_eq!(events[0].detail, None);
    assert_eq!(events[1].phase, P::CleaningWorktree);
    assert_eq!(events[1].detail.as_deref(), Some("rw/standalone-22"));
    assert_eq!(events[2].phase, P::DeletingRecord);
    assert_eq!(events[3].phase, P::CleaningStorage);
}
