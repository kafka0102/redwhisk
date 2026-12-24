use std::path::Path;

use serde_json::Value;

use super::cli::GithubCliForge;
use super::create_cli::{github_issue_view_args, parse_github_issue_view};
use super::forge_process::capture_forge_stdout;
use super::parse::parse_github_issue_list;
use super::port::{
    ForgeIssueDraft, ForgeIssueError, ForgeIssuePort, RemoteCommentPage, RemoteEventPage,
    RemoteIssue, RemotePostedComment, RemoteTargetState, RemoteTimelineComment,
    RemoteTimelineEvent, TrackerCapabilities, TrackerPort,
};
use super::tracker_port::{
    filter_issue_by_token, normalized_avatar, optional_trimmed_str, parse_json_array,
    parse_json_value, parse_key_number, parse_posted_comment, parse_remote_id,
    parse_timestamp_millis, validate_safe_segment, TIMELINE_PAGE_SIZE,
};

const GITHUB_MAX_COMMENT_CHARS: usize = 65_536;

pub(crate) struct GithubTrackerClient<'a> {
    repo_dir: &'a Path,
    repo_slug: Option<&'a str>,
    scheme: &'a str,
    host: &'a str,
}

impl<'a> GithubTrackerClient<'a> {
    pub(crate) fn new(repo_dir: &'a Path) -> Self {
        Self {
            repo_dir,
            repo_slug: None,
            scheme: "https",
            host: "github.com",
        }
    }

    pub(crate) fn with_context(
        repo_dir: &'a Path,
        repo_slug: Option<&'a str>,
        scheme: &'a str,
        host: &'a str,
    ) -> Self {
        Self {
            repo_dir,
            repo_slug,
            scheme,
            host,
        }
    }

    fn repo_prefix(&self) -> &str {
        self.repo_slug.unwrap_or("{owner}/{repo}")
    }
}

impl TrackerPort for GithubCliForge {
    fn capabilities(&self) -> Result<TrackerCapabilities, ForgeIssueError> {
        GithubTrackerClient::new(&self.repo_dir).capabilities()
    }

    fn get_issue(&self, key_or_number: &str) -> Result<RemoteIssue, ForgeIssueError> {
        GithubTrackerClient::new(&self.repo_dir).get_issue(key_or_number)
    }

    fn find_issue_by_token(
        &self,
        client_token: &str,
    ) -> Result<Option<RemoteIssue>, ForgeIssueError> {
        GithubTrackerClient::new(&self.repo_dir).find_issue_by_token(client_token)
    }

    fn create_issue_with_token(
        &self,
        draft: &ForgeIssueDraft,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        self.create_issue(draft)
    }

    fn set_state(
        &self,
        issue_ref: &str,
        target_state: RemoteTargetState,
    ) -> Result<(), ForgeIssueError> {
        GithubTrackerClient::new(&self.repo_dir).set_state(issue_ref, target_state)
    }

    fn update_fields(
        &self,
        issue_ref: &str,
        title: Option<&str>,
        body: Option<&str>,
        expected_rev: Option<&str>,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        GithubTrackerClient::new(&self.repo_dir).update_fields(issue_ref, title, body, expected_rev)
    }

    fn post_comment(
        &self,
        issue_ref: &str,
        body: &str,
        idempotency_key: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        GithubTrackerClient::new(&self.repo_dir).post_comment(issue_ref, body, idempotency_key)
    }

    fn edit_comment(
        &self,
        issue_ref: &str,
        remote_comment_id: &str,
        body: &str,
        expected_rev: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        GithubTrackerClient::new(&self.repo_dir).edit_comment(
            issue_ref,
            remote_comment_id,
            body,
            expected_rev,
        )
    }

    fn list_comments(
        &self,
        issue_ref: &str,
        since: Option<&str>,
        page: u32,
    ) -> Result<RemoteCommentPage, ForgeIssueError> {
        GithubTrackerClient::new(&self.repo_dir).list_comments(issue_ref, since, page)
    }

    fn list_events(&self, issue_ref: &str, page: u32) -> Result<RemoteEventPage, ForgeIssueError> {
        GithubTrackerClient::new(&self.repo_dir).list_events(issue_ref, page)
    }
}

