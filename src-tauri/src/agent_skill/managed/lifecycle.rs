use std::fs;
use std::path::{Path, PathBuf};

use super::hash::{compute_skill_dir_sha256, is_path_strictly_inside_root, managed_skills_root};
use super::staging::{
    find_active_skill, open_managed_database, persist_err, saved_agent_skill_record_from_row,
    settings_db_error, skill_not_found, write_file_atomically,
};
use crate::agent_skill::scanner::frontmatter::parse_skill_frontmatter;
use crate::db::agent_team_repository::AgentTeamRepository;
use crate::db::project_label_links_repository::ProjectLabelLinksRepository;
use crate::db::project_label_repository::ProjectLabelRepository;
use crate::db::project_repository::ProjectRepository;
use crate::db::saved_agent_skill_repository::{SaveDualTrackSkillInput, SavedAgentSkillRepository};
use crate::types::agent_skill::AgentSkillScope;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::managed_skill::{
    GetSavedAgentSkillDeleteImpactInput, ReadSavedAgentSkillContentInput,
    SavedAgentSkillContentResponse, SavedAgentSkillDeleteImpact, UpdateManagedSkillContentInput,
    UpdateManagedSkillContentResult,
};
use crate::types::saved_agent_skill::{
    DeleteSavedAgentSkillInput, SaveSavedAgentSkillInput, SavedAgentSkillPath,
    SavedAgentSkillRecord, SkillSourceKind,
};

pub fn read_saved_agent_skill_content_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: ReadSavedAgentSkillContentInput,
) -> Result<SavedAgentSkillContentResponse, CommandError> {
    let database = open_managed_database(data_dir)?;
    let repo = SavedAgentSkillRepository::new(&database.connection);
    let skill = find_active_skill(&repo, input.id)?;

    match skill.source_kind {
        SkillSourceKind::Managed => {
            let managed_path = skill
                .managed_path
                .as_deref()
                .ok_or_else(|| content_read_error("Managed skill directory path is missing."))?;
            let skill_md = Path::new(managed_path).join("SKILL.md");
            let content = fs::read_to_string(&skill_md).map_err(|err| {
                content_read_error(format!("Failed to read managed SKILL.md: {err}"))
            })?;
            Ok(SavedAgentSkillContentResponse {
                skill_id: skill.id,
                content,
                editable: true,
                resolved_path: Some(skill_md.to_string_lossy().to_string()),
                content_sha256: skill.content_sha256,
            })
        }
        SkillSourceKind::Local => {
            let resolved = skill
                .skill_paths
                .iter()
                .find_map(|entry| resolve_local_skill_md_path(&entry.path))
                .ok_or_else(|| {
                    content_read_error("No readable SKILL.md found on disk for local skill.")
                })?;
            let content = fs::read_to_string(&resolved).map_err(|err| {
                content_read_error(format!("Failed to read local SKILL.md: {err}"))
            })?;
            Ok(SavedAgentSkillContentResponse {
                skill_id: skill.id,
                content,
                editable: false,
                resolved_path: Some(resolved.to_string_lossy().to_string()),
                content_sha256: None,
            })
        }
    }
}

