use std::path::Path;

use tauri::Emitter;

use crate::agent_skill::index::{AgentSkillIndex, SkillRefreshKey, SkillSwrPlan};
use crate::agent_skill::reconcile::reconcile_saved_skills_in_data_dir;
use crate::agent_skill::service::AgentSkillService;
use crate::features::project::ProjectService;
use crate::types::agent_skill::{AgentSkillScope, AgentSkillsUpdatedEvent};
use crate::types::project::OpenProjectInput;

use super::agent_skill_commands::AGENT_SKILLS_UPDATED_EVENT;

pub(super) fn emit_agent_skills_updated(app: &tauri::AppHandle, event: AgentSkillsUpdatedEvent) {
    let _ = app.emit(AGENT_SKILLS_UPDATED_EVENT, event);
}

pub(super) fn schedule_swr_refresh(
    app: tauri::AppHandle,
    index: AgentSkillIndex,
    plan: SkillSwrPlan,
) {
    if plan.refresh_global {
        if let Some(guard) = index.try_begin_refresh(SkillRefreshKey::Global) {
            let app_handle = app.clone();
            let worker_index = index.clone();
            tauri::async_runtime::spawn(async move {
                let data_dir = crate::local_data_path::redwhisk_data_dir(&app_handle).ok();
                let event = tauri::async_runtime::spawn_blocking(move || {
                    let _guard = guard;
                    swr_refresh_global_blocking(&worker_index, data_dir.as_deref(), None)
                })
                .await
                .ok()
                .flatten();
                if let Some(event) = event {
                    emit_agent_skills_updated(&app_handle, event);
                }
            });
        }
    }

    if let Some(project_id) = plan.refresh_project {
        if let Some(guard) = index.try_begin_refresh(SkillRefreshKey::Project(project_id)) {
            let app_handle = app.clone();
            let worker_index = index.clone();
            tauri::async_runtime::spawn(async move {
                let data_dir = crate::local_data_path::redwhisk_data_dir(&app_handle).ok();
                let event = tauri::async_runtime::spawn_blocking(move || {
                    let _guard = guard;
                    let data_dir = data_dir?;
                    let project = ProjectService::open_project_for_window_in_data_dir(
                        &data_dir,
                        OpenProjectInput { project_id },
                    )
                    .ok()?;
                    swr_refresh_project_blocking(
                        &worker_index,
                        project_id,
                        Path::new(&project.repo_path),
                    )
                })
                .await
                .ok()
                .flatten();
                if let Some(event) = event {
                    emit_agent_skills_updated(&app_handle, event);
                }
            });
        }
    }

    if let Some((project_id, workspace_path)) = plan.refresh_worktree {
        if let Some(guard) =
            index.try_begin_refresh(SkillRefreshKey::worktree(project_id, &workspace_path))
        {
            let app_handle = app;
            let worker_index = index;
            tauri::async_runtime::spawn(async move {
                let event = tauri::async_runtime::spawn_blocking(move || {
                    let _guard = guard;
                    swr_refresh_worktree_blocking(
                        &worker_index,
                        project_id,
                        Path::new(&workspace_path),
                        &workspace_path,
                    )
                })
                .await
                .ok()
                .flatten();
                if let Some(event) = event {
                    emit_agent_skills_updated(&app_handle, event);
                }
            });
        }
    }
}

pub(crate) fn swr_refresh_global_blocking(
    index: &AgentSkillIndex,
    data_dir: Option<&Path>,
    home_dir: Option<&Path>,
) -> Option<AgentSkillsUpdatedEvent> {
    let changed = AgentSkillService::refresh_global_if_changed(index, home_dir);
    if !changed {
        return None;
    }
    if let Some(data_dir) = data_dir {
        let scanned = index.snapshot_global();
        let _ =
            reconcile_saved_skills_in_data_dir(data_dir, &scanned, &AgentSkillScope::Global, None);
    }
    Some(AgentSkillsUpdatedEvent {
        scope: AgentSkillScope::Global,
        project_id: None,
        workspace_path: None,
    })
}

pub(crate) fn swr_refresh_project_blocking(
    index: &AgentSkillIndex,
    project_id: i64,
    repo_path: &Path,
) -> Option<AgentSkillsUpdatedEvent> {
    let changed = AgentSkillService::refresh_project_if_changed(index, project_id, repo_path);
    changed.then_some(AgentSkillsUpdatedEvent {
        scope: AgentSkillScope::Project,
        project_id: Some(project_id),
        workspace_path: None,
    })
}

pub(crate) fn swr_refresh_worktree_blocking(
    index: &AgentSkillIndex,
    project_id: i64,
    workspace_dir: &Path,
    event_workspace_path: &str,
) -> Option<AgentSkillsUpdatedEvent> {
    let changed = AgentSkillService::refresh_worktree_if_changed(index, project_id, workspace_dir);
    changed.then(|| AgentSkillsUpdatedEvent {
        scope: AgentSkillScope::Project,
        project_id: Some(project_id),
        workspace_path: Some(event_workspace_path.to_string()),
    })
}
