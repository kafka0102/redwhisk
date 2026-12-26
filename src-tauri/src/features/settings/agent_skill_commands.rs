use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::{Duration, Instant};

use tauri::State;

use crate::agent_skill::index::{
    trim_workspace_path, AgentSkillIndex, SkillSwrPlan, DEFAULT_SKILL_CACHE_TTL,
};
use crate::agent_skill::reconcile::{
    reconcile_saved_skills_in_data_dir, scanned_skills_for_reconcile,
};
use crate::agent_skill::service::AgentSkillService;
use crate::app_state::AppState;
use crate::features::project::ProjectService;
use crate::local_data_service::{initialize_shared_local_data, LocalDataService};
use crate::types::agent_skill::{
    AgentSkillListResponse, AgentSkillScope, AgentSkillsUpdatedEvent, ListAgentSkillsInput,
    ReconcileSavedAgentSkillsInput, RefreshAgentSkillsInput, RefreshAgentSkillsResult,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::project::OpenProjectInput;

use super::agent_skill_swr::{emit_agent_skills_updated, schedule_swr_refresh};

pub const AGENT_SKILLS_UPDATED_EVENT: &str = "agent-skills-updated";

#[tauri::command]
pub fn list_agent_skills(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ListAgentSkillsInput,
) -> AgentSkillListResponse {
    let (response, plan) = list_agent_skills_with_plan(
        &state.agent_skills,
        input,
        Instant::now(),
        DEFAULT_SKILL_CACHE_TTL,
    );
    schedule_swr_refresh(app, state.agent_skills.clone(), plan);
    response
}

pub fn list_agent_skills_from_index(
    index: &AgentSkillIndex,
    input: ListAgentSkillsInput,
) -> AgentSkillListResponse {
    list_agent_skills_with_plan(index, input, Instant::now(), DEFAULT_SKILL_CACHE_TTL).0
}

pub fn list_agent_skills_with_plan(
    index: &AgentSkillIndex,
    input: ListAgentSkillsInput,
    now: Instant,
    ttl: Duration,
) -> (AgentSkillListResponse, SkillSwrPlan) {
    index.list_for_workspace(
        input.agent_type,
        input.project_id,
        input.workspace_path.as_deref(),
        now,
        ttl,
    )
}

/// 手动刷新：等待扫描 + 对账完成，返回变更的已添加技能行数。
///
/// - `project_id = Some`：重扫全局 + 指定项目，并对两范围已添加技能对账；
///   若同时传入 `workspace_path` 则同步刷新对应 worktree 缓存桶（不覆写 saved_agent_skills）
/// - `project_id = None`：仅重扫全局并对其已添加技能对账
#[tauri::command]
pub async fn refresh_agent_skills(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: RefreshAgentSkillsInput,
) -> Result<RefreshAgentSkillsResult, CommandError> {
    let data_dir = resolve_agent_skill_data_dir(&app)?;
    let local_data = state.local_data.clone();
    let index = state.agent_skills.clone();
    let (changed_count, events) = tauri::async_runtime::spawn_blocking(move || {
        refresh_agent_skills_blocking(
            &local_data,
            &index,
            &data_dir,
            input.project_id,
            input.workspace_path.as_deref(),
            None,
        )
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "Failed to refresh agent skills.",
        )
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })??;

    for event in events {
        emit_agent_skills_updated(&app, event);
    }

    Ok(RefreshAgentSkillsResult { changed_count })
}

