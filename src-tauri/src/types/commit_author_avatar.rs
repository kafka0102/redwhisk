use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitAuthorAvatarQuery {
    pub author_name: String,
    #[serde(default)]
    pub author_email: Option<String>,
    #[serde(default)]
    pub commit_hash: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveWorkspaceCommitAuthorAvatarsInput {
    pub project_id: i64,
    pub session_id: Option<i64>,
    #[serde(default)]
    pub workspace_path: Option<String>,
    pub authors: Vec<CommitAuthorAvatarQuery>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitAuthorAvatarEntry {
    pub author_key: String,
    pub avatar_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveWorkspaceCommitAuthorAvatarsResponse {
    pub avatars: Vec<CommitAuthorAvatarEntry>,
}
