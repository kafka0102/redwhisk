use super::fixed_forge::FixedForge;
use super::port::{
    ForgeIssueDraft, ForgeIssueError, ForgeIssuePort, RemoteCommentPage, RemoteEventPage,
    RemoteIssue, RemotePostedComment, RemoteTargetState, TrackerCapabilities, TrackerPort,
};

impl FixedForge {
    pub fn with_comment_pages(self, pages: Vec<RemoteCommentPage>) -> Self {
        *self.comment_pages.lock().expect("comment pages") = pages;
        self
    }

    pub fn with_event_pages(self, pages: Vec<RemoteEventPage>) -> Self {
        *self.event_pages.lock().expect("event pages") = pages;
        self
    }

    pub fn with_timeline_error(self, error: ForgeIssueError) -> Self {
        *self.timeline_error.lock().expect("timeline error") = Some(error);
        self
    }

    pub fn comment_list_calls(&self) -> Vec<(i64, Option<String>, u32)> {
        self.comment_list_calls
            .lock()
            .expect("comment list calls")
            .clone()
    }

    pub fn event_list_calls(&self) -> Vec<(i64, u32)> {
        self.event_list_calls
            .lock()
            .expect("event list calls")
            .clone()
    }
}

impl TrackerPort for FixedForge {
    fn capabilities(&self) -> Result<TrackerCapabilities, ForgeIssueError> {
        if let Some(error) = self.error.lock().expect("forge error").clone() {
            return Err(error);
        }
        Ok(TrackerCapabilities {
            can_write: true,
            can_edit_comment: true,
            can_pin_comment: false,
            supports_custom_status: false,
            supports_parent_child: false,
            max_comment_chars: 65_536,
        })
    }

    fn get_issue(&self, key_or_number: &str) -> Result<RemoteIssue, ForgeIssueError> {
        let num = key_or_number.trim().parse::<i64>().unwrap_or(0);
        self.issues
            .iter()
            .find(|issue| issue.number == num)
            .cloned()
            .ok_or(ForgeIssueError::NotFound)
    }

    fn find_issue_by_token(
        &self,
        client_token: &str,
    ) -> Result<Option<RemoteIssue>, ForgeIssueError> {
        let marker = format!("redwhisk:client_token={client_token}");
        Ok(self
            .issues
            .iter()
            .find(|issue| issue.body.contains(&marker))
            .cloned())
    }

    fn create_issue_with_token(
        &self,
        draft: &ForgeIssueDraft,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        self.create_issue(draft)
    }

    fn set_state(
        &self,
        _issue_ref: &str,
        _target_state: RemoteTargetState,
    ) -> Result<(), ForgeIssueError> {
        Ok(())
    }

    fn update_fields(
        &self,
        issue_ref: &str,
        _title: Option<&str>,
        _body: Option<&str>,
        _expected_rev: Option<&str>,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        self.get_issue(issue_ref)
    }

    fn post_comment(
        &self,
        _issue_ref: &str,
        _body: &str,
        _idempotency_key: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        Ok(RemotePostedComment {
            remote_comment_id: "fixed-1".to_string(),
            remote_rev: Some("1".to_string()),
            updated_at: 1,
        })
    }

    fn edit_comment(
        &self,
        _issue_ref: &str,
        remote_comment_id: &str,
        _body: &str,
        _expected_rev: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        Ok(RemotePostedComment {
            remote_comment_id: remote_comment_id.to_string(),
            remote_rev: Some("2".to_string()),
            updated_at: 2,
        })
    }

    fn list_comments(
        &self,
        issue_ref: &str,
        since: Option<&str>,
        page: u32,
    ) -> Result<RemoteCommentPage, ForgeIssueError> {
        let number = issue_ref.trim().parse::<i64>().unwrap_or(0);
        self.comment_list_calls
            .lock()
            .expect("comment list calls")
            .push((number, since.map(str::to_string), page));
        if let Some(error) = self.timeline_error.lock().expect("timeline error").clone() {
            return Err(error);
        }
        let pages = self.comment_pages.lock().expect("comment pages");
        Ok(pages
            .get(page.saturating_sub(1) as usize)
            .cloned()
            .unwrap_or_default())
    }

