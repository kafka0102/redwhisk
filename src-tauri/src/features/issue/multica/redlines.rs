use serde_json::Value;

use crate::features::issue::github_issue_mirror::ForgeIssueError;

pub const PROGRESS_CARD_HEADER: &str =
    "> \u{1f916} **[RedWhisk \u{540c}\u{6b65}\u{6c47}\u{62a5}]**";
pub const PROGRESS_CARD_MARKER_TEXT: &str = "RedWhisk \u{540c}\u{6b65}\u{6c47}\u{62a5}";
pub const DEFAULT_SUPPRESS_AGENT_IDS: &[&str] = &["*"];

/// 判断指派目标是否为远端 Agent 或 Squad，防止误触发远端自治代理。
pub fn is_agent_or_squad_target(target: &str) -> bool {
    let lower = target.trim().to_ascii_lowercase();
    lower == "agent"
        || lower == "squad"
        || lower.starts_with("agent:")
        || lower.starts_with("squad:")
}

/// 红线 1：建单/更新时剥离所有 `agent:` / `squad:` 指派目标，仅保留人类成员 ID。
pub fn sanitize_create_assignees(assignees: &[String]) -> Result<Vec<String>, ForgeIssueError> {
    Ok(assignees
        .iter()
        .map(|raw| raw.trim())
        .filter(|trimmed| !trimmed.is_empty() && !is_agent_or_squad_target(trimmed))
        .map(str::to_string)
        .collect())
}

/// 红线 1 校验：显式传入 `agent` / `squad` 的 `assignee_type` 一律拦截，仅允许 `member`。
pub fn validate_assignee_type(
    assignee_type: Option<&str>,
) -> Result<&'static str, ForgeIssueError> {
    let Some(raw) = assignee_type.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok("member");
    };
    let lower = raw.to_ascii_lowercase();
    if lower == "member" {
        Ok("member")
    } else if lower == "agent" || lower == "squad" {
        Err(ForgeIssueError::Forbidden)
    } else {
        Err(ForgeIssueError::Unparseable)
    }
}

/// 红线 2：修改状态 Payload 必显式携带 `"assignee_type": "member"` 与人类 `assignee_id` 或 `null`。
pub fn build_set_state_payload(status: &str, assignee_id: Option<&str>) -> Value {
    let assignee_type = validate_assignee_type(Some("member")).unwrap_or("member");
    let safe_assignee = assignee_id
        .map(str::trim)
        .filter(|s| !s.is_empty() && !is_agent_or_squad_target(s));
    serde_json::json!({
        "status": status,
        "assignee_type": assignee_type,
        "assignee_id": safe_assignee,
    })
}

/// 红线 3：发/改评论一律携带 `suppress_agent_ids`（默认 `["*"]`），含 `@` 时前置 `/note `。
pub fn build_comment_payload(body: &str, configured_suppress_agent_ids: &[String]) -> Value {
    let suppress: Vec<&str> = configured_suppress_agent_ids
        .iter()
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    let suppress_ids: Vec<&str> = if suppress.is_empty() {
        DEFAULT_SUPPRESS_AGENT_IDS.to_vec()
    } else {
        suppress
    };
    let safe_content = protect_comment_mentions(body);
    serde_json::json!({
        "content": safe_content,
        "suppress_agent_ids": suppress_ids,
    })
}

/// 若评论正文含 `@` mention 且尚未以 `/note ` 开头，强制前置 `/note ` 防止唤醒远端代理。
pub fn protect_comment_mentions(body: &str) -> String {
    if body.contains('@') && !body.trim_start().starts_with("/note ") {
        format!("/note {body}")
    } else {
        body.to_string()
    }
}

/// 判断评论正文是否属于 RedWhisk 自动同步的进展/交付卡。
pub fn is_sync_report_body(body: &str) -> bool {
    body.contains("<!-- redwhisk:progress")
        || body.contains("<!-- redwhisk:delivery")
        || body.contains("RedWhisk \u{81ea}\u{52a8}\u{66f4}\u{65b0}")
        || body.contains(PROGRESS_CARD_MARKER_TEXT)
}

/// 红线 4：确保同步进展卡正文带有 `"RedWhisk 同步汇报"` 身份头且不重复叠加。
pub fn ensure_progress_card_header(body: &str) -> String {
    if body.contains(PROGRESS_CARD_MARKER_TEXT) {
        return body.to_string();
    }
    if body.trim().is_empty() {
        return PROGRESS_CARD_HEADER.to_string();
    }
    format!("{PROGRESS_CARD_HEADER}\n\n{body}")
}
