use std::io::{self, BufRead, Write};
use std::path::Path;
use std::time::Duration;

use super::protocol::{handle_json_rpc_line_with_mode, GateMcpMode};
use super::socket::{send_gate_request, GateSocketRequest};

pub const ENV_GATE_SOCKET: &str = "REDWHISK_GATE_SOCKET";
pub const ENV_GATE_TOKEN: &str = "REDWHISK_GATE_TOKEN";
pub const ENV_WORKFLOW_RUN_ID: &str = "REDWHISK_WORKFLOW_RUN_ID";
pub const ENV_WORKFLOW_NODE_ID: &str = "REDWHISK_WORKFLOW_NODE_ID";
pub const ENV_WORKFLOW_ATTEMPT: &str = "REDWHISK_WORKFLOW_ATTEMPT";
pub const ENV_GATE_MODE: &str = "REDWHISK_GATE_MODE";
pub const ENV_DIRECTIVE_MEMBER_ID: &str = "REDWHISK_DIRECTIVE_MEMBER_ID";

const GATE_SOCKET_REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GateMcpProcessEnv {
    pub socket_path: String,
    pub token: String,
    pub run_id: i64,
    pub node_id: String,
    pub attempt: i64,
    pub gate_mode: GateMcpMode,
    pub directive_member_id: Option<i64>,
}

impl GateMcpProcessEnv {
    pub fn from_process_env() -> Result<Self, String> {
        Self::from_lookup(|key| std::env::var(key).ok())
    }

    pub fn from_lookup<F>(mut lookup: F) -> Result<Self, String>
    where
        F: FnMut(&str) -> Option<String>,
    {
        let socket_path = required_non_empty(&mut lookup, ENV_GATE_SOCKET)?;
        let token = required_non_empty(&mut lookup, ENV_GATE_TOKEN)?;
        let node_id = required_non_empty(&mut lookup, ENV_WORKFLOW_NODE_ID)?;
        let run_id = required_positive_i64(&mut lookup, ENV_WORKFLOW_RUN_ID)?;
        let attempt = required_positive_i64(&mut lookup, ENV_WORKFLOW_ATTEMPT)?;
        let gate_mode = match lookup(ENV_GATE_MODE)
            .map(|v| v.trim().to_ascii_lowercase())
            .as_deref()
        {
            None | Some("") | Some("node") => GateMcpMode::Node,
            Some("directive") => GateMcpMode::Directive,
            Some(other) => return Err(format!("invalid {ENV_GATE_MODE}: {other}")),
        };
        let directive_member_id = match lookup(ENV_DIRECTIVE_MEMBER_ID)
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
        {
            Some(raw) => {
                let parsed = raw.parse::<i64>().map_err(|_| {
                    format!("invalid integer in environment variable {ENV_DIRECTIVE_MEMBER_ID}")
                })?;
                if parsed <= 0 {
                    return Err(format!(
                        "environment variable {ENV_DIRECTIVE_MEMBER_ID} must be positive"
                    ));
                }
                Some(parsed)
            }
            None => None,
        };
        Ok(Self {
            socket_path,
            token,
            run_id,
            node_id,
            attempt,
            gate_mode,
            directive_member_id,
        })
    }
}

pub fn run_gate_mcp_command_from_process() -> i32 {
    let env = match GateMcpProcessEnv::from_process_env() {
        Ok(env) => env,
        Err(error) => {
            eprintln!("[gate-mcp] {error}");
            return 1;
        }
    };
    let stdin = io::stdin();
    let stdout = io::stdout();
    run_gate_mcp_stdio(stdin.lock(), stdout.lock(), &env)
}

pub fn run_gate_mcp_stdio<R: BufRead, W: Write>(
    mut reader: R,
    mut writer: W,
    env: &GateMcpProcessEnv,
) -> i32 {
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => return 0,
            Ok(_) => {
                if line.trim().is_empty() {
                    continue;
                }
                let response = handle_json_rpc_line_with_mode(&line, env.gate_mode, |action| {
                    send_gate_request(
                        Path::new(&env.socket_path),
                        &GateSocketRequest {
                            token: env.token.clone(),
                            mode: env.gate_mode,
                            run_id: env.run_id,
                            node_id: env.node_id.clone(),
                            attempt: env.attempt,
                            member_id: env.directive_member_id,
                            action,
                        },
                        GATE_SOCKET_REQUEST_TIMEOUT,
                    )
                });
                if let Some(resp_line) = response {
                    if writer.write_all(resp_line.as_bytes()).is_err()
                        || writer.write_all(b"\n").is_err()
                        || writer.flush().is_err()
                    {
                        return 1;
                    }
                }
            }
            Err(_) => return 1,
        }
    }
}

fn required_non_empty<F>(lookup: &mut F, key: &str) -> Result<String, String>
where
    F: FnMut(&str) -> Option<String>,
{
    lookup(key)
        .map(|val| val.trim().to_string())
        .filter(|val| !val.is_empty())
        .ok_or_else(|| format!("missing required environment variable {key}"))
}

fn required_positive_i64<F>(lookup: &mut F, key: &str) -> Result<i64, String>
where
    F: FnMut(&str) -> Option<String>,
{
    let raw = required_non_empty(lookup, key)?;
    let parsed = raw
        .parse::<i64>()
        .map_err(|_| format!("invalid integer in environment variable {key}"))?;
    if parsed <= 0 {
        return Err(format!("environment variable {key} must be positive"));
    }
    Ok(parsed)
}
