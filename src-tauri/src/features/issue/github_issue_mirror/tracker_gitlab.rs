use std::path::Path;

use serde_json::Value;

use super::create_cli::{gitlab_issue_view_args, parse_gitlab_issue_view};
use super::forge_process::capture_forge_stdout;
use super::gitlab::{parse_gitlab_issue_list, GitlabCliForge};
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

const GITLAB_MAX_COMMENT_CHARS: usize = 1_000_000;
const GITLAB_REPORTER_ACCESS_LEVEL: i64 = 20;

pub(crate) struct GitlabTrackerClient<'a> {
    repo_dir: &'a Path,
    scheme: &'a str,
    host: &'a str,
}

impl<'a> GitlabTrackerClient<'a> {
    pub(crate) fn new(repo_dir: &'a Path) -> Self {
        Self {
            repo_dir,
            scheme: "https",
            host: "gitlab.com",
        }
    }

    pub(crate) fn with_origin(repo_dir: &'a Path, scheme: &'a str, host: &'a str) -> Self {
        Self {
            repo_dir,
            scheme,
            host,
        }
    }
}

impl TrackerPort for GitlabCliForge {
    fn capabilities(&self) -> Result<TrackerCapabilities, ForgeIssueError> {
        GitlabTrackerClient::new(&self.repo_dir).capabilities()
    }

    fn get_issue(&self, key_or_number: &str) -> Result<RemoteIssue, ForgeIssueError> {
        GitlabTrackerClient::new(&self.repo_dir).get_issue(key_or_number)
    }

    fn find_issue_by_token(
        &self,
        client_token: &str,
    ) -> Result<Option<RemoteIssue>, ForgeIssueError> {
        GitlabTrackerClient::new(&self.repo_dir).find_issue_by_token(client_token)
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
        GitlabTrackerClient::new(&self.repo_dir).set_state(issue_ref, target_state)
    }

    fn update_fields(
        &self,
        issue_ref: &str,
        title: Option<&str>,
        body: Option<&str>,
        expected_rev: Option<&str>,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        GitlabTrackerClient::new(&self.repo_dir).update_fields(issue_ref, title, body, expected_rev)
    }

    fn post_comment(
        &self,
        issue_ref: &str,
        body: &str,
        idempotency_key: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        GitlabTrackerClient::new(&self.repo_dir).post_comment(issue_ref, body, idempotency_key)
    }

    fn edit_comment(
        &self,
        issue_ref: &str,
        remote_comment_id: &str,
        body: &str,
        expected_rev: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        GitlabTrackerClient::new(&self.repo_dir).edit_comment(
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
        GitlabTrackerClient::new(&self.repo_dir).list_comments(issue_ref, since, page)
    }

    fn list_events(&self, issue_ref: &str, page: u32) -> Result<RemoteEventPage, ForgeIssueError> {
        GitlabTrackerClient::new(&self.repo_dir).list_events(issue_ref, page)
    }

    fn has_separate_events_endpoint(&self) -> bool {
        false
    }
}

impl<'a> TrackerPort for GitlabTrackerClient<'a> {
    fn capabilities(&self) -> Result<TrackerCapabilities, ForgeIssueError> {
        let args = vec!["api".to_string(), "projects/:fullpath".to_string()];
        let stdout = match capture_forge_stdout("glab", &args, self.repo_dir) {
            Ok(stdout) => stdout,
            Err(ForgeIssueError::Forbidden) => {
                return Ok(read_only_gitlab_capabilities());
            }
            Err(error) => return Err(error),
        };
        let value = parse_json_value(&stdout)?;
        let permissions = value
            .get("permissions")
            .and_then(Value::as_object)
            .ok_or(ForgeIssueError::Unparseable)?;
        let access_level = |key: &str| {
            permissions
                .get(key)
                .and_then(|entry| entry.get("access_level"))
                .and_then(Value::as_i64)
                .unwrap_or(0)
        };
        let max_level = access_level("project_access").max(access_level("group_access"));
        let can_write = max_level >= GITLAB_REPORTER_ACCESS_LEVEL;
        Ok(TrackerCapabilities {
            can_write,
            can_edit_comment: can_write,
            can_pin_comment: false,
            supports_custom_status: false,
            supports_parent_child: false,
            max_comment_chars: GITLAB_MAX_COMMENT_CHARS,
        })
    }

    fn get_issue(&self, key_or_number: &str) -> Result<RemoteIssue, ForgeIssueError> {
        let number = parse_key_number(key_or_number)?;
        let stdout = capture_forge_stdout("glab", &gitlab_issue_view_args(number), self.repo_dir)?;
        parse_gitlab_issue_view(&stdout)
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
            format!("redwhisk:client_token={token}"),
            "--in".to_string(),
            "description".to_string(),
            "--all".to_string(),
            "--output".to_string(),
            "json".to_string(),
        ];
        let stdout = capture_forge_stdout("glab", &args, self.repo_dir)?;
        let issues = parse_gitlab_issue_list(&stdout)?;
        Ok(filter_issue_by_token(issues, token))
    }

