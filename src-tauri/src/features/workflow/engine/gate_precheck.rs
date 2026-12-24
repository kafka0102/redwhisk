use std::fs;
use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crate::agent::command_detector::resolve_interactive_shell_path;
use crate::git::command::run_git;
use crate::types::errors::CommandError;
use crate::types::workflow::{WorkflowGateEvidenceMode, WorkflowNodeType};
use crate::types::workflow_run::{WorkflowRunDetail, WorkflowRunNodeStatus};

use super::runtime_support::validation_err;
use super::sanitize::sanitize_text;

pub(super) const PRECHECK_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_DIRTY_PATHS: usize = 5;
const MAX_OUTPUT_BYTES: usize = 4 * 1024;
const MAX_SUMMARY_BYTES: usize = 400;
const POLL_INTERVAL: Duration = Duration::from_millis(20);
const KILL_GRACE_STEPS: usize = 4;
const KILL_GRACE_STEP: Duration = Duration::from_millis(50);

const PROBE_SCRIPT_REDWHISK: &str = ".redwhisk/check-gate-evidence.sh";
const PROBE_SCRIPT_DEFAULT: &str = "scripts/check-final-tree-gate-evidence.sh";

pub(super) fn should_run_gate_evidence_precheck(detail: &WorkflowRunDetail, node_id: &str) -> bool {
    let Some(node_cfg) = detail
        .run
        .snapshot
        .execution
        .workflow
        .nodes
        .iter()
        .find(|n| n.id == node_id)
    else {
        return false;
    };
    match node_cfg.gate_evidence_mode {
        WorkflowGateEvidenceMode::Disabled => false,
        WorkflowGateEvidenceMode::Required => true,
        WorkflowGateEvidenceMode::Auto => {
            if node_cfg.node_type != WorkflowNodeType::Agent {
                return false;
            }
            let has_active_reject_source = detail.nodes.iter().any(|n| {
                n.status != WorkflowRunNodeStatus::Skipped
                    && n.reject_to_node_id.as_deref() == Some(node_id)
            });
            let has_custom_command = node_cfg
                .pre_submit_check_command
                .as_deref()
                .map(str::trim)
                .is_some_and(|cmd| !cmd.is_empty());
            has_active_reject_source || has_custom_command
        }
    }
}

pub(super) fn run_gate_evidence_precheck(
    detail: &WorkflowRunDetail,
    node_id: &str,
) -> Result<(), CommandError> {
    run_gate_evidence_precheck_with_timeout(detail, node_id, PRECHECK_TIMEOUT)
}

pub(super) fn run_gate_evidence_precheck_with_timeout(
    detail: &WorkflowRunDetail,
    node_id: &str,
    timeout: Duration,
) -> Result<(), CommandError> {
    if !should_run_gate_evidence_precheck(detail, node_id) {
        return Ok(());
    }
    let Some(ws_raw) = detail.run.workspace_path.as_deref().map(str::trim) else {
        return Ok(());
    };
    let ws_path = Path::new(ws_raw);
    if !ws_path.is_dir() {
        return Ok(());
    }

    if let Ok(status_out) = run_git(ws_path, &["status", "--porcelain"]) {
        let dirty_lines: Vec<&str> = status_out
            .lines()
            .filter(|line| !line.trim().is_empty())
            .collect();
        if !dirty_lines.is_empty() {
            let preview: Vec<String> = dirty_lines
                .iter()
                .take(MAX_DIRTY_PATHS)
                .map(|line| {
                    let rel = parse_porcelain_path(line);
                    sanitize_relative_output(rel, ws_path)
                })
                .collect();
            let suffix = if dirty_lines.len() > MAX_DIRTY_PATHS {
                format!(" (+{} more)", dirty_lines.len() - MAX_DIRTY_PATHS)
            } else {
                String::new()
            };
            let msg = format!(
                "Workspace has uncommitted or untracked changes: {}{suffix}. Commit or clean changes before submitting pass.",
                preview.join(", ")
            );
            return Err(validation_err("gateEvidenceDirtyWorkspace", &msg));
        }
    }

    let node_cfg = detail
        .run
        .snapshot
        .execution
        .workflow
        .nodes
        .iter()
        .find(|n| n.id == node_id);
    let custom_cmd = node_cfg
        .and_then(|n| n.pre_submit_check_command.as_deref())
        .map(str::trim)
        .filter(|cmd| !cmd.is_empty());

    let (mut cmd, label) = if let Some(raw_cmd) = custom_cmd {
        let mut command = Command::new("sh");
        command.args(["-lc", raw_cmd]);
        (command, "preSubmitCheckCommand".to_string())
    } else if ws_path.join(PROBE_SCRIPT_REDWHISK).is_file() {
        let mut command = Command::new("bash");
        command.arg(PROBE_SCRIPT_REDWHISK);
        (command, PROBE_SCRIPT_REDWHISK.to_string())
    } else if ws_path.join(PROBE_SCRIPT_DEFAULT).is_file() {
        let mut command = Command::new("bash");
        command.arg(PROBE_SCRIPT_DEFAULT);
        (command, PROBE_SCRIPT_DEFAULT.to_string())
    } else {
        return Ok(());
    };

    cmd.current_dir(ws_path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(interactive_path) = resolve_interactive_shell_path() {
        cmd.env("PATH", interactive_path);
    }
    if let Some(base_sha) = detail.run.snapshot.base_commit_sha.as_deref() {
        cmd.env("REDWHISK_RUN_BASE_SHA", base_sha);
    } else {
        cmd.env_remove("REDWHISK_RUN_BASE_SHA");
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }

    let mut child = cmd.spawn().map_err(|err| {
        let detail_msg = sanitize_relative_output(&err.to_string(), ws_path);
        validation_err(
            "gateEvidenceCheckFailed",
            &format!("Gate evidence check ({label}) failed to start: {detail_msg}"),
        )
    })?;
    let pid = child.id();
    let stdout_reader = spawn_limited_reader(child.stdout.take());
    let stderr_reader = spawn_limited_reader(child.stderr.take());
    let started = Instant::now();

    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let output = collect_concise_output(stdout_reader, stderr_reader, ws_path);
                if status.success() {
                    return Ok(());
                }
                let code = status.code().unwrap_or(-1);
                let msg = if output.is_empty() {
                    format!("Gate evidence check ({label}) exited with code {code}.")
                } else {
                    format!("Gate evidence check ({label}) exited with code {code}: {output}")
                };
                return Err(validation_err("gateEvidenceCheckFailed", &msg));
            }
            Ok(None) => {
                if started.elapsed() >= timeout {
                    kill_process_group(pid, &mut child);
                    let output = collect_concise_output(stdout_reader, stderr_reader, ws_path);
                    let msg = if output.is_empty() {
                        format!(
                            "Gate evidence check ({label}) timed out after {}ms.",
                            timeout.as_millis()
                        )
                    } else {
                        format!(
                            "Gate evidence check ({label}) timed out after {}ms: {output}",
                            timeout.as_millis()
                        )
                    };
                    return Err(validation_err("gateEvidenceCheckFailed", &msg));
                }
                thread::sleep(POLL_INTERVAL);
            }
            Err(err) => {
                kill_process_group(pid, &mut child);
                let _ = collect_concise_output(stdout_reader, stderr_reader, ws_path);
                let detail_msg = sanitize_relative_output(&err.to_string(), ws_path);
                return Err(validation_err(
                    "gateEvidenceCheckFailed",
                    &format!("Gate evidence check ({label}) monitoring failed: {detail_msg}"),
                ));
            }
        }
    }
}

