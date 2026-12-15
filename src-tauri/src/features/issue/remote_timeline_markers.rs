use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};

use crate::db::issue_outbox_repository::IssueOutboxRepository;
use crate::features::issue::github_issue_mirror::RemoteTimelineComment;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RedwhiskCommentMarker {
    Progress {
        run_id: Option<i64>,
    },
    Delivery {
        session_id: Option<i64>,
        turn_id: Option<String>,
    },
    ClientToken,
}

pub(crate) fn parse_redwhisk_comment_marker(body: &str) -> Option<RedwhiskCommentMarker> {
    let mut rest = body;
    while let Some(start) = rest.find("<!--") {
        let after_open = &rest[start + 4..];
        let Some(end) = after_open.find("-->") else {
            break;
        };
        let inner = after_open[..end].trim();
        if let Some(attrs) = strip_marker_prefix(inner, "redwhisk:progress", false) {
            let run_id = extract_attr(attrs, "run").and_then(|v| v.parse::<i64>().ok());
            return Some(RedwhiskCommentMarker::Progress { run_id });
        }
        if let Some(attrs) = strip_marker_prefix(inner, "redwhisk:delivery", false) {
            let session_id = extract_attr(attrs, "session").and_then(|v| v.parse::<i64>().ok());
            let turn_id = extract_attr(attrs, "turn").map(str::to_string);
            return Some(RedwhiskCommentMarker::Delivery {
                session_id,
                turn_id,
            });
        }
        if strip_marker_prefix(inner, "redwhisk:client_token", true).is_some() {
            return Some(RedwhiskCommentMarker::ClientToken);
        }
        rest = &after_open[end + 3..];
    }
    None
}

fn strip_marker_prefix<'a>(inner: &'a str, prefix: &str, allow_equals: bool) -> Option<&'a str> {
    let rest = inner.strip_prefix(prefix)?;
    let boundary_ok = rest.is_empty()
        || (allow_equals && rest.starts_with('='))
        || rest.chars().next().is_some_and(char::is_whitespace);
    boundary_ok.then_some(rest)
}

pub(crate) fn extract_attr<'a>(attrs: &'a str, key: &str) -> Option<&'a str> {
    attrs.split_whitespace().find_map(|token| {
        let (k, v) = token.split_once('=')?;
        (k == key && !v.is_empty()).then_some(v)
    })
}

pub(crate) fn claim_redwhisk_comment_post(
    connection: &Connection,
    issue_id: i64,
    link_id: i64,
    comment: &RemoteTimelineComment,
    marker: &RedwhiskCommentMarker,
) -> bool {
    let local: Option<(i64, String)> = match marker {
        RedwhiskCommentMarker::Progress { run_id: Some(rid) } => connection
            .query_row(
                "SELECT id, body FROM issue_comments
                 WHERE issue_id = ?1 AND run_id = ?2 AND kind = 'progress'
                 ORDER BY id DESC LIMIT 1",
                params![issue_id, rid],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .ok()
            .flatten(),
        RedwhiskCommentMarker::Delivery {
            session_id: Some(sid),
            turn_id: Some(tid),
        } => connection
            .query_row(
                "SELECT id, body FROM issue_comments
                 WHERE issue_id = ?1 AND linked_session_id = ?2
                   AND linked_turn_id = ?3 AND kind = 'delivery'
                 ORDER BY id DESC LIMIT 1",
                params![issue_id, sid, tid],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .ok()
            .flatten(),
        RedwhiskCommentMarker::Delivery {
            session_id: Some(sid),
            turn_id: None,
        } => connection
            .query_row(
                "SELECT id, body FROM issue_comments
                 WHERE issue_id = ?1 AND linked_session_id = ?2 AND kind = 'delivery'
                 ORDER BY id DESC LIMIT 1",
                params![issue_id, sid],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .ok()
            .flatten(),
        _ => None,
    };
    let Some((comment_id, local_body)) = local else {
        return false;
    };
    let outbox = IssueOutboxRepository::new(connection);
    if outbox
        .find_comment_remote_post(comment_id, link_id)
        .ok()
        .flatten()
        .is_some()
    {
        return false;
    }
    let hash = sha256_hex(&local_body);
    let rev = (comment.remote_updated_at > 0).then(|| comment.remote_updated_at.to_string());
    let now = comment
        .remote_updated_at
        .max(comment.remote_created_at)
        .max(1);
    outbox
        .upsert_comment_remote_post(
            comment_id,
            link_id,
            &comment.remote_comment_id,
            &hash,
            rev.as_deref(),
            now,
        )
        .is_ok()
}

fn sha256_hex(input: &str) -> String {
    let digest = Sha256::digest(input.as_bytes());
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}
