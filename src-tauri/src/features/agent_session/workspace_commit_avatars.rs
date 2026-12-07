//! 提交作者远程头像解析（GitLab `glab api` / GitHub noreply + `gh api`）。

use std::collections::HashMap;
use std::path::Path;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::agent::command_detector::resolve_interactive_shell_path;
use crate::agent::command_lookup_process::output_with_timeout;
use crate::git::command::run_git;
use crate::git::forge::{cli_is_installed, parse_forge_url, ForgeHost};
use crate::types::commit_author_avatar::{
    CommitAuthorAvatarEntry, CommitAuthorAvatarQuery, ResolveWorkspaceCommitAuthorAvatarsInput,
    ResolveWorkspaceCommitAuthorAvatarsResponse,
};
use crate::types::errors::CommandError;

use super::workspace::SessionWorkspaceService;
use super::workspace_commit_avatars_github::resolve_github_uncached;
use super::workspace_commit_avatars_gitlab::resolve_gitlab_uncached;

const SUCCESS_CACHE_TTL: Duration = Duration::from_secs(600);
const NEGATIVE_CACHE_TTL: Duration = Duration::from_secs(60);
const CLI_TIMEOUT: Duration = Duration::from_secs(5);
pub(super) const MAX_SUPPLEMENTARY_AUTHORS: usize = 8;

static AVATAR_CACHE: OnceLock<Mutex<CommitAvatarCache>> = OnceLock::new();

fn global_avatar_cache() -> &'static Mutex<CommitAvatarCache> {
    AVATAR_CACHE.get_or_init(|| Mutex::new(CommitAvatarCache::new()))
}

#[derive(Debug, Clone)]
enum CachedAvatar {
    Found { url: String, expires_at: Instant },
    Missing { expires_at: Instant },
}

#[derive(Debug, Default)]
pub(super) struct CommitAvatarCache {
    entries: HashMap<(String, String), CachedAvatar>,
    repo_negative: HashMap<String, Instant>,
}

impl CommitAvatarCache {
    pub(super) fn new() -> Self {
        Self::default()
    }
}

pub(super) struct ForgeRepoRemote {
    pub(super) host_kind: ForgeHost,
    pub(super) scheme: String,
    pub(super) host: String,
    pub(super) repo_path: String,
    pub(super) cache_repo_key: String,
}

pub(super) struct DedupedAuthor {
    pub(super) key: String,
    pub(super) author_name: String,
    pub(super) author_email: Option<String>,
    pub(super) commit_hash: Option<String>,
}

pub(super) enum BatchOutcome {
    ShortCircuitNegative,
    Resolved {
        found: Vec<(String, String)>,
        checked_misses: Vec<String>,
    },
}

pub(super) fn normalize_commit_author_key(
    author_name: &str,
    author_email: Option<&str>,
) -> Option<String> {
    if let Some(email) = author_email.and_then(trim_non_empty) {
        return Some(format!("email:{}", email.to_lowercase()));
    }
    trim_non_empty(author_name).map(|name| format!("name:{}", name.to_lowercase()))
}

pub(super) fn resolve_avatar_url(raw: &str, scheme: &str, host: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") {
        let (_, rest) = trimmed.split_once("://")?;
        return (!rest.trim().is_empty()).then(|| trimmed.to_string());
    }
    if let Some(rest) = trimmed.strip_prefix("//") {
        return (!rest.is_empty()).then(|| format!("{scheme}://{rest}"));
    }
    if trimmed.starts_with('/') {
        return (!host.is_empty()).then(|| format!("{scheme}://{host}{trimmed}"));
    }
    None
}

fn github_noreply_avatar_url(author_email: Option<&str>) -> Option<String> {
    let trimmed = author_email.and_then(trim_non_empty)?;
    let (local, domain) = trimmed.split_once('@')?;
    if !domain.eq_ignore_ascii_case("users.noreply.github.com") {
        return None;
    }
    let (id_part, login_part) = local.split_once('+')?;
    if id_part.is_empty() || login_part.is_empty() || !id_part.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some(format!(
        "https://avatars.githubusercontent.com/u/{id_part}?v=4&s=32"
    ))
}

pub(super) fn trim_non_empty(value: &str) -> Option<&str> {
    let trimmed = value.trim();
    (!trimmed.is_empty()).then_some(trimmed)
}

