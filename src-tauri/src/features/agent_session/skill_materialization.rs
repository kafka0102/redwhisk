use std::collections::HashSet;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use rusqlite::Connection;

use super::service::{
    agent_session_database_error, current_epoch_millis, AgentSessionService, SessionLaunchContext,
};
use crate::agent::ProviderSpawnOverrides;
use crate::agent_skill::materialization::{
    materialize_session_skills, rollback_session_materialization, MaterializeSessionSkillsRequest,
    MaterializedSessionSkills, SkillMaterializationSource,
};
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::saved_agent_skill_repository::{SavedAgentSkillRepository, SavedAgentSkillRow};
use crate::db::skill_delivery_receipt_repository::{
    NewSkillDeliveryReceipt, SkillDeliveryReceiptRepository, SkillDeliveryReceiptRow,
};
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::AgentSessionRecord;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::managed_skill::{SessionSkillReceiptsResponse, SkillDeliveryReceiptRecord};
use crate::types::saved_agent_skill::SkillSourceKind;

pub(super) fn resolve_active_skills(
    connection: &Connection,
    skill_ids: &[i64],
    workflow_skill_name: Option<&str>,
    agent_type: &AgentType,
) -> Result<Vec<SkillMaterializationSource>, CommandError> {
    let repo = SavedAgentSkillRepository::new(connection);
    let mut rows = Vec::new();
    let mut seen_ids = HashSet::new();

    if !skill_ids.is_empty() {
        for row in repo
            .find_skills_by_ids(skill_ids)
            .map_err(agent_session_database_error)?
        {
            if seen_ids.insert(row.id) {
                rows.push(row);
            }
        }
    }

    if let Some(name) = workflow_skill_name.map(str::trim).filter(|n| !n.is_empty()) {
        if let Some(row) = repo
            .find_active_by_lower_name(name, None)
            .map_err(agent_session_database_error)?
        {
            if seen_ids.insert(row.id) {
                rows.push(row);
            }
        }
    }

    Ok(rows
        .into_iter()
        .filter_map(|row| skill_row_to_source(row, agent_type))
        .collect())
}

fn skill_row_to_source(
    row: SavedAgentSkillRow,
    agent_type: &AgentType,
) -> Option<SkillMaterializationSource> {
    let source_dir = match row.source_kind {
        SkillSourceKind::Managed => row.managed_path.as_deref().map(PathBuf::from)?,
        SkillSourceKind::Local => {
            let entry = row
                .skill_paths
                .iter()
                .find(|p| &p.agent_type == agent_type)
                .or_else(|| row.skill_paths.first())?;
            let path = Path::new(&entry.path);
            if path.file_name() == Some(OsStr::new("SKILL.md")) || path.is_file() {
                path.parent()?.to_path_buf()
            } else {
                path.to_path_buf()
            }
        }
    };

    Some(SkillMaterializationSource {
        skill_id: Some(row.id),
        skill_name: row.name,
        source_kind: row.source_kind,
        source_dir,
    })
}

pub(super) fn materialize_and_persist_session_skills(
    connection: &Connection,
    data_dir: &Path,
    session_id: i64,
    launch: &SessionLaunchContext,
    skill_ids: &[i64],
    workflow_skill_name: Option<&str>,
) -> Result<MaterializedSessionSkills, CommandError> {
    let skills = resolve_active_skills(
        connection,
        skill_ids,
        workflow_skill_name,
        &launch.profile.agent_type,
    )?;
    let materialized = materialize_session_skills(&MaterializeSessionSkillsRequest {
        data_dir: data_dir.to_path_buf(),
        session_id,
        agent_type: launch.profile.agent_type.clone(),
        workspace_mode: launch.workspace_mode,
        worktree_path: launch.workspace_path.as_deref().map(PathBuf::from),
        skills,
        base_codex_home: None,
    })?;

    if !materialized.receipts.is_empty() {
        let now_ms = match current_epoch_millis() {
            Ok(ts) => ts,
            Err(err) => {
                let _ = rollback_session_materialization(data_dir, session_id);
                return Err(err);
            }
        };
        let new_receipts: Vec<NewSkillDeliveryReceipt<'_>> = materialized
            .receipts
            .iter()
            .map(|r| NewSkillDeliveryReceipt {
                skill_id: r.skill_id,
                source_kind: r.source_kind,
                skill_name: &r.skill_name,
                delivery_mode: r.delivery_mode,
                materialized_path: r.materialized_path.as_deref(),
                byte_size: r.byte_size,
                content_sha256: &r.content_sha256,
                verified: r.verified,
            })
            .collect();
        if let Err(err) = SkillDeliveryReceiptRepository::new(connection).insert_receipts(
            session_id,
            &new_receipts,
            now_ms,
        ) {
            let _ = rollback_session_materialization(data_dir, session_id);
            return Err(agent_session_database_error(err));
        }
    }

    Ok(materialized)
}