impl<'a> TrackerPort for GithubTrackerClient<'a> {
    fn capabilities(&self) -> Result<TrackerCapabilities, ForgeIssueError> {
        let args = vec!["api".to_string(), format!("repos/{}", self.repo_prefix())];
        let stdout = match capture_forge_stdout("gh", &args, self.repo_dir) {
            Ok(stdout) => stdout,
            Err(ForgeIssueError::Forbidden) => {
                return Ok(read_only_github_capabilities());
            }
            Err(error) => return Err(error),
        };
        let value = parse_json_value(&stdout)?;
        let permissions = value
            .get("permissions")
            .and_then(Value::as_object)
            .ok_or(ForgeIssueError::Unparseable)?;
        let can_write = ["push", "triage", "maintain", "admin"]
            .into_iter()
            .any(|key| {
                permissions
                    .get(key)
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
            });
        Ok(TrackerCapabilities {
            can_write,
            can_edit_comment: can_write,
            can_pin_comment: false,
            supports_custom_status: false,
            supports_parent_child: false,
            max_comment_chars: GITHUB_MAX_COMMENT_CHARS,
        })
    }

    fn get_issue(&self, key_or_number: &str) -> Result<RemoteIssue, ForgeIssueError> {
        let number = parse_key_number(key_or_number)?;
        let stdout = capture_forge_stdout("gh", &github_issue_view_args(number), self.repo_dir)?;
        parse_github_issue_view(&stdout)
    }

    fn find_issue_by_token(
        &self,
        client_token: &str,
    ) -> Result<Option<RemoteIssue>, ForgeIssueError> {
        let token = validate_safe_segment(client_token)?;
        let args = vec![
            "issue".to_string(),
            "list".to_string(),
            "--search".to_string(),
            format!("redwhisk:client_token={token} in:body"),
            "--state".to_string(),
            "all".to_string(),
            "--limit".to_string(),
            "10".to_string(),
            "--json".to_string(),
            "id,number,title,body,state,createdAt,updatedAt,url,author,assignees,labels"
                .to_string(),
        ];
        let stdout = capture_forge_stdout("gh", &args, self.repo_dir)?;
        let issues = parse_github_issue_list(&stdout)?;
        Ok(filter_issue_by_token(issues, token))
    }

    fn create_issue_with_token(
        &self,
        draft: &ForgeIssueDraft,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        GithubCliForge {
            repo_dir: self.repo_dir.to_path_buf(),
        }
        .create_issue(draft)
    }

