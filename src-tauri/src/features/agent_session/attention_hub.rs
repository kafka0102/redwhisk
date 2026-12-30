use std::sync::{Arc, Mutex};

use crate::types::attention::{AttentionScopeKind, AttentionSnapshot, SyncAttentionSnapshotInput};
use crate::types::errors::{CommandError, CommandErrorCode};

#[derive(Clone, Default)]
pub struct AttentionHub {
    snapshot: Arc<Mutex<AttentionSnapshot>>,
}

fn lock_poisoned_error() -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionPersistenceFailed,
        "Attention hub lock is poisoned.",
    )
    .with_reason("attentionHubLockPoisoned")
}

fn validate_input(input: &SyncAttentionSnapshotInput) -> Result<(), CommandError> {
    match input.scope_kind {
        AttentionScopeKind::Project => {
            if !input.scope_project_id.is_some_and(|id| id > 0) {
                return Err(CommandError::new(
                    CommandErrorCode::AgentSessionValidationFailed,
                    "Project scope requires a positive scopeProjectId.",
                )
                .with_reason("attentionScopeProjectRequired"));
            }
        }
        AttentionScopeKind::All => {
            if input.scope_project_id.is_some() {
                return Err(CommandError::new(
                    CommandErrorCode::AgentSessionValidationFailed,
                    "All scope must not include scopeProjectId.",
                )
                .with_reason("attentionScopeProjectUnexpected"));
            }
        }
    }
    if input.badge_count != input.items.len()
        || input.global_badge_count != input.global_items.len()
    {
        return Err(CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "Attention badge count does not match item count.",
        )
        .with_reason("attentionBadgeCountMismatch"));
    }
    Ok(())
}

impl AttentionHub {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn validate_and_sync(
        &self,
        input: SyncAttentionSnapshotInput,
    ) -> Result<(AttentionSnapshot, bool), CommandError> {
        validate_input(&input)?;
        let mut guard = self.snapshot.lock().map_err(|_| lock_poisoned_error())?;
        let unchanged = guard.scope_kind == input.scope_kind
            && guard.scope_project_id == input.scope_project_id
            && guard.badge_count == input.badge_count
            && guard.items == input.items
            && guard.global_badge_count == input.global_badge_count
            && guard.global_items == input.global_items;
        if unchanged {
            return Ok((guard.clone(), false));
        }
        let next = AttentionSnapshot {
            revision: guard.revision + 1,
            scope_kind: input.scope_kind,
            scope_project_id: input.scope_project_id,
            badge_count: input.badge_count,
            items: input.items,
            global_badge_count: input.global_badge_count,
            global_items: input.global_items,
        };
        *guard = next.clone();
        Ok((next, true))
    }

    pub fn get_snapshot(&self) -> Result<AttentionSnapshot, CommandError> {
        let guard = self.snapshot.lock().map_err(|_| lock_poisoned_error())?;
        Ok(guard.clone())
    }

    pub fn reset(&self) {
        if let Ok(mut guard) = self.snapshot.lock() {
            *guard = AttentionSnapshot::default();
        }
    }

    #[cfg(test)]
    pub(crate) fn poison_for_test(&self) {
        let hub = self.clone();
        let _ = std::thread::spawn(move || {
            let _guard = hub.snapshot.lock().expect("lock attention hub");
            panic!("poison attention hub lock");
        })
        .join();
    }
}
