use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::agent::{ProviderSpawnOverrides, StdioMcpServerSpec};
use crate::types::agent_profile::AgentType;
use crate::types::agent_team::ToolPermission;

pub const GATE_MCP_SERVER_TOML_NAME: &str = "redwhisk_gate";
pub const GATE_MCP_OPENCODE_NAME: &str = "redwhisk-gate";

pub fn map_tool_permission(permission: ToolPermission) -> (&'static str, bool) {
    match permission {
        ToolPermission::ReadWrite => ("full-access", true),
        ToolPermission::ReadOnly => ("read-only", false),
    }
}

pub fn build_gate_mcp_server_spec(
    executable_path: impl Into<String>,
    socket_path: impl Into<String>,
    token: impl Into<String>,
    run_id: i64,
    node_id: impl Into<String>,
    attempt: i64,
) -> StdioMcpServerSpec {
    build_gate_mcp_spec_with_mode(
        executable_path,
        socket_path,
        token,
        run_id,
        node_id,
        attempt,
        super::protocol::GateMcpMode::Node,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn build_directive_gate_mcp_server_spec(
    executable_path: impl Into<String>,
    socket_path: impl Into<String>,
    token: impl Into<String>,
    run_id: i64,
    round: i64,
    member_id: i64,
) -> StdioMcpServerSpec {
    build_gate_mcp_spec_with_mode(
        executable_path,
        socket_path,
        token,
        run_id,
        "directive",
        round,
        super::protocol::GateMcpMode::Directive,
        Some(member_id),
    )
}

#[allow(clippy::too_many_arguments)]
fn build_gate_mcp_spec_with_mode(
    executable_path: impl Into<String>,
    socket_path: impl Into<String>,
    token: impl Into<String>,
    run_id: i64,
    node_id: impl Into<String>,
    attempt: i64,
    mode: super::protocol::GateMcpMode,
    directive_member_id: Option<i64>,
) -> StdioMcpServerSpec {
    let mut env = vec![
        (
            super::server::ENV_GATE_SOCKET.to_string(),
            socket_path.into(),
        ),
        (super::server::ENV_GATE_TOKEN.to_string(), token.into()),
        (
            super::server::ENV_WORKFLOW_RUN_ID.to_string(),
            run_id.to_string(),
        ),
        (
            super::server::ENV_WORKFLOW_NODE_ID.to_string(),
            node_id.into(),
        ),
        (
            super::server::ENV_WORKFLOW_ATTEMPT.to_string(),
            attempt.to_string(),
        ),
        (
            super::server::ENV_GATE_MODE.to_string(),
            mode.as_str().to_string(),
        ),
    ];
    if let Some(mid) = directive_member_id {
        env.push((
            super::server::ENV_DIRECTIVE_MEMBER_ID.to_string(),
            mid.to_string(),
        ));
    }
    StdioMcpServerSpec {
        name: GATE_MCP_SERVER_TOML_NAME.to_string(),
        command: executable_path.into(),
        args: vec!["gate-mcp".to_string()],
        env,
    }
}

#[cfg(test)]
pub fn inject_gate_mcp_into_overrides(
    agent_type: &AgentType,
    data_dir: &Path,
    session_id: i64,
    existing_overrides: ProviderSpawnOverrides,
    mcp_spec: &StdioMcpServerSpec,
    base_codex_home: Option<&Path>,
) -> Result<ProviderSpawnOverrides, String> {
    inject_gate_mcp_with_context(
        agent_type,
        data_dir,
        session_id,
        existing_overrides,
        mcp_spec,
        base_codex_home,
        None,
    )
}

pub fn inject_gate_mcp_with_context(
    agent_type: &AgentType,
    data_dir: &Path,
    session_id: i64,
    mut overrides: ProviderSpawnOverrides,
    mcp_spec: &StdioMcpServerSpec,
    base_codex_home: Option<&Path>,
    base_opencode_config_content: Option<&str>,
) -> Result<ProviderSpawnOverrides, String> {
    match agent_type {
        AgentType::Claude => {
            inject_claude_mcp(&mut overrides, data_dir, session_id, mcp_spec)?;
        }
        AgentType::Codex => {
            inject_codex_mcp(
                &mut overrides,
                data_dir,
                session_id,
                mcp_spec,
                base_codex_home,
            )?;
        }
        AgentType::OpenCode => {
            inject_opencode_mcp(&mut overrides, mcp_spec, base_opencode_config_content);
        }
        AgentType::Antigravity | AgentType::DeepSeek | AgentType::Grok => {
            overrides.upsert_mcp_server(mcp_spec.clone());
        }
    }
    Ok(overrides)
}

fn session_control_dir(data_dir: &Path, session_id: i64) -> PathBuf {
    data_dir
        .join("session-control")
        .join(session_id.to_string())
}

pub fn cleanup_session_control_dir(data_dir: &Path, session_id: i64) {
    let _ = fs::remove_dir_all(session_control_dir(data_dir, session_id));
}

fn inject_claude_mcp(
    overrides: &mut ProviderSpawnOverrides,
    data_dir: &Path,
    session_id: i64,
    spec: &StdioMcpServerSpec,
) -> Result<(), String> {
    let control_dir = session_control_dir(data_dir, session_id);
    fs::create_dir_all(&control_dir)
        .map_err(|err| format!("failed to create claude session-control dir: {err}"))?;
    let config_path = control_dir.join("mcp-config.json");
    let env_map: Map<String, Value> = spec
        .env
        .iter()
        .map(|(k, v)| (k.clone(), Value::String(v.clone())))
        .collect();
    let payload = json!({
        "mcpServers": {
            spec.name.as_str(): {
                "command": spec.command,
                "args": spec.args,
                "env": env_map,
            }
        }
    });
    let encoded = serde_json::to_string_pretty(&payload)
        .map_err(|err| format!("failed to serialize claude mcp config: {err}"))?;
    fs::write(&config_path, encoded)
        .map_err(|err| format!("failed to write claude mcp config: {err}"))?;
    let path_str = config_path.to_string_lossy().into_owned();
    let already_present = overrides
        .extra_args
        .windows(2)
        .any(|pair| pair[0] == "--mcp-config" && pair[1] == path_str);
    if !already_present {
        overrides.extra_args.push("--mcp-config".to_string());
        overrides.extra_args.push(path_str);
    }
    Ok(())
}

fn inject_codex_mcp(
    overrides: &mut ProviderSpawnOverrides,
    data_dir: &Path,
    session_id: i64,
    spec: &StdioMcpServerSpec,
    base_codex_home: Option<&Path>,
) -> Result<(), String> {
    let existing_home = overrides
        .extra_env
        .iter()
        .find(|(k, v)| k == "CODEX_HOME" && !v.trim().is_empty())
        .map(|(_, v)| PathBuf::from(v));

    let codex_home = match existing_home {
        Some(dir) => dir,
        None => {
            let dir = session_control_dir(data_dir, session_id).join("codex-home");
            fs::create_dir_all(&dir)
                .map_err(|err| format!("failed to create isolated codex-home: {err}"))?;
            if let Some(base_dir) = base_codex_home.filter(|p| p.is_dir()) {
                copy_codex_base_if_missing(base_dir, &dir)?;
            }
            dir
        }
    };

    let config_path = codex_home.join("config.toml");
    let existing_toml = fs::read_to_string(&config_path).unwrap_or_default();
    let next_toml = upsert_codex_mcp_toml(&existing_toml, spec);
    if let Some(parent) = config_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("failed to create codex config parent: {err}"))?;
    }
    fs::write(&config_path, next_toml)
        .map_err(|err| format!("failed to write isolated codex config.toml: {err}"))?;
    overrides.upsert_env("CODEX_HOME", codex_home.to_string_lossy().into_owned());
    Ok(())
}

