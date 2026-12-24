use std::sync::Mutex;

use super::port::{
    ChangeRequestWriteError, ForgeIssueDraft, ForgeIssueError, ForgeIssueListQuery, ForgeIssuePort,
    RemoteChangeRequest, RemoteChangeRequestDetails, RemoteCommentPage, RemoteEventPage,
    RemoteIssue, RemoteIssueState,
};

#[derive(Debug)]
pub struct FixedForge {
    pub issues: Vec<RemoteIssue>,
    pub change_requests: Vec<RemoteChangeRequest>,
    pub calls: Mutex<Vec<ForgeIssueListQuery>>,
    pub created: Mutex<Option<RemoteIssue>>,
    pub create_calls: Mutex<Vec<ForgeIssueDraft>>,
    pub error: Mutex<Option<ForgeIssueError>>,
    pub details: Mutex<Option<RemoteChangeRequestDetails>>,
    pub detail_error: Mutex<Option<ForgeIssueError>>,
    pub ready_calls: Mutex<Vec<i64>>,
    pub action_details: Mutex<Option<RemoteChangeRequestDetails>>,
    pub action_error: Mutex<Option<ForgeIssueError>>,
    pub action_failure_text: Mutex<Option<String>>,
    pub reread_error: Mutex<Option<ForgeIssueError>>,
    pub delete_calls: Mutex<Vec<String>>,
    pub delete_error: Mutex<Option<ForgeIssueError>>,
    pub ready_supported: bool,
    pub review_calls: Mutex<Vec<(i64, String)>>,
    pub review_supported: bool,
    pub close_calls: Mutex<Vec<i64>>,
    pub merge_calls: Mutex<Vec<(i64, String, bool)>>,
    pub merge_methods: Vec<String>,
    pub host_labels: Vec<String>,
    pub label_list_calls: Mutex<usize>,
    label_error: Mutex<Option<ForgeIssueError>>,
    pub comment_list_calls: Mutex<Vec<(i64, Option<String>, u32)>>,
    pub event_list_calls: Mutex<Vec<(i64, u32)>>,
    pub comment_pages: Mutex<Vec<RemoteCommentPage>>,
    pub event_pages: Mutex<Vec<RemoteEventPage>>,
    pub timeline_error: Mutex<Option<ForgeIssueError>>,
}

impl FixedForge {
    pub fn new(issues: Vec<RemoteIssue>) -> Self {
        Self::blank(issues, None)
    }

    fn blank(issues: Vec<RemoteIssue>, error: Option<ForgeIssueError>) -> Self {
        Self {
            issues,
            change_requests: Vec::new(),
            calls: Mutex::new(Vec::new()),
            created: Mutex::new(None),
            create_calls: Mutex::new(Vec::new()),
            error: Mutex::new(error),
            details: Mutex::new(None),
            detail_error: Mutex::new(None),
            ready_calls: Mutex::new(Vec::new()),
            action_details: Mutex::new(None),
            action_error: Mutex::new(None),
            action_failure_text: Mutex::new(None),
            reread_error: Mutex::new(None),
            delete_calls: Mutex::new(Vec::new()),
            delete_error: Mutex::new(None),
            ready_supported: true,
            review_calls: Mutex::new(Vec::new()),
            review_supported: true,
            close_calls: Mutex::new(Vec::new()),
            merge_calls: Mutex::new(Vec::new()),
            merge_methods: ["squash", "merge", "rebase"]
                .into_iter()
                .map(str::to_string)
                .collect(),
            host_labels: Vec::new(),
            label_list_calls: Mutex::new(0),
            label_error: Mutex::new(None),
            comment_list_calls: Mutex::new(Vec::new()),
            event_list_calls: Mutex::new(Vec::new()),
            comment_pages: Mutex::new(Vec::new()),
            event_pages: Mutex::new(Vec::new()),
            timeline_error: Mutex::new(None),
        }
    }

    pub fn with_change_requests(mut self, change_requests: Vec<RemoteChangeRequest>) -> Self {
        self.change_requests = change_requests;
        self
    }

    pub fn with_created(self, issue: RemoteIssue) -> Self {
        *self.created.lock().expect("created issue") = Some(issue);
        self
    }

    pub fn failing(error: ForgeIssueError) -> Self {
        Self::blank(Vec::new(), Some(error))
    }

