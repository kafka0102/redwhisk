use tauri::Emitter;

use super::attention_hub::AttentionHub;
use crate::app_state::AppState;
use crate::types::attention::{AttentionSnapshot, SyncAttentionSnapshotInput};
use crate::types::errors::CommandError;

pub const ATTENTION_SNAPSHOT_UPDATED_EVENT: &str = "attention-snapshot-updated";

pub(super) fn sync_attention_snapshot_with_hub(
    hub: &AttentionHub,
    input: SyncAttentionSnapshotInput,
    mut emit_updated: impl FnMut(&AttentionSnapshot),
) -> Result<AttentionSnapshot, CommandError> {
    let (snapshot, changed) = hub.validate_and_sync(input)?;
    if changed {
        emit_updated(&snapshot);
    }
    Ok(snapshot)
}

pub(super) fn get_attention_snapshot_with_hub(
    hub: &AttentionHub,
) -> Result<AttentionSnapshot, CommandError> {
    hub.get_snapshot()
}

fn emit_attention_snapshot_updated(app: &tauri::AppHandle, snapshot: &AttentionSnapshot) {
    let _ = app.emit(ATTENTION_SNAPSHOT_UPDATED_EVENT, snapshot);
}

#[tauri::command]
// allow-sync-tauri-command: pure in-memory AttentionHub snapshot mutex access
pub fn sync_attention_snapshot(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    input: SyncAttentionSnapshotInput,
) -> Result<AttentionSnapshot, CommandError> {
    sync_attention_snapshot_with_hub(&state.attention_hub, input, |snapshot| {
        emit_attention_snapshot_updated(&app, snapshot);
    })
}

#[tauri::command]
// allow-sync-tauri-command: pure in-memory AttentionHub snapshot mutex access
pub fn get_attention_snapshot(
    state: tauri::State<'_, AppState>,
) -> Result<AttentionSnapshot, CommandError> {
    get_attention_snapshot_with_hub(&state.attention_hub)
}
