use super::attention_commands::{
    get_attention_snapshot_with_hub, sync_attention_snapshot_with_hub,
    ATTENTION_SNAPSHOT_UPDATED_EVENT,
};
use super::attention_hub::AttentionHub;
use crate::types::attention::{
    AttentionItem, AttentionItemKind, AttentionScopeKind, AttentionSnapshot, AttentionUrgency,
    SyncAttentionSnapshotInput,
};
use crate::types::errors::CommandErrorCode;

fn sample_item(session_id: i64, project_id: i64) -> AttentionItem {
    AttentionItem {
        session_id,
        project_id,
        project_name: format!("Project {project_id}"),
        title: format!("Session {session_id}"),
        kind: AttentionItemKind::PermissionRequested,
        urgency: AttentionUrgency::Urgent,
        summary: "Waiting for approval".into(),
        updated_at: 1_700_000_000_000,
        is_synthetic_workflow: false,
    }
}

fn empty_all_input() -> SyncAttentionSnapshotInput {
    SyncAttentionSnapshotInput {
        scope_kind: AttentionScopeKind::All,
        scope_project_id: None,
        badge_count: 0,
        items: Vec::new(),
        global_badge_count: 0,
        global_items: Vec::new(),
    }
}

#[test]
fn attention_hub_initial_snapshot_is_empty_revision_zero() {
    let hub = AttentionHub::new();
    let snapshot = hub.get_snapshot().expect("initial snapshot");
    assert_eq!(snapshot, AttentionSnapshot::default());
    assert_eq!(snapshot.revision, 0);
    assert_eq!(snapshot.scope_kind, AttentionScopeKind::All);
    assert_eq!(snapshot.scope_project_id, None);
    assert_eq!(snapshot.badge_count, 0);
    assert_eq!(snapshot.global_badge_count, 0);
    assert!(snapshot.items.is_empty());
    assert!(snapshot.global_items.is_empty());
    assert_eq!(
        ATTENTION_SNAPSHOT_UPDATED_EVENT,
        "attention-snapshot-updated"
    );
}

#[test]
fn sync_attention_snapshot_increments_revision_only_on_change() {
    let hub = AttentionHub::new();
    let mut emitted = Vec::new();

    // Same as initial default snapshot -> no revision bump and no event.
    let unchanged = sync_attention_snapshot_with_hub(&hub, empty_all_input(), |snap| {
        emitted.push(snap.revision);
    })
    .expect("unchanged initial sync");
    assert_eq!(unchanged.revision, 0);
    assert!(emitted.is_empty());

    let item = sample_item(10, 1);
    let global_item = sample_item(20, 2);
    let input = SyncAttentionSnapshotInput {
        scope_kind: AttentionScopeKind::Project,
        scope_project_id: Some(1),
        badge_count: 1,
        items: vec![item.clone()],
        global_badge_count: 2,
        global_items: vec![item, global_item],
    };

    let first = sync_attention_snapshot_with_hub(&hub, input.clone(), |snap| {
        emitted.push(snap.revision);
    })
    .expect("first changed sync");
    assert_eq!(first.revision, 1);
    assert_eq!(first.scope_kind, AttentionScopeKind::Project);
    assert_eq!(first.scope_project_id, Some(1));
    assert_eq!(first.badge_count, 1);
    assert_eq!(first.global_badge_count, 2);
    assert_eq!(emitted, vec![1]);

    // Repeating identical payload is idempotent.
    let second = sync_attention_snapshot_with_hub(&hub, input, |snap| {
        emitted.push(snap.revision);
    })
    .expect("idempotent sync");
    assert_eq!(second, first);
    assert_eq!(emitted, vec![1]);

    let loaded = get_attention_snapshot_with_hub(&hub).expect("get snapshot");
    assert_eq!(loaded, first);
}