    fn create_issue_with_token(
        &self,
        draft: &ForgeIssueDraft,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        GitlabCliForge {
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
        let subcommand = match target_state {
            RemoteTargetState::Open => "reopen",
            RemoteTargetState::Closed { .. } => "close",
            RemoteTargetState::Custom(_) => return Err(ForgeIssueError::CommandFailed),
        };
        let args = vec![
            "issue".to_string(),
            subcommand.to_string(),
            number.to_string(),
        ];
        capture_forge_stdout("glab", &args, self.repo_dir).map(|_| ())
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
            let mut args = vec![
                "issue".to_string(),
                "update".to_string(),
                number.to_string(),
            ];
            if let Some(title) = title {
                args.push("--title".to_string());
                args.push(title.to_string());
            }
            if let Some(body) = body {
                args.push("--description".to_string());
                args.push(body.to_string());
            }
            capture_forge_stdout("glab", &args, self.repo_dir)?;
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
            format!("projects/:fullpath/issues/{number}/notes"),
            "-X".to_string(),
            "POST".to_string(),
            "-f".to_string(),
            format!("body={body}"),
        ];
        let stdout = capture_forge_stdout("glab", &args, self.repo_dir)?;
        parse_posted_comment(&stdout)
    }

    fn edit_comment(
        &self,
        issue_ref: &str,
        remote_comment_id: &str,
        body: &str,
        _expected_rev: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        let number = parse_key_number(issue_ref)?;
        let note_id = validate_safe_segment(remote_comment_id)?;
        let args = vec![
            "api".to_string(),
            format!("projects/:fullpath/issues/{number}/notes/{note_id}"),
            "-X".to_string(),
            "PUT".to_string(),
            "-f".to_string(),
            format!("body={body}"),
        ];
        let stdout = capture_forge_stdout("glab", &args, self.repo_dir)?;
        parse_posted_comment(&stdout)
    }

    fn list_comments(
        &self,
        issue_ref: &str,
        _since: Option<&str>,
        page: u32,
    ) -> Result<RemoteCommentPage, ForgeIssueError> {
        let number = parse_key_number(issue_ref)?;
        let page = page.max(1);
        let mut endpoint =
            format!("projects/:fullpath/issues/{number}/notes?per_page={TIMELINE_PAGE_SIZE}");
        if page > 1 {
            endpoint.push_str(&format!("&page={page}"));
        }
        let args = vec!["api".to_string(), endpoint];
        let stdout = capture_forge_stdout("glab", &args, self.repo_dir)?;
        let raw_items = parse_json_array(&stdout)?;
        let has_next = raw_items.len() >= TIMELINE_PAGE_SIZE;
        let mut items = Vec::new();
        let mut inline_events = Vec::new();
        for item in &raw_items {
            let Some(remote_id) = parse_remote_id(item.get("id")) else {
                continue;
            };
            let is_system = item.get("system").and_then(Value::as_bool).unwrap_or(false);
            let author_login = optional_trimmed_str(item, "/author/username")
                .or_else(|| optional_trimmed_str(item, "/author/login"));
            let avatar_url = normalized_avatar(item, "/author/avatar_url", self.scheme, self.host);
            let remote_created_at = parse_timestamp_millis(item.get("created_at"));
            let body = item
                .get("body")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if is_system {
                let payload_json = serde_json::json!({ "body": body }).to_string();
                inline_events.push(RemoteTimelineEvent {
                    remote_event_id: remote_id,
                    event_type: "system_note".to_string(),
                    actor_login: author_login,
                    actor_avatar_url: avatar_url,
                    payload_json,
                    remote_created_at,
                });
            } else {
                let remote_updated_at =
                    parse_timestamp_millis(item.get("updated_at")).max(remote_created_at);
                items.push(RemoteTimelineComment {
                    remote_comment_id: remote_id,
                    author_login: author_login.unwrap_or_else(|| "ghost".to_string()),
                    author_avatar_url: avatar_url,
                    body,
                    remote_created_at,
                    remote_updated_at,
                });
            }
        }
        Ok(RemoteCommentPage {
            items,
            inline_events,
            has_next,
        })
    }

    fn list_events(&self, issue_ref: &str, page: u32) -> Result<RemoteEventPage, ForgeIssueError> {
        let comment_page = self.list_comments(issue_ref, None, page)?;
        Ok(RemoteEventPage {
            items: comment_page.inline_events,
            has_next: comment_page.has_next,
        })
    }

    fn has_separate_events_endpoint(&self) -> bool {
        false
    }
}

fn read_only_gitlab_capabilities() -> TrackerCapabilities {
    TrackerCapabilities {
        can_write: false,
        can_edit_comment: false,
        can_pin_comment: false,
        supports_custom_status: false,
        supports_parent_child: false,
        max_comment_chars: GITLAB_MAX_COMMENT_CHARS,
    }
}
