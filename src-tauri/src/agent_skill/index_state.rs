use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::types::agent_skill::{AgentSkillRecord, AgentSkillRefreshStatus};

use super::index_merge::{normalize_workspace_key, skills_signature_changed};

pub const DEFAULT_SKILL_CACHE_TTL: Duration = Duration::from_secs(60);
pub(super) const MAX_WORKTREE_CACHE_ENTRIES: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum SkillRefreshKey {
    Global,
    Project(i64),
    Worktree(i64, String),
}

impl SkillRefreshKey {
    pub fn worktree(project_id: i64, workspace_path: &str) -> Self {
        Self::Worktree(project_id, normalize_workspace_key(workspace_path))
    }

    pub(super) fn normalized(self) -> Self {
        match self {
            Self::Worktree(project_id, workspace_path) => {
                Self::Worktree(project_id, normalize_workspace_key(&workspace_path))
            }
            other => other,
        }
    }
}

#[derive(Debug)]
pub struct SkillRefreshGuard {
    pub(super) in_flight: Arc<Mutex<HashSet<SkillRefreshKey>>>,
    pub(super) key: SkillRefreshKey,
}

impl Drop for SkillRefreshGuard {
    fn drop(&mut self) {
        let mut set = self
            .in_flight
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        set.remove(&self.key);
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct SkillSwrPlan {
    pub refresh_global: bool,
    pub refresh_project: Option<i64>,
    pub refresh_worktree: Option<(i64, String)>,
}

#[derive(Debug, Default)]
pub(super) struct AgentSkillIndexState {
    pub(super) global: ScopeCacheEntry,
    pub(super) projects: HashMap<i64, ScopeCacheEntry>,
    pub(super) worktrees: HashMap<(i64, String), ScopeCacheEntry>,
    pub(super) next_access_seq: AtomicU64,
}

#[derive(Debug)]
pub(super) struct ScopeCacheEntry {
    pub(super) skills: Vec<AgentSkillRecord>,
    pub(super) status: AgentSkillRefreshStatus,
    pub(super) error: Option<String>,
    pub(super) updated_at: Option<Instant>,
    pub(super) last_access_seq: AtomicU64,
}

impl Clone for ScopeCacheEntry {
    fn clone(&self) -> Self {
        Self {
            skills: self.skills.clone(),
            status: self.status.clone(),
            error: self.error.clone(),
            updated_at: self.updated_at,
            last_access_seq: AtomicU64::new(self.last_access_seq.load(Ordering::Relaxed)),
        }
    }
}

impl Default for ScopeCacheEntry {
    fn default() -> Self {
        Self {
            skills: Vec::new(),
            status: AgentSkillRefreshStatus::default(),
            error: None,
            updated_at: None,
            last_access_seq: AtomicU64::new(0),
        }
    }
}

impl ScopeCacheEntry {
    pub(super) fn set_loading(&mut self) {
        self.status = AgentSkillRefreshStatus::Loading;
        self.error = None;
    }

    pub(super) fn replace(&mut self, skills: Vec<AgentSkillRecord>, now: Instant) -> bool {
        let changed = skills_signature_changed(&self.skills, &skills);
        self.skills = skills;
        self.status = AgentSkillRefreshStatus::Ready;
        self.error = None;
        self.updated_at = Some(now);
        changed
    }

    pub(super) fn replace_with_error(
        &mut self,
        skills: Vec<AgentSkillRecord>,
        error: String,
        now: Instant,
    ) -> bool {
        let changed = skills_signature_changed(&self.skills, &skills);
        self.skills = skills;
        self.status = AgentSkillRefreshStatus::Failed;
        self.error = Some(error);
        self.updated_at = Some(now);
        changed
    }

    pub(super) fn mark_failed(&mut self, error: String) {
        self.status = AgentSkillRefreshStatus::Failed;
        self.error = Some(error);
    }

    pub(super) fn is_stale(&self, now: Instant, ttl: Duration) -> bool {
        match self.updated_at {
            None => true,
            Some(ts) => now.saturating_duration_since(ts) >= ttl,
        }
    }
}

impl AgentSkillIndexState {
    pub(super) fn bump_access_seq(&self) -> u64 {
        self.next_access_seq.fetch_add(1, Ordering::Relaxed) + 1
    }

    pub(super) fn touch_entry(&self, entry: &ScopeCacheEntry) {
        entry
            .last_access_seq
            .fetch_max(self.bump_access_seq(), Ordering::Relaxed);
    }

    fn evict_worktrees_if_needed(&mut self) {
        while self.worktrees.len() >= MAX_WORKTREE_CACHE_ENTRIES {
            let Some(victim_key) = self
                .worktrees
                .iter()
                .min_by_key(|(k, entry)| (entry.last_access_seq.load(Ordering::Relaxed), *k))
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            self.worktrees.remove(&victim_key);
        }
    }

    pub(super) fn entry(&self, key: &SkillRefreshKey) -> Option<&ScopeCacheEntry> {
        match key {
            SkillRefreshKey::Global => Some(&self.global),
            SkillRefreshKey::Project(project_id) => self.projects.get(project_id),
            SkillRefreshKey::Worktree(project_id, ws_key) => {
                self.worktrees.get(&(*project_id, ws_key.clone()))
            }
        }
    }

    pub(super) fn entry_mut(&mut self, key: SkillRefreshKey) -> &mut ScopeCacheEntry {
        match key {
            SkillRefreshKey::Global => &mut self.global,
            SkillRefreshKey::Project(project_id) => self.projects.entry(project_id).or_default(),
            SkillRefreshKey::Worktree(project_id, ws_key) => {
                let seq = self.bump_access_seq();
                let full_key = (project_id, ws_key);
                if !self.worktrees.contains_key(&full_key) {
                    self.evict_worktrees_if_needed();
                }
                let entry = self.worktrees.entry(full_key).or_default();
                entry.last_access_seq.fetch_max(seq, Ordering::Relaxed);
                entry
            }
        }
    }
}

#[cfg(test)]
pub(super) fn test_skill(
    name: &str,
    agent_type: crate::types::agent_profile::AgentType,
    scope: crate::types::agent_skill::AgentSkillScope,
    project_id: Option<i64>,
    path: &str,
) -> AgentSkillRecord {
    AgentSkillRecord {
        name: name.to_string(),
        path: path.to_string(),
        agent_type,
        scope,
        project_id,
        source_root: path
            .rsplit_once('/')
            .map(|(root, _)| root.to_string())
            .unwrap_or_else(|| path.to_string()),
        description: None,
        user_invocable: true,
        disable_model_invocation: false,
        overrides_global: false,
    }
}
