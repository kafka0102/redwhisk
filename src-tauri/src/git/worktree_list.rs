//! 合并同一仓库上并发的 `git worktree list`。
//!
//! 窗口重新聚焦时，文件 stat、工作区 roots、每个已展开目录的文件树和变更徽标会同时
//! 解析工作区根，而每次解析都会再起一次 `git worktree list`。进程文件描述符接近上限时，
//! 其中一次 spawn 会以 `Too many open files (os error 24)` 失败。这里让同一规范路径上
//! 正在进行的列举只跑一次，并对成功结果提供短 TTL（2s）正缓存；内部写操作通过
//! `invalidate` 递增 `generation` 并清理缓存，确保变更立即可见且不与 in-flight 竞态。
//! 失败不写入缓存也不共享给稍后的调用，下一轮可以重试。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::types::session_workspace::CodeWorkspaceRoot;

use super::worktree::{ensure_repo_dir, run_git, GitWorktreeError};

const DEFAULT_CACHE_TTL: Duration = Duration::from_secs(2);

struct Flight {
    slot: Mutex<Option<Result<Vec<CodeWorkspaceRoot>, GitWorktreeError>>>,
    done: Condvar,
}

struct CachedEntry {
    roots: Vec<CodeWorkspaceRoot>,
    cached_at: Instant,
}

struct CoalesceState {
    inflight: HashMap<PathBuf, Arc<Flight>>,
    cached: HashMap<PathBuf, CachedEntry>,
    generations: HashMap<PathBuf, u64>,
}

impl CoalesceState {
    fn new() -> Self {
        Self {
            inflight: HashMap::new(),
            cached: HashMap::new(),
            generations: HashMap::new(),
        }
    }
}

fn global_state() -> &'static Mutex<CoalesceState> {
    static STATE: OnceLock<Mutex<CoalesceState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(CoalesceState::new()))
}

pub fn list_code_workspaces(
    repo_path: impl AsRef<Path>,
) -> Result<Vec<CodeWorkspaceRoot>, GitWorktreeError> {
    let repo_path = ensure_repo_dir(repo_path.as_ref())?;
    let project_root = repo_path.canonicalize().map_err(|error| {
        GitWorktreeError::InvalidRepoPath(format!("{}: {error}", repo_path.to_string_lossy()))
    })?;
    load_coalesced(global_state(), project_root.clone(), || {
        list_uncached(&repo_path, &project_root)
    })
}

fn cache_key(repo_path: &Path) -> PathBuf {
    repo_path
        .canonicalize()
        .unwrap_or_else(|_| repo_path.to_path_buf())
}

pub fn invalidate(repo_path: impl AsRef<Path>) {
    let key = cache_key(repo_path.as_ref());
    invalidate_in_state(global_state(), &key);
}

pub fn find_linked_worktree(
    repo_path: impl AsRef<Path>,
    workspace_path: impl AsRef<Path>,
) -> Result<Option<CodeWorkspaceRoot>, GitWorktreeError> {
    let Ok(target_canonical) = workspace_path.as_ref().canonicalize() else {
        return Ok(None);
    };
    let roots = list_code_workspaces(&repo_path)?;
    if let Some(found) = match_linked_worktree(&roots, &target_canonical) {
        return Ok(Some(found));
    }
    invalidate(&repo_path);
    let fresh_roots = list_code_workspaces(&repo_path)?;
    Ok(match_linked_worktree(&fresh_roots, &target_canonical))
}

fn match_linked_worktree(
    roots: &[CodeWorkspaceRoot],
    target_canonical: &Path,
) -> Option<CodeWorkspaceRoot> {
    roots
        .iter()
        .find(|root| {
            !root.is_project_root
                && Path::new(&root.path).canonicalize().ok().as_deref() == Some(target_canonical)
        })
        .cloned()
}

fn invalidate_in_state(state: &Mutex<CoalesceState>, key: &Path) {
    let mut guard = lock(state);
    guard.cached.remove(key);
    let generation = guard.generations.entry(key.to_path_buf()).or_insert(0);
    *generation = generation.wrapping_add(1);
    guard.inflight.remove(key);
}

fn load_coalesced_with_ttl(
    state: &Mutex<CoalesceState>,
    key: PathBuf,
    now_fn: impl Fn() -> Instant,
    ttl: Duration,
    load: impl FnOnce() -> Result<Vec<CodeWorkspaceRoot>, GitWorktreeError>,
) -> Result<Vec<CodeWorkspaceRoot>, GitWorktreeError> {
    enum Claim {
        Leader(u64, Arc<Flight>),
        Waiter(Arc<Flight>),
    }

    let now = now_fn();
    let claim = {
        let mut guard = lock(state);
        if let Some(entry) = guard.cached.get(&key) {
            if now.saturating_duration_since(entry.cached_at) < ttl {
                return Ok(entry.roots.clone());
            }
            guard.cached.remove(&key);
        }
        if let Some(flight) = guard.inflight.get(&key) {
            Claim::Waiter(Arc::clone(flight))
        } else {
            let generation = guard.generations.get(&key).copied().unwrap_or(0);
            let flight = Arc::new(Flight {
                slot: Mutex::new(None),
                done: Condvar::new(),
            });
            guard.inflight.insert(key.clone(), Arc::clone(&flight));
            Claim::Leader(generation, flight)
        }
    };

    match claim {
        Claim::Waiter(flight) => wait_for(&flight),
        Claim::Leader(generation, flight) => lead(state, &key, generation, &flight, now_fn, load),
    }
}

