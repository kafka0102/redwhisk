use std::path::Path;

use crate::features::issue::{
    capture_forge_output, capture_forge_stdout, ChangeRequestWriteError, ForgeIssueError,
    RemoteChangeRequestDetails,
};

use super::detail_cli::{fetch_github_change_request_details, fetch_gitlab_change_request_details};

pub(crate) fn mark_ready(
    program: &str,
    repo_dir: &Path,
    number: i64,
) -> Result<RemoteChangeRequestDetails, ForgeIssueError> {
    let number_text = number.to_string();
    let args = if program == "glab" {
        vec![
            "mr".to_string(),
            "update".to_string(),
            number_text,
            "--ready".to_string(),
            "--yes".to_string(),
        ]
    } else {
        vec!["pr".to_string(), "ready".to_string(), number_text]
    };
    capture_forge_stdout(program, &args, repo_dir)?;
    refresh(program, repo_dir, number)
}

pub(crate) fn request_review(
    program: &str,
    repo_dir: &Path,
    number: i64,
    reviewer: &str,
) -> Result<RemoteChangeRequestDetails, ForgeIssueError> {
    let number_text = number.to_string();
    let args = if program == "glab" {
        vec![
            "mr".to_string(),
            "update".to_string(),
            number_text,
            "--reviewer".to_string(),
            format!("+{reviewer}"),
            "--yes".to_string(),
        ]
    } else {
        vec![
            "pr".to_string(),
            "edit".to_string(),
            number_text,
            "--add-reviewer".to_string(),
            reviewer.to_string(),
        ]
    };
    capture_forge_stdout(program, &args, repo_dir)?;
    refresh(program, repo_dir, number)
}

pub(crate) fn close_request(
    program: &str,
    repo_dir: &Path,
    number: i64,
) -> Result<RemoteChangeRequestDetails, ForgeIssueError> {
    let number_text = number.to_string();
    let args = if program == "glab" {
        vec![
            "mr".to_string(),
            "close".to_string(),
            number_text,
            "--yes".to_string(),
        ]
    } else {
        vec!["pr".to_string(), "close".to_string(), number_text]
    };
    capture_forge_stdout(program, &args, repo_dir)?;
    refresh(program, repo_dir, number)
}

pub(crate) fn merge_request(
    program: &str,
    repo_dir: &Path,
    number: i64,
    method: &str,
    delete_source_branch: bool,
) -> Result<RemoteChangeRequestDetails, ChangeRequestWriteError> {
    let args = merge_args(program, number, method, delete_source_branch)
        .map_err(ChangeRequestWriteError::Failed)?;
    match capture_forge_output(program, &args, repo_dir) {
        Ok(_) => refresh(program, repo_dir, number).map_err(ChangeRequestWriteError::Failed),
        Err((kind, text)) => Err(ChangeRequestWriteError::Command { kind, text }),
    }
}

pub(crate) fn delete_remote_source_branch(
    program: &str,
    repo_dir: &Path,
    branch: &str,
) -> Result<(), ChangeRequestWriteError> {
    let args = remote_delete_args(program, branch);
    match capture_forge_output(program, &args, repo_dir) {
        Ok(_) => Ok(()),
        Err((kind, text)) => Err(ChangeRequestWriteError::Command { kind, text }),
    }
}

fn merge_args(
    program: &str,
    number: i64,
    method: &str,
    delete_source_branch: bool,
) -> Result<Vec<String>, ForgeIssueError> {
    let number_text = number.to_string();
    let mut args = if program == "glab" {
        // glab enables auto-merge unless this is explicitly false.
        vec![
            "mr".to_string(),
            "merge".to_string(),
            number_text,
            "--yes".to_string(),
            "--auto-merge=false".to_string(),
        ]
    } else {
        vec!["pr".to_string(), "merge".to_string(), number_text]
    };
    match (program == "glab", method) {
        (_, "squash") => args.push("--squash".to_string()),
        (false, "merge") => args.push("--merge".to_string()),
        (true, "merge") => {}
        (_, "rebase") => args.push("--rebase".to_string()),
        _ => return Err(ForgeIssueError::CommandFailed),
    }
    let _ = delete_source_branch;
    Ok(args)
}

fn remote_delete_args(program: &str, branch: &str) -> Vec<String> {
    let encoded = encode_branch(branch);
    if program == "glab" {
        vec![
            "api".to_string(),
            "--method".to_string(),
            "DELETE".to_string(),
            format!("projects/:id/repository/branches/{encoded}"),
        ]
    } else {
        vec![
            "api".to_string(),
            "--method".to_string(),
            "DELETE".to_string(),
            format!("repos/{{owner}}/{{repo}}/git/refs/heads/{encoded}"),
        ]
    }
}

fn encode_branch(branch: &str) -> String {
    let mut encoded = String::new();
    for byte in branch.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                encoded.push(byte as char);
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

fn refresh(
    program: &str,
    repo_dir: &Path,
    number: i64,
) -> Result<RemoteChangeRequestDetails, ForgeIssueError> {
    if program == "glab" {
        fetch_gitlab_change_request_details(repo_dir, number)
    } else {
        fetch_github_change_request_details(repo_dir, number)
    }
}