pub fn update_managed_skill_content_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: UpdateManagedSkillContentInput,
) -> Result<UpdateManagedSkillContentResult, CommandError> {
    let data_dir = data_dir.as_ref();
    let database = open_managed_database(data_dir)?;
    let repo = SavedAgentSkillRepository::new(&database.connection);
    let skill = find_active_skill(&repo, input.id)?;

    if skill.source_kind != SkillSourceKind::Managed {
        return Err(CommandError::new(
            CommandErrorCode::AgentProfileValidationFailed,
            "Local skills are read-only and cannot be edited.",
        )
        .with_reason("skillNotManaged"));
    }

    let managed_path_str = skill
        .managed_path
        .as_deref()
        .ok_or_else(|| content_read_error("Managed skill directory path is missing."))?;
    let managed_dir = Path::new(managed_path_str);
    if !is_path_strictly_inside_root(managed_dir, &managed_skills_root(data_dir)) {
        return Err(content_read_error(
            "Managed skill path is outside the managed skills directory.",
        ));
    }

    write_file_atomically(&managed_dir.join("SKILL.md"), input.content.as_bytes())?;
    let sha256 = compute_skill_dir_sha256(managed_dir)?;
    let summary = parse_skill_frontmatter(&input.content, &skill.name)
        .description
        .unwrap_or_default();

    let updated = repo
        .update_managed_content_metadata(skill.id, &sha256, &summary)
        .map_err(settings_db_error)?
        .ok_or_else(|| skill_not_found(skill.id))?;

    Ok(UpdateManagedSkillContentResult {
        skill: saved_agent_skill_record_from_row(updated),
        content: input.content,
    })
}

pub fn get_saved_agent_skill_delete_impact_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: GetSavedAgentSkillDeleteImpactInput,
) -> Result<SavedAgentSkillDeleteImpact, CommandError> {
    let database = open_managed_database(data_dir)?;
    let skill_repo = SavedAgentSkillRepository::new(&database.connection);
    let label_links_repo = ProjectLabelLinksRepository::new(&database.connection);
    let team_repo = AgentTeamRepository::new(&database.connection);
    let skill = find_active_skill(&skill_repo, input.id)?;
    let label_refs = label_links_repo
        .list_label_names_for_skill(skill.id, &skill.name)
        .map_err(settings_db_error)?;
    let team_member_refs = team_repo
        .list_active_member_refs_for_skill(skill.id)
        .map_err(settings_db_error)?;
    let location = match skill.source_kind {
        SkillSourceKind::Managed => skill.managed_path.clone(),
        SkillSourceKind::Local => skill.skill_paths.first().map(|p| p.path.clone()),
    };

    Ok(SavedAgentSkillDeleteImpact {
        skill_id: skill.id,
        source_kind: skill.source_kind,
        location,
        label_refs,
        team_member_refs,
    })
}

pub fn delete_saved_agent_skill_with_cleanup_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: DeleteSavedAgentSkillInput,
) -> Result<(), CommandError> {
    let data_dir = data_dir.as_ref();
    let database = open_managed_database(data_dir)?;
    let skill_repo = SavedAgentSkillRepository::new(&database.connection);
    let label_repo = ProjectLabelRepository::new(&database.connection);
    delete_saved_agent_skill_in_repos(&skill_repo, &label_repo, Some(data_dir), input)
}

pub fn delete_saved_agent_skill_in_repos(
    skill_repo: &SavedAgentSkillRepository<'_>,
    _label_repo: &ProjectLabelRepository<'_>,
    data_dir: Option<&Path>,
    input: DeleteSavedAgentSkillInput,
) -> Result<(), CommandError> {
    let skill = find_active_skill(skill_repo, input.id)?;
    if skill.source_kind == SkillSourceKind::Managed {
        if let (Some(data_dir), Some(managed_path_str)) = (data_dir, skill.managed_path.as_deref())
        {
            let target = Path::new(managed_path_str);
            if is_path_strictly_inside_root(target, &managed_skills_root(data_dir)) {
                fs::remove_dir_all(target)
                    .map_err(|err| persist_err("Failed to remove managed skill directory.", err))?;
            }
        }
    }

    let connection = skill_repo.connection();
    connection
        .execute_batch("SAVEPOINT delete_saved_agent_skill_tx;")
        .map_err(settings_db_error)?;
    let tx_result = (|| {
        AgentTeamRepository::new(connection)
            .delete_skill_references(skill.id)
            .map_err(settings_db_error)?;
        ProjectLabelLinksRepository::new(connection)
            .remove_skill_links_and_recompute_workflow_skill(skill.id, &skill.name)
            .map_err(settings_db_error)?;
        if !skill_repo
            .soft_delete_skill(skill.id)
            .map_err(settings_db_error)?
        {
            return Err(skill_not_found(skill.id));
        }
        Ok(())
    })();
    match tx_result {
        Ok(()) => {
            connection
                .execute_batch("RELEASE SAVEPOINT delete_saved_agent_skill_tx;")
                .map_err(settings_db_error)?;
            Ok(())
        }
        Err(error) => {
            let _ = connection.execute_batch(
                "ROLLBACK TO SAVEPOINT delete_saved_agent_skill_tx; RELEASE SAVEPOINT delete_saved_agent_skill_tx;",
            );
            Err(error)
        }
    }
}