fn list_uncached(
    repo_path: &Path,
    project_root: &Path,
) -> Result<Vec<CodeWorkspaceRoot>, GitWorktreeError> {
    let output = run_git(repo_path, &["worktree", "list", "--porcelain"])?;
    let mut roots = Vec::new();
    let mut workspace_path: Option<String> = None;
    let mut branch: Option<String> = None;

    let append_workspace = |roots: &mut Vec<CodeWorkspaceRoot>,
                            workspace_path: &mut Option<String>,
                            branch: &mut Option<String>| {
        let Some(path) = workspace_path.take() else {
            return;
        };
        let is_project_root = Path::new(&path)
            .canonicalize()
            .is_ok_and(|candidate| candidate == project_root);
        roots.push(CodeWorkspaceRoot {
            branch: branch.take().unwrap_or_else(|| "HEAD".to_string()),
            path,
            is_project_root,
        });
    };
    for line in output.lines().chain(std::iter::once("")) {
        if let Some(path) = line.strip_prefix("worktree ") {
            workspace_path = Some(path.to_string());
        } else if let Some(value) = line.strip_prefix("branch refs/heads/") {
            branch = Some(value.to_string());
        } else if line.is_empty() {
            append_workspace(&mut roots, &mut workspace_path, &mut branch);
        }
    }
    roots.sort_by(|left, right| {
        right
            .is_project_root
            .cmp(&left.is_project_root)
            .then_with(|| left.branch.cmp(&right.branch))
    });
    Ok(roots)
}

fn load_coalesced(
    state: &Mutex<CoalesceState>,
    key: PathBuf,
    load: impl FnOnce() -> Result<Vec<CodeWorkspaceRoot>, GitWorktreeError>,
) -> Result<Vec<CodeWorkspaceRoot>, GitWorktreeError> {
    load_coalesced_with_ttl(state, key, Instant::now, DEFAULT_CACHE_TTL, load)
}

fn lead(
    state: &Mutex<CoalesceState>,
    key: &Path,
    generation: u64,
    flight: &Arc<Flight>,
    now_fn: impl Fn() -> Instant,
    load: impl FnOnce() -> Result<Vec<CodeWorkspaceRoot>, GitWorktreeError>,
) -> Result<Vec<CodeWorkspaceRoot>, GitWorktreeError> {
    let mut abort = AbortOnPanic {
        state,
        key,
        generation,
        flight,
        armed: true,
    };
    let result = load();
    abort.armed = false;
    publish(state, key, generation, flight, &now_fn, result)
}

fn publish(
    state: &Mutex<CoalesceState>,
    key: &Path,
    generation: u64,
    flight: &Arc<Flight>,
    now_fn: &dyn Fn() -> Instant,
    result: Result<Vec<CodeWorkspaceRoot>, GitWorktreeError>,
) -> Result<Vec<CodeWorkspaceRoot>, GitWorktreeError> {
    let finished_at = now_fn();
    {
        let mut guard = lock(state);
        let is_current_inflight = guard
            .inflight
            .get(key)
            .is_some_and(|entry| Arc::ptr_eq(entry, flight));
        if is_current_inflight {
            guard.inflight.remove(key);
        }
        if let Ok(roots) = &result {
            let current_generation = guard.generations.get(key).copied().unwrap_or(0);
            if current_generation == generation {
                guard.cached.insert(
                    key.to_path_buf(),
                    CachedEntry {
                        roots: roots.clone(),
                        cached_at: finished_at,
                    },
                );
            }
        }
    }
    let mut slot = lock(&flight.slot);
    *slot = Some(result.clone());
    flight.done.notify_all();
    result
}

fn wait_for(flight: &Flight) -> Result<Vec<CodeWorkspaceRoot>, GitWorktreeError> {
    let mut slot = lock(&flight.slot);
    while slot.is_none() {
        slot = flight
            .done
            .wait(slot)
            .unwrap_or_else(|error| error.into_inner());
    }
    slot.clone()
        .expect("flight result is published before waiters resume")
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

struct AbortOnPanic<'a> {
    state: &'a Mutex<CoalesceState>,
    key: &'a Path,
    generation: u64,
    flight: &'a Arc<Flight>,
    armed: bool,
}

impl Drop for AbortOnPanic<'_> {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let _ = publish(
            self.state,
            self.key,
            self.generation,
            self.flight,
            &Instant::now,
            Err(GitWorktreeError::GitCommandFailed {
                command: "git worktree list --porcelain".to_string(),
                message: "worktree list interrupted".to_string(),
            }),
        );
    }
}

#[cfg(test)]
#[path = "worktree_list_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "worktree_list_invalidation_tests.rs"]
mod invalidation_tests;