    fn list_events(&self, issue_ref: &str, page: u32) -> Result<RemoteEventPage, ForgeIssueError> {
        let number = issue_ref.trim().parse::<i64>().unwrap_or(0);
        self.event_list_calls
            .lock()
            .expect("event list calls")
            .push((number, page));
        if let Some(error) = self.timeline_error.lock().expect("timeline error").clone() {
            return Err(error);
        }
        let pages = self.event_pages.lock().expect("event pages");
        Ok(pages
            .get(page.saturating_sub(1) as usize)
            .cloned()
            .unwrap_or_default())
    }
}

macro_rules! impl_noop_tracker_port {
    ($ty:ty) => {
        impl $crate::features::issue::github_issue_mirror::port::TrackerPort for $ty {
            fn capabilities(
                &self,
            ) -> Result<
                $crate::features::issue::github_issue_mirror::port::TrackerCapabilities,
                $crate::features::issue::github_issue_mirror::port::ForgeIssueError,
            > {
                Err($crate::features::issue::github_issue_mirror::port::ForgeIssueError::CommandFailed)
            }

            fn get_issue(
                &self,
                _key_or_number: &str,
            ) -> Result<
                $crate::features::issue::github_issue_mirror::port::RemoteIssue,
                $crate::features::issue::github_issue_mirror::port::ForgeIssueError,
            > {
                Err($crate::features::issue::github_issue_mirror::port::ForgeIssueError::CommandFailed)
            }

            fn find_issue_by_token(
                &self,
                _client_token: &str,
            ) -> Result<
                Option<$crate::features::issue::github_issue_mirror::port::RemoteIssue>,
                $crate::features::issue::github_issue_mirror::port::ForgeIssueError,
            > {
                Ok(None)
            }

            fn create_issue_with_token(
                &self,
                _draft: &$crate::features::issue::github_issue_mirror::port::ForgeIssueDraft,
            ) -> Result<
                $crate::features::issue::github_issue_mirror::port::RemoteIssue,
                $crate::features::issue::github_issue_mirror::port::ForgeIssueError,
            > {
                Err($crate::features::issue::github_issue_mirror::port::ForgeIssueError::CommandFailed)
            }

            fn set_state(
                &self,
                _issue_ref: &str,
                _target_state: $crate::features::issue::github_issue_mirror::port::RemoteTargetState,
            ) -> Result<(), $crate::features::issue::github_issue_mirror::port::ForgeIssueError> {
                Ok(())
            }

            fn update_fields(
                &self,
                _issue_ref: &str,
                _title: Option<&str>,
                _body: Option<&str>,
                _expected_rev: Option<&str>,
            ) -> Result<
                $crate::features::issue::github_issue_mirror::port::RemoteIssue,
                $crate::features::issue::github_issue_mirror::port::ForgeIssueError,
            > {
                Err($crate::features::issue::github_issue_mirror::port::ForgeIssueError::CommandFailed)
            }

            fn post_comment(
                &self,
                _issue_ref: &str,
                _body: &str,
                _idempotency_key: Option<&str>,
            ) -> Result<
                $crate::features::issue::github_issue_mirror::port::RemotePostedComment,
                $crate::features::issue::github_issue_mirror::port::ForgeIssueError,
            > {
                Err($crate::features::issue::github_issue_mirror::port::ForgeIssueError::CommandFailed)
            }

            fn edit_comment(
                &self,
                _issue_ref: &str,
                _remote_comment_id: &str,
                _body: &str,
                _expected_rev: Option<&str>,
            ) -> Result<
                $crate::features::issue::github_issue_mirror::port::RemotePostedComment,
                $crate::features::issue::github_issue_mirror::port::ForgeIssueError,
            > {
                Err($crate::features::issue::github_issue_mirror::port::ForgeIssueError::CommandFailed)
            }

            fn list_comments(
                &self,
                _issue_ref: &str,
                _since: Option<&str>,
                _page: u32,
            ) -> Result<
                $crate::features::issue::github_issue_mirror::port::RemoteCommentPage,
                $crate::features::issue::github_issue_mirror::port::ForgeIssueError,
            > {
                Ok(Default::default())
            }

            fn list_events(
                &self,
                _issue_ref: &str,
                _page: u32,
            ) -> Result<
                $crate::features::issue::github_issue_mirror::port::RemoteEventPage,
                $crate::features::issue::github_issue_mirror::port::ForgeIssueError,
            > {
                Ok(Default::default())
            }
        }
    };
}

pub(super) use impl_noop_tracker_port;
