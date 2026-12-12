use std::path::Path;

use super::git_fetcher::fetch_git_skill_to_staging;
use super::hash::{compute_skill_dir_sha256, validate_skill_root_with_fallback};
use super::staging::{
    allocate_unique_skill_dir, create_staging_dir, ensure_skills_root, open_managed_database,
    replace_dir_atomically, resolve_existing_or_new_managed_dir, saved_agent_skill_record_from_row,
    settings_db_error, skill_not_found, StagingDirGuard,
};
use super::zip_extractor::extract_zip_to_staging;
use crate::db::saved_agent_skill_repository::{SaveDualTrackSkillInput, SavedAgentSkillRepository};
use crate::types::agent_skill::AgentSkillScope;
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::managed_skill::{
    InstallSkillFromGitInput, InstallSkillFromZipInput, InstallSkillOutcome, InstallSkillResult,
    SkillInstallConflictPolicy, UpdateManagedSkillInput, UpdateManagedSkillResult,
};
use crate::types::saved_agent_skill::SkillSourceKind;

pub fn install_skill_from_git_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: InstallSkillFromGitInput,
) -> Result<InstallSkillResult, CommandError> {
    let data_dir = data_dir.as_ref();
    let skills_root = ensure_skills_root(data_dir)?;
    let staging = create_staging_dir(&skills_root)?;
    let fetched = fetch_git_skill_to_staging(&input.source_url, staging.path())?;
    let fallback = fetched.fallback_name.as_deref().unwrap_or("skill");

    install_from_staging(
        data_dir,
        &skills_root,
        staging,
        fallback,
        "git",
        Some(input.source_url.trim()),
        input.conflict_policy.unwrap_or_default(),
    )
}

pub fn install_skill_from_zip_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: InstallSkillFromZipInput,
) -> Result<InstallSkillResult, CommandError> {
    let trimmed = input.zip_path.trim();
    if trimmed.is_empty() {
        return Err(CommandError::new(
            CommandErrorCode::AgentProfileValidationFailed,
            "ZIP file path is required.",
        )
        .with_reason("skillArchiveInvalid"));
    }

    let data_dir = data_dir.as_ref();
    let skills_root = ensure_skills_root(data_dir)?;
    let staging = create_staging_dir(&skills_root)?;
    let zip_path = Path::new(trimmed);
    let extracted = extract_zip_to_staging(zip_path, staging.path())?;
    let stem_fallback = zip_path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("skill");
    let fallback = extracted.fallback_name.as_deref().unwrap_or(stem_fallback);

    install_from_staging(
        data_dir,
        &skills_root,
        staging,
        fallback,
        "zip",
        None,
        input.conflict_policy.unwrap_or_default(),
    )
}

pub fn update_managed_skill_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: UpdateManagedSkillInput,
) -> Result<UpdateManagedSkillResult, CommandError> {
    let data_dir = data_dir.as_ref();
    let database = open_managed_database(data_dir)?;
    let repo = SavedAgentSkillRepository::new(&database.connection);
    let existing = match repo.find_skill_by_id(input.id).map_err(settings_db_error)? {
        Some(row) if row.del == 0 => row,
        _ => return Err(skill_not_found(input.id)),
    };

    if existing.source_kind != SkillSourceKind::Managed || existing.source_origin != "git" {
        return Err(CommandError::new(
            CommandErrorCode::AgentProfileValidationFailed,
            "Only git-managed skills can be updated.",
        )
        .with_reason("skillNotManaged"));
    }
    let Some(source_url) = existing
        .source_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Err(CommandError::new(
            CommandErrorCode::AgentProfileValidationFailed,
            "Managed skill has no git source URL.",
        )
        .with_reason("skillNotManaged"));
    };

    let skills_root = ensure_skills_root(data_dir)?;
    let staging = create_staging_dir(&skills_root)?;
    let fetched = fetch_git_skill_to_staging(source_url, staging.path())?;
    let fallback = fetched.fallback_name.as_deref().unwrap_or(&existing.name);
    let meta = validate_skill_root_with_fallback(staging.path(), fallback)?;
    let new_sha = compute_skill_dir_sha256(staging.path())?;
    let previous_sha = existing.content_sha256.clone();

    if previous_sha.as_deref() == Some(new_sha.as_str()) {
        return Ok(UpdateManagedSkillResult {
            updated: false,
            previous_sha256: previous_sha,
            current_sha256: Some(new_sha),
            skill: saved_agent_skill_record_from_row(existing),
        });
    }

    let target_dir = resolve_existing_or_new_managed_dir(&skills_root, &existing);
    replace_dir_atomically(staging, &skills_root, &target_dir)?;
    let managed_path_str = target_dir.to_string_lossy().to_string();

    let updated_row = repo
        .save_dual_track_skill(SaveDualTrackSkillInput {
            id: Some(existing.id),
            name: &existing.name,
            scope: &AgentSkillScope::Global,
            project_id: None,
            skill_paths: &[],
            source_kind: SkillSourceKind::Managed,
            source_origin: "git",
            source_url: Some(source_url),
            managed_path: Some(&managed_path_str),
            content_sha256: Some(&new_sha),
            summary: &meta.summary,
        })
        .map_err(settings_db_error)?;

    Ok(UpdateManagedSkillResult {
        updated: true,
        previous_sha256: previous_sha,
        current_sha256: Some(new_sha),
        skill: saved_agent_skill_record_from_row(updated_row),
    })
}

