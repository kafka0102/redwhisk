use std::collections::HashSet;
use std::path::Path;
use std::sync::{Arc, Mutex, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::{Duration, Instant};

use crate::types::agent_profile::AgentType;
use crate::types::agent_skill::{
    AgentSkillListResponse, AgentSkillRecord, AgentSkillRefreshStatus,
};

use super::index_merge::filter_skills;
pub use super::index_merge::{
    merge_global_with_project, normalize_workspace_key, trim_workspace_path,
};
#[cfg(test)]
use super::index_state::test_skill;
use super::index_state::AgentSkillIndexState;
pub use super::index_state::{
    SkillRefreshGuard, SkillRefreshKey, SkillSwrPlan, DEFAULT_SKILL_CACHE_TTL,
};

#[derive(Debug, Clone)]
pub struct AgentSkillIndex {
    inner: Arc<RwLock<AgentSkillIndexState>>,
    in_flight: Arc<Mutex<HashSet<SkillRefreshKey>>>,
}

impl Default for AgentSkillIndex {
    fn default() -> Self {
        Self {
            inner: Arc::new(RwLock::new(AgentSkillIndexState::default())),
            in_flight: Arc::new(Mutex::new(HashSet::new())),
        }
    }
}

impl AgentSkillIndex {
    fn read(&self) -> RwLockReadGuard<'_, AgentSkillIndexState> {
        self.inner.read().expect("agent skill index poisoned")
    }

    fn write(&self) -> RwLockWriteGuard<'_, AgentSkillIndexState> {
        self.inner.write().expect("agent skill index poisoned")
    }

    pub fn list(
        &self,
        agent_type: Option<AgentType>,
        project_id: Option<i64>,
    ) -> AgentSkillListResponse {
        self.list_for_workspace(
            agent_type,
            project_id,
            None,
            Instant::now(),
            DEFAULT_SKILL_CACHE_TTL,
        )
        .0
    }

    pub fn list_for_workspace(
        &self,
        agent_type: Option<AgentType>,
        project_id: Option<i64>,
        workspace_path: Option<&str>,
        now: Instant,
        ttl: Duration,
    ) -> (AgentSkillListResponse, SkillSwrPlan) {
        let state = self.read();
        let global_skills = filter_skills(&state.global.skills, agent_type.as_ref());
        let refresh_global = state.global.is_stale(now, ttl);

        let trimmed_ws = workspace_path.and_then(trim_workspace_path);
        let (scoped_skills, project_status, last_error, refresh_project, refresh_worktree) =
            match (project_id, trimmed_ws) {
                (Some(pid), Some(ws)) => {
                    let bucket_key = (pid, normalize_workspace_key(ws));
                    let wt_entry = state.worktrees.get(&bucket_key);
                    if let Some(entry) = wt_entry {
                        state.touch_entry(entry);
                    }
                    let proj_entry = state.projects.get(&pid);
                    let refresh_worktree = wt_entry
                        .map(|entry| entry.is_stale(now, ttl))
                        .unwrap_or(true)
                        .then(|| (pid, ws.to_string()));

                    // Worktree cache is cold (updated_at is None): fall back synchronously to main project.
                    let (scoped, status, error) = match wt_entry {
                        Some(entry) if entry.updated_at.is_some() => (
                            filter_skills(&entry.skills, agent_type.as_ref()),
                            entry.status.clone(),
                            entry.error.clone().or_else(|| state.global.error.clone()),
                        ),
                        _ => (
                            proj_entry
                                .map(|entry| filter_skills(&entry.skills, agent_type.as_ref()))
                                .unwrap_or_default(),
                            wt_entry
                                .map(|entry| entry.status.clone())
                                .or_else(|| proj_entry.map(|entry| entry.status.clone()))
                                .unwrap_or_default(),
                            wt_entry
                                .and_then(|entry| entry.error.clone())
                                .or_else(|| proj_entry.and_then(|entry| entry.error.clone()))
                                .or_else(|| state.global.error.clone()),
                        ),
                    };
                    (scoped, status, error, None, refresh_worktree)
                }
                (Some(pid), None) => {
                    let proj_entry = state.projects.get(&pid);
                    let scoped = proj_entry
                        .map(|entry| filter_skills(&entry.skills, agent_type.as_ref()))
                        .unwrap_or_default();
                    let refresh_project = proj_entry
                        .map(|entry| entry.is_stale(now, ttl))
                        .unwrap_or(true)
                        .then_some(pid);
                    (
                        scoped,
                        proj_entry
                            .map(|entry| entry.status.clone())
                            .unwrap_or_default(),
                        proj_entry
                            .and_then(|entry| entry.error.clone())
                            .or_else(|| state.global.error.clone()),
                        refresh_project,
                        None,
                    )
                }
                (None, _) => (
                    Vec::new(),
                    AgentSkillRefreshStatus::default(),
                    state.global.error.clone(),
                    None,
                    None,
                ),
            };

        let response = AgentSkillListResponse {
            skills: merge_global_with_project(global_skills, scoped_skills),
            global_status: state.global.status.clone(),
            project_status,
            last_error,
        };
        let plan = SkillSwrPlan {
            refresh_global,
            refresh_project,
            refresh_worktree,
        };
        (response, plan)
    }

    pub fn set_global_loading(&self) {
        self.write()
            .entry_mut(SkillRefreshKey::Global)
            .set_loading();
    }

    pub fn set_project_loading(&self, project_id: i64) {
        self.write()
            .entry_mut(SkillRefreshKey::Project(project_id))
            .set_loading();
    }

    pub fn set_worktree_loading(&self, project_id: i64, workspace_path: &str) {
        self.write()
            .entry_mut(SkillRefreshKey::worktree(project_id, workspace_path))
            .set_loading();
    }

    pub fn replace_global(&self, skills: Vec<AgentSkillRecord>) -> bool {
        self.replace_global_at(skills, Instant::now())
    }

    pub fn replace_global_at(&self, skills: Vec<AgentSkillRecord>, now: Instant) -> bool {
        self.write()
            .entry_mut(SkillRefreshKey::Global)
            .replace(skills, now)
    }

    pub fn replace_global_with_error(
        &self,
        skills: Vec<AgentSkillRecord>,
        error: impl Into<String>,
    ) -> bool {
        self.replace_global_with_error_at(skills, error, Instant::now())
    }

    pub fn replace_global_with_error_at(
        &self,
        skills: Vec<AgentSkillRecord>,
        error: impl Into<String>,
        now: Instant,
    ) -> bool {
        self.write()
            .entry_mut(SkillRefreshKey::Global)
            .replace_with_error(skills, error.into(), now)
    }

    pub fn replace_project(&self, project_id: i64, skills: Vec<AgentSkillRecord>) -> bool {
        self.replace_project_at(project_id, skills, Instant::now())
    }

    pub fn replace_project_at(
        &self,
        project_id: i64,
        skills: Vec<AgentSkillRecord>,
        now: Instant,
    ) -> bool {
        self.write()
            .entry_mut(SkillRefreshKey::Project(project_id))
            .replace(skills, now)
    }

    pub fn replace_worktree(
        &self,
        project_id: i64,
        workspace_path: &str,
        skills: Vec<AgentSkillRecord>,
    ) -> bool {
        self.replace_worktree_at(project_id, workspace_path, skills, Instant::now())
    }

    pub fn replace_worktree_at(
        &self,
        project_id: i64,
        workspace_path: &str,
        skills: Vec<AgentSkillRecord>,
        now: Instant,
    ) -> bool {
        self.write()
            .entry_mut(SkillRefreshKey::worktree(project_id, workspace_path))
            .replace(skills, now)
    }

    pub fn mark_global_failed(&self, error: impl Into<String>) {
        self.write()
            .entry_mut(SkillRefreshKey::Global)
            .mark_failed(error.into());
    }

    pub fn mark_project_failed(&self, project_id: i64, error: impl Into<String>) {
        self.write()
            .entry_mut(SkillRefreshKey::Project(project_id))
            .mark_failed(error.into());
    }

    pub fn mark_worktree_failed(
        &self,
        project_id: i64,
        workspace_path: &str,
        error: impl Into<String>,
    ) {
        self.write()
            .entry_mut(SkillRefreshKey::worktree(project_id, workspace_path))
            .mark_failed(error.into());
    }

    pub fn snapshot_global(&self) -> Vec<AgentSkillRecord> {
        self.snapshot_scope(&SkillRefreshKey::Global)
    }

    pub fn snapshot_project(&self, project_id: i64) -> Vec<AgentSkillRecord> {
        self.snapshot_scope(&SkillRefreshKey::Project(project_id))
    }

    pub fn snapshot_worktree(
        &self,
        project_id: i64,
        workspace_path: &str,
    ) -> Vec<AgentSkillRecord> {
        self.snapshot_scope(&SkillRefreshKey::worktree(project_id, workspace_path))
    }

    pub fn project_status(&self, project_id: i64) -> AgentSkillRefreshStatus {
        self.scope_status(&SkillRefreshKey::Project(project_id))
    }

    pub fn worktree_status(
        &self,
        project_id: i64,
        workspace_path: &str,
    ) -> AgentSkillRefreshStatus {
        self.scope_status(&SkillRefreshKey::worktree(project_id, workspace_path))
    }

    pub fn global_status(&self) -> AgentSkillRefreshStatus {
        self.scope_status(&SkillRefreshKey::Global)
    }

    pub fn is_global_stale(&self, now: Instant, ttl: Duration) -> bool {
        self.is_scope_stale(&SkillRefreshKey::Global, now, ttl)
    }

    pub fn is_project_stale(&self, project_id: i64, now: Instant, ttl: Duration) -> bool {
        self.is_scope_stale(&SkillRefreshKey::Project(project_id), now, ttl)
    }

    pub fn is_worktree_stale(
        &self,
        project_id: i64,
        workspace_path: &str,
        now: Instant,
        ttl: Duration,
    ) -> bool {
        self.is_scope_stale(
            &SkillRefreshKey::worktree(project_id, workspace_path),
            now,
            ttl,
        )
    }

    pub fn try_begin_refresh(&self, key: SkillRefreshKey) -> Option<SkillRefreshGuard> {
        let key = key.normalized();
        let mut set = self
            .in_flight
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !set.insert(key.clone()) {
            return None;
        }
        Some(SkillRefreshGuard {
            in_flight: Arc::clone(&self.in_flight),
            key,
        })
    }

    pub fn finish_refresh(&self, key: &SkillRefreshKey) {
        let key = key.clone().normalized();
        let mut set = self
            .in_flight
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        set.remove(&key);
    }

    pub fn remove_worktree(&self, project_id: i64, workspace_path: &str) {
        let Some(trimmed) = trim_workspace_path(workspace_path) else {
            return;
        };
        let normalized = normalize_workspace_key(trimmed);
        let mut state = self.write();
        state.worktrees.remove(&(project_id, normalized.clone()));
        if normalized != trimmed {
            state.worktrees.remove(&(project_id, trimmed.to_string()));
        }
        let path = Path::new(trimmed);
        if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
            if let Ok(canon_parent) = parent.canonicalize() {
                let parent_joined = canon_parent.join(name).to_string_lossy().into_owned();
                state.worktrees.remove(&(project_id, parent_joined));
            }
        }
    }

    pub fn remove_project(&self, project_id: i64) {
        let mut state = self.write();
        state.projects.remove(&project_id);
        state.worktrees.retain(|(pid, _), _| *pid != project_id);
    }

    #[cfg(test)]
    pub fn worktree_cache_len(&self) -> usize {
        self.read().worktrees.len()
    }

    #[cfg(test)]
    pub fn contains_project(&self, project_id: i64) -> bool {
        self.read().projects.contains_key(&project_id)
    }

    #[cfg(test)]
    pub fn contains_worktree(&self, project_id: i64, workspace_path: &str) -> bool {
        let Some(trimmed) = trim_workspace_path(workspace_path) else {
            return false;
        };
        let key = normalize_workspace_key(trimmed);
        self.read().worktrees.contains_key(&(project_id, key))
    }

    fn snapshot_scope(&self, key: &SkillRefreshKey) -> Vec<AgentSkillRecord> {
        self.read()
            .entry(key)
            .map(|entry| entry.skills.clone())
            .unwrap_or_default()
    }

    fn scope_status(&self, key: &SkillRefreshKey) -> AgentSkillRefreshStatus {
        self.read()
            .entry(key)
            .map(|entry| entry.status.clone())
            .unwrap_or_default()
    }

    fn is_scope_stale(&self, key: &SkillRefreshKey, now: Instant, ttl: Duration) -> bool {
        self.read()
            .entry(key)
            .map(|entry| entry.is_stale(now, ttl))
            .unwrap_or(true)
    }
}

#[cfg(test)]
#[path = "index_cache_edge_tests.rs"]
mod cache_edge_tests;
#[cfg(test)]
#[path = "index_cache_tests.rs"]
mod cache_tests;
#[cfg(test)]
#[path = "index_eviction_tests.rs"]
mod eviction_tests;
#[cfg(test)]
#[path = "index_tests.rs"]
mod tests;
