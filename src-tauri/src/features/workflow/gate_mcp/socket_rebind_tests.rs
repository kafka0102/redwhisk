use std::cell::Cell;
use std::fs;
use std::io::ErrorKind;
use std::os::unix::net::UnixListener;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use super::protocol::{GateMcpMode, GateSubmissionOutcome, GateSubmissionPayload};
use super::socket::{
    bind_unix_listener_with_probe, send_gate_request, workflow_gate_socket_path, GateSocketAction,
    GateSocketRequest, WorkflowGateSocketServer,
};

#[test]
fn socket_rebind_retries_transient_busy_socket_until_probe_reports_stale() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let sock_path = workflow_gate_socket_path(tmp.path());
    let listener = UnixListener::bind(&sock_path).expect("bind initial listener");
    drop(listener);
    assert!(sock_path.exists());

    let probes = Cell::new(0usize);
    let rebound = bind_unix_listener_with_probe(&sock_path, 4, Duration::from_millis(1), |_| {
        let next = probes.get() + 1;
        probes.set(next);
        next < 3
    })
    .expect("rebind succeeds once transient probe turns false");

    drop(rebound);
    assert_eq!(probes.get(), 3);
}

#[test]
fn socket_rebind_preserves_active_listener_when_retries_exhausted() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let sock_path = workflow_gate_socket_path(tmp.path());
    let _active = UnixListener::bind(&sock_path).expect("bind active listener");

    let probes = Cell::new(0usize);
    let err = bind_unix_listener_with_probe(&sock_path, 2, Duration::from_millis(1), |_| {
        probes.set(probes.get() + 1);
        true
    })
    .expect_err("must fail when listener remains active after all retries");

    assert_eq!(err.kind(), ErrorKind::AddrInUse);
    assert_eq!(probes.get(), 3);
    assert!(sock_path.exists());
}

#[test]
fn socket_rebind_does_not_retry_non_addr_in_use_errors() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let missing_parent_sock = tmp.path().join("missing-dir").join("workflow-gate.sock");

    let probes = Cell::new(0usize);
    let err =
        bind_unix_listener_with_probe(&missing_parent_sock, 4, Duration::from_millis(1), |_| {
            probes.set(probes.get() + 1);
            false
        })
        .expect_err("missing parent dir must fail immediately");

    assert_eq!(err.kind(), ErrorKind::NotFound);
    assert_eq!(probes.get(), 0);
}

#[test]
fn socket_server_rebinds_after_delayed_listener_drop() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let sock_path = workflow_gate_socket_path(tmp.path());
    let listener = UnixListener::bind(&sock_path).expect("bind first");
    let (tx, rx) = mpsc::channel();

    let dropper = thread::spawn(move || {
        let _keep_fd_briefly = listener;
        let _ = tx.send(());
        thread::sleep(Duration::from_millis(30));
    });
    rx.recv().expect("thread started");

    // Simulate concurrent FD hold briefly after bind sees AddrInUse; remove_file + drop resolves on retry.
    let _ = fs::remove_file(&sock_path);
    let blocker = UnixListener::bind(&sock_path).expect("bind transient blocker");
    let blocker_dropper = thread::spawn(move || {
        thread::sleep(Duration::from_millis(25));
        drop(blocker);
    });

    let server =
        WorkflowGateSocketServer::bind_with_handler(&sock_path, "tok-rebind".into(), |_| {
            GateSubmissionOutcome {
                accepted: true,
                error_code: None,
                message: Some("rebound".to_string()),
                data: None,
            }
        })
        .expect("server should rebind after transient listener drops");

    blocker_dropper.join().expect("blocker join");
    dropper.join().expect("dropper join");

    let resp = send_gate_request(
        server.path(),
        &GateSocketRequest {
            token: "tok-rebind".to_string(),
            mode: GateMcpMode::Node,
            run_id: 1,
            node_id: "rebind-node".to_string(),
            attempt: 1,
            member_id: None,
            action: GateSocketAction::SubmitGateResult(GateSubmissionPayload {
                decision: "pass".to_string(),
                summary: "ok".to_string(),
                action_required: None,
                artifacts: vec![],
                findings: vec![],
                blocking: vec![],
            }),
        },
        Duration::from_secs(2),
    )
    .expect("rebound server handles request");
    assert!(resp.accepted);
    assert_eq!(resp.message.as_deref(), Some("rebound"));
}
