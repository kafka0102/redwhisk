use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};

pub(super) struct MockRouter {
    pub(super) base_url: String,
    addr: SocketAddr,
    stop: Arc<AtomicBool>,
    reqs: Arc<Mutex<Vec<(String, String)>>>,
    handle: Option<JoinHandle<()>>,
}

impl MockRouter {
    pub(super) fn start(
        mut route: impl FnMut(&str, &str) -> (u16, String) + Send + 'static,
    ) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock");
        let addr = listener.local_addr().expect("addr");
        let stop = Arc::new(AtomicBool::new(false));
        let reqs = Arc::new(Mutex::new(Vec::new()));
        let (stop_bg, reqs_bg) = (Arc::clone(&stop), Arc::clone(&reqs));
        let handle = thread::spawn(move || {
            while let Ok((mut stream, _)) = listener.accept() {
                if stop_bg.load(Ordering::Acquire) {
                    break;
                }
                let mut buf = Vec::new();
                let mut tmp = [0u8; 4096];
                let mut expected: Option<usize> = None;
                while !expected.is_some_and(|t| buf.len() >= t) {
                    let n = stream.read(&mut tmp).unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                    if expected.is_none() {
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            let hdr = String::from_utf8_lossy(&buf[..pos]);
                            let len = hdr
                                .lines()
                                .find_map(|l| {
                                    let (k, v) = l.split_once(':')?;
                                    k.eq_ignore_ascii_case("Content-Length")
                                        .then(|| v.trim().parse::<usize>().ok())
                                        .flatten()
                                })
                                .unwrap_or(0);
                            expected = Some(pos + 4 + len);
                        }
                    }
                }
                let raw = String::from_utf8_lossy(&buf).into_owned();
                let (head, body) = raw.split_once("\r\n\r\n").unwrap_or((&raw, ""));
                let line = head.lines().next().unwrap_or("").to_string();
                reqs_bg
                    .lock()
                    .unwrap()
                    .push((line.clone(), body.to_string()));
                let (status, resp) = route(&line, body);
                let reply = format!(
                    "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp}",
                    resp.len()
                );
                let _ = stream.write_all(reply.as_bytes());
            }
        });
        Self {
            base_url: format!("http://{addr}"),
            addr,
            stop,
            reqs,
            handle: Some(handle),
        }
    }

    pub(super) fn captured(&self) -> Vec<(String, String)> {
        self.reqs.lock().unwrap().clone()
    }
}

impl Drop for MockRouter {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        let _ = TcpStream::connect(self.addr);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

pub(super) fn multica_e2e_router() -> MockRouter {
    MockRouter::start(|line, _| {
        if line.starts_with("GET /api/issues?") && line.contains("cursor=cur-2") {
            (
                200,
                r#"{"items":[],"next_cursor":"cur-3","has_next":false}"#.into(),
            )
        } else if line.starts_with("GET /api/issues?") {
            (200, r#"{"items":[{"id":"uuid-12","identifier":"MUL-12","title":"Multica E2E","description":"Desc","status":"todo","updated_at":"2026-12-15T01:00:00Z"}],"next_cursor":"cur-2","has_next":true}"#.into())
        } else if line.starts_with("GET /api/issues/") && line.contains("/comments") {
            (200, r#"{"items":[],"has_next":false}"#.into())
        } else if line.starts_with("POST /api/issues/") && line.contains("/comments") {
            (
                201,
                r#"{"id":"cm-card-1","updated_at":"2026-12-15T01:02:00Z"}"#.into(),
            )
        } else if line.starts_with("POST /api/comments/cm-card-1/pin") {
            (200, r#"{"ok":true}"#.into())
        } else if line.starts_with("PUT /api/comments/cm-card-1") {
            (
                200,
                r#"{"id":"cm-card-1","updated_at":"2026-12-15T01:03:00Z"}"#.into(),
            )
        } else if line.starts_with("POST /api/issues ") {
            (201, r#"{"id":"uuid-redline","identifier":"MUL-99","title":"Redline1","description":"B","status":"todo"}"#.into())
        } else {
            (200, r#"{"id":"uuid-12","status":"in_progress"}"#.into())
        }
    })
}

pub(super) fn child_parent_e2e_router() -> MockRouter {
    let seq = AtomicUsize::new(0);
    MockRouter::start(move |line, _| {
        if line.starts_with("GET /api/issues?") {
            (200, r#"{"items":[],"has_next":false}"#.into())
        } else if line.starts_with("POST /api/issues ") {
            let n = seq.fetch_add(1, Ordering::Relaxed) + 1;
            (
                201,
                format!(
                    r#"{{"id":"uuid-child-{n}","identifier":"MUL-7{n}","title":"C{n}","description":"d","status":"todo"}}"#
                ),
            )
        } else {
            (
                200,
                r#"{"id":"uuid-child-1","parent_issue_id":"uuid-parent","stage":0}"#.into(),
            )
        }
    })
}
