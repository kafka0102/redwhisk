#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemoteIssueState {
    Open,
    Closed,
}

impl RemoteIssueState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Closed => "closed",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteIssue {
    pub external_id: String,
    pub number: i64,
    pub title: String,
    pub body: String,
    pub state: RemoteIssueState,
    pub is_pull_request: bool,
    pub url: String,
    pub author_login: Option<String>,
    pub assignees: Vec<String>,
    pub remote_assignee: Option<crate::types::issue_mirror::IssueBoardAssignee>,
    pub labels: Vec<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForgeIssueListQuery {
    pub assignee: Option<String>,
    pub states: Vec<RemoteIssueState>,
    pub label: Option<String>,
    pub limit: i64,
    pub updated_after: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ForgeIssueError {
    CommandFailed,
    Unparseable,
    CliMissing,
    Offline,
    RateLimited,
    Unauthenticated,
    Forbidden,
    NotFound,
    Gone,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ForgeIssueDraft {
    pub title: String,
    pub body: String,
    pub labels: Vec<String>,
    pub assignees: Vec<String>,
    pub parent_issue_ref: Option<String>,
    pub stage: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteChangeRequest {
    pub external_id: String,
    pub number: i64,
    pub title: String,
    pub body: String,
    pub state: String,
    pub url: String,
    pub author_login: Option<String>,
    pub source_branch: String,
    pub target_branch: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RemoteChangeRequestDetails {
    pub title: String,
    pub body: String,
    pub state: String,
    pub url: String,
    pub author_login: Option<String>,
    pub source_branch: String,
    pub target_branch: String,
    pub commit_count: Option<i64>,
    pub additions: Option<i64>,
    pub deletions: Option<i64>,
    pub labels: Vec<String>,
    pub reviewers: Vec<crate::types::change_request::ChangeRequestReviewer>,
    pub mergeable: Option<String>,
    pub merge_state_status: Option<String>,
    pub review_decision: Option<String>,
    pub blocking_reasons: Vec<String>,
    pub merge_method: Option<String>,
    pub merge_commit_sha: Option<String>,
    pub source_branch_deleted: Option<bool>,
    pub files: Vec<crate::types::change_request::ChangeRequestFileChange>,
    pub checks: Vec<crate::types::change_request::ChangeRequestCheckRun>,
    pub reviews: Vec<crate::types::change_request::ChangeRequestDiscussionItem>,
    pub comments: Vec<crate::types::change_request::ChangeRequestDiscussionItem>,
}

pub trait ForgeIssuePort {
    fn list_issues(&self, query: &ForgeIssueListQuery)
        -> Result<Vec<RemoteIssue>, ForgeIssueError>;

    fn create_issue(&self, draft: &ForgeIssueDraft) -> Result<RemoteIssue, ForgeIssueError> {
        let _ = draft;
        Err(ForgeIssueError::CommandFailed)
    }

    fn list_labels(&self) -> Result<Vec<String>, ForgeIssueError> {
        Ok(Vec::new())
    }

    fn list_change_requests(&self) -> Result<Vec<RemoteChangeRequest>, ForgeIssueError> {
        Ok(Vec::new())
    }

    fn get_change_request_details(
        &self,
        number: i64,
    ) -> Result<RemoteChangeRequestDetails, ForgeIssueError> {
        let _ = number;
        Err(ForgeIssueError::CommandFailed)
    }

    fn mark_change_request_ready(
        &self,
        number: i64,
    ) -> Result<RemoteChangeRequestDetails, ChangeRequestWriteError> {
        let _ = number;
        Err(ChangeRequestWriteError::Unsupported)
    }

    fn supports_change_request_ready(&self) -> bool {
        false
    }

    fn request_change_request_review(
        &self,
        number: i64,
        reviewer: &str,
    ) -> Result<RemoteChangeRequestDetails, ChangeRequestWriteError> {
        let _ = (number, reviewer);
        Err(ChangeRequestWriteError::Unsupported)
    }

    fn supports_change_request_review(&self) -> bool {
        false
    }

    fn close_change_request(
        &self,
        number: i64,
    ) -> Result<RemoteChangeRequestDetails, ChangeRequestWriteError> {
        let _ = number;
        Err(ChangeRequestWriteError::Unsupported)
    }

    fn merge_change_request(
        &self,
        number: i64,
        method: &str,
        delete_source_branch: bool,
    ) -> Result<RemoteChangeRequestDetails, ChangeRequestWriteError> {
        let _ = (number, method, delete_source_branch);
        Err(ChangeRequestWriteError::Unsupported)
    }

    fn supports_change_request_merge_method(&self, method: &str) -> bool {
        let _ = method;
        false
    }

    fn delete_remote_source_branch(&self, branch: &str) -> Result<(), ChangeRequestWriteError> {
        let _ = branch;
        Err(ChangeRequestWriteError::Unsupported)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChangeRequestWriteError {
    Unsupported,
    Failed(ForgeIssueError),
    Command { kind: ForgeIssueError, text: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrackerCapabilities {
    pub can_write: bool,
    pub can_edit_comment: bool,
    pub can_pin_comment: bool,
    pub supports_custom_status: bool,
    pub supports_parent_child: bool,
    pub max_comment_chars: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RemoteTargetState {
    Open,
    Closed { reason: Option<String> },
    Custom(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemotePostedComment {
    pub remote_comment_id: String,
    pub remote_rev: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteTimelineComment {
    pub remote_comment_id: String,
    pub author_login: String,
    pub author_avatar_url: Option<String>,
    pub body: String,
    pub remote_created_at: i64,
    pub remote_updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RemoteCommentPage {
    pub items: Vec<RemoteTimelineComment>,
    pub inline_events: Vec<RemoteTimelineEvent>,
    pub has_next: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteTimelineEvent {
    pub remote_event_id: String,
    pub event_type: String,
    pub actor_login: Option<String>,
    pub actor_avatar_url: Option<String>,
    pub payload_json: String,
    pub remote_created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RemoteEventPage {
    pub items: Vec<RemoteTimelineEvent>,
    pub has_next: bool,
}

pub trait TrackerPort {
    fn capabilities(&self) -> Result<TrackerCapabilities, ForgeIssueError>;

    fn get_issue(&self, key_or_number: &str) -> Result<RemoteIssue, ForgeIssueError>;

    fn find_issue_by_token(
        &self,
        client_token: &str,
    ) -> Result<Option<RemoteIssue>, ForgeIssueError>;

    fn create_issue_with_token(
        &self,
        draft: &ForgeIssueDraft,
    ) -> Result<RemoteIssue, ForgeIssueError>;

    fn set_state(
        &self,
        issue_ref: &str,
        target_state: RemoteTargetState,
    ) -> Result<(), ForgeIssueError>;

    fn update_fields(
        &self,
        issue_ref: &str,
        title: Option<&str>,
        body: Option<&str>,
        expected_rev: Option<&str>,
    ) -> Result<RemoteIssue, ForgeIssueError>;

    fn post_comment(
        &self,
        issue_ref: &str,
        body: &str,
        idempotency_key: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError>;

    fn edit_comment(
        &self,
        issue_ref: &str,
        remote_comment_id: &str,
        body: &str,
        expected_rev: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError>;

    fn list_comments(
        &self,
        issue_ref: &str,
        since: Option<&str>,
        page: u32,
    ) -> Result<RemoteCommentPage, ForgeIssueError>;

    fn list_events(&self, issue_ref: &str, page: u32) -> Result<RemoteEventPage, ForgeIssueError>;

    fn has_separate_events_endpoint(&self) -> bool {
        true
    }

    fn pin_comment(&self, issue_ref: &str, remote_comment_id: &str) -> Result<(), ForgeIssueError> {
        let _ = (issue_ref, remote_comment_id);
        Err(ForgeIssueError::CommandFailed)
    }

    fn set_parent(
        &self,
        child_issue_ref: &str,
        parent_issue_ref: &str,
        stage: Option<i64>,
    ) -> Result<(), ForgeIssueError> {
        let _ = (child_issue_ref, parent_issue_ref, stage);
        Err(ForgeIssueError::CommandFailed)
    }
}
