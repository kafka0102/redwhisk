use std::path::Path;

use rusqlite::Connection;

use crate::agent::descriptor_for;
use crate::db::agent_profile_repository::AgentProfileRow;
use crate::db::app_preferences_repository::AppPreferencesRepository;
use crate::types::agent_launch_preference::LastUsedAgentLaunchPreference;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session_stream::AgentModel;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

use super::startup_model::user_home_for_startup_model;
use super::startup_model_display::{
    resolve_startup_model_snapshot_from_catalog, StartupModelSnapshot,
};

fn last_used_agent_launch_read_error(cause: impl std::fmt::Display) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionPersistenceFailed,
        "Failed to read last used agent launch preference.",
    )
    .with_reason("lastUsedAgentLaunchReadFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", cause.to_string()))
}

fn normalize_non_empty(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|trimmed| !trimmed.is_empty())
        .map(str::to_string)
}

fn parse_last_used_agent_launch(raw: &str) -> LastUsedAgentLaunchPreference {
    let Ok(parsed) = serde_json::from_str::<LastUsedAgentLaunchPreference>(raw) else {
        return LastUsedAgentLaunchPreference::default();
    };
    let Some(agent_profile_id) = parsed.agent_profile_id.filter(|id| *id > 0) else {
        return LastUsedAgentLaunchPreference::default();
    };
    LastUsedAgentLaunchPreference {
        agent_profile_id: Some(agent_profile_id),
        model_id: normalize_non_empty(parsed.model_id.as_deref()),
    }
}

/// 从已打开的 SQLite 连接读取并规范化全局最近一次启动的 Agent 偏好。
///
/// 键缺失、JSON 损坏或 `agent_profile_id <= 0` 时静默回退 `{ None, None }`；
/// 数据库读取异常时返回 `AgentSessionPersistenceFailed`（`lastUsedAgentLaunchReadFailed`）。
pub(crate) fn read_last_used_agent_launch_from_connection(
    connection: &Connection,
) -> Result<LastUsedAgentLaunchPreference, CommandError> {
    let raw = AppPreferencesRepository::new(connection)
        .get_last_used_agent_launch_raw()
        .map_err(last_used_agent_launch_read_error)?;
    Ok(raw
        .as_deref()
        .map(parse_last_used_agent_launch)
        .unwrap_or_default())
}

/// 从模型目录候选提取记忆用的 `model_id`：优先 `is_default == Some(true)`，其次首项。
pub(super) fn pick_remembered_model_from_catalog(models: &[AgentModel]) -> Option<String> {
    models
        .iter()
        .find(|model| model.is_default == Some(true))
        .or_else(|| models.first())
        .and_then(|model| normalize_non_empty(Some(model.model_id.as_str())))
}

/// 解析启动成功后要写入全局偏好的 `model_id`。
///
/// 显式 `requested_model`（trim 后非空）优先；否则读取 provider 模型目录，
/// 按 `is_default == Some(true)` 优先、其次首项取 `model_id`（无模型目录则 `None`）。
pub(super) fn resolve_remembered_model_id(
    agent_type: &AgentType,
    home_dir: &Path,
    command: &str,
    requested_model: Option<&str>,
) -> Option<String> {
    if let Some(explicit) = normalize_non_empty(requested_model) {
        return Some(explicit);
    }
    let models = descriptor_for(agent_type).list_models(home_dir, command);
    pick_remembered_model_from_catalog(&models)
}

/// 一次拉取模型目录同时解析 `startup_model`（wire 参数）与 `remembered_model_id`（选择器模型 id），
/// 避免在 TUI 进程拉起后再次触发 CLI 模型探测子进程。
pub(super) fn resolve_startup_and_remembered_models(
    agent_type: &AgentType,
    home_dir: &Path,
    command: &str,
    requested_model: Option<&str>,
) -> (StartupModelSnapshot, Option<String>) {
    let models = descriptor_for(agent_type).list_models(home_dir, command);
    let startup_snapshot =
        resolve_startup_model_snapshot_from_catalog(agent_type, &models, requested_model);
    let remembered_model = normalize_non_empty(requested_model)
        .or_else(|| pick_remembered_model_from_catalog(&models));
    (startup_snapshot, remembered_model)
}

/// best-effort 写入全局最近一次成功启动的 Agent 与模型偏好；写失败仅记日志，不失败主流程。
pub(super) fn record_last_used_agent_launch_best_effort(
    connection: &Connection,
    agent_profile_id: i64,
    model_id: Option<&str>,
) {
    if agent_profile_id <= 0 {
        return;
    }
    let preference = LastUsedAgentLaunchPreference {
        agent_profile_id: Some(agent_profile_id),
        model_id: normalize_non_empty(model_id),
    };
    let serialized = match serde_json::to_string(&preference) {
        Ok(json) => json,
        Err(error) => {
            let err = CommandError::new(
                CommandErrorCode::AgentSessionPersistenceFailed,
                "Failed to serialize last used agent launch preference.",
            )
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()));
            crate::logging::error("record_last_used_agent_launch", &err);
            eprintln!("[agent_session] serialize last_used_agent_launch failed: {error}");
            return;
        }
    };
    if let Err(error) =
        AppPreferencesRepository::new(connection).set_last_used_agent_launch_raw(&serialized)
    {
        let err = CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Failed to save last used agent launch preference.",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()));
        crate::logging::error("record_last_used_agent_launch", &err);
        eprintln!("[agent_session] save last_used_agent_launch failed: {error}");
    }
}

pub(super) struct PendingLastUsedLaunch {
    profile_id: i64,
    model_id: Option<String>,
}

impl PendingLastUsedLaunch {
    pub(super) fn record(self, connection: &Connection) {
        record_last_used_agent_launch_best_effort(
            connection,
            self.profile_id,
            self.model_id.as_deref(),
        );
    }
}

pub(super) fn prepare_last_used_launch(
    data_dir: &Path,
    profile: &AgentProfileRow,
    requested_model: Option<&str>,
) -> PendingLastUsedLaunch {
    let model_id = resolve_remembered_model_id(
        &profile.agent_type,
        user_home_for_startup_model(data_dir),
        &profile.command,
        requested_model,
    );
    PendingLastUsedLaunch {
        profile_id: profile.id,
        model_id,
    }
}

#[cfg(test)]
#[path = "launch_preference_test_support.rs"]
mod launch_preference_test_support;

#[cfg(test)]
#[path = "launch_preference_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "launch_preference_launch_tests.rs"]
mod launch_tests;
