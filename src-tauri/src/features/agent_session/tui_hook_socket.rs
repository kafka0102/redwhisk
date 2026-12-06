//! hook 命令与本机 Unix socket。
//!
//! 命令不做业务判断：把 stdin 原样带上 source 与调用方给出的环境交给 listener。
//! socket 拒绝时 exit 0、stdout 为空。无法解析的 JSON 由 listener 丢弃。

use std::fs;
use std::io::{self, ErrorKind, Read, Write};
use std::net::Shutdown;
use std::os::unix::fs::MetadataExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

pub const TUI_HOOK_SOCKET_FILE_NAME: &str = "tui-hook.sock";

/// 本机 Unix socket 文件身份（设备号 + inode），用于防止非 owner 进程退出时误删。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TuiHookSocketIdentity {
    pub dev: u64,
    pub ino: u64,
}

pub fn tui_hook_socket_path(data_dir: &Path) -> PathBuf {
    data_dir.join(TUI_HOOK_SOCKET_FILE_NAME)
}

pub fn socket_file_identity(path: &Path) -> Option<TuiHookSocketIdentity> {
    let meta = fs::symlink_metadata(path).ok()?;
    Some(TuiHookSocketIdentity {
        dev: meta.dev(),
        ino: meta.ino(),
    })
}

/// 仅当路径仍指向期望的 `(dev, ino)` 时才删除，防止多实例或被替换后误删别人正在监听的 socket。
pub fn remove_owned_socket_file(path: &Path, expected: Option<TuiHookSocketIdentity>) -> bool {
    let Some(expected) = expected else {
        return false;
    };
    if socket_file_identity(path) != Some(expected) {
        return false;
    }
    fs::remove_file(path).is_ok()
}

/// 本进程原持有 socket 但磁盘路径已被意外摘链时返回 true，供心跳自愈重绑。
pub fn should_rebind_unlinked_socket(
    path: &Path,
    owned_identity: Option<TuiHookSocketIdentity>,
) -> bool {
    owned_identity.is_some() && !path.exists()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HookCommandOutput {
    pub exit_code: i32,
    pub stdout: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HookCommandEnv {
    pub session_id: Option<String>,
    pub agent_kind: Option<String>,
}

/// listener 收到的一行。字段原样保留，不在这里做 turn 判断。
#[derive(Debug, Clone, PartialEq)]
pub struct TuiHookEnvelope {
    pub source: String,
    pub payload: Value,
    pub session_id: Option<String>,
    pub agent_kind: Option<String>,
}

/// 本机状态通道是否可被后续设置查询。绑定失败为不可用。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TuiHookChannelStatus {
    Available,
    Unavailable,
}

pub struct TuiHookChannel {
    status: TuiHookChannelStatus,
    listener: Option<TuiHookListener>,
}

impl TuiHookChannel {
    pub fn start(path: &Path) -> Self {
        match TuiHookListener::bind(path) {
            Ok(listener) => Self {
                status: TuiHookChannelStatus::Available,
                listener: Some(listener),
            },
            Err(_) => Self {
                status: TuiHookChannelStatus::Unavailable,
                listener: None,
            },
        }
    }

    pub fn status(&self) -> TuiHookChannelStatus {
        self.status
    }

    #[cfg(test)]
    pub fn listener(&self) -> Option<&TuiHookListener> {
        self.listener.as_ref()
    }

    pub fn into_listener(mut self) -> Option<TuiHookListener> {
        self.listener.take()
    }
}

pub struct TuiHookListener {
    listener: UnixListener,
    path: PathBuf,
    identity: Option<TuiHookSocketIdentity>,
}

impl TuiHookListener {
    pub fn bind(path: &Path) -> io::Result<Self> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let listener = match UnixListener::bind(path) {
            Ok(listener) => listener,
            Err(error) if error.kind() == ErrorKind::AddrInUse && !socket_is_listening(path) => {
                // 上次进程退出时 listener 线程不会跑 Drop，socket 文件会留下。
                // 只有连不上的残留才删掉重绑；仍有实例在听时保持失败。
                fs::remove_file(path)?;
                UnixListener::bind(path)?
            }
            Err(error) => return Err(error),
        };
        let identity = socket_file_identity(path);
        Ok(Self {
            listener,
            path: path.to_path_buf(),
            identity,
        })
    }

    pub fn identity(&self) -> Option<TuiHookSocketIdentity> {
        self.identity
    }

    #[cfg(test)]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 接受一条短连接并读出第一行。
    pub fn accept_next_line(&self) -> io::Result<String> {
        let (mut stream, _) = self.listener.accept()?;
        let mut buf = Vec::new();
        stream.read_to_end(&mut buf)?;
        let text = String::from_utf8_lossy(&buf);
        Ok(text.lines().next().unwrap_or("").to_string())
    }

    #[cfg(test)]
    pub fn accept_one_line(&self) -> io::Result<String> {
        self.accept_next_line()
    }

    /// 处理已经读到的一行：坏 JSON 丢弃；能解析则交给 `on_envelope`。
    #[cfg(test)]
    pub fn dispatch_line(line: &str, mut on_envelope: impl FnMut(TuiHookEnvelope)) {
        if let Some(envelope) = parse_hook_line(line) {
            on_envelope(envelope);
        }
    }
}