/// 静默对账：按当前内存索引重写指定 scope 的已添加技能 skill_paths。
/// 项目 scope 在索引尚无该项目缓存时会先扫描项目再对账。
#[tauri::command]
pub async fn reconcile_saved_agent_skills(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ReconcileSavedAgentSkillsInput,
) -> Result<RefreshAgentSkillsResult, CommandError> {
    let data_dir = resolve_agent_skill_data_dir(&app)?;
    let local_data = state.local_data.clone();
    let index = state.agent_skills.clone();

    match input.scope {
        AgentSkillScope::Global => {
            let changed_count = tauri::async_runtime::spawn_blocking(move || {
                reconcile_global_saved_skills_blocking(&local_data, &index, &data_dir)
            })
            .await
            .map_err(|error| {
                CommandError::new(
                    CommandErrorCode::SettingsPersistenceFailed,
                    "Failed to reconcile saved agent skills.",
                )
                .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
            })??;
            Ok(RefreshAgentSkillsResult { changed_count })
        }
        AgentSkillScope::Project => {
            let project_id = input.project_id.ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::AgentProfileValidationFailed,
                    "项目级 Skill 对账必须指定 project_id。",
                )
                .with_reason("projectSkillRequiresProjectId")
            })?;
            let changed_count = tauri::async_runtime::spawn_blocking(move || {
                reconcile_project_saved_skills_blocking(&local_data, &index, &data_dir, project_id)
            })
            .await
            .map_err(|error| {
                CommandError::new(
                    CommandErrorCode::SettingsPersistenceFailed,
                    "Failed to reconcile saved agent skills.",
                )
                .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
            })??;
            Ok(RefreshAgentSkillsResult { changed_count })
        }
    }
}

/// 启动静默刷新：扫描全局索引后对账全局已添加技能（不向 UI 发 toast 职责）。
pub fn trigger_global_skill_refresh(app: tauri::AppHandle, index: AgentSkillIndex) {
    tauri::async_runtime::spawn(async move {
        let data_dir = crate::local_data_path::redwhisk_data_dir(&app).ok();
        let worker_index = index.clone();
        let data_dir_for_worker = data_dir.clone();
        if let Err(error) = tauri::async_runtime::spawn_blocking(move || {
            AgentSkillService::refresh_global_from_home(&worker_index, None);
            if let Some(data_dir) = data_dir_for_worker {
                let scanned = worker_index.snapshot_global();
                let _ = reconcile_saved_skills_in_data_dir(
                    &data_dir,
                    &scanned,
                    &AgentSkillScope::Global,
                    None,
                );
            }
        })
        .await
        {
            index.mark_global_failed(format!("全局 skill 刷新任务失败: {error}"));
        }

        emit_agent_skills_updated(
            &app,
            AgentSkillsUpdatedEvent {
                scope: AgentSkillScope::Global,
                project_id: None,
                workspace_path: None,
            },
        );
    });
}

pub fn trigger_project_skill_refresh(
    app: tauri::AppHandle,
    index: AgentSkillIndex,
    project_id: i64,
    repo_path: PathBuf,
) {
    tauri::async_runtime::spawn(async move {
        let worker_index = index.clone();
        if let Err(error) = tauri::async_runtime::spawn_blocking(move || {
            AgentSkillService::refresh_project(&worker_index, project_id, &repo_path);
        })
        .await
        {
            index.mark_project_failed(project_id, format!("Project skill 刷新任务失败: {error}"));
        }

        emit_agent_skills_updated(
            &app,
            AgentSkillsUpdatedEvent {
                scope: AgentSkillScope::Project,
                project_id: Some(project_id),
                workspace_path: None,
            },
        );
    });
}

pub(crate) fn refresh_and_reconcile_with_events_blocking(
    index: &AgentSkillIndex,
    data_dir: &Path,
    project: Option<(i64, &Path)>,
    workspace_path: Option<&str>,
    home_dir: Option<&Path>,
) -> Result<(u32, Vec<AgentSkillsUpdatedEvent>), CommandError> {
    AgentSkillService::refresh_global_from_home(index, home_dir);
    let mut changed_count = reconcile_saved_skills_in_data_dir(
        data_dir,
        &index.snapshot_global(),
        &AgentSkillScope::Global,
        None,
    )?;
    let mut events = vec![AgentSkillsUpdatedEvent {
        scope: AgentSkillScope::Global,
        project_id: None,
        workspace_path: None,
    }];

    if let Some((project_id, repo_path)) = project {
        AgentSkillService::refresh_project(index, project_id, repo_path);
        let project_scanned = scanned_skills_for_reconcile(
            &AgentSkillScope::Project,
            &index.snapshot_global(),
            &index.snapshot_project(project_id),
        );
        changed_count += reconcile_saved_skills_in_data_dir(
            data_dir,
            &project_scanned,
            &AgentSkillScope::Project,
            Some(project_id),
        )?;
        events.push(AgentSkillsUpdatedEvent {
            scope: AgentSkillScope::Project,
            project_id: Some(project_id),
            workspace_path: None,
        });

        if let Some(ws) = workspace_path.and_then(trim_workspace_path) {
            AgentSkillService::refresh_worktree(index, project_id, Path::new(ws));
            events.push(AgentSkillsUpdatedEvent {
                scope: AgentSkillScope::Project,
                project_id: Some(project_id),
                workspace_path: Some(ws.to_string()),
            });
        }
    }

    Ok((changed_count, events))
}

