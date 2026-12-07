//! GitHub 提交作者头像解析（`gh api` 批量 + 有限补查）。

use std::collections::HashMap;
use std::path::Path;

use serde::Deserialize;

use super::workspace_commit_avatars::{
    percent_encode, resolve_avatar_url, trim_non_empty, BatchOutcome, DedupedAuthor,
    ForgeRepoRemote, MAX_SUPPLEMENTARY_AUTHORS,
};

#[derive(Deserialize)]
struct GhCommitListItem {
    sha: Option<String>,
    commit: Option<GhCommitDetail>,
    author: Option<GhUser>,
}

#[derive(Deserialize)]
struct GhCommitDetail {
    author: Option<GhGitAuthor>,
}

#[derive(Deserialize)]
struct GhGitAuthor {
    name: Option<String>,
    email: Option<String>,
}

#[derive(Deserialize)]
struct GhUser {
    login: Option<String>,
    avatar_url: Option<String>,
}

#[derive(Deserialize)]
struct GhSingleCommit {
    author: Option<GhUser>,
}

#[derive(Deserialize)]
struct GhUserSearchResponse {
    items: Vec<GhUser>,
}

pub(super) fn resolve_github_uncached<F>(
    repo_root: &Path,
    remote: &ForgeRepoRemote,
    deduped: &[DedupedAuthor],
    uncached_indices: &[usize],
    runner: &mut F,
) -> BatchOutcome
where
    F: FnMut(&Path, &str, &[&str]) -> Result<String, String>,
{
    let Some((owner, rest)) = remote.repo_path.split_once('/') else {
        return BatchOutcome::ShortCircuitNegative;
    };
    let repo = rest.split('/').next().unwrap_or(rest);
    if owner.is_empty() || repo.is_empty() {
        return BatchOutcome::ShortCircuitNegative;
    }

    let endpoint = format!("repos/{owner}/{repo}/commits?per_page=100");
    let Ok(raw) = runner(repo_root, "gh", &["api", &endpoint]) else {
        return BatchOutcome::ShortCircuitNegative;
    };
    let Ok(items) = serde_json::from_str::<Vec<GhCommitListItem>>(&raw) else {
        return BatchOutcome::ShortCircuitNegative;
    };

    let (by_sha, by_email, by_login, by_name) = build_github_indexes(items, remote);
    let mut found = Vec::new();
    let mut missed_indices = Vec::new();
    for &idx in uncached_indices {
        let author = &deduped[idx];
        let matched = author
            .commit_hash
            .as_deref()
            .and_then(|sha| by_sha.get(&sha.to_ascii_lowercase()))
            .or_else(|| {
                author
                    .author_email
                    .as_deref()
                    .and_then(|email| by_email.get(&email.to_lowercase()))
            })
            .or_else(|| {
                (!author.author_name.is_empty())
                    .then(|| by_login.get(&author.author_name.to_lowercase()))
                    .flatten()
            })
            .or_else(|| {
                (!author.author_name.is_empty())
                    .then(|| by_name.get(&author.author_name.to_lowercase()))
                    .flatten()
            })
            .cloned();
        if let Some(url) = matched {
            found.push((author.key.clone(), url));
        } else {
            missed_indices.push(idx);
        }
    }

    let mut checked_misses = Vec::new();
    let mut supplement_count = 0usize;
    for idx in missed_indices {
        let author = &deduped[idx];
        if author.commit_hash.is_none() && author.author_email.is_none() {
            checked_misses.push(author.key.clone());
            continue;
        }
        if supplement_count >= MAX_SUPPLEMENTARY_AUTHORS {
            continue;
        }
        supplement_count += 1;
        if let Some(url) = lookup_github_author(repo_root, remote, owner, repo, author, runner) {
            found.push((author.key.clone(), url));
        } else {
            checked_misses.push(author.key.clone());
        }
    }

    BatchOutcome::Resolved {
        found,
        checked_misses,
    }
}

fn build_github_indexes(
    items: Vec<GhCommitListItem>,
    remote: &ForgeRepoRemote,
) -> (
    HashMap<String, String>,
    HashMap<String, String>,
    HashMap<String, String>,
    HashMap<String, String>,
) {
    let mut by_sha = HashMap::new();
    let mut by_email = HashMap::new();
    let mut by_login = HashMap::new();
    let mut by_name = HashMap::new();
    for item in items {
        let Some(avatar_url) = item
            .author
            .as_ref()
            .and_then(|u| u.avatar_url.as_deref())
            .and_then(|raw_url| resolve_avatar_url(raw_url, &remote.scheme, &remote.host))
        else {
            continue;
        };
        if let Some(sha) = item.sha.as_deref().and_then(trim_non_empty) {
            by_sha
                .entry(sha.to_ascii_lowercase())
                .or_insert_with(|| avatar_url.clone());
        }
        if let Some(email) = item
            .commit
            .as_ref()
            .and_then(|c| c.author.as_ref())
            .and_then(|a| a.email.as_deref())
            .and_then(trim_non_empty)
        {
            by_email
                .entry(email.to_lowercase())
                .or_insert_with(|| avatar_url.clone());
        }
        if let Some(login) = item
            .author
            .as_ref()
            .and_then(|u| u.login.as_deref())
            .and_then(trim_non_empty)
        {
            by_login
                .entry(login.to_lowercase())
                .or_insert_with(|| avatar_url.clone());
        }
        if let Some(name) = item
            .commit
            .as_ref()
            .and_then(|c| c.author.as_ref())
            .and_then(|a| a.name.as_deref())
            .and_then(trim_non_empty)
        {
            by_name
                .entry(name.to_lowercase())
                .or_insert_with(|| avatar_url.clone());
        }
    }
    (by_sha, by_email, by_login, by_name)
}

fn lookup_github_author<F>(
    repo_root: &Path,
    remote: &ForgeRepoRemote,
    owner: &str,
    repo: &str,
    author: &DedupedAuthor,
    runner: &mut F,
) -> Option<String>
where
    F: FnMut(&Path, &str, &[&str]) -> Result<String, String>,
{
    if let Some(sha) = author.commit_hash.as_deref() {
        let ep = format!("repos/{owner}/{repo}/commits/{}", percent_encode(sha));
        if let Some(url) = runner(repo_root, "gh", &["api", &ep])
            .ok()
            .and_then(|resp| serde_json::from_str::<GhSingleCommit>(&resp).ok())
            .and_then(|parsed| parsed.author)
            .and_then(|u| u.avatar_url)
            .and_then(|u| resolve_avatar_url(&u, &remote.scheme, &remote.host))
        {
            return Some(url);
        }
    }
    let email = author.author_email.as_deref()?;
    let ep = format!(
        "search/users?q={}+in:email&per_page=1",
        percent_encode(email)
    );
    let resp = runner(repo_root, "gh", &["api", &ep]).ok()?;
    let parsed = serde_json::from_str::<GhUserSearchResponse>(&resp).ok()?;
    if parsed.items.len() != 1 {
        return None;
    }
    parsed.items[0]
        .avatar_url
        .as_deref()
        .and_then(|u| resolve_avatar_url(u, &remote.scheme, &remote.host))
}
