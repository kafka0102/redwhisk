use std::time::Duration;

use serde_json::{Map, Value};

use crate::features::issue::github_issue_mirror::{
    filter_issue_by_token, validate_safe_segment, ForgeIssueDraft, ForgeIssueError,
    RemoteCommentPage, RemoteEventPage, RemoteIssue, RemotePostedComment, RemoteTargetState,
    TrackerCapabilities, TrackerPort,
};

use super::http::{encode_query, normalize_base_url, send_and_parse, send_json_body_and_parse};
use super::parse::{
    parse_comment_page, parse_issue_value, parse_issues_page, parse_posted_comment_value,
    parse_projects, parse_viewer, parse_workspaces,
};
use super::redlines::{
    build_comment_payload, build_set_state_payload, ensure_progress_card_header,
    is_sync_report_body, sanitize_create_assignees,
};
use super::types::{MulticaIssuesPage, MulticaProject, MulticaViewer, MulticaWorkspace};

const MULTICA_MAX_COMMENT_CHARS: usize = 65_536;
const DEFAULT_HTTP_TIMEOUT_SECS: u64 = 15;
const TOKEN_SEARCH_MAX_PAGES: usize = 5;

#[derive(Clone)]
pub struct MulticaTrackerClient {
    base_url: String,
    pat: String,
    workspace_id: Option<String>,
    project_id: Option<String>,
    human_assignee_id: Option<String>,
    suppress_agent_ids: Vec<String>,
    agent: ureq::Agent,
}

pub type MulticaClient = MulticaTrackerClient;

impl std::fmt::Debug for MulticaTrackerClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MulticaTrackerClient")
            .field("base_url", &self.base_url)
            .field("pat", &"[REDACTED]")
            .field("workspace_id", &self.workspace_id)
            .field("project_id", &self.project_id)
            .finish()
    }
}

impl MulticaTrackerClient {
    pub fn new(
        base_url: impl Into<String>,
        pat: impl Into<String>,
        workspace_id: Option<String>,
        project_id: Option<String>,
    ) -> Result<Self, ForgeIssueError> {
        let base_url = normalize_base_url(&base_url.into())?;
        let pat_raw = pat.into();
        let pat = pat_raw.trim();
        if pat.is_empty() {
            return Err(ForgeIssueError::Unauthenticated);
        }
        let agent = ureq::AgentBuilder::new()
            .timeout(Duration::from_secs(DEFAULT_HTTP_TIMEOUT_SECS))
            .build();
        Ok(Self {
            base_url,
            pat: pat.to_string(),
            workspace_id: clean_opt(workspace_id),
            project_id: clean_opt(project_id),
            human_assignee_id: None,
            suppress_agent_ids: Vec::new(),
            agent,
        })
    }

    pub fn with_human_assignee_id(mut self, assignee_id: Option<String>) -> Self {
        self.human_assignee_id = clean_opt(assignee_id);
        self
    }

    pub fn with_suppress_agent_ids(mut self, ids: Vec<String>) -> Self {
        self.suppress_agent_ids = ids;
        self
    }

    pub fn get_viewer(&self) -> Result<MulticaViewer, ForgeIssueError> {
        let val = self.get_json("/api/me")?;
        parse_viewer(&val)
    }

    pub fn list_workspaces(&self) -> Result<Vec<MulticaWorkspace>, ForgeIssueError> {
        let val = self.get_json("/api/workspaces")?;
        parse_workspaces(&val)
    }

    pub fn list_projects(
        &self,
        workspace_id: &str,
    ) -> Result<Vec<MulticaProject>, ForgeIssueError> {
        let ws = validate_safe_segment(workspace_id)?;
        let val = self.get_json(&format!("/api/workspaces/{ws}/projects"))?;
        parse_projects(&val)
    }

    pub fn list_issues_incremental(
        &self,
        project_id: Option<&str>,
        cursor: Option<&str>,
        updated_after: Option<&str>,
        limit: Option<usize>,
    ) -> Result<MulticaIssuesPage, ForgeIssueError> {
        let mut params = Vec::new();
        if let Some(pid) = project_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or(self.project_id.as_deref())
        {
            params.push(("project_id", pid.to_string()));
        }
        if let Some(c) = cursor.map(str::trim).filter(|s| !s.is_empty()) {
            params.push(("cursor", c.to_string()));
        }
        if let Some(ua) = updated_after.map(str::trim).filter(|s| !s.is_empty()) {
            params.push(("updated_after", ua.to_string()));
        }
        if let Some(lim) = limit {
            params.push(("limit", lim.max(1).to_string()));
        }
        let query = encode_query(&params);
        let path = if query.is_empty() {
            "/api/issues".to_string()
        } else {
            format!("/api/issues?{query}")
        };
        let val = self.get_json(&path)?;
        parse_issues_page(&val, &self.base_url)
    }

