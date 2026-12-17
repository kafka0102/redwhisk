use std::path::{Path, PathBuf};

use super::fallback_manifest::fallback_skills_rel_dir;
use super::SkillMaterializationSource;
use crate::agent_skill::scanner::{
    is_project_skill_root_for_agent, native_global_skill_roots_for_agent,
};
use crate::local_data_path::user_home_from_data_dir;
use crate::types::agent_profile::AgentType;
use crate::types::saved_agent_skill::SkillSourceKind;

fn canonical_or_raw(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

/// Returns `true` when a `Local` skill with a valid `SKILL.md` already sits directly inside
/// a native global or current-worktree discovery root for `agent_type`, so worktree fallback
/// materialization can skip copying and receipts.
pub(super) fn is_natively_discoverable_in_worktree(
    data_dir: &Path,
    worktree_path: &Path,
    agent_type: &AgentType,
    skill: &SkillMaterializationSource,
) -> bool {
    if skill.source_kind != SkillSourceKind::Local {
        return false;
    }
    // Keep missing/unreadable SKILL.md entries on the validation path (`skillContentReadFailed`).
    if !skill.source_dir.join("SKILL.md").is_file() {
        return false;
    }

    let canonical_skill = canonical_or_raw(&skill.source_dir);
    let Some(parent_dir) = canonical_skill.parent() else {
        return false;
    };

    if let Some(home) = user_home_from_data_dir(data_dir).filter(|h| !h.as_os_str().is_empty()) {
        let global_hit = native_global_skill_roots_for_agent(&home, agent_type)
            .into_iter()
            .any(|root| parent_dir == canonical_or_raw(&root));
        if global_hit {
            return true;
        }
    }

    let canonical_wt = canonical_or_raw(worktree_path);
    if !parent_dir.starts_with(&canonical_wt) {
        return false;
    }

    is_project_skill_root_for_agent(parent_dir, agent_type)
        || fallback_skills_rel_dir(agent_type)
            .is_some_and(|rel| parent_dir == canonical_or_raw(&canonical_wt.join(rel)))
}
