use std::path::PathBuf;

use rusqlite::{params, Connection, OptionalExtension};

use crate::db::agent_team_repository_helpers::with_savepoint;
use crate::db::issue_link_dual_write::sync_legacy_ref_for_link;
use crate::db::issue_link_repository::IssueLinkRecord;
use crate::db::project_repository::ProjectRepository;
use crate::secret_store::SecretStore;
use crate::types::errors::CommandError;

use super::github_issue_mirror::{
    ForgeIssueDraft, ForgeIssueError, GithubTrackerClient, GitlabTrackerClient, RemoteCommentPage,
    RemoteEventPage, RemoteIssue, RemoteIssueState, RemotePostedComment, RemoteTargetState,
    TrackerCapabilities, TrackerPort,
};
use super::multica::MulticaTrackerClient;
use super::remote_avatar_url::scheme_and_host;
use super::validation::issue_database_error;

pub(crate) fn claim_created_remote_issue(
    conn: &Connection,
    link: &IssueLinkRecord,
    remote: &RemoteIssue,
    now_ms: i64,
) -> Result<(), CommandError> {
    let (ext_key, external_number) = match link.tracker_kind.as_str() {
        "github" => (format!("GH #{}", remote.number), Some(remote.number)),
        "gitlab" => (format!("GL #{}", remote.number), Some(remote.number)),
        "multica" => {
            let key = if remote.number > 0 {
                format!("MUL-{}", remote.number)
            } else {
                remote.external_id.clone()
            };
            (key, (remote.number > 0).then_some(remote.number))
        }
        _ => (format!("#{}", remote.number), Some(remote.number)),
    };
    let lifecycle = match remote.state {
        RemoteIssueState::Closed => "closed",
        RemoteIssueState::Open => "unstarted",
    };
    let assignees_json = serde_json::to_string(&remote.assignees).unwrap_or_else(|_| "[]".into());
    let labels_json = serde_json::to_string(&remote.labels).unwrap_or_else(|_| "[]".into());
    let rev = (remote.updated_at > 0).then(|| remote.updated_at.to_string());

    with_savepoint(conn, "claim_created_remote_issue", || {
        conn.execute(
            "UPDATE issue_links
             SET external_id = ?1, external_number = ?2, external_key = ?3, external_url = ?4,
                 remote_lifecycle = ?5, remote_status_raw = ?6, remote_revision = ?7,
                 remote_author_login = ?8, remote_assignees_json = ?9, remote_labels_json = ?10,
                 sync_status = 'synced', last_error = NULL, remote_updated_at = ?11,
                 synced_at = ?12, updated_at = ?12
             WHERE id = ?13",
            params![
                remote.external_id,
                external_number,
                ext_key,
                remote.url,
                lifecycle,
                remote.state.as_str(),
                rev,
                remote.author_login,
                assignees_json,
                labels_json,
                remote.updated_at,
                now_ms,
                link.id,
            ],
        )?;
        sync_legacy_ref_for_link(conn, link.id)?;
        Ok(())
    })
    .map_err(issue_database_error)
}

#[cfg(test)]
pub(crate) fn resolve_tracker_port_for_link(
    conn: &Connection,
    link: &IssueLinkRecord,
) -> Result<Box<dyn TrackerPort>, ForgeIssueError> {
    resolve_tracker_port_for_link_with_secrets(
        conn,
        link,
        &crate::secret_store::InMemorySecretStore::new(),
    )
}

pub(crate) fn resolve_tracker_port_for_link_with_secrets(
    conn: &Connection,
    link: &IssueLinkRecord,
    secret_store: &dyn SecretStore,
) -> Result<Box<dyn TrackerPort>, ForgeIssueError> {
    if link.tracker_kind == "multica" {
        return build_multica_tracker_for_link(conn, link, secret_store);
    }
    resolve_forge_tracker_port_for_link(conn, link)
}

pub(crate) fn resolve_forge_tracker_port_for_link(
    conn: &Connection,
    link: &IssueLinkRecord,
) -> Result<Box<dyn TrackerPort>, ForgeIssueError> {
    let project = ProjectRepository::new(conn)
        .find_by_id(link.project_id)
        .map_err(|_| ForgeIssueError::CommandFailed)?
        .ok_or(ForgeIssueError::NotFound)?;
    let repo_dir = PathBuf::from(project.repo_path);
    let (scheme, host) = scheme_and_host(&link.external_url, &link.tracker_instance);
    match link.tracker_kind.as_str() {
        "github" => Ok(Box::new(OwnedGithubTracker {
            repo_dir,
            repo_slug: link.scope.clone(),
            scheme,
            host,
        })),
        "gitlab" => Ok(Box::new(OwnedGitlabTracker {
            repo_dir,
            scheme,
            host,
        })),
        _ => Err(ForgeIssueError::CommandFailed),
    }
}