    fn get_json(&self, path: &str) -> Result<Value, ForgeIssueError> {
        let url = format!("{}{}", self.base_url, path);
        let req = self
            .agent
            .get(&url)
            .set("Authorization", &format!("Bearer {}", self.pat))
            .set("Accept", "application/json");
        send_and_parse(req)
    }

    fn send_json(
        &self,
        method: &str,
        path: &str,
        body: &Value,
        idempotency_key: Option<&str>,
    ) -> Result<Value, ForgeIssueError> {
        let url = format!("{}{}", self.base_url, path);
        let mut req = match method {
            "POST" => self.agent.post(&url),
            "PUT" => self.agent.put(&url),
            _ => return Err(ForgeIssueError::CommandFailed),
        };
        req = req
            .set("Authorization", &format!("Bearer {}", self.pat))
            .set("Accept", "application/json")
            .set("Content-Type", "application/json");
        if let Some(key) = idempotency_key.map(str::trim).filter(|s| !s.is_empty()) {
            req = req.set("Idempotency-Key", key);
        }
        send_json_body_and_parse(req, body)
    }
}

impl TrackerPort for MulticaTrackerClient {
    fn capabilities(&self) -> Result<TrackerCapabilities, ForgeIssueError> {
        Ok(TrackerCapabilities {
            can_write: true,
            can_edit_comment: true,
            can_pin_comment: true,
            supports_custom_status: true,
            supports_parent_child: true,
            max_comment_chars: MULTICA_MAX_COMMENT_CHARS,
        })
    }

    fn get_issue(&self, key_or_number: &str) -> Result<RemoteIssue, ForgeIssueError> {
        let id = validate_safe_segment(key_or_number)?;
        let val = self.get_json(&format!("/api/issues/{id}"))?;
        parse_issue_value(&val, &self.base_url)
    }

    fn find_issue_by_token(
        &self,
        client_token: &str,
    ) -> Result<Option<RemoteIssue>, ForgeIssueError> {
        let token = validate_safe_segment(client_token)?;
        let mut cursor: Option<String> = None;
        for _ in 0..TOKEN_SEARCH_MAX_PAGES {
            let page = self.list_issues_incremental(
                self.project_id.as_deref(),
                cursor.as_deref(),
                None,
                Some(50),
            )?;
            if let Some(matched) = filter_issue_by_token(page.issues, token) {
                return Ok(Some(matched));
            }
            if !page.has_next || page.next_cursor.is_none() {
                break;
            }
            cursor = page.next_cursor;
        }
        Ok(None)
    }

