//! Antigravity `ask_question` 待答时带图片发送：先 `session/cancel` 撤掉问题再发新消息。

use std::fs;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::session::AntigravitySessionHandle;
use super::session_test_support::{base_config, turn_completed_count, wait_until, write_script};
use crate::agent::session_handle::AgentSessionHandle;
use crate::types::agent_session::{AgentAttachmentKind, AgentMessageAttachment};
use crate::types::agent_session_stream::AgentStreamEvent;

/// 模拟 agy 1.5.22：首轮调 `ask_question` 置 pending 后 `end_turn`；问题待答时带图片的
/// `session/prompt` 返回 -32602；`session/cancel` 把问题置 failed 并清除待答。
const QUESTION_ACP_SCRIPT: &str = r#"#!/usr/bin/env bash
log="__LOG__"
pending=0
prompts=0
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$log"
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1,"agentCapabilities":{"promptCapabilities":{"image":true}}}}\n' "$id"
      ;;
    session/new)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"ag-q-1"}}\n' "$id"
      ;;
    session/cancel)
      if [ "$pending" = 1 ]; then
        pending=0
        printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ag-q-1","update":{"sessionUpdate":"tool_call_update","toolCallId":"call_q","name":"ask_question","status":"failed","title":"Run ask_question"}}}\n'
      fi
      ;;
    session/prompt)
      prompts=$((prompts + 1))
      if [ "$prompts" = 1 ]; then
        printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ag-q-1","update":{"sessionUpdate":"tool_call","toolCallId":"call_q","name":"ask_question","status":"in_progress","kind":"other","title":"Run ask_question","rawInput":{"questions":[{"question":"Pick","options":["A","B"]}]}}}}\n'
        printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ag-q-1","update":{"sessionUpdate":"tool_call_update","toolCallId":"call_q","name":"ask_question","status":"pending","kind":"other","title":"Run ask_question"}}}\n'
        pending=1
        printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"end_turn"}}\n' "$id"
      elif [ "$pending" = 1 ] && printf '%s' "$line" | grep -q '"type":"image"'; then
        printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32602,"message":"Images can'"'"'t answer the agent'"'"'s pending question; reply in text"}}\n' "$id"
      else
        if [ "$pending" = 1 ]; then
          pending=0
          printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ag-q-1","update":{"sessionUpdate":"tool_call_update","toolCallId":"call_q","name":"ask_question","status":"completed","title":"Run ask_question"}}}\n'
        fi
        printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"end_turn"}}\n' "$id"
      fi
      ;;
  esac
done
"#;

struct QuestionFixture {
    _temp: tempfile::TempDir,
    log_path: std::path::PathBuf,
    png_path: std::path::PathBuf,
    event_log: Arc<Mutex<Vec<AgentStreamEvent>>>,
    handle: AntigravitySessionHandle,
}

/// 启动会话并跑完首轮，使 `ask_question` 处于待答。
fn start_with_pending_question() -> QuestionFixture {
    let temp = tempfile::tempdir().expect("temp");
    let png_path = temp.path().join("shot.png");
    fs::write(&png_path, b"\x89PNG\r\n\x1a\n").expect("write png");
    let log_path = temp.path().join("question.log");
    let binary = write_script(
        temp.path(),
        "fake-question.sh",
        &QUESTION_ACP_SCRIPT.replace("__LOG__", &log_path.to_string_lossy()),
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, temp.path(), Arc::clone(&event_log)))
            .expect("start");
    AgentSessionHandle::send_message(&handle, "ask me".to_string(), Vec::new())
        .expect("first prompt");
    wait_until(Duration::from_secs(5), &event_log, |events| {
        turn_completed_count(events) >= 1
    });
    QuestionFixture {
        _temp: temp,
        log_path,
        png_path,
        event_log,
        handle,
    }
}

fn turn_failed_count(events: &[AgentStreamEvent]) -> usize {
    events
        .iter()
        .filter(|event| matches!(event, AgentStreamEvent::TurnFailed { .. }))
        .count()
}

#[test]
fn image_prompt_cancels_pending_question_before_sending() {
    let fixture = start_with_pending_question();

    AgentSessionHandle::send_message(
        &fixture.handle,
        "see screenshot".to_string(),
        vec![AgentMessageAttachment {
            path: fixture.png_path.to_string_lossy().into_owned(),
            display_name: "shot.png".to_string(),
            kind: AgentAttachmentKind::Image,
        }],
    )
    .expect("send with image");

    let events = wait_until(Duration::from_secs(5), &fixture.event_log, |events| {
        turn_completed_count(events) >= 2 || turn_failed_count(events) >= 1
    });
    assert_eq!(turn_failed_count(&events), 0, "{events:?}");

    let traffic = fs::read_to_string(&fixture.log_path).expect("log");
    let cancel_at = traffic
        .find("\"method\":\"session/cancel\"")
        .unwrap_or_else(|| panic!("missing session/cancel: {traffic}"));
    let image_at = traffic.find("\"type\":\"image\"").expect("image prompt");
    assert!(cancel_at < image_at, "{traffic}");
    fixture.handle.shutdown();
}

#[test]
fn text_prompt_answers_pending_question_without_cancel() {
    let fixture = start_with_pending_question();

    AgentSessionHandle::send_message(&fixture.handle, "A".to_string(), Vec::new()).expect("answer");
    wait_until(Duration::from_secs(5), &fixture.event_log, |events| {
        turn_completed_count(events) >= 2
    });

    let traffic = fs::read_to_string(&fixture.log_path).expect("log");
    assert!(
        !traffic.contains("\"method\":\"session/cancel\""),
        "{traffic}"
    );
    fixture.handle.shutdown();
}

#[test]
fn answered_question_no_longer_triggers_cancel_for_images() {
    let fixture = start_with_pending_question();
    AgentSessionHandle::send_message(&fixture.handle, "A".to_string(), Vec::new()).expect("answer");
    wait_until(Duration::from_secs(5), &fixture.event_log, |events| {
        turn_completed_count(events) >= 2
    });

    AgentSessionHandle::send_message(
        &fixture.handle,
        "see screenshot".to_string(),
        vec![AgentMessageAttachment {
            path: fixture.png_path.to_string_lossy().into_owned(),
            display_name: "shot.png".to_string(),
            kind: AgentAttachmentKind::Image,
        }],
    )
    .expect("send with image");
    wait_until(Duration::from_secs(5), &fixture.event_log, |events| {
        turn_completed_count(events) >= 3
    });

    let traffic = fs::read_to_string(&fixture.log_path).expect("log");
    assert!(
        !traffic.contains("\"method\":\"session/cancel\""),
        "{traffic}"
    );
    fixture.handle.shutdown();
}
