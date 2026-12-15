use serde_json::Value;

use super::cli::ProjectIssueForge;
use super::port::{
    ForgeIssueDraft, ForgeIssueError, ForgeIssueListQuery, ForgeIssuePort, RemoteCommentPage,
    RemoteEventPage, RemoteIssue, RemotePostedComment, RemoteTargetState, TrackerCapabilities,
    TrackerPort,
};
use super::tracker_github::GithubTrackerClient;
use super::tracker_gitlab::GitlabTrackerClient;
use crate::features::issue::remote_avatar_url::normalize_remote_avatar_url;
use crate::types::project_issue_source::ForgeProvider;

pub(crate) const TIMELINE_PAGE_SIZE: usize = 100;

impl TrackerPort for ProjectIssueForge {
    fn capabilities(&self) -> Result<TrackerCapabilities, ForgeIssueError> {
        match self {
            Self::Github(forge) => forge.capabilities(),
            Self::Gitlab(forge) => forge.capabilities(),
        }
    }

    fn get_issue(&self, key_or_number: &str) -> Result<RemoteIssue, ForgeIssueError> {
        match self {
            Self::Github(forge) => forge.get_issue(key_or_number),
            Self::Gitlab(forge) => forge.get_issue(key_or_number),
        }
    }

    fn find_issue_by_token(
        &self,
        client_token: &str,
    ) -> Result<Option<RemoteIssue>, ForgeIssueError> {
        match self {
            Self::Github(forge) => forge.find_issue_by_token(client_token),
            Self::Gitlab(forge) => forge.find_issue_by_token(client_token),
        }
    }

    fn create_issue_with_token(
        &self,
        draft: &ForgeIssueDraft,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        match self {
            Self::Github(forge) => forge.create_issue_with_token(draft),
            Self::Gitlab(forge) => forge.create_issue_with_token(draft),
        }
    }

    fn set_state(
        &self,
        issue_ref: &str,
        target_state: RemoteTargetState,
    ) -> Result<(), ForgeIssueError> {
        match self {
            Self::Github(forge) => forge.set_state(issue_ref, target_state),
            Self::Gitlab(forge) => forge.set_state(issue_ref, target_state),
        }
    }

    fn update_fields(
        &self,
        issue_ref: &str,
        title: Option<&str>,
        body: Option<&str>,
        expected_rev: Option<&str>,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        match self {
            Self::Github(forge) => forge.update_fields(issue_ref, title, body, expected_rev),
            Self::Gitlab(forge) => forge.update_fields(issue_ref, title, body, expected_rev),
        }
    }

    fn post_comment(
        &self,
        issue_ref: &str,
        body: &str,
        idempotency_key: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        match self {
            Self::Github(forge) => forge.post_comment(issue_ref, body, idempotency_key),
            Self::Gitlab(forge) => forge.post_comment(issue_ref, body, idempotency_key),
        }
    }

    fn edit_comment(
        &self,
        issue_ref: &str,
        remote_comment_id: &str,
        body: &str,
        expected_rev: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        match self {
            Self::Github(forge) => {
                forge.edit_comment(issue_ref, remote_comment_id, body, expected_rev)
            }
            Self::Gitlab(forge) => {
                forge.edit_comment(issue_ref, remote_comment_id, body, expected_rev)
            }
        }
    }

    fn list_comments(
        &self,
        issue_ref: &str,
        since: Option<&str>,
        page: u32,
    ) -> Result<RemoteCommentPage, ForgeIssueError> {
        match self {
            Self::Github(forge) => forge.list_comments(issue_ref, since, page),
            Self::Gitlab(forge) => forge.list_comments(issue_ref, since, page),
        }
    }

    fn list_events(&self, issue_ref: &str, page: u32) -> Result<RemoteEventPage, ForgeIssueError> {
        match self {
            Self::Github(forge) => forge.list_events(issue_ref, page),
            Self::Gitlab(forge) => forge.list_events(issue_ref, page),
        }
    }

    fn has_separate_events_endpoint(&self) -> bool {
        match self {
            Self::Github(forge) => forge.has_separate_events_endpoint(),
            Self::Gitlab(forge) => forge.has_separate_events_endpoint(),
        }
    }

    fn pin_comment(&self, issue_ref: &str, remote_comment_id: &str) -> Result<(), ForgeIssueError> {
        match self {
            Self::Github(forge) => forge.pin_comment(issue_ref, remote_comment_id),
            Self::Gitlab(forge) => forge.pin_comment(issue_ref, remote_comment_id),
        }
    }