#[test]
fn sync_attention_snapshot_rejects_missing_or_non_positive_project_scope() {
    let hub = AttentionHub::new();

    let missing_err = sync_attention_snapshot_with_hub(
        &hub,
        SyncAttentionSnapshotInput {
            scope_kind: AttentionScopeKind::Project,
            scope_project_id: None,
            badge_count: 0,
            items: Vec::new(),
            global_badge_count: 0,
            global_items: Vec::new(),
        },
        |_| panic!("must not emit on validation error"),
    )
    .expect_err("project scope without project id must fail");
    assert_eq!(
        missing_err.code,
        CommandErrorCode::AgentSessionValidationFailed
    );
    assert_eq!(
        missing_err.reason.as_deref(),
        Some("attentionScopeProjectRequired")
    );

    let zero_err = sync_attention_snapshot_with_hub(
        &hub,
        SyncAttentionSnapshotInput {
            scope_kind: AttentionScopeKind::Project,
            scope_project_id: Some(0),
            badge_count: 0,
            items: Vec::new(),
            global_badge_count: 0,
            global_items: Vec::new(),
        },
        |_| panic!("must not emit on validation error"),
    )
    .expect_err("project scope with zero project id must fail");
    assert_eq!(
        zero_err.code,
        CommandErrorCode::AgentSessionValidationFailed
    );
    assert_eq!(
        zero_err.reason.as_deref(),
        Some("attentionScopeProjectRequired")
    );

    let negative_err = sync_attention_snapshot_with_hub(
        &hub,
        SyncAttentionSnapshotInput {
            scope_kind: AttentionScopeKind::Project,
            scope_project_id: Some(-3),
            badge_count: 0,
            items: Vec::new(),
            global_badge_count: 0,
            global_items: Vec::new(),
        },
        |_| panic!("must not emit on validation error"),
    )
    .expect_err("project scope with negative project id must fail");
    assert_eq!(
        negative_err.code,
        CommandErrorCode::AgentSessionValidationFailed
    );
    assert_eq!(
        negative_err.reason.as_deref(),
        Some("attentionScopeProjectRequired")
    );
}