fn install_from_staging(
    data_dir: &Path,
    skills_root: &Path,
    staging: StagingDirGuard,
    fallback_name: &str,
    source_origin: &str,
    source_url: Option<&str>,
    conflict_policy: SkillInstallConflictPolicy,
) -> Result<InstallSkillResult, CommandError> {
    let meta = validate_skill_root_with_fallback(staging.path(), fallback_name)?;
    let sha256 = compute_skill_dir_sha256(staging.path())?;
    let database = open_managed_database(data_dir)?;
    let repo = SavedAgentSkillRepository::new(&database.connection);
    let existing = repo
        .find_active_by_lower_name(&meta.name, None)
        .map_err(settings_db_error)?;

    let (outcome, target_id, final_name, target_dir) = match existing {
        None => {
            let dir = allocate_unique_skill_dir(skills_root, &meta.name);
            (InstallSkillOutcome::Installed, None, meta.name.clone(), dir)
        }
        Some(existing_row) => match conflict_policy {
            SkillInstallConflictPolicy::Skip => {
                return Ok(InstallSkillResult {
                    outcome: InstallSkillOutcome::Skipped,
                    skill: None,
                    message: Some(format!(
                        "Skill '{}' already exists and was skipped.",
                        existing_row.name
                    )),
                });
            }
            SkillInstallConflictPolicy::Overwrite => {
                let dir = resolve_existing_or_new_managed_dir(skills_root, &existing_row);
                (
                    InstallSkillOutcome::Overwritten,
                    Some(existing_row.id),
                    meta.name.clone(),
                    dir,
                )
            }
            SkillInstallConflictPolicy::Rename => {
                let renamed = allocate_unique_skill_name(&repo, &meta.name)?;
                let dir = allocate_unique_skill_dir(skills_root, &renamed);
                (InstallSkillOutcome::Renamed, None, renamed, dir)
            }
        },
    };

    replace_dir_atomically(staging, skills_root, &target_dir)?;
    let managed_path_str = target_dir.to_string_lossy().to_string();

    let saved = repo
        .save_dual_track_skill(SaveDualTrackSkillInput {
            id: target_id,
            name: &final_name,
            scope: &AgentSkillScope::Global,
            project_id: None,
            skill_paths: &[],
            source_kind: SkillSourceKind::Managed,
            source_origin,
            source_url,
            managed_path: Some(&managed_path_str),
            content_sha256: Some(&sha256),
            summary: &meta.summary,
        })
        .map_err(settings_db_error)?;

    Ok(InstallSkillResult {
        outcome,
        skill: Some(saved_agent_skill_record_from_row(saved)),
        message: None,
    })
}

fn allocate_unique_skill_name(
    repo: &SavedAgentSkillRepository<'_>,
    base_name: &str,
) -> Result<String, CommandError> {
    let mut index = 2usize;
    loop {
        let candidate = format!("{base_name}-{index}");
        if repo
            .find_active_by_lower_name(&candidate, None)
            .map_err(settings_db_error)?
            .is_none()
        {
            return Ok(candidate);
        }
        index += 1;
    }
}
