use std::collections::HashSet;

use rusqlite::{params, Connection, OptionalExtension};

use super::label_links_helpers::{
    dedup_preserving_order, label_database_error, label_not_found, validate_project_label_color,
    validate_project_label_name, with_savepoint,
};
use crate::db::project_label_issue_stats_queries::load_issue_stats_for_labels;
use crate::db::project_label_links_repository::ProjectLabelLinksRepository;
use crate::db::project_label_repository::{ProjectLabelRepository, ProjectLabelRow};
use crate::db::saved_agent_skill_repository::SavedAgentSkillRepository;
use crate::db::workflow_repository::WorkflowRepository;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::project_label::{
    ProjectLabelDeleteImpact, ProjectLabelListResponse, ProjectLabelRecord, ProjectLabelScope,
    SaveProjectLabelInput,
};

pub(super) fn list_global_project_labels(
    connection: &Connection,
    label_repo: &ProjectLabelRepository<'_>,
) -> Result<ProjectLabelListResponse, CommandError> {
    let rows = label_repo
        .list_all_active_labels()
        .map_err(label_database_error)?;
    let label_ids: Vec<i64> = rows.iter().map(|row| row.id).collect();
    let mut links_by_label = ProjectLabelLinksRepository::new(connection)
        .get_links_for_labels(&label_ids)
        .map_err(label_database_error)?;
    let mut issue_stats_by_label =
        load_issue_stats_for_labels(connection, &label_ids).map_err(label_database_error)?;

    let labels = rows
        .into_iter()
        .map(|row| {
            let links = links_by_label.remove(&row.id).unwrap_or_default();
            let issue_stats = issue_stats_by_label.remove(&row.id).unwrap_or_default();
            ProjectLabelRecord {
                id: row.id,
                name: row.name,
                scope: row.scope,
                project_id: row.project_id,
                color: row.color,
                workflow_skill: row.workflow_skill,
                workflow_ids: links.workflow_ids,
                skill_ids: links.skill_ids,
                del: row.del,
                issue_stats: Some(issue_stats),
            }
        })
        .collect();

    Ok(ProjectLabelListResponse { labels })
}

pub(super) fn save_global_project_label(
    connection: &Connection,
    label_repo: &ProjectLabelRepository<'_>,
    input: SaveProjectLabelInput,
) -> Result<ProjectLabelRecord, CommandError> {
    let name = validate_project_label_name(&input.name)?;
    let color = validate_project_label_color(&input.color)?;

    if let Some(existing_id) = input.id {
        let existing = label_repo
            .find_label_by_id(existing_id)
            .map_err(label_database_error)?;
        if existing.as_ref().is_none_or(|row| row.del != 0) {
            return Err(label_not_found(existing_id));
        }
    }

    ensure_global_label_name_unique(label_repo, &name, input.id)?;

    let links_repo = ProjectLabelLinksRepository::new(connection);
    let existing_links = match input.id {
        Some(existing_id) => links_repo
            .get_label_links(existing_id)
            .map_err(label_database_error)?,
        None => Default::default(),
    };

    let workflow_ids = match input.workflow_ids {
        Some(raw_ids) => validate_workflow_ids(connection, &raw_ids)?,
        None => existing_links.workflow_ids,
    };

    let (skill_ids, legacy_workflow_skill) = resolve_skill_links(
        connection,
        input.skill_ids.as_deref(),
        input.workflow_skill.as_deref(),
    )?;

    with_savepoint(connection, "save_global_project_label", || {
        let saved_row = label_repo
            .save_label(
                input.id,
                &name,
                &ProjectLabelScope::Global,
                None,
                &color,
                legacy_workflow_skill.as_deref(),
            )
            .map_err(label_database_error)?;

        let recomputed_skill = links_repo
            .replace_label_links(saved_row.id, &workflow_ids, &skill_ids)
            .map_err(label_database_error)?;

        let final_workflow_skill = if skill_ids.is_empty() && legacy_workflow_skill.is_some() {
            connection
                .execute(
                    "UPDATE project_labels
                     SET workflow_skill = ?1,
                         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                     WHERE id = ?2",
                    params![legacy_workflow_skill, saved_row.id],
                )
                .map_err(label_database_error)?;
            legacy_workflow_skill.clone()
        } else {
            recomputed_skill
        };

        let refreshed_links = links_repo
            .get_label_links(saved_row.id)
            .map_err(label_database_error)?;
        let refreshed_row: ProjectLabelRow = label_repo
            .find_label_by_id(saved_row.id)
            .map_err(label_database_error)?
            .unwrap_or(saved_row);
        let mut issue_stats_by_label = load_issue_stats_for_labels(connection, &[refreshed_row.id])
            .map_err(label_database_error)?;
        let issue_stats = issue_stats_by_label
            .remove(&refreshed_row.id)
            .unwrap_or_default();

        Ok(ProjectLabelRecord {
            id: refreshed_row.id,
            name: refreshed_row.name,
            scope: refreshed_row.scope,
            project_id: refreshed_row.project_id,
            color: refreshed_row.color,
            workflow_skill: final_workflow_skill,
            workflow_ids: refreshed_links.workflow_ids,
            skill_ids: refreshed_links.skill_ids,
            del: refreshed_row.del,
            issue_stats: Some(issue_stats),
        })
    })
}