    fn create_issue_with_token(
        &self,
        draft: &ForgeIssueDraft,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        let safe_assignees = sanitize_create_assignees(&draft.assignees)?;
        let mut obj = Map::new();
        obj.insert("title".to_string(), Value::String(draft.title.clone()));
        obj.insert("description".to_string(), Value::String(draft.body.clone()));
        obj.insert(
            "assignee_type".to_string(),
            Value::String("member".to_string()),
        );
        if !safe_assignees.is_empty() {
            obj.insert(
                "assignees".to_string(),
                Value::Array(safe_assignees.into_iter().map(Value::String).collect()),
            );
        }
        if !draft.labels.is_empty() {
            obj.insert(
                "labels".to_string(),
                Value::Array(draft.labels.iter().cloned().map(Value::String).collect()),
            );
        }
        if let Some(pid) = &self.project_id {
            obj.insert("project_id".to_string(), Value::String(pid.clone()));
        }
        if let Some(ws) = &self.workspace_id {
            obj.insert("workspace_id".to_string(), Value::String(ws.clone()));
        }
        if let Some(parent_ref) = draft
            .parent_issue_ref
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            obj.insert(
                "parent_issue_id".to_string(),
                Value::String(parent_ref.to_string()),
            );
        }
        if let Some(stage) = draft.stage {
            obj.insert("stage".to_string(), Value::Number(stage.into()));
        }
        let idem_key = extract_client_token(&draft.body);
        let val = self.send_json(
            "POST",
            "/api/issues",
            &Value::Object(obj),
            idem_key.as_deref(),
        )?;
        parse_issue_value(&val, &self.base_url)
    }

    fn set_state(
        &self,
        issue_ref: &str,
        target_state: RemoteTargetState,
    ) -> Result<(), ForgeIssueError> {
        let id = validate_safe_segment(issue_ref)?;
        let status = match target_state {
            RemoteTargetState::Open => "todo".to_string(),
            RemoteTargetState::Closed { reason } => match reason.as_deref().map(str::trim) {
                Some("not_planned" | "cancelled" | "canceled") => "cancelled".to_string(),
                _ => "done".to_string(),
            },
            RemoteTargetState::Custom(custom) => custom,
        };
        let payload = build_set_state_payload(&status, self.human_assignee_id.as_deref());
        let _ = self.send_json("PUT", &format!("/api/issues/{id}"), &payload, None)?;
        Ok(())
    }

    fn update_fields(
        &self,
        issue_ref: &str,
        title: Option<&str>,
        body: Option<&str>,
        expected_rev: Option<&str>,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        let id = validate_safe_segment(issue_ref)?;
        let mut obj = Map::new();
        if let Some(t) = title {
            obj.insert("title".to_string(), Value::String(t.to_string()));
        }
        if let Some(b) = body {
            obj.insert("description".to_string(), Value::String(b.to_string()));
        }
        if let Some(rev) = expected_rev.map(str::trim).filter(|s| !s.is_empty()) {
            obj.insert(
                "expected_revision".to_string(),
                Value::String(rev.to_string()),
            );
        }
        if obj.is_empty() {
            return self.get_issue(id);
        }
        let val = self.send_json(
            "PUT",
            &format!("/api/issues/{id}"),
            &Value::Object(obj),
            None,
        )?;
        parse_issue_value(&val, &self.base_url)
    }

    fn post_comment(
        &self,
        issue_ref: &str,
        body: &str,
        idempotency_key: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        let id = validate_safe_segment(issue_ref)?;
        let prepared = prepare_comment_body(body);
        let payload = build_comment_payload(&prepared, &self.suppress_agent_ids);
        let val = self.send_json(
            "POST",
            &format!("/api/issues/{id}/comments"),
            &payload,
            idempotency_key,
        )?;
        parse_posted_comment_value(&val)
    }

    fn edit_comment(
        &self,
        issue_ref: &str,
        remote_comment_id: &str,
        body: &str,
        expected_rev: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        let _issue_id = validate_safe_segment(issue_ref)?;
        let comment_id = validate_safe_segment(remote_comment_id)?;
        let prepared = prepare_comment_body(body);
        let mut payload = build_comment_payload(&prepared, &self.suppress_agent_ids);
        if let (Some(rev), Some(map)) = (
            expected_rev.map(str::trim).filter(|s| !s.is_empty()),
            payload.as_object_mut(),
        ) {
            map.insert(
                "expected_revision".to_string(),
                Value::String(rev.to_string()),
            );
        }
        let val = self.send_json(
            "PUT",
            &format!("/api/comments/{comment_id}"),
            &payload,
            None,
        )?;
        parse_posted_comment_value(&val)
    }

    fn list_comments(
        &self,
        issue_ref: &str,
        since: Option<&str>,
        page: u32,
    ) -> Result<RemoteCommentPage, ForgeIssueError> {
        let id = validate_safe_segment(issue_ref)?;
        let mut params = Vec::new();
        if let Some(s) = since.map(str::trim).filter(|s| !s.is_empty()) {
            params.push(("since", s.to_string()));
        }
        if page > 1 {
            params.push(("page", page.to_string()));
        }
        let query = encode_query(&params);
        let path = if query.is_empty() {
            format!("/api/issues/{id}/comments")
        } else {
            format!("/api/issues/{id}/comments?{query}")
        };
        let val = self.get_json(&path)?;
        parse_comment_page(&val)
    }

    fn list_events(&self, issue_ref: &str, _page: u32) -> Result<RemoteEventPage, ForgeIssueError> {
        let _id = validate_safe_segment(issue_ref)?;
        Ok(RemoteEventPage::default())
    }

    fn has_separate_events_endpoint(&self) -> bool {
        false
    }

    fn pin_comment(&self, issue_ref: &str, remote_comment_id: &str) -> Result<(), ForgeIssueError> {
        let _issue_id = validate_safe_segment(issue_ref)?;
        let comment_id = validate_safe_segment(remote_comment_id)?;
        let _ = self.send_json(
            "POST",
            &format!("/api/comments/{comment_id}/pin"),
            &Value::Object(Map::new()),
            None,
        )?;
        Ok(())
    }

    fn set_parent(
        &self,
        child_issue_ref: &str,
        parent_issue_ref: &str,
        stage: Option<i64>,
    ) -> Result<(), ForgeIssueError> {
        let child_id = validate_safe_segment(child_issue_ref)?;
        let parent_id = validate_safe_segment(parent_issue_ref)?;
        let mut obj = Map::new();
        obj.insert(
            "parent_issue_id".to_string(),
            Value::String(parent_id.to_string()),
        );
        if let Some(s) = stage {
            obj.insert("stage".to_string(), Value::Number(s.into()));
        }
        let _ = self.send_json(
            "PUT",
            &format!("/api/issues/{child_id}"),
            &Value::Object(obj),
            None,
        )?;
        Ok(())
    }
}

fn prepare_comment_body(body: &str) -> String {
    if is_sync_report_body(body) {
        ensure_progress_card_header(body)
    } else {
        body.to_string()
    }
}

fn clean_opt(val: Option<String>) -> Option<String> {
    val.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn extract_client_token(body: &str) -> Option<String> {
    let marker = "redwhisk:client_token=";
    let pos = body.find(marker)?;
    let rest = &body[pos + marker.len()..];
    let token: String = rest
        .split(|ch: char| ch.is_whitespace() || ch == '>')
        .next()
        .unwrap_or("")
        .trim_end_matches('-')
        .to_string();
    (!token.is_empty()).then_some(token)
}