pub fn save_local_saved_agent_skill(
    skill_repo: &SavedAgentSkillRepository<'_>,
    project_repo: &ProjectRepository<'_>,
    input: SaveSavedAgentSkillInput,
) -> Result<SavedAgentSkillRecord, CommandError> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(CommandError::new(
            CommandErrorCode::AgentProfileValidationFailed,
            "Skill name is required.",
        )
        .with_reason("skillNameRequired")
        .with_detail(ErrorDetail::new("Field").with_value("name", "name")));
    }

    let normalized_project_id = match input.scope {
        AgentSkillScope::Project => {
            let project_id = input.project_id.ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::AgentProfileValidationFailed,
                    "Project-scoped Skill requires a project_id.",
                )
                .with_reason("projectSkillRequiresProjectId")
            })?;
            if project_repo
                .find_by_id(project_id)
                .map_err(settings_db_error)?
                .is_none()
            {
                return Err(CommandError::new(
                    CommandErrorCode::ProjectNotFound,
                    "Project not found.",
                )
                .with_detail(ErrorDetail::new("Project").with_value("projectId", project_id)));
            }
            Some(project_id)
        }
        AgentSkillScope::Global => None,
    };

    if skill_repo
        .find_duplicate_name(name, &input.scope, normalized_project_id, input.id)
        .map_err(settings_db_error)?
        .is_some()
    {
        return Err(CommandError::new(
            CommandErrorCode::AgentProfileValidationFailed,
            "Skill name must be unique within scope.",
        )
        .with_reason("skillNameNotUnique")
        .with_detail(ErrorDetail::new("Field").with_value("name", "name")));
    }

    let summary = extract_summary_from_skill_paths(name, &input.skill_paths);
    let source_origin = if input.skill_paths.is_empty() {
        "local_manual"
    } else {
        "local_scan"
    };

    let row = skill_repo
        .save_dual_track_skill(SaveDualTrackSkillInput {
            id: input.id,
            name,
            scope: &input.scope,
            project_id: normalized_project_id,
            skill_paths: &input.skill_paths,
            source_kind: SkillSourceKind::Local,
            source_origin,
            source_url: None,
            managed_path: None,
            content_sha256: None,
            summary: &summary,
        })
        .map_err(settings_db_error)?;
    Ok(saved_agent_skill_record_from_row(row))
}

pub fn extract_summary_from_skill_paths(
    skill_name: &str,
    skill_paths: &[SavedAgentSkillPath],
) -> String {
    for entry in skill_paths {
        let Some(skill_md) = resolve_local_skill_md_path(&entry.path) else {
            continue;
        };
        if let Ok(content) = fs::read_to_string(&skill_md) {
            return parse_skill_frontmatter(&content, skill_name)
                .description
                .unwrap_or_default();
        }
    }
    String::new()
}

fn resolve_local_skill_md_path(raw_path: &str) -> Option<PathBuf> {
    let path = Path::new(raw_path.trim());
    if path.as_os_str().is_empty() {
        return None;
    }
    if path.is_file() {
        return Some(path.to_path_buf());
    }
    if path.is_dir() {
        let candidate = path.join("SKILL.md");
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn content_read_error(message: impl Into<String>) -> CommandError {
    CommandError::new(CommandErrorCode::SettingsPersistenceFailed, message)
        .with_reason("skillContentReadFailed")
}