pub(super) fn get_project_label_delete_impact(
    connection: &Connection,
    label_repo: &ProjectLabelRepository<'_>,
    label_id: i64,
) -> Result<ProjectLabelDeleteImpact, CommandError> {
    let existing = label_repo
        .find_label_by_id(label_id)
        .map_err(label_database_error)?;
    if existing.as_ref().is_none_or(|row| row.del != 0) {
        return Err(label_not_found(label_id));
    }

    let impact = ProjectLabelLinksRepository::new(connection)
        .get_delete_impact(label_id)
        .map_err(label_database_error)?;
    let mut issue_stats_by_label =
        load_issue_stats_for_labels(connection, &[label_id]).map_err(label_database_error)?;
    let issue_stats = issue_stats_by_label.remove(&label_id).unwrap_or_default();

    Ok(ProjectLabelDeleteImpact {
        label_id,
        workflow_names: impact.workflow_names,
        skill_names: impact.skill_names,
        issue_stats: Some(issue_stats),
    })
}

pub(super) fn delete_project_label_and_links(
    connection: &Connection,
    label_repo: &ProjectLabelRepository<'_>,
    label_id: i64,
) -> Result<(), CommandError> {
    with_savepoint(connection, "delete_project_label_and_links", || {
        let deleted = label_repo
            .soft_delete_label(label_id)
            .map_err(label_database_error)?;
        if !deleted {
            return Err(label_not_found(label_id));
        }
        ProjectLabelLinksRepository::new(connection)
            .delete_links_for_label(label_id)
            .map_err(label_database_error)?;
        Ok(())
    })
}

fn ensure_global_label_name_unique(
    label_repo: &ProjectLabelRepository<'_>,
    name: &str,
    excluding_id: Option<i64>,
) -> Result<(), CommandError> {
    let duplicate = label_repo
        .find_active_duplicate_name_global(name, excluding_id)
        .map_err(label_database_error)?;
    if duplicate.is_none() {
        return Ok(());
    }
    Err(CommandError::new(
        CommandErrorCode::AgentProfileValidationFailed,
        "Global label name must be unique.",
    )
    .with_reason("labelNameNotUnique")
    .with_detail(ErrorDetail::new("Field").with_value("name", "name")))
}

fn validate_workflow_ids(
    connection: &Connection,
    raw_ids: &[i64],
) -> Result<Vec<i64>, CommandError> {
    let deduped = dedup_preserving_order(raw_ids);
    let workflow_repo = WorkflowRepository::new(connection);
    for workflow_id in &deduped {
        let exists = workflow_repo
            .find_workflow_by_id(*workflow_id)
            .map_err(label_database_error)?
            .is_some();
        if !exists {
            return Err(CommandError::new(
                CommandErrorCode::AgentProfileValidationFailed,
                "Workflow definition was not found or has been deleted.",
            )
            .with_reason("workflowDefinitionNotFound")
            .with_detail(
                ErrorDetail::new("WorkflowDefinition").with_value("workflowId", *workflow_id),
            ));
        }
    }
    Ok(deduped)
}

fn resolve_skill_links(
    connection: &Connection,
    raw_skill_ids: Option<&[i64]>,
    raw_workflow_skill: Option<&str>,
) -> Result<(Vec<i64>, Option<String>), CommandError> {
    if let Some(skill_ids) = raw_skill_ids {
        let deduped = dedup_preserving_order(skill_ids);
        if !deduped.is_empty() {
            let found = SavedAgentSkillRepository::new(connection)
                .find_skills_by_ids(&deduped)
                .map_err(label_database_error)?;
            let active_ids: HashSet<i64> = found.into_iter().map(|row| row.id).collect();
            for skill_id in &deduped {
                if !active_ids.contains(skill_id) {
                    return Err(CommandError::new(
                        CommandErrorCode::AgentProfileValidationFailed,
                        "Skill was not found or has been deleted.",
                    )
                    .with_reason("skillNotFound")
                    .with_detail(
                        ErrorDetail::new("SavedAgentSkill").with_value("skillId", *skill_id),
                    ));
                }
            }
        }
        return Ok((deduped, None));
    }

    let normalized_name = raw_workflow_skill.and_then(|value| {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    });

    if let Some(skill_name) = normalized_name {
        let matched_id: Option<i64> = connection
            .query_row(
                "SELECT id
                 FROM saved_agent_skills
                 WHERE del = 0 AND lower(name) = lower(?1)
                 ORDER BY CASE scope WHEN 'global' THEN 0 ELSE 1 END ASC, id ASC
                 LIMIT 1",
                params![&skill_name],
                |row| row.get(0),
            )
            .optional()
            .map_err(label_database_error)?;
        if let Some(skill_id) = matched_id {
            return Ok((vec![skill_id], None));
        }
        return Ok((Vec::new(), Some(skill_name)));
    }

    Ok((Vec::new(), None))
}
