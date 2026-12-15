use std::io::{Read, Write};
use std::net::TcpListener;
use std::thread;

use serde_json::{json, Value};

use crate::features::issue::github_issue_mirror::{
    ForgeIssueDraft, ForgeIssueError, RemoteTargetState, TrackerPort,
};

use super::client::MulticaTrackerClient;
use super::redlines::{
    build_comment_payload, build_set_state_payload, ensure_progress_card_header,
    sanitize_create_assignees, validate_assignee_type, PROGRESS_CARD_HEADER,
    PROGRESS_CARD_MARKER_TEXT,
};

fn spawn_capture_server(response_body: String) -> (String, thread::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock server");
    let addr = listener.local_addr().expect("local addr");
    let handle = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accept");
        let req_text = read_http_request(&mut stream);
        let reply = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            response_body.len(),
            response_body
        );
        stream.write_all(reply.as_bytes()).expect("write reply");
        req_text
    });
    (format!("http://{addr}"), handle)
}

fn read_http_request(stream: &mut impl Read) -> String {
    let mut buf = Vec::new();
    let mut tmp = [0u8; 4096];
    let mut expected_total: Option<usize> = None;
    loop {
        let n = stream.read(&mut tmp).expect("read");
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&tmp[..n]);
        if expected_total.is_none() {
            if let Some(hdr_end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                let hdr = String::from_utf8_lossy(&buf[..hdr_end]);
                let content_len = hdr
                    .lines()
                    .find_map(|l| {
                        let (k, v) = l.split_once(':')?;
                        k.eq_ignore_ascii_case("Content-Length")
                            .then(|| v.trim().parse::<usize>().ok())
                            .flatten()
                    })
                    .unwrap_or(0);
                expected_total = Some(hdr_end + 4 + content_len);
            }
        }
        if expected_total.is_some_and(|total| buf.len() >= total) {
            break;
        }
    }
    String::from_utf8_lossy(&buf).into_owned()
}

fn parse_http_json_body(raw_http: &str) -> Value {
    let (_, body) = raw_http.split_once("\r\n\r\n").expect("http body split");
    serde_json::from_str(body).expect("json body")
}

#[test]
fn redline1_strips_agent_and_squad_assignees_while_keeping_human_members() {
    let input = vec![
        "agent:coder".to_string(),
        "SQUAD:platform".to_string(),
        "user-42".to_string(),
        "  ".to_string(),
    ];
    let sanitized = sanitize_create_assignees(&input).expect("sanitize assignees");
    assert_eq!(sanitized, vec!["user-42".to_string()]);

    let only_agent = vec!["agent:reviewer".to_string()];
    assert!(sanitize_create_assignees(&only_agent)
        .expect("agent stripped")
        .is_empty());

    assert_eq!(
        validate_assignee_type(Some("agent")),
        Err(ForgeIssueError::Forbidden)
    );
    assert_eq!(
        validate_assignee_type(Some("squad")),
        Err(ForgeIssueError::Forbidden)
    );
    assert_eq!(validate_assignee_type(Some("member")), Ok("member"));

    let (base_url, handle) = spawn_capture_server(
        r#"{"id":"iss-1","identifier":"MUL-1","title":"T","description":"B","status":"todo"}"#
            .to_string(),
    );
    let client = MulticaTrackerClient::new(
        base_url,
        "mul_test",
        Some("ws-1".into()),
        Some("proj-1".into()),
    )
    .expect("client");
    client
        .create_issue_with_token(&ForgeIssueDraft {
            title: "T".to_string(),
            body: "B".to_string(),
            labels: Vec::new(),
            assignees: vec!["agent:coder".to_string(), "member-9".to_string()],
            ..Default::default()
        })
        .expect("create issue");
    let body = parse_http_json_body(&handle.join().expect("server"));
    assert_eq!(body["assignee_type"], json!("member"));
    assert_eq!(body["assignees"], json!(["member-9"]));
}