fn trim_non_empty_owned(value: Option<&str>) -> Option<String> {
    value.and_then(trim_non_empty).map(str::to_string)
}

pub(super) fn percent_encode(input: &str) -> String {
    let mut encoded = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(*byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

fn resolve_repo_forge_remote(repo_root: &Path) -> Option<ForgeRepoRemote> {
    let remote_names_raw = run_git(repo_root, &["remote"]).ok()?;
    let names: Vec<&str> = remote_names_raw
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    if names.is_empty() {
        return None;
    }
    let preferred = if names.contains(&"origin") {
        "origin"
    } else {
        names[0]
    };
    let remote_url = run_git(repo_root, &["remote", "get-url", preferred]).ok()?;
    let (host_kind, label) = parse_forge_url(&remote_url)?;
    if host_kind == ForgeHost::None {
        return None;
    }
    let scheme = if remote_url
        .trim()
        .to_ascii_lowercase()
        .starts_with("http://")
    {
        "http"
    } else {
        "https"
    };
    let (host, repo_path) = label.split_once('/')?;
    Some(ForgeRepoRemote {
        host_kind,
        scheme: scheme.to_string(),
        host: host.to_string(),
        repo_path: repo_path.to_string(),
        cache_repo_key: format!(
            "{}://{}/{}",
            host_kind.as_str(),
            scheme,
            label.to_ascii_lowercase()
        ),
    })
}

fn deduplicate_authors(authors: &[CommitAuthorAvatarQuery]) -> Vec<DedupedAuthor> {
    let mut deduped: Vec<DedupedAuthor> = Vec::new();
    let mut index_by_key: HashMap<String, usize> = HashMap::new();
    for query in authors {
        let Some(key) =
            normalize_commit_author_key(&query.author_name, query.author_email.as_deref())
        else {
            continue;
        };
        if let Some(&idx) = index_by_key.get(&key) {
            if deduped[idx].commit_hash.is_none() {
                deduped[idx].commit_hash = trim_non_empty_owned(query.commit_hash.as_deref());
            }
            continue;
        }
        index_by_key.insert(key.clone(), deduped.len());
        deduped.push(DedupedAuthor {
            key,
            author_name: query.author_name.trim().to_string(),
            author_email: trim_non_empty_owned(query.author_email.as_deref()),
            commit_hash: trim_non_empty_owned(query.commit_hash.as_deref()),
        });
    }
    deduped
}

fn run_forge_cli_command(repo_dir: &Path, cli: &str, args: &[&str]) -> Result<String, String> {
    let mut command = Command::new(cli);
    command.args(args);
    command.current_dir(repo_dir);
    if let Some(path) = resolve_interactive_shell_path() {
        command.env("PATH", path);
    }
    let output = output_with_timeout(command, CLI_TIMEOUT).map_err(|err| format!("{err:?}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    String::from_utf8(output.stdout).map_err(|err| err.to_string())
}

pub(super) fn resolve_commit_author_avatars_with_runner<F>(
    repo_root: &Path,
    authors: &[CommitAuthorAvatarQuery],
    runner: F,
) -> ResolveWorkspaceCommitAuthorAvatarsResponse
where
    F: FnMut(&Path, &str, &[&str]) -> Result<String, String>,
{
    resolve_commit_author_avatars_with_runner_and_cache(
        repo_root,
        authors,
        cli_is_installed,
        runner,
        global_avatar_cache(),
    )
}

pub(super) fn resolve_commit_author_avatars_with_runner_and_cache<C, F>(
    repo_root: &Path,
    authors: &[CommitAuthorAvatarQuery],
    cli_installed: C,
    runner: F,
    cache: &Mutex<CommitAvatarCache>,
) -> ResolveWorkspaceCommitAuthorAvatarsResponse
where
    C: FnMut(&str) -> bool,
    F: FnMut(&Path, &str, &[&str]) -> Result<String, String>,
{
    resolve_commit_author_avatars_with_runner_and_cache_at(
        repo_root,
        authors,
        cli_installed,
        runner,
        cache,
        Instant::now(),
    )
}

pub(super) fn resolve_commit_author_avatars_with_runner_and_cache_at<C, F>(
    repo_root: &Path,
    authors: &[CommitAuthorAvatarQuery],
    mut cli_installed: C,
    mut runner: F,
    cache: &Mutex<CommitAvatarCache>,
    now: Instant,
) -> ResolveWorkspaceCommitAuthorAvatarsResponse
where
    C: FnMut(&str) -> bool,
    F: FnMut(&Path, &str, &[&str]) -> Result<String, String>,
{
    let deduped = deduplicate_authors(authors);
    if deduped.is_empty() {
        return ResolveWorkspaceCommitAuthorAvatarsResponse {
            avatars: Vec::new(),
        };
    }
    let Some(remote) = resolve_repo_forge_remote(repo_root) else {
        return ResolveWorkspaceCommitAuthorAvatarsResponse {
            avatars: Vec::new(),
        };
    };

    let mut resolved: HashMap<String, String> = HashMap::new();
    let mut pending_indices: Vec<usize> = Vec::new();
    for (idx, author) in deduped.iter().enumerate() {
        if remote.host_kind == ForgeHost::Github {
            if let Some(url) = github_noreply_avatar_url(author.author_email.as_deref()) {
                resolved.insert(author.key.clone(), url);
                continue;
            }
        }
        pending_indices.push(idx);
    }

    let mut uncached_indices: Vec<usize> = Vec::new();
    let repo_negatively_cached = {
        let guard = cache.lock().unwrap_or_else(|e| e.into_inner());
        for &idx in &pending_indices {
            let key = &deduped[idx].key;
            match guard
                .entries
                .get(&(remote.cache_repo_key.clone(), key.clone()))
            {
                Some(CachedAvatar::Found { url, expires_at }) if *expires_at > now => {
                    resolved.insert(key.clone(), url.clone());
                }
                Some(CachedAvatar::Missing { expires_at }) if *expires_at > now => {}
                _ => uncached_indices.push(idx),
            }
        }
        guard
            .repo_negative
            .get(&remote.cache_repo_key)
            .is_some_and(|expires_at| *expires_at > now)
    };

    if !uncached_indices.is_empty() && !repo_negatively_cached {
        if let Some(cli) = remote.host_kind.cli_name() {
            if cli_installed(cli) {
                let outcome = match remote.host_kind {
                    ForgeHost::Github => resolve_github_uncached(
                        repo_root,
                        &remote,
                        &deduped,
                        &uncached_indices,
                        &mut runner,
                    ),
                    ForgeHost::Gitlab => resolve_gitlab_uncached(
                        repo_root,
                        &remote,
                        &deduped,
                        &uncached_indices,
                        &mut runner,
                    ),
                    ForgeHost::None => BatchOutcome::ShortCircuitNegative,
                };
                let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
                match outcome {
                    BatchOutcome::ShortCircuitNegative => {
                        guard
                            .repo_negative
                            .insert(remote.cache_repo_key.clone(), now + NEGATIVE_CACHE_TTL);
                    }
                    BatchOutcome::Resolved {
                        found,
                        checked_misses,
                    } => {
                        for (key, url) in found {
                            guard.entries.insert(
                                (remote.cache_repo_key.clone(), key.clone()),
                                CachedAvatar::Found {
                                    url: url.clone(),
                                    expires_at: now + SUCCESS_CACHE_TTL,
                                },
                            );
                            resolved.insert(key, url);
                        }
                        for key in checked_misses {
                            guard.entries.insert(
                                (remote.cache_repo_key.clone(), key),
                                CachedAvatar::Missing {
                                    expires_at: now + NEGATIVE_CACHE_TTL,
                                },
                            );
                        }
                    }
                }
            }
        }
    }

    let avatars = deduped
        .into_iter()
        .filter_map(|author| {
            resolved
                .remove(&author.key)
                .map(|avatar_url| CommitAuthorAvatarEntry {
                    author_key: author.key,
                    avatar_url,
                })
        })
        .collect();
    ResolveWorkspaceCommitAuthorAvatarsResponse { avatars }
}

impl SessionWorkspaceService<'_> {
    pub fn resolve_commit_author_avatars(
        &self,
        input: ResolveWorkspaceCommitAuthorAvatarsInput,
    ) -> Result<ResolveWorkspaceCommitAuthorAvatarsResponse, CommandError> {
        let root = self.resolve_workspace_root(
            input.project_id,
            input.session_id,
            input.workspace_path.as_deref(),
        )?;
        Ok(resolve_commit_author_avatars_with_runner(
            &root,
            &input.authors,
            run_forge_cli_command,
        ))
    }
}
