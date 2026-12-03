//! 主会话 `ask_question` 待答跟踪与带图片发送前的撤销。
//!
//! agy 调用 `ask_question` 后把该工具置为 `pending` 并以 `end_turn` 结束本轮；下一条
//! `session/prompt` 会被当作答案，带图片时返回 -32602。之后同一工具的
//! `in_progress` / `completed` / `failed` 更新表示问题已被回答或撤销。

use serde_json::{json, Value};

use crate::agent::antigravity_streaming::event_mapper::AntigravityStreamMapper;
use crate::agent::antigravity_streaming::transport::{
    AntigravityStreamingError, AntigravityStreamingTransport,
};

const ASK_QUESTION_TOOL: &str = "ask_question";
const SESSION_CANCEL_METHOD: &str = "session/cancel";

/// 问题待答且 prompt 含图片时，先发 `session/cancel` 撤掉问题，图片随后作为新消息发送。
/// 纯文本 prompt 不处理，仍作为答案。agy 按 stdin 顺序处理，cancel 先于随后的 `session/prompt` 生效。
pub(super) fn cancel_question_before_image_prompt(
    mapper: &AntigravityStreamMapper,
    transport: &AntigravityStreamingTransport,
    session_id: &str,
    prompt: &[Value],
) -> Result<(), AntigravityStreamingError> {
    let has_image = prompt
        .iter()
        .any(|block| block.get("type").and_then(Value::as_str) == Some("image"));
    if !has_image || !mapper.has_pending_question() {
        return Ok(());
    }
    transport.notify(SESSION_CANCEL_METHOD, json!({ "sessionId": session_id }))
}

/// 当前待答的 `ask_question` 工具调用。跨 Turn 保留，不随 `begin_turn` 清空。
#[derive(Default)]
pub(super) struct PendingQuestion {
    call_id: Option<String>,
}

impl PendingQuestion {
    /// 观察一条主会话工具更新，`tool_name` 取该调用累计到的工具名。
    pub(super) fn observe_tool_update(
        &mut self,
        call_id: &str,
        tool_name: Option<&str>,
        update: &Value,
    ) {
        if tool_name != Some(ASK_QUESTION_TOOL) {
            return;
        }
        match update.get("status").and_then(Value::as_str) {
            Some("pending") => self.call_id = Some(call_id.to_string()),
            Some(_) if self.call_id.as_deref() == Some(call_id) => self.call_id = None,
            _ => {}
        }
    }

    pub(super) fn is_pending(&self) -> bool {
        self.call_id.is_some()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn pending_status_marks_question_and_later_status_clears_it() {
        let mut question = PendingQuestion::default();
        question.observe_tool_update(
            "call_q",
            Some("ask_question"),
            &json!({ "status": "in_progress" }),
        );
        assert!(!question.is_pending());
        question.observe_tool_update(
            "call_q",
            Some("ask_question"),
            &json!({ "status": "pending" }),
        );
        assert!(question.is_pending());
        question.observe_tool_update(
            "call_q",
            Some("ask_question"),
            &json!({ "status": "failed" }),
        );
        assert!(!question.is_pending());
    }

    #[test]
    fn ignores_other_tools_and_other_call_ids() {
        let mut question = PendingQuestion::default();
        question.observe_tool_update(
            "call_x",
            Some("run_command"),
            &json!({ "status": "pending" }),
        );
        assert!(!question.is_pending());
        question.observe_tool_update(
            "call_q",
            Some("ask_question"),
            &json!({ "status": "pending" }),
        );
        question.observe_tool_update(
            "call_z",
            Some("ask_question"),
            &json!({ "status": "completed" }),
        );
        assert!(question.is_pending());
        question.observe_tool_update("call_q", Some("ask_question"), &json!({}));
        assert!(question.is_pending());
    }
}