    fn set_parent(
        &self,
        child_issue_ref: &str,
        parent_issue_ref: &str,
        stage: Option<i64>,
    ) -> Result<(), ForgeIssueError> {
        match self {
            Self::Github(forge) => forge.set_parent(child_issue_ref, parent_issue_ref, stage),
            Self::Gitlab(forge) => forge.set_parent(child_issue_ref, parent_issue_ref, stage),
        }
    }
}

pub(crate) struct ConnectedProjectForge {
    inner: ProjectIssueForge,
    repo_slug: Option<String>,
    scheme: String,
    host: String,
}

impl ConnectedProjectForge {
    pub(crate) fn new(
        provider: Option<ForgeProvider>,
        repo_dir: std::path::PathBuf,
        repo_slug: Option<String>,
        scheme: String,
        host: String,
    ) -> Self {
        Self {
            inner: ProjectIssueForge::new(provider, repo_dir),
            repo_slug,
            scheme,
            host,
        }
    }

    fn with_tracker<T>(&self, op: impl FnOnce(&dyn TrackerPort) -> T) -> T {
        match &self.inner {
            ProjectIssueForge::Github(forge) => {
                let client = GithubTrackerClient::with_context(
                    &forge.repo_dir,
                    self.repo_slug.as_deref(),
                    &self.scheme,
                    &self.host,
                );
                op(&client)
            }
            ProjectIssueForge::Gitlab(forge) => {
                let client =
                    GitlabTrackerClient::with_origin(&forge.repo_dir, &self.scheme, &self.host);
                op(&client)
            }
        }
    }
}

impl ForgeIssuePort for ConnectedProjectForge {
    fn list_issues(
        &self,
        query: &ForgeIssueListQuery,
    ) -> Result<Vec<RemoteIssue>, ForgeIssueError> {
        self.inner.list_issues(query)
    }
}

impl TrackerPort for ConnectedProjectForge {
    fn capabilities(&self) -> Result<TrackerCapabilities, ForgeIssueError> {
        self.with_tracker(|tracker| tracker.capabilities())
    }

    fn get_issue(&self, key_or_number: &str) -> Result<RemoteIssue, ForgeIssueError> {
        self.with_tracker(|tracker| tracker.get_issue(key_or_number))
    }

    fn find_issue_by_token(
        &self,
        client_token: &str,
    ) -> Result<Option<RemoteIssue>, ForgeIssueError> {
        self.with_tracker(|tracker| tracker.find_issue_by_token(client_token))
    }

    fn create_issue_with_token(
        &self,
        draft: &ForgeIssueDraft,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        self.inner.create_issue_with_token(draft)
    }

    fn set_state(
        &self,
        issue_ref: &str,
        target_state: RemoteTargetState,
    ) -> Result<(), ForgeIssueError> {
        self.with_tracker(|tracker| tracker.set_state(issue_ref, target_state))
    }

    fn update_fields(
        &self,
        issue_ref: &str,
        title: Option<&str>,
        body: Option<&str>,
        expected_rev: Option<&str>,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        self.with_tracker(|tracker| tracker.update_fields(issue_ref, title, body, expected_rev))
    }

    fn post_comment(
        &self,
        issue_ref: &str,
        body: &str,
        idempotency_key: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        self.with_tracker(|tracker| tracker.post_comment(issue_ref, body, idempotency_key))
    }

    fn edit_comment(
        &self,
        issue_ref: &str,
        remote_comment_id: &str,
        body: &str,
        expected_rev: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        self.with_tracker(|tracker| {
            tracker.edit_comment(issue_ref, remote_comment_id, body, expected_rev)
        })
    }

    fn list_comments(
        &self,
        issue_ref: &str,
        since: Option<&str>,
        page: u32,
    ) -> Result<RemoteCommentPage, ForgeIssueError> {
        self.with_tracker(|tracker| tracker.list_comments(issue_ref, since, page))
    }

    fn list_events(&self, issue_ref: &str, page: u32) -> Result<RemoteEventPage, ForgeIssueError> {
        self.with_tracker(|tracker| tracker.list_events(issue_ref, page))
    }

    fn has_separate_events_endpoint(&self) -> bool {
        self.inner.has_separate_events_endpoint()
    }

