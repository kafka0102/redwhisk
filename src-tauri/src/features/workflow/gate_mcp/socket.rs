use std::fs;
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::net::Shutdown;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
#[cfg(test)]
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::features::workflow::engine::sanitize::{sanitize_event_payload, sanitize_text};

pub use super::directive_tools::{
    DirectiveCompleteArgs, DirectiveCreateChildIssueArgs, DirectiveDispatchMemberArgs,
    DirectiveProposePlanRevisionArgs, DirectiveRerunWorkflowNodeArgs,
};
use super::protocol::{GateMcpMode, GateSubmissionOutcome, GateSubmissionPayload};

pub const WORKFLOW_GATE_SOCKET_FILE_NAME: &str = "workflow-gate.sock";
const MAX_SOCKET_LINE_BYTES: u64 = 262_144;
const SOCKET_IO_TIMEOUT: Duration = Duration::from_secs(15);
const STALE_SOCKET_REBIND_RETRIES: usize = 6;
const STALE_SOCKET_REBIND_DELAY: Duration = Duration::from_millis(15);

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
    RerunWorkflowNode(DirectiveRerunWorkflowNodeArgs),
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
    #[cfg(test)]
    accept_loops: Arc<AtomicUsize>,
    #[cfg(test)]
    handled_streams: Arc<AtomicUsize>,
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
        let identity = socket_file_identity(path);
        let stop_flag = Arc::new(AtomicBool::new(false));
        let loop_stop = Arc::clone(&stop_flag);
        let handler = Arc::new(handler);
        #[cfg(test)]
        let accept_loops = Arc::new(AtomicUsize::new(0));
        #[cfg(test)]
        let loop_accept_loops = Arc::clone(&accept_loops);
        #[cfg(test)]
        let handled_streams = Arc::new(AtomicUsize::new(0));
        #[cfg(test)]
        let loop_handled_streams = Arc::clone(&handled_streams);
        let worker = thread::spawn(move || {
            serve_connections(
                listener,
                expected_token,
                handler,
                loop_stop,
                #[cfg(test)]
                loop_accept_loops,
                #[cfg(test)]
                loop_handled_streams,
            );
        });
        Ok(Self {
            path: path.to_path_buf(),
            identity,
            stop_flag,
            worker: Some(worker),
            #[cfg(test)]
            accept_loops,
            #[cfg(test)]
            handled_streams,
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    #[cfg(test)]
    pub(crate) fn accept_loops_for_test(&self) -> usize {
        self.accept_loops.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    pub(crate) fn handled_streams_handle_for_test(&self) -> Arc<AtomicUsize> {
        Arc::clone(&self.handled_streams)
    }
}

impl Drop for WorkflowGateSocketServer {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        let owns_socket =
            self.identity.is_some() && socket_file_identity(&self.path) == self.identity;
        if owns_socket {
            let wake_result = UnixStream::connect(&self.path);
            if wake_result.is_ok()
                || matches!(
                    wake_result,
                    Err(ref err) if err.kind() == ErrorKind::ConnectionRefused
                )
            {
                if let Some(handle) = self.worker.take() {
                    let _ = handle.join();
                }
            }
            let _ = remove_owned_socket_file(&self.path, self.identity);
        }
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
    bind_unix_listener_with_probe(
        path,
        STALE_SOCKET_REBIND_RETRIES,
        STALE_SOCKET_REBIND_DELAY,
        socket_is_listening,
    )
}

pub(super) fn bind_unix_listener_with_probe<F>(
    path: &Path,
    max_retries: usize,
    retry_delay: Duration,
    mut is_listening: F,
) -> std::io::Result<UnixListener>
where
    F: FnMut(&Path) -> bool,
{
    match UnixListener::bind(path) {
        Ok(listener) => Ok(listener),
        Err(error) if error.kind() != ErrorKind::AddrInUse => Err(error),
        Err(error) => {
            for attempt in 0..=max_retries {
                if !is_listening(path) {
                    fs::remove_file(path)?;
                    return UnixListener::bind(path);
                }
                if attempt < max_retries {
                    thread::sleep(retry_delay);
                }
            }
            Err(error)
        }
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
    #[cfg(test)] accept_loops: Arc<AtomicUsize>,
    #[cfg(test)] handled_streams: Arc<AtomicUsize>,
) where
    F: Fn(GateSocketRequest) -> GateSubmissionOutcome + Send + Sync + 'static,
{
    while !stop_flag.load(Ordering::SeqCst) {
        #[cfg(test)]
        accept_loops.fetch_add(1, Ordering::SeqCst);
        let stream = match listener.accept() {
            Ok((stream, _)) => stream,
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(_) => break,
        };
        if stop_flag.load(Ordering::SeqCst) {
            break;
        }
        #[cfg(test)]
        handled_streams.fetch_add(1, Ordering::SeqCst);
        handle_client_stream(stream, &expected_token, handler.as_ref());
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
