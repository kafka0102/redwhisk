//! Agent Session TUI 终端 I/O（对齐 project terminal transport，热路径尽量不碰 DB）。

use std::path::Path;

use base64::{engine::general_purpose::STANDARD, Engine as _};

use crate::agent::archive_log_read::{read_archive_snapshot_with_meta, ARCHIVE_LOG_READ_MAX_BYTES};
use crate::agent::pty_session_manager::{read_terminal_snapshot_with_meta, PtySessionManager};
use crate::types::agent_session_terminal::{
    ReadAgentSessionTerminalInput, ReadAgentSessionTerminalResult, ResizeAgentSessionTerminalInput,
    RestoreAgentSessionTerminalInput, RestoreAgentSessionTerminalResult,
    SubscribeAgentSessionTerminalOutputInput, WriteAgentSessionTerminalInput,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

use super::service::{inactive_terminal_error, AgentSessionService};
use crate::types::agent_session::AgentSessionRecord;

const DEFAULT_LIVE_TERMINAL_MAX_BYTES: usize = 32_768;

/// 缺省读当前会话日志。`runtimeReplay` 只读完成后留下的副本，缺失时为空，不退回归档。
fn terminal_snapshot_path(session: &AgentSessionRecord, source: Option<&str>) -> Option<String> {
    if source == Some("runtimeReplay") {
        return session
            .runtime_log_path
            .as_deref()
            .map(str::trim)
            .filter(|path| !path.is_empty())
            .map(str::to_string);
    }
    Some(session.log_path.clone())
}

fn infer_disk_data_dir(connection: &rusqlite::Connection) -> Option<&Path> {
    connection
        .path()
        .filter(|path| !path.is_empty())
        .and_then(|path| Path::new(path).parent())
}

fn is_archive_snapshot_path(data_dir: Option<&Path>, path: &str) -> bool {
    if let Some(dir) = data_dir {
        return super::log_path::is_archived_issue_log_path(dir, path);
    }
    if path.trim().is_empty() {
        return false;
    }
    let target = Path::new(path);
    if target
        .components()
        .any(|component| matches!(component, std::path::Component::ParentDir))
        || path.split(['/', '\\']).any(|segment| segment == "..")
    {
        return false;
    }
    let segments: Vec<&str> = path
        .split(['/', '\\'])
        .filter(|segment| !segment.is_empty())
        .collect();
    segments
        .windows(2)
        .any(|pair| pair[0] == "session-logs" && pair[1] == "archive")
}

impl AgentSessionService<'_> {
    /// 热路径：仅内存 PTY，不打开 SQLite。
    pub fn write_agent_session_terminal(
        input: WriteAgentSessionTerminalInput,
        pty_sessions: &PtySessionManager,
    ) -> Result<(), CommandError> {
        if input.data.is_empty() {
            return Ok(());
        }
        if !pty_sessions.contains(input.session_id) {
            return Err(inactive_terminal_error("session not found".to_string()));
        }
        pty_sessions
            .write_input(input.session_id, &input.data)
            .map_err(inactive_terminal_error)
    }

    /// 热路径：仅内存 PTY。
    pub fn resize_agent_session_terminal(
        input: ResizeAgentSessionTerminalInput,
        pty_sessions: &PtySessionManager,
    ) -> Result<(), CommandError> {
        if !pty_sessions.contains(input.session_id) {
            return Err(inactive_terminal_error("session not found".to_string()));
        }
        pty_sessions
            .resize(input.session_id, input.rows, input.cols)
            .map_err(inactive_terminal_error)
    }

    /// 热路径：restore 只读内存 ring buffer，并在传递 `sinceSequence` 时返回精确字节增量。
    pub fn restore_agent_session_terminal(
        input: RestoreAgentSessionTerminalInput,
        pty_sessions: &PtySessionManager,
    ) -> Result<RestoreAgentSessionTerminalResult, CommandError> {
        if !pty_sessions.contains(input.session_id) {
            return Ok(RestoreAgentSessionTerminalResult {
                session_id: input.session_id,
                sequence: 0,
                chunks: Vec::new(),
                is_complete: false,
                is_active: false,
                delta_base64: None,
            });
        }

        match pty_sessions.restore_delta(input.session_id, input.since_sequence) {
            Ok(delta) => Ok(RestoreAgentSessionTerminalResult {
                session_id: delta.session_id,
                sequence: delta.sequence,
                // 前端 catch-up 走 deltaBase64 或磁盘 log，不消费 chunks；避免超大 IPC。
                chunks: Vec::new(),
                is_complete: delta.is_complete,
                is_active: true,
                delta_base64: delta.delta.map(|bytes| STANDARD.encode(bytes)),
            }),
            Err(error) if error == "session not found" => Ok(RestoreAgentSessionTerminalResult {
                session_id: input.session_id,
                sequence: 0,
                chunks: Vec::new(),
                is_complete: false,
                is_active: false,
                delta_base64: None,
            }),
            Err(error) => Err(inactive_terminal_error(error)),
        }
    }

    /// 热路径：仅内存。
    pub fn subscribe_agent_session_terminal_output(
        input: SubscribeAgentSessionTerminalOutputInput,
        pty_sessions: &PtySessionManager,
    ) -> Result<(), CommandError> {
        if !pty_sessions.contains(input.session_id) {
            return Ok(());
        }
        pty_sessions.add_output_subscriber(input.session_id);
        Ok(())
    }

    /// 热路径：仅内存。
    pub fn unsubscribe_agent_session_terminal_output(
        input: SubscribeAgentSessionTerminalOutputInput,
        pty_sessions: &PtySessionManager,
    ) -> Result<(), CommandError> {
        let _ = input.project_id;
        pty_sessions.remove_output_subscriber(input.session_id);
        Ok(())
    }

    /// 读日志快照：需要 DB 取 log_path。
    /// 归档 Markdown 源文原样返回，由前端 AgentMarkdown 渲染标题/加粗等。
    pub fn read_agent_session_terminal(
        &self,
        input: ReadAgentSessionTerminalInput,
        pty_sessions: &PtySessionManager,
    ) -> Result<ReadAgentSessionTerminalResult, CommandError> {
        let session = self.find_project_session(input.project_id, input.session_id)?;
        let is_active = pty_sessions.contains(input.session_id);
        if is_active {
            let _ = pty_sessions.flush_log(input.session_id);
        }
        let inferred_data_dir = infer_disk_data_dir(self.issue_repository.connection());
        let (snapshot, is_truncated) =
            match terminal_snapshot_path(&session, input.source.as_deref()) {
                None => (String::new(), false),
                Some(path) => {
                    let use_archive_reader = input.source.as_deref() != Some("runtimeReplay")
                        && is_archive_snapshot_path(inferred_data_dir, &path);
                    let read_result = if use_archive_reader {
                        read_archive_snapshot_with_meta(
                            Path::new(&path),
                            input.max_bytes.unwrap_or(ARCHIVE_LOG_READ_MAX_BYTES),
                        )
                    } else {
                        read_terminal_snapshot_with_meta(
                            Path::new(&path),
                            input.max_bytes.unwrap_or(DEFAULT_LIVE_TERMINAL_MAX_BYTES),
                        )
                    };
                    read_result.map_err(|error| {
                        CommandError::new(
                            CommandErrorCode::AgentSessionValidationFailed,
                            "Failed to read the agent session terminal snapshot.",
                        )
                        .with_reason("terminalSnapshotReadFailed")
                        .with_detail(ErrorDetail::new("Cause").with_value("message", error))
                    })?
                }
            };

        Ok(ReadAgentSessionTerminalResult {
            session_id: input.session_id,
            snapshot,
            is_active,
            is_truncated: Some(is_truncated),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::AgentSessionService;
    use crate::agent::pty_session_manager::PtySessionManager;
    use crate::types::agent_session_terminal::RestoreAgentSessionTerminalInput;

    #[test]
    fn restore_agent_session_terminal_returns_inactive_with_no_delta_when_absent() {
        let pty_sessions = PtySessionManager::new();
        let result = AgentSessionService::restore_agent_session_terminal(
            RestoreAgentSessionTerminalInput {
                project_id: 1,
                session_id: 99,
                since_sequence: Some(3),
            },
            &pty_sessions,
        )
        .expect("restore absent");
        assert!(!result.is_active);
        assert_eq!(result.sequence, 0);
        assert_eq!(result.delta_base64, None);
    }

    #[test]
    fn restore_agent_session_terminal_returns_empty_delta_when_sequence_is_zero() {
        let pty_sessions = PtySessionManager::new();
        pty_sessions.insert_capturing_session_for_project_for_test(41, 1, true);

        let without_cursor = AgentSessionService::restore_agent_session_terminal(
            RestoreAgentSessionTerminalInput {
                project_id: 1,
                session_id: 41,
                since_sequence: None,
            },
            &pty_sessions,
        )
        .expect("restore without cursor");
        assert!(without_cursor.is_active);
        assert_eq!(without_cursor.delta_base64, None);

        // With no chunks emitted yet, even Some(5) is out-of-range (> latest 0) -> None.
        let future_cursor = AgentSessionService::restore_agent_session_terminal(
            RestoreAgentSessionTerminalInput {
                project_id: 1,
                session_id: 41,
                since_sequence: Some(5),
            },
            &pty_sessions,
        )
        .expect("restore future cursor");
        assert_eq!(future_cursor.delta_base64, None);

        let _ = pty_sessions.kill(41);
    }
}

#[cfg(test)]
#[path = "tui_terminal_archive_read_tests.rs"]
mod archive_read_tests;
