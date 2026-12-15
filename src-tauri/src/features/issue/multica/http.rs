use serde_json::{Map, Value};

use crate::features::issue::github_issue_mirror::ForgeIssueError;

pub(super) fn normalize_base_url(raw: &str) -> Result<String, ForgeIssueError> {
    let trimmed = raw.trim().trim_end_matches('/');
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err(ForgeIssueError::Unparseable);
    }
    Ok(trimmed.to_string())
}

pub(super) fn send_and_parse(req: ureq::Request) -> Result<Value, ForgeIssueError> {
    match req.call() {
        Ok(resp) => parse_response_body(resp),
        Err(err) => Err(map_ureq_error(err)),
    }
}

pub(super) fn send_json_body_and_parse(
    req: ureq::Request,
    body: &Value,
) -> Result<Value, ForgeIssueError> {
    match req.send_json(body.clone()) {
        Ok(resp) => parse_response_body(resp),
        Err(err) => Err(map_ureq_error(err)),
    }
}

fn parse_response_body(resp: ureq::Response) -> Result<Value, ForgeIssueError> {
    let text = resp
        .into_string()
        .map_err(|_| ForgeIssueError::Unparseable)?;
    if text.trim().is_empty() {
        return Ok(Value::Object(Map::new()));
    }
    serde_json::from_str::<Value>(&text).map_err(|_| ForgeIssueError::Unparseable)
}

fn map_ureq_error(err: ureq::Error) -> ForgeIssueError {
    match err {
        ureq::Error::Status(401, _) => ForgeIssueError::Unauthenticated,
        ureq::Error::Status(403, _) => ForgeIssueError::Forbidden,
        ureq::Error::Status(404, _) => ForgeIssueError::NotFound,
        ureq::Error::Status(410, _) => ForgeIssueError::Gone,
        ureq::Error::Status(429, _) => ForgeIssueError::RateLimited,
        ureq::Error::Status(_, _) => ForgeIssueError::CommandFailed,
        ureq::Error::Transport(_) => ForgeIssueError::Offline,
    }
}

pub(super) fn encode_query(params: &[(&str, String)]) -> String {
    params
        .iter()
        .map(|(k, v)| format!("{}={}", percent_encode(k), percent_encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            _ => {
                use std::fmt::Write;
                let _ = write!(&mut out, "%{byte:02X}");
            }
        }
    }
    out
}