    fn set_state(
        &self,
        issue_ref: &str,
        target_state: RemoteTargetState,
    ) -> Result<(), ForgeIssueError> {
        let number = parse_key_number(issue_ref)?;
        let args = match target_state {
            RemoteTargetState::Open => {
                vec![
                    "issue".to_string(),
                    "reopen".to_string(),
                    number.to_string(),
                ]
            }
            RemoteTargetState::Closed { reason } => {
                let mut args = vec!["issue".to_string(), "close".to_string(), number.to_string()];
                if let Some(reason) = reason.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    args.push("--reason".to_string());
                    args.push(reason.to_string());
                }
                args
            }
            RemoteTargetState::Custom(_) => return Err(ForgeIssueError::CommandFailed),
        };
        capture_forge_stdout("gh", &args, self.repo_dir).map(|_| ())
    }

    fn update_fields(
        &self,
        issue_ref: &str,
        title: Option<&str>,
        body: Option<&str>,
        _expected_rev: Option<&str>,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        let number = parse_key_number(issue_ref)?;
        if title.is_some() || body.is_some() {
            let mut args = vec!["issue".to_string(), "edit".to_string(), number.to_string()];
            if let Some(title) = title {
                args.push("--title".to_string());
                args.push(title.to_string());
            }
            if let Some(body) = body {
                args.push("--body".to_string());
                args.push(body.to_string());
            }
            capture_forge_stdout("gh", &args, self.repo_dir)?;
        }
        self.get_issue(&number.to_string())
    }

    fn post_comment(
        &self,
        issue_ref: &str,
        body: &str,
        _idempotency_key: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        let number = parse_key_number(issue_ref)?;
        let args = vec![
            "api".to_string(),
            format!("repos/{}/issues/{number}/comments", self.repo_prefix()),
            "-X".to_string(),
            "POST".to_string(),
            "-f".to_string(),
            format!("body={body}"),
        ];
        let stdout = capture_forge_stdout("gh", &args, self.repo_dir)?;
        parse_posted_comment(&stdout)
    }

    fn edit_comment(
        &self,
        issue_ref: &str,
        remote_comment_id: &str,
        body: &str,
        _expected_rev: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        let _number = parse_key_number(issue_ref)?;
        let comment_id = validate_safe_segment(remote_comment_id)?;
        let args = vec![
            "api".to_string(),
            format!("repos/{}/issues/comments/{comment_id}", self.repo_prefix()),
            "-X".to_string(),
            "PATCH".to_string(),
            "-f".to_string(),
            format!("body={body}"),
        ];
        let stdout = capture_forge_stdout("gh", &args, self.repo_dir)?;
        parse_posted_comment(&stdout)
    }

    fn list_comments(
        &self,
        issue_ref: &str,
        since: Option<&str>,
        page: u32,
    ) -> Result<RemoteCommentPage, ForgeIssueError> {
        let number = parse_key_number(issue_ref)?;
        let page = page.max(1);
        let mut endpoint = format!(
            "repos/{}/issues/{number}/comments?per_page={TIMELINE_PAGE_SIZE}",
            self.repo_prefix()
        );
        if let Some(since) = since.map(str::trim).filter(|s| !s.is_empty()) {
            let safe_since = validate_safe_segment(since)?;
            endpoint.push_str(&format!("&since={safe_since}"));
        }
        if page > 1 {
            endpoint.push_str(&format!("&page={page}"));
        }
        let args = vec!["api".to_string(), endpoint];
        let stdout = capture_forge_stdout("gh", &args, self.repo_dir)?;
        let raw_items = parse_json_array(&stdout)?;
        let has_next = raw_items.len() >= TIMELINE_PAGE_SIZE;
        let items = raw_items
            .iter()
            .filter_map(|item| {
                let remote_comment_id = parse_remote_id(item.get("id"))?;
                let author_login = optional_trimmed_str(item, "/user/login")
                    .unwrap_or_else(|| "ghost".to_string());
                let author_avatar_url =
                    normalized_avatar(item, "/user/avatar_url", self.scheme, self.host);
                let body = item
                    .get("body")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let remote_created_at = parse_timestamp_millis(item.get("created_at"));
                let remote_updated_at =
                    parse_timestamp_millis(item.get("updated_at")).max(remote_created_at);
                Some(RemoteTimelineComment {
                    remote_comment_id,
                    author_login,
                    author_avatar_url,
                    body,
                    remote_created_at,
                    remote_updated_at,
                })
            })
            .collect();
        Ok(RemoteCommentPage {
            items,
            inline_events: Vec::new(),
            has_next,
        })
    }

    fn list_events(&self, issue_ref: &str, page: u32) -> Result<RemoteEventPage, ForgeIssueError> {
        let number = parse_key_number(issue_ref)?;
        let page = page.max(1);
        let mut endpoint = format!(
            "repos/{}/issues/{number}/events?per_page={TIMELINE_PAGE_SIZE}",
            self.repo_prefix()
        );
        if page > 1 {
            endpoint.push_str(&format!("&page={page}"));
        }
        let args = vec!["api".to_string(), endpoint];
        let stdout = capture_forge_stdout("gh", &args, self.repo_dir)?;
        let raw_items = parse_json_array(&stdout)?;
        let has_next = raw_items.len() >= TIMELINE_PAGE_SIZE;
        let items = raw_items
            .iter()
            .filter_map(|item| {
                let remote_event_id = parse_remote_id(item.get("id"))?;
                let event_type = optional_trimmed_str(item, "/event")?;
                let actor_login = optional_trimmed_str(item, "/actor/login");
                let actor_avatar_url =
                    normalized_avatar(item, "/actor/avatar_url", self.scheme, self.host);
                let remote_created_at = parse_timestamp_millis(item.get("created_at"));
                Some(RemoteTimelineEvent {
                    remote_event_id,
                    event_type,
                    actor_login,
                    actor_avatar_url,
                    payload_json: "{}".to_string(),
                    remote_created_at,
                })
            })
            .collect();
        Ok(RemoteEventPage { items, has_next })
    }
}

fn read_only_github_capabilities() -> TrackerCapabilities {
    TrackerCapabilities {
        can_write: false,
        can_edit_comment: false,
        can_pin_comment: false,
        supports_custom_status: false,
        supports_parent_child: false,
        max_comment_chars: GITHUB_MAX_COMMENT_CHARS,
    }
}