impl Drop for TuiHookListener {
    fn drop(&mut self) {
        let _ = remove_owned_socket_file(&self.path, self.identity);
    }
}

/// `--source codex|grok|antigravity`。读完 stdin，向 socket 送一行 JSON。连不上则 exit 0。
/// `antigravity` hook 协议要求 stdout 返回合法 JSON 对象 `{}`；其它保持空输出。
pub fn run_hook_command(
    source: &str,
    stdin: &str,
    socket_path: &Path,
    env: &HookCommandEnv,
) -> HookCommandOutput {
    let stdout = if source == "antigravity" {
        "{}\n".to_string()
    } else {
        String::new()
    };
    let Ok(line) = encode_hook_line(
        source,
        stdin,
        env.session_id.as_deref(),
        env.agent_kind.as_deref(),
    ) else {
        return HookCommandOutput {
            exit_code: 0,
            stdout,
        };
    };
    let Ok(mut stream) = UnixStream::connect(socket_path) else {
        return HookCommandOutput {
            exit_code: 0,
            stdout,
        };
    };
    let _ = stream.write_all(line.as_bytes());
    let _ = stream.write_all(b"\n");
    let _ = stream.shutdown(Shutdown::Write);
    HookCommandOutput {
        exit_code: 0,
        stdout,
    }
}

pub fn encode_hook_line(
    source: &str,
    raw_json: &str,
    session_id: Option<&str>,
    agent_kind: Option<&str>,
) -> io::Result<String> {
    let payload: Value = serde_json::from_str(raw_json)
        .map_err(|error| io::Error::new(ErrorKind::InvalidData, error))?;
    Ok(json!({
        "source": source,
        "payload": payload,
        "sessionId": session_id,
        "agentKind": agent_kind,
    })
    .to_string())
}

pub fn hook_event_name(payload: &Value) -> Option<String> {
    for key in ["hook_event_name", "hookEventName"] {
        if let Some(value) = payload.get(key).and_then(Value::as_str) {
            if !value.is_empty() {
                return Some(value.to_string());
            }
        }
    }
    None
}

pub fn parse_hook_line(line: &str) -> Option<TuiHookEnvelope> {
    let value: Value = serde_json::from_str(line.trim()).ok()?;
    let source = value.get("source")?.as_str()?.to_string();
    let payload = value.get("payload")?.clone();
    if !payload.is_object() {
        return None;
    }
    Some(TuiHookEnvelope {
        source,
        payload,
        session_id: value
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::to_string),
        agent_kind: value
            .get("agentKind")
            .and_then(Value::as_str)
            .map(str::to_string),
    })
}

/// 残留 socket 连不上；活着的 listener 能连上。判断不清时不当成残留。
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