fn copy_codex_base_if_missing(source: &Path, dest: &Path) -> Result<(), String> {
    let entries =
        fs::read_dir(source).map_err(|err| format!("failed to read base codex home: {err}"))?;
    for entry in entries {
        let entry = entry.map_err(|err| format!("failed to iterate base codex home: {err}"))?;
        let name = entry.file_name();
        if name == ".git" || name == "skills" {
            continue;
        }
        let src_path = entry.path();
        let meta = fs::symlink_metadata(&src_path)
            .map_err(|err| format!("failed to inspect base codex file: {err}"))?;
        if meta.file_type().is_symlink() {
            continue;
        }
        let dst_path = dest.join(&name);
        if meta.file_type().is_dir() {
            fs::create_dir_all(&dst_path)
                .map_err(|err| format!("failed to create codex subdir: {err}"))?;
            copy_codex_base_if_missing(&src_path, &dst_path)?;
        } else if meta.file_type().is_file() && !dst_path.exists() {
            fs::copy(&src_path, &dst_path)
                .map_err(|err| format!("failed to copy base codex file: {err}"))?;
        }
    }
    Ok(())
}

pub fn upsert_codex_mcp_toml(existing: &str, spec: &StdioMcpServerSpec) -> String {
    let mut kept_lines: Vec<&str> = Vec::new();
    let mut skip_section = false;
    for line in existing.lines() {
        if let Some(header) = parse_toml_table_header(line) {
            skip_section = match header {
                TomlSectionHeader::Table(name) => is_gate_mcp_toml_section(name, &spec.name),
                TomlSectionHeader::ArrayTable => false,
            };
            if skip_section {
                continue;
            }
        }
        if !skip_section {
            kept_lines.push(line);
        }
    }
    while kept_lines.last().is_some_and(|line| line.trim().is_empty()) {
        kept_lines.pop();
    }

    let mut out = kept_lines.join("\n");
    if !out.is_empty() {
        out.push_str("\n\n");
    }
    let quoted_args = spec
        .args
        .iter()
        .map(|arg| toml_quote(arg))
        .collect::<Vec<_>>()
        .join(", ");
    out.push_str(&format!("[mcp_servers.{}]\n", spec.name));
    out.push_str(&format!("command = {}\n", toml_quote(&spec.command)));
    out.push_str(&format!("args = [{quoted_args}]\n"));
    if !spec.env.is_empty() {
        out.push_str(&format!("\n[mcp_servers.{}.env]\n", spec.name));
        for (key, value) in &spec.env {
            let key_repr = toml_key(key);
            out.push_str(&format!("{key_repr} = {}\n", toml_quote(value)));
        }
    }
    out
}

