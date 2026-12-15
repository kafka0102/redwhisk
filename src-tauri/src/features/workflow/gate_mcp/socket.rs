use std::fs;
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::net::Shutdown;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::features::workflow::engine::sanitize::{sanitize_event_payload, sanitize_text};

pub use super::directive_tools::{
    DirectiveCompleteArgs, DirectiveCreateChildIssueArgs, DirectiveDispatchMemberArgs,
    DirectiveProposePlanRevisionArgs,
};
use super::protocol::{GateMcpMode, GateSubmissionOutcome, GateSubmissionPayload};

pub const WORKFLOW_GATE_SOCKET_FILE_NAME: &str = "workflow-gate.sock";
const MAX_SOCKET_LINE_BYTES: u64 = 262_144;
const SOCKET_IO_TIMEOUT: Duration = Duration::from_secs(5);
const ACCEPT_POLL_INTERVAL: Duration = Duration::from_millis(10);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GateSocketIdentity {
    pub dev: u64,
    pub ino: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "tool", content = "args", rename_all = "snake_case")]
pub enum GateSocketAction {
    SubmitGateResult(GateSubmissionPayload),
    GetRunStatus,
    CreateChildIssue(DirectiveCreateChildIssueArgs),
    ProposePlanRevision(DirectiveProposePlanRevisionArgs),
    DispatchMemberDirective(DirectiveDispatchMemberArgs),
    CompleteDirective(DirectiveCompleteArgs),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GateSocketRequest {
    pub token: String,
    #[serde(default)]
    pub mode: GateMcpMode,
    pub run_id: i64,
    pub node_id: String,
    pub attempt: i64,
    #[serde(default)]
    pub member_id: Option<i64>,
    pub action: GateSocketAction,
}

pub fn workflow_gate_socket_path(data_dir: &Path) -> PathBuf {
    data_dir.join(WORKFLOW_GATE_SOCKET_FILE_NAME)
}

pub fn socket_file_identity(path: &Path) -> Option<GateSocketIdentity> {
    let meta = fs::symlink_metadata(path).ok()?;
    Some(GateSocketIdentity {
        dev: meta.dev(),
        ino: meta.ino(),
    })
}

pub fn remove_owned_socket_file(path: &Path, expected: Option<GateSocketIdentity>) -> bool {
    let Some(expected) = expected else {
        return false;
    };
    if socket_file_identity(path) != Some(expected) {
        return false;
    }
    fs::remove_file(path).is_ok()
}

pub struct WorkflowGateSocketServer {
    path: PathBuf,
    identity: Option<GateSocketIdentity>,
    stop_flag: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
}

impl WorkflowGateSocketServer {
    pub fn bind_with_handler<F>(
        path: &Path,
        expected_token: String,
        handler: F,
    ) -> Result<Self, String>
    where
        F: Fn(GateSocketRequest) -> GateSubmissionOutcome + Send + Sync + 'static,
    {
        if expected_token.trim().is_empty() {
            return Err("gate token must not be empty".to_string());
        }
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|err| format!("failed to create socket parent dir: {err}"))?;
        }
        let listener = bind_unix_listener(path)
            .map_err(|err| format!("failed to bind workflow gate socket: {err}"))?;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))
            .map_err(|err| format!("failed to set socket permissions: {err}"))?;
        listener
            .set_nonblocking(true)
            .map_err(|err| format!("failed to configure nonblocking listener: {err}"))?;
        let identity = socket_file_identity(path);
        let stop_flag = Arc::new(AtomicBool::new(false));
        let loop_stop = Arc::clone(&stop_flag);
        let handler = Arc::new(handler);
        let worker = thread::spawn(move || {
            serve_connections(listener, expected_token, handler, loop_stop);
        });
        Ok(Self {
            path: path.to_path_buf(),
            identity,
            stop_flag,
            worker: Some(worker),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for WorkflowGateSocketServer {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        if let Some(handle) = self.worker.take() {
            let _ = handle.join();
        }
        let _ = remove_owned_socket_file(&self.path, self.identity);
    }
}

pub fn send_gate_request(
    socket_path: &Path,
    request: &GateSocketRequest,
    timeout: Duration,
) -> Result<GateSubmissionOutcome, String> {
    let mut stream = UnixStream::connect(socket_path)
        .map_err(|err| format!("failed to connect gate socket: {err}"))?;
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    let encoded = serde_json::to_string(request)
        .map_err(|err| format!("failed to encode gate request: {err}"))?;
    stream
        .write_all(encoded.as_bytes())
        .and_then(|_| stream.write_all(b"\n"))
        .and_then(|_| stream.flush())
        .map_err(|err| format!("failed to write gate request: {err}"))?;
    let mut reader = BufReader::new(&stream);
    let mut line = String::new();
    let read_bytes = reader
        .read_line(&mut line)
        .map_err(|err| format!("failed to read gate response: {err}"))?;
    if read_bytes == 0 || line.trim().is_empty() {
        return Err("gate socket closed before response".to_string());
    }
    serde_json::from_str(line.trim())
        .map_err(|err| format!("invalid gate socket response JSON: {err}"))
}

fn bind_unix_listener(path: &Path) -> std::io::Result<UnixListener> {
    match UnixListener::bind(path) {
        Ok(listener) => Ok(listener),
        Err(error) if error.kind() == ErrorKind::AddrInUse && !socket_is_listening(path) => {
            fs::remove_file(path)?;
            UnixListener::bind(path)
        }
        Err(error) => Err(error),
    }
}

fn socket_is_listening(path: &Path) -> bool {
    match UnixStream::connect(path) {
        Ok(stream) => {
            let _ = stream.shutdown(Shutdown::Both);
            true
        }
        Err(error) if error.kind() == ErrorKind::ConnectionRefused => false,
        Err(_) => true,
    }
}

fn serve_connections<F>(
    listener: UnixListener,
    expected_token: String,
    handler: Arc<F>,
    stop_flag: Arc<AtomicBool>,
) where
    F: Fn(GateSocketRequest) -> GateSubmissionOutcome + Send + Sync + 'static,
{
    while !stop_flag.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((stream, _)) => handle_client_stream(stream, &expected_token, handler.as_ref()),
            Err(error) if error.kind() == ErrorKind::WouldBlock => {
                thread::sleep(ACCEPT_POLL_INTERVAL);
            }
            Err(_) => {
                thread::sleep(ACCEPT_POLL_INTERVAL);
            }
        }
    }
}