    pub fn with_host_labels<I, S>(mut self, labels: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.host_labels = labels.into_iter().map(Into::into).collect();
        self
    }

    pub fn failing_labels(self, error: ForgeIssueError) -> Self {
        *self.label_error.lock().expect("label error") = Some(error);
        self
    }

    pub fn with_detail_error(self, error: ForgeIssueError) -> Self {
        *self.detail_error.lock().expect("detail error") = Some(error);
        self
    }

    pub fn with_details(self, details: RemoteChangeRequestDetails) -> Self {
        *self.details.lock().expect("details") = Some(details);
        self
    }

    pub fn with_action_details(self, details: RemoteChangeRequestDetails) -> Self {
        *self.action_details.lock().expect("action details") = Some(details);
        self
    }

    pub fn ready_calls(&self) -> Vec<i64> {
        self.ready_calls.lock().expect("ready calls").clone()
    }

    pub fn without_ready_support(mut self) -> Self {
        self.ready_supported = false;
        self
    }

    pub fn with_action_error(self, error: ForgeIssueError) -> Self {
        *self.action_error.lock().expect("action error") = Some(error);
        self
    }

    pub fn with_action_failure_text(self, text: &str) -> Self {
        *self
            .action_failure_text
            .lock()
            .expect("action failure text") = Some(text.to_string());
        self
    }

    pub fn with_reread_error(self, error: ForgeIssueError) -> Self {
        *self.reread_error.lock().expect("reread error") = Some(error);
        self
    }

    pub fn with_delete_error(self, error: ForgeIssueError) -> Self {
        *self.delete_error.lock().expect("delete error") = Some(error);
        self
    }

    pub fn delete_calls(&self) -> Vec<String> {
        self.delete_calls.lock().expect("delete calls").clone()
    }

    pub fn review_calls(&self) -> Vec<(i64, String)> {
        self.review_calls.lock().expect("review calls").clone()
    }

    pub fn without_review_support(mut self) -> Self {
        self.review_supported = false;
        self
    }

    pub fn close_calls(&self) -> Vec<i64> {
        self.close_calls.lock().expect("close calls").clone()
    }

    pub fn merge_calls(&self) -> Vec<(i64, String, bool)> {
        self.merge_calls.lock().expect("merge calls").clone()
    }

    pub fn without_merge_method(mut self, method: &str) -> Self {
        self.merge_methods.retain(|item| item != method);
        self
    }

    pub fn calls(&self) -> Vec<ForgeIssueListQuery> {
        self.calls.lock().expect("forge calls").clone()
    }
}

impl ForgeIssuePort for FixedForge {
    fn list_issues(
        &self,
        query: &ForgeIssueListQuery,
    ) -> Result<Vec<RemoteIssue>, ForgeIssueError> {
        self.calls.lock().expect("forge calls").push(query.clone());
        if let Some(error) = self.error.lock().expect("forge error").clone() {
            return Err(error);
        }
        Ok(self.issues.clone())
    }

    fn list_change_requests(&self) -> Result<Vec<RemoteChangeRequest>, ForgeIssueError> {
        if let Some(error) = self.error.lock().expect("forge error").clone() {
            return Err(error);
        }
        Ok(self.change_requests.clone())
    }

    fn create_issue(&self, draft: &ForgeIssueDraft) -> Result<RemoteIssue, ForgeIssueError> {
        self.create_calls
            .lock()
            .expect("create calls")
            .push(draft.clone());
        if let Some(error) = self.error.lock().expect("forge error").clone() {
            return Err(error);
        }
        self.created
            .lock()
            .expect("created issue")
            .clone()
            .ok_or(ForgeIssueError::CommandFailed)
    }

    fn list_labels(&self) -> Result<Vec<String>, ForgeIssueError> {
        *self.label_list_calls.lock().expect("label list") += 1;
        if let Some(error) = self.label_error.lock().expect("label error").clone() {
            return Err(error);
        }
        Ok(self.host_labels.clone())
    }