enum TomlSectionHeader<'a> {
    Table(&'a str),
    ArrayTable,
}

fn parse_toml_table_header(line: &str) -> Option<TomlSectionHeader<'_>> {
    static HEADER_RE: OnceLock<Regex> = OnceLock::new();
    let re = HEADER_RE.get_or_init(|| {
        let seg = r#"(?:[A-Za-z0-9_-]+|"(?:\\.|[^"\\])*"|'[^']*')"#;
        let path = format!(r"{seg}(?:[ \t]*\.[ \t]*{seg})*");
        let pat = format!(
            r"^[ \t]*(?:\[\[[ \t]*{path}[ \t]*\]\]|\[[ \t]*(?P<table>{path})[ \t]*\])[ \t]*(?:#.*)?$"
        );
        Regex::new(&pat).expect("valid toml header regex")
    });
    let caps = re.captures(line)?;
    Some(match caps.name("table") {
        Some(m) => TomlSectionHeader::Table(m.as_str()),
        None => TomlSectionHeader::ArrayTable,
    })
}

fn is_gate_mcp_toml_section(header: &str, server_name: &str) -> bool {
    let normalized: String = header.chars().filter(|c| !c.is_whitespace()).collect();
    let bare = format!("mcp_servers.{server_name}");
    let quoted = format!("mcp_servers.\"{server_name}\"");
    normalized == bare
        || normalized == format!("{bare}.env")
        || normalized == quoted
        || normalized == format!("{quoted}.env")
}

fn toml_key(key: &str) -> String {
    if !key.is_empty() && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        key.to_string()
    } else {
        toml_quote(key)
    }
}

fn toml_quote(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string())
}

fn inject_opencode_mcp(
    overrides: &mut ProviderSpawnOverrides,
    spec: &StdioMcpServerSpec,
    base_opencode_config_content: Option<&str>,
) {
    let existing = overrides
        .extra_env
        .iter()
        .find(|(k, _)| k == "OPENCODE_CONFIG_CONTENT")
        .map(|(_, v)| v.as_str())
        .or(base_opencode_config_content);
    let merged = merge_opencode_config_content(existing, spec);
    overrides.upsert_env("OPENCODE_CONFIG_CONTENT", merged);
}

pub fn merge_opencode_config_content(existing: Option<&str>, spec: &StdioMcpServerSpec) -> String {
    let mut root = match existing.map(str::trim).filter(|s| !s.is_empty()) {
        None => Map::new(),
        Some(raw) => match serde_json::from_str::<Value>(raw) {
            Ok(Value::Object(map)) => map,
            Ok(_) => {
                eprintln!("[gate-mcp] OPENCODE_CONFIG_CONTENT is not a JSON object; rebuilding.");
                Map::new()
            }
            Err(error) => {
                eprintln!("[gate-mcp] Failed to parse OPENCODE_CONFIG_CONTENT JSON ({error}); rebuilding.");
                Map::new()
            }
        },
    };
    let mut mcp_map = match root.remove("mcp") {
        Some(Value::Object(map)) => map,
        _ => Map::new(),
    };
    let mut command = Vec::with_capacity(1 + spec.args.len());
    command.push(Value::String(spec.command.clone()));
    command.extend(spec.args.iter().cloned().map(Value::String));
    let environment: Map<String, Value> = spec
        .env
        .iter()
        .map(|(k, v)| (k.clone(), Value::String(v.clone())))
        .collect();
    mcp_map.insert(
        GATE_MCP_OPENCODE_NAME.to_string(),
        json!({
            "type": "local",
            "command": command,
            "environment": environment,
            "enabled": true,
        }),
    );
    root.insert("mcp".to_string(), Value::Object(mcp_map));
    Value::Object(root).to_string()
}
