use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use crate::types::agent_profile::AgentType;
use crate::types::agent_session::WorkspaceMode;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::managed_skill::SkillDeliveryMode;
use crate::types::saved_agent_skill::SkillSourceKind;

pub mod fallback_manifest;
mod git_excludes;
mod native_discovery;
pub mod planner;
mod reconcile_guard;

pub(crate) use git_excludes::{
    hydrate_active_worktree_materializations, lookup_active_worktree_excludes,
};
pub(crate) use planner::copy_codex_home_config;
pub use reconcile_guard::{prepare_worktree_fallback_reconcile, WorktreeFallbackReconcileGuard};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkillMaterializationSource {
    pub skill_id: Option<i64>,
    pub skill_name: String,
    pub source_kind: SkillSourceKind,
    pub source_dir: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MaterializeSessionSkillsRequest {
    pub data_dir: PathBuf,
    pub session_id: i64,
    pub agent_type: AgentType,
    pub workspace_mode: WorkspaceMode,
    pub worktree_path: Option<PathBuf>,
    pub skills: Vec<SkillMaterializationSource>,
    pub base_codex_home: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkillDeliveryReceiptInput {
    pub skill_id: Option<i64>,
    pub source_kind: SkillSourceKind,
    pub skill_name: String,
    pub delivery_mode: SkillDeliveryMode,
    pub materialized_path: Option<String>,
    pub byte_size: i64,
    pub content_sha256: String,
    pub verified: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MaterializedSessionSkills {
    pub extra_args: Vec<String>,
    pub extra_env: Vec<(String, String)>,
    pub receipts: Vec<SkillDeliveryReceiptInput>,
}

pub fn session_control_dir(data_dir: &Path, session_id: i64) -> PathBuf {
    data_dir
        .join("runtime")
        .join("sessions")
        .join(format!("session-{session_id}"))
}

pub fn materialize_session_skills(
    request: &MaterializeSessionSkillsRequest,
) -> Result<MaterializedSessionSkills, CommandError> {
    if request.workspace_mode != WorkspaceMode::Worktree || request.skills.is_empty() {
        return Ok(MaterializedSessionSkills::default());
    }

    match planner::execute_materialization(request) {
        Ok(result) => Ok(result),
        Err(error) => {
            let _ = rollback_session_materialization(&request.data_dir, request.session_id);
            Err(error)
        }
    }
}

pub fn rollback_session_materialization(
    data_dir: &Path,
    session_id: i64,
) -> Result<(), CommandError> {
    let control_dir = session_control_dir(data_dir, session_id);
    match fs::remove_dir_all(&control_dir) {
        Ok(()) => {}
        Err(err) if err.kind() == ErrorKind::NotFound => {}
        Err(err) => {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionPersistenceFailed,
                "Failed to remove session skill control directory.",
            )
            .with_detail(ErrorDetail::new("Cause").with_value("message", err.to_string())));
        }
    }
    fallback_manifest::release_session_from_manifests(data_dir, session_id)
}

#[cfg(test)]
mod git_excludes_tests;
#[cfg(test)]
mod materialization_fallback_tests;
#[cfg(test)]
mod materialization_tests;
#[cfg(test)]
mod native_discovery_tests;
#[cfg(test)]
mod reconcile_guard_tests;