#[test]
fn redline2_set_state_payload_always_forces_member_assignee_type() {
    let unassigned = build_set_state_payload("in_progress", None);
    assert_eq!(unassigned["status"], json!("in_progress"));
    assert_eq!(unassigned["assignee_type"], json!("member"));
    assert!(unassigned.get("assignee_id").is_some());
    assert!(unassigned["assignee_id"].is_null());

    let agent_injected = build_set_state_payload("in_review", Some("agent:triage"));
    assert_eq!(agent_injected["assignee_type"], json!("member"));
    assert!(agent_injected["assignee_id"].is_null());

    let human = build_set_state_payload("done", Some("user-7"));
    assert_eq!(human["assignee_type"], json!("member"));
    assert_eq!(human["assignee_id"], json!("user-7"));

    let (base_url, handle) =
        spawn_capture_server(r#"{"id":"iss-1","status":"in_progress"}"#.to_string());
    let client = MulticaTrackerClient::new(base_url, "mul_test", None, None).expect("client");
    client
        .set_state(
            "iss-1",
            RemoteTargetState::Custom("in_progress".to_string()),
        )
        .expect("set state");
    let body = parse_http_json_body(&handle.join().expect("server"));
    assert_eq!(body["status"], json!("in_progress"));
    assert_eq!(body["assignee_type"], json!("member"));
    assert!(body.get("assignee_id").is_some());
}

#[test]
fn redline3_comment_payload_carries_suppress_agent_ids_and_note_prefix_on_mention() {
    let payload = build_comment_payload("Please check @alice on this PR", &[]);
    assert_eq!(payload["suppress_agent_ids"], json!(["*"]));
    let content = payload["content"].as_str().expect("comment content");
    assert!(content.starts_with("/note "));
    assert!(content.contains("@alice"));

    let already_noted = build_comment_payload("/note Ping @bob", &["agent-1".to_string()]);
    assert_eq!(already_noted["suppress_agent_ids"], json!(["agent-1"]));
    assert_eq!(already_noted["content"], json!("/note Ping @bob"));

    let (post_url, post_handle) =
        spawn_capture_server(r#"{"id":"c-1","updated_at":"2026-12-15T00:00:00Z"}"#.to_string());
    let post_client = MulticaTrackerClient::new(post_url, "mul_test", None, None).expect("client");
    post_client
        .post_comment("iss-1", "Review @alice please", None)
        .expect("post comment");
    let post_body = parse_http_json_body(&post_handle.join().expect("server"));
    assert_eq!(post_body["suppress_agent_ids"], json!(["*"]));
    assert_eq!(post_body["content"], json!("/note Review @alice please"));

    let (edit_url, edit_handle) =
        spawn_capture_server(r#"{"id":"c-1","updated_at":"2026-12-15T00:01:00Z"}"#.to_string());
    let edit_client = MulticaTrackerClient::new(edit_url, "mul_test", None, None).expect("client");
    edit_client
        .edit_comment("iss-1", "c-1", "Ping @alice again", None)
        .expect("edit comment");
    let edit_body = parse_http_json_body(&edit_handle.join().expect("server"));
    assert_eq!(edit_body["suppress_agent_ids"], json!(["*"]));
    assert_eq!(edit_body["content"], json!("/note Ping @alice again"));
}

#[test]
fn redline4_progress_card_header_is_prepended_once_when_missing() {
    let injected = ensure_progress_card_header("Step 1 finished");
    assert!(injected.starts_with(PROGRESS_CARD_HEADER));
    assert!(injected.contains(PROGRESS_CARD_MARKER_TEXT));
    assert!(injected.contains("Step 1 finished"));

    let idempotent = ensure_progress_card_header(&injected);
    assert_eq!(idempotent, injected);
    assert_eq!(idempotent.matches(PROGRESS_CARD_MARKER_TEXT).count(), 1);

    let (base_url, handle) =
        spawn_capture_server(r#"{"id":"c-2","updated_at":"2026-12-15T00:02:00Z"}"#.to_string());
    let client = MulticaTrackerClient::new(base_url, "mul_test", None, None).expect("client");
    client
        .post_comment(
            "iss-1",
            "<!-- redwhisk:progress run=9 v=1 -->\nstep 1",
            None,
        )
        .expect("post progress card");
    let body = parse_http_json_body(&handle.join().expect("server"));
    let content = body["content"].as_str().expect("content");
    assert!(content.starts_with(PROGRESS_CARD_HEADER));
    assert_eq!(content.matches(PROGRESS_CARD_MARKER_TEXT).count(), 1);
}
