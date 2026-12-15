use serde::{Deserialize, Serialize};

use crate::features::issue::github_issue_mirror::RemoteIssue;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MulticaViewer {
    pub id: String,
    pub name: String,
    pub email: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MulticaWorkspace {
    pub id: String,
    pub name: String,
    pub slug: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MulticaProject {
    pub id: String,
    pub name: String,
    pub key: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MulticaIssuesPage {
    pub issues: Vec<RemoteIssue>,
    pub next_cursor: Option<String>,
    pub has_next: bool,
}