fn resolve_agent_skill_data_dir(app: &tauri::AppHandle) -> Result<PathBuf, CommandError> {
    crate::local_data_path::redwhisk_data_dir(app).map_err(|error| {
        CommandError::new(
            CommandErrorCode::ProjectPersistenceFailed,
            "Failed to load project data directory.",
        )
        .with_reason("loadFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })
}

fn agent_skill_local_data_lock_error() -> CommandError {
    CommandError::new(
        CommandErrorCode::ProjectPersistenceFailed,
        "Failed to initialize local data.",
    )
    .with_reason("loadFailed")
}

pub(crate) fn refresh_agent_skills_blocking(
    local_data: &RwLock<LocalDataService>,
    index: &AgentSkillIndex,
    data_dir: &Path,
    project_id: Option<i64>,
    workspace_path: Option<&str>,
    home_dir: Option<&Path>,
) -> Result<(u32, Vec<AgentSkillsUpdatedEvent>), CommandError> {
    initialize_shared_local_data(local_data, data_dir, agent_skill_local_data_lock_error)?;
    let project = match project_id {
        Some(project_id) => {
            let project = ProjectService::open_project_for_window_in_data_dir(
                data_dir,
                OpenProjectInput { project_id },
            )?;
            Some((project.id, PathBuf::from(project.repo_path)))
        }
        None => None,
    };
    let workspace_path = if project.is_some() {
        workspace_path.and_then(trim_workspace_path)
    } else {
        None
    };

    refresh_and_reconcile_with_events_blocking(
        index,
        data_dir,
        project.as_ref().map(|(id, path)| (*id, path.as_path())),
        workspace_path,
        home_dir,
    )
}

pub(crate) fn reconcile_global_saved_skills_blocking(
    local_data: &RwLock<LocalDataService>,
    index: &AgentSkillIndex,
    data_dir: &Path,
) -> Result<u32, CommandError> {
    initialize_shared_local_data(local_data, data_dir, agent_skill_local_data_lock_error)?;
    if matches!(
        index.global_status(),
        crate::types::agent_skill::AgentSkillRefreshStatus::Idle
    ) {
        AgentSkillService::refresh_global_from_home(index, None);
    }
    let scanned = index.snapshot_global();
    reconcile_saved_skills_in_data_dir(data_dir, &scanned, &AgentSkillScope::Global, None)
}

pub(crate) fn reconcile_project_saved_skills_blocking(
    local_data: &RwLock<LocalDataService>,
    index: &AgentSkillIndex,
    data_dir: &Path,
    project_id: i64,
) -> Result<u32, CommandError> {
    initialize_shared_local_data(local_data, data_dir, agent_skill_local_data_lock_error)?;
    let project = ProjectService::open_project_for_window_in_data_dir(
        data_dir,
        OpenProjectInput { project_id },
    )?;
    let repo_path = PathBuf::from(project.repo_path);
    if matches!(
        index.project_status(project_id),
        crate::types::agent_skill::AgentSkillRefreshStatus::Idle
    ) {
        AgentSkillService::refresh_project(index, project_id, &repo_path);
    }
    if matches!(
        index.global_status(),
        crate::types::agent_skill::AgentSkillRefreshStatus::Idle
    ) {
        AgentSkillService::refresh_global_from_home(index, None);
    }
    let scanned = scanned_skills_for_reconcile(
        &AgentSkillScope::Project,
        &index.snapshot_global(),
        &index.snapshot_project(project_id),
    );
    reconcile_saved_skills_in_data_dir(
        data_dir,
        &scanned,
        &AgentSkillScope::Project,
        Some(project_id),
    )
}

#[cfg(test)]
#[path = "agent_skill_commands_dto_tests.rs"]
mod dto_tests;
#[cfg(test)]
#[path = "agent_skill_commands_swr_tests.rs"]
mod swr_tests;
#[cfg(test)]
#[path = "agent_skill_commands_tests.rs"]
mod tests;