pub(super) fn merge_tui_skill_launch(
    spawn_command: &mut String,
    extra_env: &mut Vec<(String, String)>,
    materialized: &MaterializedSessionSkills,
) {
    merge_tui_args_and_env(
        spawn_command,
        extra_env,
        &materialized.extra_args,
        &materialized.extra_env,
    );
}

pub(super) fn merge_tui_overrides(
    spawn_command: &mut String,
    extra_env: &mut Vec<(String, String)>,
    overrides: &ProviderSpawnOverrides,
) {
    merge_tui_args_and_env(
        spawn_command,
        extra_env,
        &overrides.extra_args,
        &overrides.extra_env,
    );
}

fn merge_tui_args_and_env(
    spawn_command: &mut String,
    extra_env: &mut Vec<(String, String)>,
    extra_args: &[String],
    override_env: &[(String, String)],
) {
    for arg in extra_args {
        let quoted = format!("'{}'", arg.replace('\'', "'\"'\"'"));
        spawn_command.push(' ');
        spawn_command.push_str(&quoted);
    }
    for (key, value) in override_env {
        if let Some(existing) = extra_env.iter_mut().find(|(k, _)| k == key) {
            existing.1 = value.clone();
        } else {
            extra_env.push((key.clone(), value.clone()));
        }
    }
}

pub(super) fn resolve_resume_skill_materialization(
    connection: &Connection,
    data_dir: &Path,
    session: &AgentSessionRecord,
    agent_type: &AgentType,
) -> ProviderSpawnOverrides {
    let Ok(receipts) =
        SkillDeliveryReceiptRepository::new(connection).list_by_session_id(session.id)
    else {
        return ProviderSpawnOverrides::default();
    };
    if receipts.is_empty() {
        return ProviderSpawnOverrides::default();
    }
    let skill_ids: Vec<i64> = receipts.into_iter().filter_map(|r| r.skill_id).collect();
    let Ok(skills) = resolve_active_skills(
        connection,
        &skill_ids,
        session.workflow_skill_name.as_deref(),
        agent_type,
    ) else {
        return ProviderSpawnOverrides::default();
    };
    match materialize_session_skills(&MaterializeSessionSkillsRequest {
        data_dir: data_dir.to_path_buf(),
        session_id: session.id,
        agent_type: agent_type.clone(),
        workspace_mode: session.workspace_mode,
        worktree_path: session.workspace_path.as_deref().map(PathBuf::from),
        skills,
        base_codex_home: None,
    }) {
        Ok(mat) => ProviderSpawnOverrides {
            extra_args: mat.extra_args,
            extra_env: mat.extra_env,
            mcp_servers: Vec::new(),
        },
        Err(_) => ProviderSpawnOverrides::default(),
    }
}

pub(super) fn rollback_session_materialization_with_receipts(
    connection: &Connection,
    data_dir: Option<&Path>,
    session_id: i64,
) {
    let _ = SkillDeliveryReceiptRepository::new(connection).delete_by_session_id(session_id);
    if let Some(dir) = data_dir {
        let _ = rollback_session_materialization(dir, session_id);
    } else if let Some(dir) = connection
        .path()
        .filter(|path| !path.is_empty())
        .and_then(|path| Path::new(path).parent())
    {
        let _ = rollback_session_materialization(dir, session_id);
    }
}

