//! GitLab 提交作者头像解析（`glab api` 批量 + 有限补查）。

use std::collections::HashMap;
use std::path::Path;

use serde::Deserialize;

use super::workspace_commit_avatars::{
    percent_encode, resolve_avatar_url, trim_non_empty, BatchOutcome, DedupedAuthor,
    ForgeRepoRemote, MAX_SUPPLEMENTARY_AUTHORS,
};

#[derive(Deserialize)]
struct GlabMember {
    username: Option<String>,
    name: Option<String>,
    avatar_url: Option<String>,
}

#[derive(Deserialize)]
struct GlabUser {
    username: Option<String>,
    name: Option<String>,
    email: Option<String>,
    public_email: Option<String>,
    avatar_url: Option<String>,
}

#[derive(Deserialize)]
struct GlabAvatarResponse {
    avatar_url: Option<String>,
}

pub(super) fn resolve_gitlab_uncached<F>(
    repo_root: &Path,
    remote: &ForgeRepoRemote,
    deduped: &[DedupedAuthor],
    uncached_indices: &[usize],
    runner: &mut F,
) -> BatchOutcome
where
    F: FnMut(&Path, &str, &[&str]) -> Result<String, String>,
{
    let Ok(raw) = runner(
        repo_root,
        "glab",
        &["api", "projects/:fullpath/members/all?per_page=100"],
    ) else {
        return BatchOutcome::ShortCircuitNegative;
    };
    let Ok(members) = serde_json::from_str::<Vec<GlabMember>>(&raw) else {
        return BatchOutcome::ShortCircuitNegative;
    };

    let (by_username, by_name) = build_gitlab_indexes(members, remote);
    let mut found = Vec::new();
    let mut missed_indices = Vec::new();
    for &idx in uncached_indices {
        let author = &deduped[idx];
        let name_key = author.author_name.to_lowercase();
        let matched = (!name_key.is_empty())
            .then(|| {
                by_username
                    .get(&name_key)
                    .or_else(|| by_name.get(&name_key))
            })
            .flatten()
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
        let Some(email) = author.author_email.as_deref() else {
            checked_misses.push(author.key.clone());
            continue;
        };
        if supplement_count >= MAX_SUPPLEMENTARY_AUTHORS {
            continue;
        }
        supplement_count += 1;
        if let Some(url) = lookup_gitlab_author(repo_root, remote, author, email, runner) {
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

fn build_gitlab_indexes(
    members: Vec<GlabMember>,
    remote: &ForgeRepoRemote,
) -> (HashMap<String, String>, HashMap<String, String>) {
    let mut by_username = HashMap::new();
    let mut by_name = HashMap::new();
    for member in members {
        let Some(avatar_url) = member
            .avatar_url
            .as_deref()
            .and_then(|u| resolve_avatar_url(u, &remote.scheme, &remote.host))
        else {
            continue;
        };
        if let Some(username) = member.username.as_deref().and_then(trim_non_empty) {
            by_username
                .entry(username.to_lowercase())
                .or_insert_with(|| avatar_url.clone());
        }
        if let Some(name) = member.name.as_deref().and_then(trim_non_empty) {
            by_name
                .entry(name.to_lowercase())
                .or_insert_with(|| avatar_url.clone());
        }
    }
    (by_username, by_name)
}

fn lookup_gitlab_author<F>(
    repo_root: &Path,
    remote: &ForgeRepoRemote,
    author: &DedupedAuthor,
    email: &str,
    runner: &mut F,
) -> Option<String>
where
    F: FnMut(&Path, &str, &[&str]) -> Result<String, String>,
{
    let encoded_email = percent_encode(email);
    let search_ep = format!("users?search={encoded_email}&per_page=5");
    if let Some(url) = runner(repo_root, "glab", &["api", &search_ep])
        .ok()
        .and_then(|resp| serde_json::from_str::<Vec<GlabUser>>(&resp).ok())
        .and_then(|users| {
            pick_gitlab_search_avatar(
                &users,
                email,
                &author.author_name,
                &remote.scheme,
                &remote.host,
            )
        })
    {
        return Some(url);
    }
    let avatar_ep = format!("avatar?email={encoded_email}&size=32");
    runner(repo_root, "glab", &["api", &avatar_ep])
        .ok()
        .and_then(|resp| serde_json::from_str::<GlabAvatarResponse>(&resp).ok())
        .and_then(|parsed| parsed.avatar_url)
        .and_then(|raw_url| resolve_avatar_url(&raw_url, &remote.scheme, &remote.host))
}

fn pick_gitlab_search_avatar(
    users: &[GlabUser],
    email: &str,
    author_name: &str,
    scheme: &str,
    host: &str,
) -> Option<String> {
    let email_lower = email.to_lowercase();
    let name_lower = author_name.trim().to_lowercase();
    for user in users {
        let exact_email = user
            .email
            .as_deref()
            .and_then(trim_non_empty)
            .is_some_and(|v| v.to_lowercase() == email_lower)
            || user
                .public_email
                .as_deref()
                .and_then(trim_non_empty)
                .is_some_and(|v| v.to_lowercase() == email_lower);
        let exact_name = !name_lower.is_empty()
            && (user
                .username
                .as_deref()
                .and_then(trim_non_empty)
                .is_some_and(|v| v.to_lowercase() == name_lower)
                || user
                    .name
                    .as_deref()
                    .and_then(trim_non_empty)
                    .is_some_and(|v| v.to_lowercase() == name_lower));
        if exact_email || exact_name {
            if let Some(url) = user
                .avatar_url
                .as_deref()
                .and_then(|u| resolve_avatar_url(u, scheme, host))
            {
                return Some(url);
            }
        }
    }
    if users.len() == 1 {
        return users[0]
            .avatar_url
            .as_deref()
            .and_then(|u| resolve_avatar_url(u, scheme, host));
    }
    None
}