    fn pin_comment(&self, issue_ref: &str, remote_comment_id: &str) -> Result<(), ForgeIssueError> {
        self.with_tracker(|tracker| tracker.pin_comment(issue_ref, remote_comment_id))
    }

    fn set_parent(
        &self,
        child_issue_ref: &str,
        parent_issue_ref: &str,
        stage: Option<i64>,
    ) -> Result<(), ForgeIssueError> {
        self.with_tracker(|tracker| tracker.set_parent(child_issue_ref, parent_issue_ref, stage))
    }
}

pub(super) fn parse_key_number(key_or_number: &str) -> Result<i64, ForgeIssueError> {
    let trimmed = key_or_number.trim();
    if trimmed.is_empty() {
        return Err(ForgeIssueError::Unparseable);
    }
    let tail = trimmed
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or(trimmed);
    let numeric = tail
        .strip_prefix("GH #")
        .or_else(|| tail.strip_prefix("GL #"))
        .or_else(|| tail.strip_prefix('#'))
        .unwrap_or(tail)
        .trim();
    numeric
        .parse::<i64>()
        .ok()
        .filter(|number| *number > 0)
        .ok_or(ForgeIssueError::Unparseable)
}

pub(in crate::features::issue) fn validate_safe_segment(
    segment: &str,
) -> Result<&str, ForgeIssueError> {
    let trimmed = segment.trim();
    if trimmed.is_empty()
        || matches!(trimmed, "." | "..")
        || trimmed
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control() || matches!(ch, '/' | '?' | '#' | '&'))
    {
        return Err(ForgeIssueError::Unparseable);
    }
    Ok(trimmed)
}

pub(super) fn parse_json_value(stdout: &str) -> Result<Value, ForgeIssueError> {
    serde_json::from_str::<Value>(stdout.trim()).map_err(|_| ForgeIssueError::Unparseable)
}

pub(super) fn parse_json_array(stdout: &str) -> Result<Vec<Value>, ForgeIssueError> {
    parse_json_value(stdout)?
        .as_array()
        .cloned()
        .ok_or(ForgeIssueError::Unparseable)
}

pub(super) fn parse_posted_comment(stdout: &str) -> Result<RemotePostedComment, ForgeIssueError> {
    let value = parse_json_value(stdout)?;
    let remote_comment_id = parse_remote_id(value.get("id")).ok_or(ForgeIssueError::Unparseable)?;
    let updated_at = parse_timestamp_millis(value.get("updated_at"))
        .max(parse_timestamp_millis(value.get("created_at")));
    let remote_rev = (updated_at > 0).then(|| updated_at.to_string());
    Ok(RemotePostedComment {
        remote_comment_id,
        remote_rev,
        updated_at,
    })
}

pub(super) fn parse_remote_id(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::Number(number) => Some(number.to_string()),
        Value::String(text) => {
            let trimmed = text.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        _ => None,
    }
}

pub(in crate::features::issue) fn parse_timestamp_millis(value: Option<&Value>) -> i64 {
    match value {
        Some(Value::Number(number)) => number.as_i64().filter(|ts| *ts > 0).unwrap_or(0),
        Some(Value::String(text)) => chrono::DateTime::parse_from_rfc3339(text.trim())
            .map(|parsed| parsed.timestamp_millis())
            .unwrap_or(0),
        _ => 0,
    }
}

pub(super) fn optional_trimmed_str(value: &Value, pointer: &str) -> Option<String> {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

pub(super) fn normalized_avatar(
    value: &Value,
    pointer: &str,
    scheme: &str,
    host: &str,
) -> Option<String> {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .and_then(|raw| normalize_remote_avatar_url(raw, scheme, host))
}

pub(in crate::features::issue) fn filter_issue_by_token(
    issues: Vec<RemoteIssue>,
    client_token: &str,
) -> Option<RemoteIssue> {
    let marker = format!("redwhisk:client_token={client_token}");
    issues
        .into_iter()
        .find(|issue| body_matches_client_token(&issue.body, &marker))
}

fn body_matches_client_token(body: &str, marker: &str) -> bool {
    let mut rest = body;
    while let Some(pos) = rest.find(marker) {
        let after = &rest[pos + marker.len()..];
        let boundary_ok =
            after.starts_with("-->") || after.chars().next().is_some_and(char::is_whitespace);
        if boundary_ok {
            return true;
        }
        rest = after;
    }
    false
}

#[cfg(test)]
#[path = "tracker_port_validation_tests.rs"]
mod tests;