fn build_multica_tracker_for_link(
    conn: &Connection,
    link: &IssueLinkRecord,
    secret_store: &dyn SecretStore,
) -> Result<Box<dyn TrackerPort>, ForgeIssueError> {
    let row: Option<(String, String, String, String)> = conn
        .query_row(
            "SELECT base_url, workspace_id, remote_project_id, credential_ref
             FROM project_issue_sources
             WHERE project_id = ?1 AND tracker_kind = 'multica' AND tracker_instance = ?2 AND scope = ?3
             LIMIT 1",
            params![link.project_id, link.tracker_instance, link.scope],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(|_| ForgeIssueError::CommandFailed)?;
    let row = match row {
        Some(r) => Some(r),
        None => conn
            .query_row(
                "SELECT base_url, workspace_id, remote_project_id, credential_ref
                 FROM project_issue_sources
                 WHERE project_id = ?1 AND tracker_kind = 'multica' AND tracker_instance = ?2
                 ORDER BY id ASC LIMIT 1",
                params![link.project_id, link.tracker_instance],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .map_err(|_| ForgeIssueError::CommandFailed)?,
    };
    let Some((base_url, workspace_id, remote_project_id, credential_ref)) = row else {
        return Err(ForgeIssueError::Unauthenticated);
    };
    if credential_ref.trim().is_empty() {
        return Err(ForgeIssueError::Unauthenticated);
    }
    let pat = secret_store
        .get_secret(&credential_ref)
        .map_err(|_| ForgeIssueError::Unauthenticated)?
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or(ForgeIssueError::Unauthenticated)?;
    let resolved_base = if base_url.trim().is_empty() {
        let (scheme, host) = scheme_and_host(&link.external_url, &link.tracker_instance);
        format!("{scheme}://{host}")
    } else {
        base_url
    };
    let client = MulticaTrackerClient::new(
        resolved_base,
        pat,
        Some(workspace_id),
        Some(remote_project_id),
    )?;
    Ok(Box::new(client))
}

struct OwnedGithubTracker {
    repo_dir: PathBuf,
    repo_slug: String,
    scheme: String,
    host: String,
}

impl OwnedGithubTracker {
    fn client(&self) -> GithubTrackerClient<'_> {
        GithubTrackerClient::with_context(
            &self.repo_dir,
            Some(&self.repo_slug),
            &self.scheme,
            &self.host,
        )
    }
}

impl OwnedGitlabTracker {
    fn client(&self) -> GitlabTrackerClient<'_> {
        GitlabTrackerClient::with_origin(&self.repo_dir, &self.scheme, &self.host)
    }
}

