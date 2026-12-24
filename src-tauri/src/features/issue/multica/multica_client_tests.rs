use std::io::{Read, Write};
use std::net::TcpListener;
use std::thread;

use serde_json::{json, Value};

use crate::features::issue::github_issue_mirror::{
    ForgeIssueDraft, ForgeIssueError, RemoteIssueState, TrackerPort,
};

use super::client::MulticaTrackerClient;

struct CapturedReq {
    first_line: String,
    headers: Vec<(String, String)>,
    body: Value,
}

fn spawn_sequence_server(
    responses: Vec<(u16, String)>,
) -> (String, thread::JoinHandle<Vec<CapturedReq>>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let addr = listener.local_addr().expect("addr");
    let handle = thread::spawn(move || {
        let mut captured = Vec::new();
        for (status, resp_body) in responses {
            let (mut stream, _) = listener.accept().expect("accept");
            let raw = read_http_request(&mut stream);
            captured.push(parse_req(&raw));
            let reason = match status {
                200 | 201 => "OK",
                401 => "Unauthorized",
                403 => "Forbidden",
                404 => "Not Found",
                410 => "Gone",
                429 => "Too Many Requests",
                _ => "Error",
            };
            let reply = format!(
                "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                resp_body.len(),
                resp_body
            );
            stream.write_all(reply.as_bytes()).expect("write");
        }
        captured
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

fn parse_req(raw: &str) -> CapturedReq {
    let (head, body_raw) = raw.split_once("\r\n\r\n").unwrap_or((raw, ""));
    let mut lines = head.lines();
    let first_line = lines.next().unwrap_or("").to_string();
    let headers = lines
        .filter_map(|l| {
            let (k, v) = l.split_once(':')?;
            Some((k.trim().to_ascii_lowercase(), v.trim().to_string()))
        })
        .collect();
    let body = if body_raw.trim().is_empty() {
        Value::Null
    } else {
        serde_json::from_str(body_raw).unwrap_or(Value::Null)
    };
    CapturedReq {
        first_line,
        headers,
        body,
    }
}

fn header_val<'a>(req: &'a CapturedReq, key: &str) -> Option<&'a str> {
    req.headers
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}

#[test]
fn viewer_workspaces_projects_and_incremental_issues_cursor_work() {
    let (base_url, handle) = spawn_sequence_server(vec![
        (200, r#"{"id":"u-1","name":"Alice","email":"a@x.dev"}"#.into()),
        (200, r#"[{"id":"ws-1","name":"Acme","slug":"acme"}]"#.into()),
        (200, r#"{"items":[{"id":"p-1","name":"Core","key":"MUL"}]}"#.into()),
        (
            200,
            r#"{"items":[{"id":"uuid-1","identifier":"MUL-12","title":"Bug","description":"Desc","status":"in_progress","updated_at":"2026-12-15T01:00:00Z"}],"next_cursor":"cur-2","has_next":true}"#.into(),
        ),
    ]);
    let client = MulticaTrackerClient::new(base_url, "mul_secret_pat", None, Some("p-1".into()))
        .expect("client");

    let viewer = client.get_viewer().expect("viewer");
    assert_eq!(viewer.id, "u-1");
    assert_eq!(viewer.email.as_deref(), Some("a@x.dev"));

    let workspaces = client.list_workspaces().expect("workspaces");
    assert_eq!(workspaces.len(), 1);
    assert_eq!(workspaces[0].id, "ws-1");

    let projects = client.list_projects("ws-1").expect("projects");
    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0].key.as_deref(), Some("MUL"));

    let page = client
        .list_issues_incremental(None, Some("cur-1"), Some("2026-12-14T00:00:00Z"), Some(25))
        .expect("issues");
    assert_eq!(page.issues.len(), 1);
    assert_eq!(page.issues[0].external_id, "uuid-1");
    assert_eq!(page.issues[0].number, 12);
    assert_eq!(page.issues[0].state, RemoteIssueState::Open);
    assert_eq!(page.next_cursor.as_deref(), Some("cur-2"));
    assert!(page.has_next);

    let reqs = handle.join().expect("reqs");
    assert_eq!(
        header_val(&reqs[0], "authorization"),
        Some("Bearer mul_secret_pat")
    );
    assert!(reqs[0].first_line.starts_with("GET /api/me "));
    assert!(reqs[1].first_line.starts_with("GET /api/workspaces "));
    assert!(reqs[2]
        .first_line
        .starts_with("GET /api/workspaces/ws-1/projects "));
    assert!(reqs[3].first_line.contains("project_id=p-1"));
    assert!(reqs[3].first_line.contains("cursor=cur-1"));
    assert!(reqs[3].first_line.contains("updated_after="));
    assert!(!format!("{client:?}").contains("mul_secret_pat"));
}

#[test]
fn tracker_port_create_update_comments_pin_and_set_parent_work() {
    let (base_url, handle) = spawn_sequence_server(vec![
        (201, r#"{"id":"uuid-9","identifier":"MUL-9","title":"Child","description":"<!-- redwhisk:client_token=tok-9 -->","status":"todo"}"#.into()),
        (200, r#"{"id":"uuid-9","identifier":"MUL-9","title":"New T","description":"New B","status":"done","updated_at":"2026-12-15T02:00:00Z"}"#.into()),
        (201, r#"{"id":"cm-1","revision":1,"updated_at":"2026-12-15T02:01:00Z"}"#.into()),
        (200, r#"{"id":"cm-1","revision":2,"updated_at":"2026-12-15T02:02:00Z"}"#.into()),
        (200, r#"{"ok":true}"#.into()),
        (200, r#"{"id":"uuid-9","parent_issue_id":"uuid-1","stage":2}"#.into()),
        (200, r#"{"items":[{"id":"cm-1","content":"hi","author":{"name":"alice"},"created_at":"2026-12-15T02:01:00Z","updated_at":"2026-12-15T02:02:00Z"}],"has_next":false}"#.into()),
    ]);
    let client =
        MulticaTrackerClient::new(base_url, "mul_tok", Some("ws-1".into()), Some("p-1".into()))
            .expect("client");

    let caps = client.capabilities().expect("caps");
    assert!(caps.can_write && caps.can_edit_comment && caps.can_pin_comment);
    assert!(caps.supports_custom_status && caps.supports_parent_child);
    assert_eq!(caps.max_comment_chars, 65_536);
    assert!(!client.has_separate_events_endpoint());

    let created = client
        .create_issue_with_token(&ForgeIssueDraft {
            title: "Child".into(),
            body: "<!-- redwhisk:client_token=tok-9 -->".into(),
            labels: vec!["backend".into()],
            assignees: vec!["user-1".into()],
            parent_issue_ref: Some("uuid-1".into()),
            stage: Some(2),
        })
        .expect("create");
    assert_eq!(created.external_id, "uuid-9");

    let updated = client
        .update_fields("MUL-9", Some("New T"), Some("New B"), Some("1"))
        .expect("update");
    assert_eq!(updated.state, RemoteIssueState::Closed);

    let posted = client
        .post_comment("uuid-9", "hello", Some("idem-1"))
        .expect("post");
    assert_eq!(posted.remote_comment_id, "cm-1");

    let edited = client
        .edit_comment("uuid-9", "cm-1", "edited", Some("1"))
        .expect("edit");
    assert_eq!(edited.remote_rev.as_deref(), Some("2"));

    client.pin_comment("uuid-9", "cm-1").expect("pin");
    client
        .set_parent("uuid-9", "uuid-1", Some(2))
        .expect("set_parent");
    let comments = client.list_comments("uuid-9", None, 1).expect("comments");
    assert_eq!(comments.items.len(), 1);
    assert!(client
        .list_events("uuid-9", 1)
        .expect("events")
        .items
        .is_empty());

    let reqs = handle.join().expect("reqs");
    assert_eq!(header_val(&reqs[0], "idempotency-key"), Some("tok-9"));
    assert_eq!(reqs[0].body["parent_issue_id"], json!("uuid-1"));
    assert_eq!(reqs[0].body["stage"], json!(2));
    assert_eq!(reqs[1].body["expected_revision"], json!("1"));
    assert_eq!(header_val(&reqs[2], "idempotency-key"), Some("idem-1"));
    assert!(reqs[4]
        .first_line
        .starts_with("POST /api/comments/cm-1/pin "));
    assert!(reqs[5].first_line.starts_with("PUT /api/issues/uuid-9 "));
    assert_eq!(reqs[5].body["parent_issue_id"], json!("uuid-1"));
    assert_eq!(reqs[5].body["stage"], json!(2));
}

#[test]
fn maps_http_error_statuses_and_unreachable_port_to_forge_errors() {
    let (base_url, handle) = spawn_sequence_server(vec![
        (401, r#"{"error":"unauthorized"}"#.into()),
        (403, r#"{"error":"forbidden"}"#.into()),
        (404, r#"{"error":"not found"}"#.into()),
        (410, r#"{"error":"gone"}"#.into()),
        (429, r#"{"error":"rate limited"}"#.into()),
    ]);
    let client = MulticaTrackerClient::new(base_url, "mul_tok", None, None).expect("client");

    assert_eq!(client.get_viewer(), Err(ForgeIssueError::Unauthenticated));
    assert_eq!(client.list_workspaces(), Err(ForgeIssueError::Forbidden));
    assert_eq!(client.get_issue("missing"), Err(ForgeIssueError::NotFound));
    assert_eq!(client.get_issue("deleted"), Err(ForgeIssueError::Gone));
    assert_eq!(
        client.list_issues_incremental(None, None, None, None),
        Err(ForgeIssueError::RateLimited)
    );
    let _ = handle.join();

    let dead_listener = TcpListener::bind("127.0.0.1:0").expect("ephemeral");
    let dead_port = dead_listener.local_addr().expect("addr").port();
    drop(dead_listener);
    let offline_client = MulticaTrackerClient::new(
        format!("http://127.0.0.1:{dead_port}"),
        "mul_tok",
        None,
        None,
    )
    .expect("offline client");
    assert_eq!(offline_client.get_viewer(), Err(ForgeIssueError::Offline));
}

#[test]
fn find_issue_by_token_paginates_and_set_state_maps_open_and_closed_reasons() {
    use crate::features::issue::github_issue_mirror::RemoteTargetState;

    let (base_url, handle) = spawn_sequence_server(vec![
        (200, r#"{"items":[{"id":"i1","title":"Other","description":"none","status":"todo"}],"next_cursor":"p2","has_next":true}"#.into()),
        (200, r#"{"items":[{"id":"i2","title":"Match","description":"<!-- redwhisk:client_token=tok-2 -->","status":"todo"}],"has_next":false}"#.into()),
        (200, r#"{"id":"i2","status":"todo"}"#.into()),
        (200, r#"{"id":"i2","status":"cancelled"}"#.into()),
        (200, r#"{"id":"i2","status":"done"}"#.into()),
    ]);
    let client = MulticaTrackerClient::new(base_url, "mul_tok", None, Some("proj-1".into()))
        .expect("client");

    let hit = client
        .find_issue_by_token("tok-2")
        .expect("find")
        .expect("matched on page 2");
    assert_eq!(hit.external_id, "i2");

    client
        .set_state("i2", RemoteTargetState::Open)
        .expect("open");
    client
        .set_state(
            "i2",
            RemoteTargetState::Closed {
                reason: Some("not_planned".into()),
            },
        )
        .expect("cancelled");
    client
        .set_state("i2", RemoteTargetState::Closed { reason: None })
        .expect("done");

    let reqs = handle.join().expect("reqs");
    assert!(reqs[1].first_line.contains("cursor=p2"));
    assert_eq!(reqs[2].body["status"], json!("todo"));
    assert_eq!(reqs[3].body["status"], json!("cancelled"));
    assert_eq!(reqs[4].body["status"], json!("done"));
}

#[test]
fn parses_multica_created_at_separately_from_updated_at() {
    let (base_url, handle) = spawn_sequence_server(vec![(
        200,
        r#"{"items":[{"id":"uuid-ts","identifier":"MUL-7","title":"TS","description":"Desc","status":"todo","created_at":"2026-12-01T00:00:00Z","updated_at":"2026-12-15T01:00:00Z"},{"id":"uuid-missing","title":"Missing","status":"todo","created_at":"bad","updated_at":0}],"has_next":false}"#.into(),
    )]);
    let client =
        MulticaTrackerClient::new(base_url, "mul_tok", None, Some("p-1".into())).expect("client");

    let page = client
        .list_issues_incremental(None, None, None, Some(10))
        .expect("issues");
    assert_eq!(page.issues[0].created_at, 1_796_083_200_000);
    assert_eq!(page.issues[0].updated_at, 1_797_296_400_000);
    assert_eq!(page.issues[1].created_at, 0);
    assert_eq!(page.issues[1].updated_at, 0);
    let _ = handle.join();
}