impl AgentSessionService<'_> {
    pub(super) fn materialize_structured_skills(
        &self,
        data_dir: &Path,
        session_id: i64,
        launch: &SessionLaunchContext,
        skill_ids: &[i64],
        workflow_skill_name: Option<&str>,
    ) -> Result<MaterializedSessionSkills, CommandError> {
        materialize_and_persist_session_skills(
            self.issue_repository.connection(),
            data_dir,
            session_id,
            launch,
            skill_ids,
            workflow_skill_name,
        )
    }

    pub(super) fn materialize_standalone_structured_skills_or_rollback(
        &self,
        data_dir: &Path,
        session_id: i64,
        launch: &SessionLaunchContext,
        skill_ids: &[i64],
    ) -> Result<MaterializedSessionSkills, CommandError> {
        let res = self.materialize_structured_skills(data_dir, session_id, launch, skill_ids, None);
        if res.is_err() {
            let _ = self.rollback_standalone_session(data_dir, session_id);
        }
        res
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn materialize_tui_skills(
        &self,
        data_dir: &Path,
        session_id: i64,
        launch: &SessionLaunchContext,
        skill_ids: &[i64],
        workflow_skill_name: Option<&str>,
        mut spawn_command: String,
        mut extra_env: Vec<(String, String)>,
    ) -> Result<(String, Vec<(String, String)>), CommandError> {
        let materialized = self.materialize_structured_skills(
            data_dir,
            session_id,
            launch,
            skill_ids,
            workflow_skill_name,
        )?;
        merge_tui_skill_launch(&mut spawn_command, &mut extra_env, &materialized);
        Ok((spawn_command, extra_env))
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn materialize_standalone_tui_skills_or_rollback(
        &self,
        data_dir: &Path,
        session_id: i64,
        launch: &SessionLaunchContext,
        skill_ids: &[i64],
        spawn_command: String,
        extra_env: Vec<(String, String)>,
    ) -> Result<(String, Vec<(String, String)>), CommandError> {
        let res = self.materialize_tui_skills(
            data_dir,
            session_id,
            launch,
            skill_ids,
            None,
            spawn_command,
            extra_env,
        );
        if res.is_err() {
            let _ = self.rollback_standalone_session(data_dir, session_id);
        }
        res
    }

    pub fn list_session_skill_receipts(
        &self,
        session_id: i64,
    ) -> Result<SessionSkillReceiptsResponse, CommandError> {
        let session = AgentSessionRepository::new(self.issue_repository.connection())
            .find_by_id(session_id)
            .map_err(agent_session_database_error)?;
        if session.is_none() {
            return Err(CommandError::new(
                CommandErrorCode::IssueNotFound,
                "Agent session not found.",
            )
            .with_reason("sessionNotFound")
            .with_detail(ErrorDetail::new("AgentSession").with_value("sessionId", session_id)));
        }

        let rows = SkillDeliveryReceiptRepository::new(self.issue_repository.connection())
            .list_by_session_id(session_id)
            .map_err(agent_session_database_error)?;
        let receipts = rows.into_iter().map(receipt_row_to_record).collect();
        Ok(SessionSkillReceiptsResponse { receipts })
    }
}

fn receipt_row_to_record(row: SkillDeliveryReceiptRow) -> SkillDeliveryReceiptRecord {
    SkillDeliveryReceiptRecord {
        id: row.id,
        session_id: row.session_id,
        skill_id: row.skill_id,
        source_kind: row.source_kind,
        skill_name: row.skill_name,
        delivery_mode: row.delivery_mode,
        materialized_path: row.materialized_path,
        byte_size: row.byte_size,
        content_sha256: row.content_sha256,
        verified: row.verified,
        created_at: row.created_at,
    }
}