#[test]
fn sync_attention_snapshot_rejects_unexpected_project_id_for_all_scope() {
    let hub = AttentionHub::new();

    let err = sync_attention_snapshot_with_hub(
        &hub,
        SyncAttentionSnapshotInput {
            scope_kind: AttentionScopeKind::All,
            scope_project_id: Some(7),
            badge_count: 0,
            items: Vec::new(),
            global_badge_count: 0,
            global_items: Vec::new(),
        },
        |_| panic!("must not emit on validation error"),
    )
    .expect_err("all scope with project id must fail");
    assert_eq!(err.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(
        err.reason.as_deref(),
        Some("attentionScopeProjectUnexpected")
    );
}

#[test]
fn sync_attention_snapshot_rejects_primary_and_global_badge_count_mismatch() {
    let hub = AttentionHub::new();

    let primary_err = sync_attention_snapshot_with_hub(
        &hub,
        SyncAttentionSnapshotInput {
            scope_kind: AttentionScopeKind::All,
            scope_project_id: None,
            badge_count: 1,
            items: Vec::new(),
            global_badge_count: 0,
            global_items: Vec::new(),
        },
        |_| panic!("must not emit on validation error"),
    )
    .expect_err("primary badge mismatch must fail");
    assert_eq!(
        primary_err.code,
        CommandErrorCode::AgentSessionValidationFailed
    );
    assert_eq!(
        primary_err.reason.as_deref(),
        Some("attentionBadgeCountMismatch")
    );

    let global_err = sync_attention_snapshot_with_hub(
        &hub,
        SyncAttentionSnapshotInput {
            scope_kind: AttentionScopeKind::All,
            scope_project_id: None,
            badge_count: 0,
            items: Vec::new(),
            global_badge_count: 2,
            global_items: vec![sample_item(1, 1)],
        },
        |_| panic!("must not emit on validation error"),
    )
    .expect_err("global badge mismatch must fail");
    assert_eq!(
        global_err.code,
        CommandErrorCode::AgentSessionValidationFailed
    );
    assert_eq!(
        global_err.reason.as_deref(),
        Some("attentionBadgeCountMismatch")
    );
}

#[test]
fn sync_and_get_attention_snapshot_report_poisoned_lock() {
    let hub = AttentionHub::new();
    hub.poison_for_test();

    let sync_err = sync_attention_snapshot_with_hub(&hub, empty_all_input(), |_| {
        panic!("must not emit when lock is poisoned")
    })
    .expect_err("sync on poisoned lock must fail");
    assert_eq!(
        sync_err.code,
        CommandErrorCode::AgentSessionPersistenceFailed
    );
    assert_eq!(sync_err.reason.as_deref(), Some("attentionHubLockPoisoned"));

    let get_err =
        get_attention_snapshot_with_hub(&hub).expect_err("get on poisoned lock must fail");
    assert_eq!(
        get_err.code,
        CommandErrorCode::AgentSessionPersistenceFailed
    );
    assert_eq!(get_err.reason.as_deref(), Some("attentionHubLockPoisoned"));
}

#[test]
fn attention_hub_reset_clears_items_and_resets_scope_and_revision() {
    let hub = AttentionHub::new();
    let item = sample_item(11, 3);
    let synced = sync_attention_snapshot_with_hub(
        &hub,
        SyncAttentionSnapshotInput {
            scope_kind: AttentionScopeKind::Project,
            scope_project_id: Some(3),
            badge_count: 1,
            items: vec![item.clone()],
            global_badge_count: 1,
            global_items: vec![item],
        },
        |_| {},
    )
    .expect("sync before reset");
    assert_eq!(synced.revision, 1);

    hub.reset();
    let after_reset = get_attention_snapshot_with_hub(&hub).expect("snapshot after reset");
    assert_eq!(after_reset, AttentionSnapshot::default());
}

#[test]
fn sync_attention_snapshot_detects_single_field_changes() {
    let hub = AttentionHub::new();
    let mut emitted = Vec::new();
    let mut sync = |input| {
        sync_attention_snapshot_with_hub(&hub, input, |snap| emitted.push(snap.revision))
            .expect("sync should succeed")
            .revision
    };

    // Initial All/None -> Project/Some(1)
    assert_eq!(
        sync(SyncAttentionSnapshotInput {
            scope_kind: AttentionScopeKind::Project,
            scope_project_id: Some(1),
            badge_count: 0,
            items: Vec::new(),
            global_badge_count: 0,
            global_items: Vec::new(),
        }),
        1
    );
    // Only scope_project_id changes
    assert_eq!(
        sync(SyncAttentionSnapshotInput {
            scope_kind: AttentionScopeKind::Project,
            scope_project_id: Some(2),
            badge_count: 0,
            items: Vec::new(),
            global_badge_count: 0,
            global_items: Vec::new(),
        }),
        2
    );
    // Only items/badge_count change
    let item_a = sample_item(1, 2);
    assert_eq!(
        sync(SyncAttentionSnapshotInput {
            scope_kind: AttentionScopeKind::Project,
            scope_project_id: Some(2),
            badge_count: 1,
            items: vec![item_a.clone()],
            global_badge_count: 0,
            global_items: Vec::new(),
        }),
        3
    );
    // Only item content changes (same badge_count)
    let mut item_a_updated = item_a.clone();
    item_a_updated.summary = "Updated summary".into();
    assert_eq!(
        sync(SyncAttentionSnapshotInput {
            scope_kind: AttentionScopeKind::Project,
            scope_project_id: Some(2),
            badge_count: 1,
            items: vec![item_a_updated.clone()],
            global_badge_count: 0,
            global_items: Vec::new(),
        }),
        4
    );
    // Only global_items/global_badge_count change
    assert_eq!(
        sync(SyncAttentionSnapshotInput {
            scope_kind: AttentionScopeKind::Project,
            scope_project_id: Some(2),
            badge_count: 1,
            items: vec![item_a_updated.clone()],
            global_badge_count: 1,
            global_items: vec![item_a],
        }),
        5
    );
    // Only global_items content changes (same global_badge_count)
    assert_eq!(
        sync(SyncAttentionSnapshotInput {
            scope_kind: AttentionScopeKind::Project,
            scope_project_id: Some(2),
            badge_count: 1,
            items: vec![item_a_updated.clone()],
            global_badge_count: 1,
            global_items: vec![item_a_updated],
        }),
        6
    );
    assert_eq!(emitted, vec![1, 2, 3, 4, 5, 6]);
}