macro_rules! impl_owned_tracker {
    ($ty:ty) => {
        impl TrackerPort for $ty {
            fn capabilities(&self) -> Result<TrackerCapabilities, ForgeIssueError> {
                self.client().capabilities()
            }
            fn get_issue(&self, key: &str) -> Result<RemoteIssue, ForgeIssueError> {
                self.client().get_issue(key)
            }
            fn find_issue_by_token(
                &self,
                tok: &str,
            ) -> Result<Option<RemoteIssue>, ForgeIssueError> {
                self.client().find_issue_by_token(tok)
            }
            fn create_issue_with_token(
                &self,
                d: &ForgeIssueDraft,
            ) -> Result<RemoteIssue, ForgeIssueError> {
                self.client().create_issue_with_token(d)
            }
            fn set_state(
                &self,
                issue_ref: &str,
                s: RemoteTargetState,
            ) -> Result<(), ForgeIssueError> {
                self.client().set_state(issue_ref, s)
            }
            fn update_fields(
                &self,
                issue_ref: &str,
                t: Option<&str>,
                b: Option<&str>,
                r: Option<&str>,
            ) -> Result<RemoteIssue, ForgeIssueError> {
                self.client().update_fields(issue_ref, t, b, r)
            }
            fn post_comment(
                &self,
                issue_ref: &str,
                b: &str,
                k: Option<&str>,
            ) -> Result<RemotePostedComment, ForgeIssueError> {
                self.client().post_comment(issue_ref, b, k)
            }
            fn edit_comment(
                &self,
                issue_ref: &str,
                id: &str,
                b: &str,
                r: Option<&str>,
            ) -> Result<RemotePostedComment, ForgeIssueError> {
                self.client().edit_comment(issue_ref, id, b, r)
            }
            fn list_comments(
                &self,
                issue_ref: &str,
                s: Option<&str>,
                p: u32,
            ) -> Result<RemoteCommentPage, ForgeIssueError> {
                self.client().list_comments(issue_ref, s, p)
            }
            fn list_events(
                &self,
                issue_ref: &str,
                p: u32,
            ) -> Result<RemoteEventPage, ForgeIssueError> {
                self.client().list_events(issue_ref, p)
            }
            fn has_separate_events_endpoint(&self) -> bool {
                self.client().has_separate_events_endpoint()
            }
            fn pin_comment(
                &self,
                issue_ref: &str,
                remote_comment_id: &str,
            ) -> Result<(), ForgeIssueError> {
                self.client().pin_comment(issue_ref, remote_comment_id)
            }
            fn set_parent(
                &self,
                child_issue_ref: &str,
                parent_issue_ref: &str,
                stage: Option<i64>,
            ) -> Result<(), ForgeIssueError> {
                self.client()
                    .set_parent(child_issue_ref, parent_issue_ref, stage)
            }
        }
    };
}

struct OwnedGitlabTracker {
    repo_dir: PathBuf,
    scheme: String,
    host: String,
}

impl_owned_tracker!(OwnedGithubTracker);
impl_owned_tracker!(OwnedGitlabTracker);

impl TrackerPort for Box<dyn TrackerPort> {
    fn capabilities(&self) -> Result<TrackerCapabilities, ForgeIssueError> {
        (**self).capabilities()
    }
    fn get_issue(&self, key: &str) -> Result<RemoteIssue, ForgeIssueError> {
        (**self).get_issue(key)
    }
    fn find_issue_by_token(&self, tok: &str) -> Result<Option<RemoteIssue>, ForgeIssueError> {
        (**self).find_issue_by_token(tok)
    }
    fn create_issue_with_token(&self, d: &ForgeIssueDraft) -> Result<RemoteIssue, ForgeIssueError> {
        (**self).create_issue_with_token(d)
    }
    fn set_state(&self, issue_ref: &str, s: RemoteTargetState) -> Result<(), ForgeIssueError> {
        (**self).set_state(issue_ref, s)
    }
    fn update_fields(
        &self,
        issue_ref: &str,
        t: Option<&str>,
        b: Option<&str>,
        r: Option<&str>,
    ) -> Result<RemoteIssue, ForgeIssueError> {
        (**self).update_fields(issue_ref, t, b, r)
    }
    fn post_comment(
        &self,
        issue_ref: &str,
        b: &str,
        k: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        (**self).post_comment(issue_ref, b, k)
    }
    fn edit_comment(
        &self,
        issue_ref: &str,
        id: &str,
        b: &str,
        r: Option<&str>,
    ) -> Result<RemotePostedComment, ForgeIssueError> {
        (**self).edit_comment(issue_ref, id, b, r)
    }
    fn list_comments(
        &self,
        issue_ref: &str,
        s: Option<&str>,
        p: u32,
    ) -> Result<RemoteCommentPage, ForgeIssueError> {
        (**self).list_comments(issue_ref, s, p)
    }
    fn list_events(&self, issue_ref: &str, p: u32) -> Result<RemoteEventPage, ForgeIssueError> {
        (**self).list_events(issue_ref, p)
    }
    fn has_separate_events_endpoint(&self) -> bool {
        (**self).has_separate_events_endpoint()
    }
    fn pin_comment(&self, issue_ref: &str, remote_comment_id: &str) -> Result<(), ForgeIssueError> {
        (**self).pin_comment(issue_ref, remote_comment_id)
    }
    fn set_parent(
        &self,
        child_issue_ref: &str,
        parent_issue_ref: &str,
        stage: Option<i64>,
    ) -> Result<(), ForgeIssueError> {
        (**self).set_parent(child_issue_ref, parent_issue_ref, stage)
    }
}