    fn get_change_request_details(
        &self,
        number: i64,
    ) -> Result<RemoteChangeRequestDetails, ForgeIssueError> {
        let _ = number;
        if !self.merge_calls.lock().expect("merge calls").is_empty() {
            if let Some(error) = self.reread_error.lock().expect("reread error").clone() {
                return Err(error);
            }
            if let Some(details) = self.action_details.lock().expect("action details").clone() {
                return Ok(details);
            }
        }
        if let Some(error) = self.detail_error.lock().expect("detail error").clone() {
            return Err(error);
        }
        if let Some(error) = self.error.lock().expect("forge error").clone() {
            return Err(error);
        }
        self.details
            .lock()
            .expect("details")
            .clone()
            .ok_or(ForgeIssueError::CommandFailed)
    }

    fn mark_change_request_ready(
        &self,
        number: i64,
    ) -> Result<RemoteChangeRequestDetails, ChangeRequestWriteError> {
        self.ready_calls.lock().expect("ready calls").push(number);
        if let Some(error) = self.action_error.lock().expect("action error").clone() {
            return Err(ChangeRequestWriteError::Failed(error));
        }
        self.action_details
            .lock()
            .expect("action details")
            .clone()
            .ok_or(ChangeRequestWriteError::Failed(
                ForgeIssueError::CommandFailed,
            ))
    }

    fn supports_change_request_ready(&self) -> bool {
        self.ready_supported
    }

    fn request_change_request_review(
        &self,
        number: i64,
        reviewer: &str,
    ) -> Result<RemoteChangeRequestDetails, ChangeRequestWriteError> {
        self.review_calls
            .lock()
            .expect("review calls")
            .push((number, reviewer.to_string()));
        if let Some(error) = self.action_error.lock().expect("action error").clone() {
            return Err(ChangeRequestWriteError::Failed(error));
        }
        self.action_details
            .lock()
            .expect("action details")
            .clone()
            .ok_or(ChangeRequestWriteError::Failed(
                ForgeIssueError::CommandFailed,
            ))
    }

    fn supports_change_request_review(&self) -> bool {
        self.review_supported
    }

    fn close_change_request(
        &self,
        number: i64,
    ) -> Result<RemoteChangeRequestDetails, ChangeRequestWriteError> {
        self.close_calls.lock().expect("close calls").push(number);
        if let Some(error) = self.action_error.lock().expect("action error").clone() {
            return Err(ChangeRequestWriteError::Failed(error));
        }
        self.action_details
            .lock()
            .expect("action details")
            .clone()
            .ok_or(ChangeRequestWriteError::Failed(
                ForgeIssueError::CommandFailed,
            ))
    }

    fn merge_change_request(
        &self,
        number: i64,
        method: &str,
        delete_source_branch: bool,
    ) -> Result<RemoteChangeRequestDetails, ChangeRequestWriteError> {
        self.merge_calls.lock().expect("merge calls").push((
            number,
            method.to_string(),
            delete_source_branch,
        ));
        if let Some(error) = self.action_error.lock().expect("action error").clone() {
            if let Some(text) = self
                .action_failure_text
                .lock()
                .expect("action failure text")
                .clone()
            {
                return Err(ChangeRequestWriteError::Command { kind: error, text });
            }
            return Err(ChangeRequestWriteError::Failed(error));
        }
        self.action_details
            .lock()
            .expect("action details")
            .clone()
            .ok_or(ChangeRequestWriteError::Failed(
                ForgeIssueError::CommandFailed,
            ))
    }

    fn supports_change_request_merge_method(&self, method: &str) -> bool {
        self.merge_methods.iter().any(|item| item == method)
    }

    fn delete_remote_source_branch(&self, branch: &str) -> Result<(), ChangeRequestWriteError> {
        self.delete_calls
            .lock()
            .expect("delete calls")
            .push(branch.to_string());
        if let Some(error) = self.delete_error.lock().expect("delete error").clone() {
            return Err(ChangeRequestWriteError::Failed(error));
        }
        Ok(())
    }
}

pub fn open_issue(number: i64, title: &str) -> RemoteIssue {
    RemoteIssue {
        external_id: format!("issue-{number}"),
        number,
        title: title.to_string(),
        body: String::new(),
        state: RemoteIssueState::Open,
        is_pull_request: false,
        url: format!("https://github.com/acme/redwhisk/issues/{number}"),
        author_login: None,
        assignees: Vec::new(),
        remote_assignee: None,
        labels: Vec::new(),
        created_at: 0,
        updated_at: 1,
    }
}