fn spawn_limited_reader<R: Read + Send + 'static>(stream: Option<R>) -> JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let Some(mut reader) = stream else {
            return Vec::new();
        };
        let mut captured = Vec::new();
        let mut buf = [0u8; 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if captured.len() < MAX_OUTPUT_BYTES {
                        let remaining = MAX_OUTPUT_BYTES - captured.len();
                        captured.extend_from_slice(&buf[..n.min(remaining)]);
                    }
                }
            }
        }
        captured
    })
}

pub(super) fn parse_porcelain_path(line: &str) -> &str {
    line.get(3..).unwrap_or(line).trim()
}

pub(super) fn join_reader_output(handle: JoinHandle<Vec<u8>>) -> Vec<u8> {
    handle.join().unwrap_or_default()
}

fn collect_concise_output(
    stdout: JoinHandle<Vec<u8>>,
    stderr: JoinHandle<Vec<u8>>,
    ws_path: &Path,
) -> String {
    let out_bytes = join_reader_output(stdout);
    let err_bytes = join_reader_output(stderr);
    let err = String::from_utf8_lossy(&err_bytes);
    let out = String::from_utf8_lossy(&out_bytes);
    let raw = if !err.trim().is_empty() {
        err.trim()
    } else {
        out.trim()
    };
    if raw.is_empty() {
        return String::new();
    }
    let clean = sanitize_relative_output(raw, ws_path);
    truncate_utf8_bytes(&clean, MAX_SUMMARY_BYTES)
}

pub(super) fn sanitize_relative_output(raw: &str, ws_path: &Path) -> String {
    let mut text = raw.replace('\r', " ").replace('\n', " ");
    let mut prefixes = Vec::with_capacity(2);
    if let Ok(canonical) = fs::canonicalize(ws_path) {
        let canon = canonical
            .to_string_lossy()
            .trim_end_matches('/')
            .to_string();
        if !canon.is_empty() {
            prefixes.push(canon);
        }
    }
    let raw_trimmed = ws_path.to_string_lossy().trim_end_matches('/').to_string();
    if !raw_trimmed.is_empty() {
        prefixes.push(raw_trimmed);
    }
    // Replace longer prefix first so "/var/..." cannot corrupt "/private/var/..." on macOS.
    prefixes.sort_by_key(|p| std::cmp::Reverse(p.len()));
    for prefix in prefixes {
        text = text.replace(&format!("{prefix}/"), "");
        text = text.replace(&prefix, ".");
    }
    sanitize_text(text.trim())
}

fn truncate_utf8_bytes(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_string();
    }
    text.char_indices()
        .take_while(|(idx, ch)| idx + ch.len_utf8() <= max_bytes)
        .map(|(_, ch)| ch)
        .collect()
}

fn kill_process_group(pid: u32, child: &mut Child) {
    #[cfg(unix)]
    if pid > 0 {
        let pgid = format!("-{pid}");
        let _ = Command::new("kill")
            .args(["-TERM", "--", &pgid])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        for _ in 0..KILL_GRACE_STEPS {
            if matches!(child.try_wait(), Ok(Some(_))) {
                break;
            }
            thread::sleep(KILL_GRACE_STEP);
        }
        let _ = Command::new("kill")
            .args(["-KILL", "--", &pgid])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(not(unix))]
    {
        let _ = child.kill();
    }
    let _ = child.wait();
}