fn action_matches_mode(mode: GateMcpMode, action: &GateSocketAction) -> bool {
    match mode {
        GateMcpMode::Node => matches!(action, GateSocketAction::SubmitGateResult(_)),
        GateMcpMode::Directive => !matches!(action, GateSocketAction::SubmitGateResult(_)),
    }
}

fn sanitize_outcome(mut outcome: GateSubmissionOutcome) -> GateSubmissionOutcome {
    outcome.message = outcome.message.map(|m| sanitize_text(&m));
    outcome.data = outcome.data.map(sanitize_event_payload);
    outcome
}

fn err_outcome(code: &str, message: String) -> GateSubmissionOutcome {
    GateSubmissionOutcome {
        accepted: false,
        error_code: Some(code.to_string()),
        message: Some(message),
        data: None,
    }
}

fn handle_client_stream<F>(mut stream: UnixStream, expected_token: &str, handler: &F)
where
    F: Fn(GateSocketRequest) -> GateSubmissionOutcome,
{
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(SOCKET_IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(SOCKET_IO_TIMEOUT));

    let mut line = String::new();
    let read_res = {
        let mut reader = BufReader::new((&stream).take(MAX_SOCKET_LINE_BYTES));
        reader.read_line(&mut line)
    };
    let outcome = match read_res {
        Err(error) => err_outcome("ioError", format!("failed to read socket request: {error}")),
        Ok(0) => err_outcome("invalidRequest", "empty socket request".to_string()),
        Ok(_) => match serde_json::from_str::<GateSocketRequest>(line.trim()) {
            Err(error) => err_outcome(
                "invalidRequest",
                format!("invalid gate request JSON: {error}"),
            ),
            Ok(req) if req.token != expected_token => {
                err_outcome("invalidToken", "invalid workflow gate token".to_string())
            }
            Ok(req) if req.run_id <= 0 || req.node_id.trim().is_empty() || req.attempt <= 0 => {
                err_outcome(
                    "invalidTarget",
                    "invalid workflow runId, nodeId, or attempt".to_string(),
                )
            }
            Ok(req) if !action_matches_mode(req.mode, &req.action) => err_outcome(
                "modeMismatch",
                format!("action is not allowed in {} mode", req.mode.as_str()),
            ),
            Ok(req) => sanitize_outcome(handler(req)),
        },
    };
    if let Ok(encoded) = serde_json::to_string(&outcome) {
        let _ = stream.write_all(encoded.as_bytes());
        let _ = stream.write_all(b"\n");
        let _ = stream.flush();
    }
}
