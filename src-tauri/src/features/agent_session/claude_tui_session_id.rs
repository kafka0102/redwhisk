//! Claude 原生 TUI 会话 UUID 生成与 `--session-id` 瞬态启动注入。

use std::fs::File;
use std::io::Read;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::agent::descriptor_for;
use crate::agent::provider_descriptor::{
    command_has_arg, command_has_arg_or_equals, plan_tui_initial_prompt, TuiInitialPromptPlan,
};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::StartAgentSessionInput;
use crate::types::errors::CommandError;
use crate::types::issue::IssueStatus;

use super::service::{agent_session_database_error, AgentSessionService};

static FALLBACK_UUID_SEQ: AtomicU64 = AtomicU64::new(1);

/// 生成标准 36 字符小写 RFC 4122 UUID v4。
///
/// 优先从 `/dev/urandom` 读取 16 字节随机熵；若读取失败则以纳秒时间戳、PID 与
/// 原子递增计数器混洗兜底，并强制写入 v4 版本位与 RFC 4122 变体位。
pub(super) fn generate_uuid_v4() -> String {
    let mut bytes = [0u8; 16];
    if read_urandom_bytes(&mut bytes).is_err() {
        let seed_nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let pid = std::process::id();
        let seq = FALLBACK_UUID_SEQ.fetch_add(1, Ordering::Relaxed);
        bytes = build_fallback_uuid_bytes(seed_nanos, pid, seq);
    } else {
        set_uuid_v4_bits(&mut bytes);
    }
    format_uuid_v4(&bytes)
}

fn read_urandom_bytes(out: &mut [u8; 16]) -> std::io::Result<()> {
    let mut file = File::open("/dev/urandom")?;
    file.read_exact(out)
}

pub(super) fn build_fallback_uuid_bytes(seed_nanos: u128, pid: u32, seq: u64) -> [u8; 16] {
    let high_seed = (seed_nanos >> 64) as u64;
    let low_seed = seed_nanos as u64;
    let hi = splitmix64(low_seed ^ ((pid as u64) << 32) ^ seq);
    let lo = splitmix64(high_seed ^ seq.rotate_left(19) ^ ((pid as u64).wrapping_mul(0x9e37_79b9)));
    let mut bytes = [0u8; 16];
    bytes[..8].copy_from_slice(&hi.to_be_bytes());
    bytes[8..].copy_from_slice(&lo.to_be_bytes());
    set_uuid_v4_bits(&mut bytes);
    bytes
}

fn splitmix64(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9e37_79b9_7f4a_7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

fn set_uuid_v4_bits(bytes: &mut [u8; 16]) {
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
}

pub(super) fn format_uuid_v4(bytes: &[u8; 16]) -> String {
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0],
        bytes[1],
        bytes[2],
        bytes[3],
        bytes[4],
        bytes[5],
        bytes[6],
        bytes[7],
        bytes[8],
        bytes[9],
        bytes[10],
        bytes[11],
        bytes[12],
        bytes[13],
        bytes[14],
        bytes[15]
    )
}

/// 仅当命令非空且尚未显式指定 session/resume/continue 参数时，才允许注入 `--session-id`。
pub(super) fn should_inject_claude_tui_session_id(command: &str) -> bool {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return false;
    }
    !command_has_arg_or_equals(trimmed, "--session-id")
        && !command_has_arg_or_equals(trimmed, "--resume")
        && !command_has_arg(trimmed, "-r")
        && !command_has_arg(trimmed, "--continue")
        && !command_has_arg(trimmed, "-c")
}

/// 在瞬态 spawn 命令尾部安全追加 `--session-id <uuid>`（绝不写回 `command_snapshot`）。
pub(super) fn inject_claude_tui_session_id(command: &str, session_uuid: &str) -> String {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        format!("--session-id {session_uuid}")
    } else {
        format!("{trimmed} --session-id {session_uuid}")
    }
}

/// 为 Claude TUI 启动规划瞬态 `--session-id` 参数与待落库 UUID。
pub(super) fn plan_claude_tui_session_launch(
    agent_type: &AgentType,
    command: &str,
) -> (String, Option<String>) {
    if *agent_type == AgentType::Claude && should_inject_claude_tui_session_id(command) {
        let uuid = generate_uuid_v4();
        (inject_claude_tui_session_id(command, &uuid), Some(uuid))
    } else {
        (command.to_string(), None)
    }
}

/// Issue TUI 启动规划：先做 descriptor 启动命令补全，再按需注入瞬态 `--session-id`，
/// 最后按 provider 投递规则规划首条 prompt。
pub(super) fn prepare_issue_tui_launch_plan(
    agent_type: &AgentType,
    command_snapshot: &str,
    working_dir: &str,
    prompt_snapshot: &str,
) -> (TuiInitialPromptPlan, Option<String>) {
    let tui_spawn_base =
        descriptor_for(agent_type).prepare_tui_spawn_command(command_snapshot, working_dir);
    let (spawn_base, claude_session_id) =
        plan_claude_tui_session_launch(agent_type, &tui_spawn_base);
    let prompt_plan = plan_tui_initial_prompt(agent_type, &spawn_base, prompt_snapshot);
    (prompt_plan, claude_session_id)
}

/// 将预生成的 Claude TUI session UUID 持久化到 `agent_sessions.provider_session_id`。
pub(super) fn persist_claude_tui_session_id(
    repository: &AgentSessionRepository<'_>,
    session_id: i64,
    claude_session_id: Option<&str>,
) -> Result<(), CommandError> {
    if let Some(uuid) = claude_session_id {
        repository
            .update_provider_session_id(session_id, uuid)
            .map_err(agent_session_database_error)?;
    }
    Ok(())
}

impl AgentSessionService<'_> {
    pub(super) fn persist_issue_claude_tui_session_id(
        &self,
        input: &StartAgentSessionInput,
        session_id: i64,
        previous_issue_status: IssueStatus,
        claude_session_id: Option<&str>,
        agent_registry: Option<&AgentSessionRegistry>,
        child: Option<&mut std::process::Child>,
    ) -> Result<(), CommandError> {
        if let Err(error) = persist_claude_tui_session_id(
            &self.agent_session_repository,
            session_id,
            claude_session_id,
        ) {
            self.rollback_issue_tui_start(input, session_id, previous_issue_status, agent_registry);
            if let Some(child) = child {
                let _ = child.kill();
                let _ = child.wait();
            }
            return Err(error);
        }
        Ok(())
    }

    pub(super) fn rollback_issue_tui_start(
        &self,
        input: &StartAgentSessionInput,
        session_id: i64,
        previous_issue_status: IssueStatus,
        agent_registry: Option<&AgentSessionRegistry>,
    ) {
        if let Some(registry) = agent_registry {
            registry.unmark_starting(session_id);
        }
        let _ = self.rollback_failed_structured_issue_session(
            input.project_id,
            input.issue_id,
            session_id,
            previous_issue_status,
        );
    }
}
