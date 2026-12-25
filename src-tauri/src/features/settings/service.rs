use std::path::Path;

use crate::agent::command_detector::{AgentCommandDetector, ShellAgentCommandDetector};
use crate::agent::provider_descriptor::descriptor_for;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::connection::{DatabaseConfig, PooledDatabase};
use crate::db::project_label_repository::ProjectLabelRepository;
use crate::db::project_repository::ProjectRepository;
use crate::db::saved_agent_skill_repository::SavedAgentSkillRepository;
#[cfg(test)]
use crate::types::agent_profile::AgentType;
use crate::types::agent_profile::{
    AgentCommandCheckResult, AgentProfileListResponse, AgentProfileRecord, AgentScope,
    DeleteAgentProfileInput, ListAgentProfilesInput, PreviewAgentCommandArgsInput,
    SaveAgentDisplayOrderInput, SaveAgentProfileInput, TestAgentCommandInput,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::project_label::{
    DeleteProjectLabelInput, GetProjectLabelDeleteImpactInput, ListProjectLabelsInput,
    ProjectLabelDeleteImpact, ProjectLabelListResponse, ProjectLabelRecord, SaveProjectLabelInput,
};
use crate::types::saved_agent_skill::{
    DeleteSavedAgentSkillInput, ListSavedAgentSkillsInput, SaveSavedAgentSkillInput,
    SavedAgentSkillListResponse, SavedAgentSkillRecord,
};

use super::agent_command_check::map_agent_command_verify_error;
use super::agent_profile_capacity::{ensure_agent_profile_capacity, AGENT_PROFILE_LIMIT_PER_SCOPE};
use super::builtin_agents::{
    builtin_seed_command_name, default_builtin_profile_input, BUILTIN_AGENT_SEED_ORDER,
};

pub struct SettingsService<'connection, TDetector> {
    repository: AgentProfileRepository<'connection>,
    project_label_repository: ProjectLabelRepository<'connection>,
    saved_agent_skill_repository: SavedAgentSkillRepository<'connection>,
    project_repository: ProjectRepository<'connection>,
    detector: TDetector,
}

impl<'connection, TDetector> SettingsService<'connection, TDetector>
where
    TDetector: AgentCommandDetector,
{
    pub fn new(
        repository: AgentProfileRepository<'connection>,
        project_label_repository: ProjectLabelRepository<'connection>,
        saved_agent_skill_repository: SavedAgentSkillRepository<'connection>,
        project_repository: ProjectRepository<'connection>,
        detector: TDetector,
    ) -> Self {
        Self {
            repository,
            project_label_repository,
            saved_agent_skill_repository,
            project_repository,
            detector,
        }
    }

    pub fn detect_codex_command(&self) -> Result<AgentCommandCheckResult, CommandError> {
        self.detector
            .detect_codex_command()
            .map(|command| AgentCommandCheckResult {
                command,
                detected_agent_type: None,
                version_output: None,
            })
            .map_err(agent_command_error)
    }

    /// 启动时异步检测 + 幂等播种当前可见内置 agent（ADR-0020 / ADR-0060）。
    ///
    /// 按 `[codex, claude, opencode, grok, antigravity(agy)]` 顺序逐个探测命令；探测成功且库中**无任何
    /// 记录（含软删 `del=1`）**则按内置默认值表插入一条 global profile。探测失败（未装）
    /// 或已存在记录则静默跳过。单条 profile 写入失败会记 stderr 但不阻断其余 agent 播种。
    /// DeepSeek 的配置入口当前暂隐，因此不探测 `dsh`、不自动播种；已有记录与 provider 不变。
    pub fn seed_builtin_agents(&self) -> Result<(), CommandError> {
        let mut global_count = self
            .repository
            .count_active_profiles_by_scope(&AgentScope::Global, None, None)
            .map_err(settings_database_error)?;
        for agent_type in BUILTIN_AGENT_SEED_ORDER {
            if global_count >= AGENT_PROFILE_LIMIT_PER_SCOPE {
                break;
            }
            // 先查是否已播种：命令探测要拉起 login/interactive shell（.zshrc 带 nvm 等
            // 配置时每个命令数秒），每次启动为 5 个已播种 agent 白跑探测会明显加重开机负载。
            let already_seeded = self
                .repository
                .exists_profile_by_agent_type(agent_type.clone())
                .map_err(settings_database_error)?;
            if already_seeded {
                continue;
            }

            let detected_command = match self
                .detector
                .detect_command(builtin_seed_command_name(&agent_type))
            {
                Ok(command) => command,
                Err(_) => continue,
            };

            let default_input =
                default_builtin_profile_input(agent_type.clone(), &detected_command);
            match self.repository.save_profile(
                default_input.id,
                &default_input.name,
                default_input.agent_type,
                &default_input.command,
                &default_input.scope,
                default_input.project_id,
                &default_input.mode,
                default_input.dangerous,
                default_input.default_skill.trim(),
                default_input.prompt_template.trim(),
                &default_input.display_mode,
                default_input.enabled,
            ) {
                Ok(_) => global_count += 1,
                Err(error) => {
                    // 单条失败不阻断其余 agent 播种；上层 setup 钩子只关心整体是否 OK。
                    eprintln!("[settings] failed to seed builtin agent {agent_type:?}: {error}");
                }
            }
        }
        Ok(())
    }

    /// 预览给定 profile 启动 PTY 时实际带上的 CLI 参数（ADR-0020）。
    ///
    /// 复用 `provider_descriptor::descriptor_for(agent_type).build_command_snapshot_with_bypass`
    /// 计算命令行，再剥掉命令本身只返回参数部分。`dangerous=false` 时不补 bypass 参数；
    /// OpenCode 在 dangerous 时返回 `--auto`；Grok 在 dangerous 时返回 `--always-approve`。
    pub fn preview_agent_command_args(
        &self,
        input: PreviewAgentCommandArgsInput,
    ) -> Result<Vec<String>, CommandError> {
        let command = validate_command(&input.command)?;
        let descriptor = descriptor_for(&input.agent_type);
        let command_line = if input.dangerous {
            descriptor.build_command_snapshot_with_bypass(&command)
        } else {
            command.trim().to_string()
        };

        let mut parts = command_line.split_whitespace();
        let _ = parts.next();
        Ok(parts.map(String::from).collect())
    }

    pub fn test_agent_command(
        &self,
        input: TestAgentCommandInput,
    ) -> Result<AgentCommandCheckResult, CommandError> {
        let command = validate_command(&input.command)?;

        self.detector
            .verify_agent_command(&input.agent_type, &command)
            .map(|verified| AgentCommandCheckResult {
                command: verified.command,
                detected_agent_type: Some(verified.detected_agent_type),
                version_output: verified.version_output,
            })
            .map_err(map_agent_command_verify_error)
    }

    pub fn list_agent_profiles(
        &self,
        input: ListAgentProfilesInput,
    ) -> Result<AgentProfileListResponse, CommandError> {
        if input.scope == AgentScope::Project {
            if let Some(project_id) = input.project_id {
                self.ensure_project_exists(project_id)?;
            }
        }

        let profiles = self
            .repository
            .list_profiles_by_scope(&input.scope, input.project_id)
            .map_err(settings_database_error)?
            .into_iter()
            .map(agent_profile_record_from_row)
            .collect();

        Ok(AgentProfileListResponse { profiles })
    }

    pub fn list_project_labels(
        &self,
        _input: Option<ListProjectLabelsInput>,
    ) -> Result<ProjectLabelListResponse, CommandError> {
        super::label_links::list_global_project_labels(
            self.repository.connection(),
            &self.project_label_repository,
        )
    }

    pub fn save_agent_profile(
        &self,
        input: SaveAgentProfileInput,
    ) -> Result<AgentProfileRecord, CommandError> {
        let name = validate_name(&input.name)?;
        let command = validate_command(&input.command)?;

        if input.scope == AgentScope::Project {
            let project_id = input.project_id.ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::AgentProfileValidationFailed,
                    "项目级 Agent 必须指定 project_id。",
                )
                .with_reason("projectAgentRequiresProjectId")
            })?;
            self.ensure_project_exists(project_id)?;
        }

        let active_count = self
            .repository
            .count_active_profiles_by_scope(&input.scope, input.project_id, input.id)
            .map_err(settings_database_error)?;
        ensure_agent_profile_capacity(&input.scope, active_count)?;

        self.detector
            .verify_agent_command(&input.agent_type, &command)
            .map_err(map_agent_command_verify_error)?;

        let display_mode = descriptor_for(&input.agent_type)
            .accepted_display_mode(&input.display_mode)
            .map_err(|_| {
                CommandError::new(
                    CommandErrorCode::AgentProfileValidationFailed,
                    "该智能体的展示形式只能是 json。",
                )
                .with_reason("displayModeLocked")
                .with_detail(ErrorDetail::new("Field").with_value("name", "displayMode"))
            })?;
        let row = self
            .repository
            .save_profile(
                input.id,
                &name,
                input.agent_type,
                &command,
                &input.scope,
                input.project_id,
                &input.mode,
                input.dangerous,
                input.default_skill.trim(),
                input.prompt_template.trim(),
                &display_mode,
                input.enabled,
            )
            .map_err(settings_database_error)?;

        Ok(agent_profile_record_from_row(row))
    }

    pub fn save_project_label(
        &self,
        input: SaveProjectLabelInput,
    ) -> Result<ProjectLabelRecord, CommandError> {
        super::label_links::save_global_project_label(
            self.repository.connection(),
            &self.project_label_repository,
            input,
        )
    }

    pub fn save_agent_display_order(
        &self,
        input: SaveAgentDisplayOrderInput,
    ) -> Result<(), CommandError> {
        let applied = self
            .repository
            .replace_active_display_order(&input.profile_ids)
            .map_err(settings_database_error)?;
        if applied {
            return Ok(());
        }

        Err(CommandError::new(
            CommandErrorCode::AgentProfileValidationFailed,
            "智能体显示顺序必须正好覆盖全部未删除的智能体。",
        )
        .with_reason("agentDisplayOrderMismatch"))
    }

    pub fn delete_agent_profile(&self, input: DeleteAgentProfileInput) -> Result<(), CommandError> {
        let deleted = super::studio_agent_service::delete_agent_profile_and_clear_team_refs(
            self.repository.connection(),
            input.id,
        )
        .map_err(settings_database_error)?;

        if deleted {
            return Ok(());
        }

        Err(CommandError::new(
            CommandErrorCode::AgentProfileValidationFailed,
            "Agent Profile 不存在或已删除。",
        )
        .with_reason("profileNotFound")
        .with_detail(ErrorDetail::new("AgentProfile").with_value("agentProfileId", input.id)))
    }

    pub fn get_project_label_delete_impact(
        &self,
        input: GetProjectLabelDeleteImpactInput,
    ) -> Result<ProjectLabelDeleteImpact, CommandError> {
        super::label_links::get_project_label_delete_impact(
            self.repository.connection(),
            &self.project_label_repository,
            input.id,
        )
    }

    pub fn delete_project_label(&self, input: DeleteProjectLabelInput) -> Result<(), CommandError> {
        super::label_links::delete_project_label_and_links(
            self.repository.connection(),
            &self.project_label_repository,
            input.id,
        )
    }

    pub fn list_saved_agent_skills(
        &self,
        input: ListSavedAgentSkillsInput,
    ) -> Result<SavedAgentSkillListResponse, CommandError> {
        let rows = self
            .saved_agent_skill_repository
            .list_skills(input.scope.as_ref(), input.project_id)
            .map_err(settings_database_error)?;
        let skill_keys: Vec<(i64, &str)> =
            rows.iter().map(|row| (row.id, row.name.as_str())).collect();
        let ref_counts = crate::db::saved_agent_skill_ref_queries::load_ref_counts_for_skills(
            self.saved_agent_skill_repository.connection(),
            &skill_keys,
        )
        .map_err(settings_database_error)?;
        let skills = rows
            .into_iter()
            .map(|row| {
                let mut record = saved_agent_skill_record_from_row(row);
                record.ref_count = Some(ref_counts.get(&record.id).copied().unwrap_or(0));
                record
            })
            .collect();

        Ok(SavedAgentSkillListResponse { skills })
    }

    pub fn save_saved_agent_skill(
        &self,
        input: SaveSavedAgentSkillInput,
    ) -> Result<SavedAgentSkillRecord, CommandError> {
        crate::agent_skill::managed::lifecycle::save_local_saved_agent_skill(
            &self.saved_agent_skill_repository,
            &self.project_repository,
            input,
        )
    }

    pub fn delete_saved_agent_skill(
        &self,
        input: DeleteSavedAgentSkillInput,
    ) -> Result<(), CommandError> {
        crate::agent_skill::managed::lifecycle::delete_saved_agent_skill_in_repos(
            &self.saved_agent_skill_repository,
            &self.project_label_repository,
            None,
            input,
        )
    }

    fn ensure_project_exists(&self, project_id: i64) -> Result<(), CommandError> {
        self.project_repository
            .find_by_id(project_id)
            .map_err(settings_database_error)?
            .map(|_| ())
            .ok_or_else(|| {
                CommandError::new(CommandErrorCode::ProjectNotFound, "Project 不存在。")
                    .with_detail(ErrorDetail::new("Project").with_value("projectId", project_id))
            })
    }
}

impl SettingsService<'_, ShellAgentCommandDetector> {
    pub fn detect_codex_command_in_data_dir(
        data_dir: impl AsRef<Path>,
    ) -> Result<AgentCommandCheckResult, CommandError> {
        let database = open_settings_database(data_dir)?;
        let repository = AgentProfileRepository::new(&database.connection);
        let project_label_repository = ProjectLabelRepository::new(&database.connection);
        let saved_agent_skill_repository = SavedAgentSkillRepository::new(&database.connection);
        let project_repository = ProjectRepository::new(&database.connection);
        SettingsService::new(
            repository,
            project_label_repository,
            saved_agent_skill_repository,
            project_repository,
            ShellAgentCommandDetector::new(),
        )
        .detect_codex_command()
    }

    pub fn test_agent_command_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: TestAgentCommandInput,
    ) -> Result<AgentCommandCheckResult, CommandError> {
        let database = open_settings_database(data_dir)?;
        let repository = AgentProfileRepository::new(&database.connection);
        let project_label_repository = ProjectLabelRepository::new(&database.connection);
        let saved_agent_skill_repository = SavedAgentSkillRepository::new(&database.connection);
        let project_repository = ProjectRepository::new(&database.connection);
        SettingsService::new(
            repository,
            project_label_repository,
            saved_agent_skill_repository,
            project_repository,
            ShellAgentCommandDetector::new(),
        )
        .test_agent_command(input)
    }

    pub fn list_agent_profiles_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: ListAgentProfilesInput,
    ) -> Result<AgentProfileListResponse, CommandError> {
        let database = open_settings_database(data_dir)?;
        let repository = AgentProfileRepository::new(&database.connection);
        let project_label_repository = ProjectLabelRepository::new(&database.connection);
        let saved_agent_skill_repository = SavedAgentSkillRepository::new(&database.connection);
        let project_repository = ProjectRepository::new(&database.connection);
        SettingsService::new(
            repository,
            project_label_repository,
            saved_agent_skill_repository,
            project_repository,
            ShellAgentCommandDetector::new(),
        )
        .list_agent_profiles(input)
    }

    pub fn save_agent_profile_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: SaveAgentProfileInput,
    ) -> Result<AgentProfileRecord, CommandError> {
        let database = open_settings_database(data_dir)?;
        let repository = AgentProfileRepository::new(&database.connection);
        let project_label_repository = ProjectLabelRepository::new(&database.connection);
        let saved_agent_skill_repository = SavedAgentSkillRepository::new(&database.connection);
        let project_repository = ProjectRepository::new(&database.connection);
        SettingsService::new(
            repository,
            project_label_repository,
            saved_agent_skill_repository,
            project_repository,
            ShellAgentCommandDetector::new(),
        )
        .save_agent_profile(input)
    }

    pub fn save_agent_display_order_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: SaveAgentDisplayOrderInput,
    ) -> Result<(), CommandError> {
        let database = open_settings_database(data_dir)?;
        let repository = AgentProfileRepository::new(&database.connection);
        let project_label_repository = ProjectLabelRepository::new(&database.connection);
        let saved_agent_skill_repository = SavedAgentSkillRepository::new(&database.connection);
        let project_repository = ProjectRepository::new(&database.connection);
        SettingsService::new(
            repository,
            project_label_repository,
            saved_agent_skill_repository,
            project_repository,
            ShellAgentCommandDetector::new(),
        )
        .save_agent_display_order(input)
    }

    pub fn delete_agent_profile_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: DeleteAgentProfileInput,
    ) -> Result<(), CommandError> {
        let database = open_settings_database(data_dir)?;
        let repository = AgentProfileRepository::new(&database.connection);
        let project_label_repository = ProjectLabelRepository::new(&database.connection);
        let saved_agent_skill_repository = SavedAgentSkillRepository::new(&database.connection);
        let project_repository = ProjectRepository::new(&database.connection);
        SettingsService::new(
            repository,
            project_label_repository,
            saved_agent_skill_repository,
            project_repository,
            ShellAgentCommandDetector::new(),
        )
        .delete_agent_profile(input)
    }

    pub fn list_project_labels_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: Option<ListProjectLabelsInput>,
    ) -> Result<ProjectLabelListResponse, CommandError> {
        let database = open_settings_database(data_dir)?;
        let repository = AgentProfileRepository::new(&database.connection);
        let project_label_repository = ProjectLabelRepository::new(&database.connection);
        let saved_agent_skill_repository = SavedAgentSkillRepository::new(&database.connection);
        let project_repository = ProjectRepository::new(&database.connection);
        SettingsService::new(
            repository,
            project_label_repository,
            saved_agent_skill_repository,
            project_repository,
            ShellAgentCommandDetector::new(),
        )
        .list_project_labels(input)
    }

    pub fn save_project_label_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: SaveProjectLabelInput,
    ) -> Result<ProjectLabelRecord, CommandError> {
        let database = open_settings_database(data_dir)?;
        let repository = AgentProfileRepository::new(&database.connection);
        let project_label_repository = ProjectLabelRepository::new(&database.connection);
        let saved_agent_skill_repository = SavedAgentSkillRepository::new(&database.connection);
        let project_repository = ProjectRepository::new(&database.connection);
        SettingsService::new(
            repository,
            project_label_repository,
            saved_agent_skill_repository,
            project_repository,
            ShellAgentCommandDetector::new(),
        )
        .save_project_label(input)
    }

    pub fn get_project_label_delete_impact_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: GetProjectLabelDeleteImpactInput,
    ) -> Result<ProjectLabelDeleteImpact, CommandError> {
        let database = open_settings_database(data_dir)?;
        let repository = AgentProfileRepository::new(&database.connection);
        let project_label_repository = ProjectLabelRepository::new(&database.connection);
        let saved_agent_skill_repository = SavedAgentSkillRepository::new(&database.connection);
        let project_repository = ProjectRepository::new(&database.connection);
        SettingsService::new(
            repository,
            project_label_repository,
            saved_agent_skill_repository,
            project_repository,
            ShellAgentCommandDetector::new(),
        )
        .get_project_label_delete_impact(input)
    }

    pub fn delete_project_label_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: DeleteProjectLabelInput,
    ) -> Result<(), CommandError> {
        let database = open_settings_database(data_dir)?;
        let repository = AgentProfileRepository::new(&database.connection);
        let project_label_repository = ProjectLabelRepository::new(&database.connection);
        let saved_agent_skill_repository = SavedAgentSkillRepository::new(&database.connection);
        let project_repository = ProjectRepository::new(&database.connection);
        SettingsService::new(
            repository,
            project_label_repository,
            saved_agent_skill_repository,
            project_repository,
            ShellAgentCommandDetector::new(),
        )
        .delete_project_label(input)
    }

    pub fn list_saved_agent_skills_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: ListSavedAgentSkillsInput,
    ) -> Result<SavedAgentSkillListResponse, CommandError> {
        let database = open_settings_database(data_dir)?;
        let repository = AgentProfileRepository::new(&database.connection);
        let project_label_repository = ProjectLabelRepository::new(&database.connection);
        let saved_agent_skill_repository = SavedAgentSkillRepository::new(&database.connection);
        let project_repository = ProjectRepository::new(&database.connection);
        SettingsService::new(
            repository,
            project_label_repository,
            saved_agent_skill_repository,
            project_repository,
            ShellAgentCommandDetector::new(),
        )
        .list_saved_agent_skills(input)
    }

    pub fn save_saved_agent_skill_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: SaveSavedAgentSkillInput,
    ) -> Result<SavedAgentSkillRecord, CommandError> {
        let database = open_settings_database(data_dir)?;
        let repository = AgentProfileRepository::new(&database.connection);
        let project_label_repository = ProjectLabelRepository::new(&database.connection);
        let saved_agent_skill_repository = SavedAgentSkillRepository::new(&database.connection);
        let project_repository = ProjectRepository::new(&database.connection);
        SettingsService::new(
            repository,
            project_label_repository,
            saved_agent_skill_repository,
            project_repository,
            ShellAgentCommandDetector::new(),
        )
        .save_saved_agent_skill(input)
    }

    pub fn delete_saved_agent_skill_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: DeleteSavedAgentSkillInput,
    ) -> Result<(), CommandError> {
        crate::agent_skill::managed::lifecycle::delete_saved_agent_skill_with_cleanup_in_data_dir(
            data_dir, input,
        )
    }

    /// 启动时播种内置 agent（ADR-0020）；开库 + 迁移 + 构造 service 后调用。
    /// 供 `lib.rs` 的 setup 钩子在 `spawn_blocking` 中调用，失败仅记日志不阻断启动。
    pub fn seed_builtin_agents_in_data_dir(data_dir: impl AsRef<Path>) -> Result<(), CommandError> {
        let database = open_settings_database(data_dir)?;
        let repository = AgentProfileRepository::new(&database.connection);
        let project_label_repository = ProjectLabelRepository::new(&database.connection);
        let saved_agent_skill_repository = SavedAgentSkillRepository::new(&database.connection);
        let project_repository = ProjectRepository::new(&database.connection);
        SettingsService::new(
            repository,
            project_label_repository,
            saved_agent_skill_repository,
            project_repository,
            ShellAgentCommandDetector::new(),
        )
        .seed_builtin_agents()
    }

    /// 参数预览（ADR-0020）；无状态查询，开只读连接即可，沿用现有 `_in_data_dir` 模式。
    pub fn preview_agent_command_args_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: PreviewAgentCommandArgsInput,
    ) -> Result<Vec<String>, CommandError> {
        let database = open_settings_database(data_dir)?;
        let repository = AgentProfileRepository::new(&database.connection);
        let project_label_repository = ProjectLabelRepository::new(&database.connection);
        let saved_agent_skill_repository = SavedAgentSkillRepository::new(&database.connection);
        let project_repository = ProjectRepository::new(&database.connection);
        SettingsService::new(
            repository,
            project_label_repository,
            saved_agent_skill_repository,
            project_repository,
            ShellAgentCommandDetector::new(),
        )
        .preview_agent_command_args(input)
    }
}

pub(super) fn open_settings_database(
    data_dir: impl AsRef<Path>,
) -> Result<PooledDatabase, CommandError> {
    DatabaseConfig::new(data_dir).open_or_migrate_with(CommandError::from, settings_database_error)
}

fn agent_profile_record_from_row(
    row: crate::db::agent_profile_repository::AgentProfileRow,
) -> AgentProfileRecord {
    AgentProfileRecord {
        id: row.id,
        name: row.name,
        agent_type: row.agent_type,
        command: row.command,
        scope: row.scope,
        project_id: row.project_id,
        mode: row.mode,
        dangerous: row.dangerous,
        default_skill: row.default_skill,
        prompt_template: row.prompt_template,
        del: row.del,
        display_mode: row.display_mode,
        enabled: row.enabled,
        display_order: row.display_order.unwrap_or(0),
    }
}

fn saved_agent_skill_record_from_row(
    row: crate::db::saved_agent_skill_repository::SavedAgentSkillRow,
) -> SavedAgentSkillRecord {
    SavedAgentSkillRecord {
        id: row.id,
        name: row.name,
        scope: row.scope,
        project_id: row.project_id,
        skill_paths: row.skill_paths,
        source_kind: row.source_kind,
        source_origin: row.source_origin,
        source_url: row.source_url,
        managed_path: row.managed_path,
        content_sha256: row.content_sha256,
        summary: row.summary,
        ref_count: None,
    }
}

fn validate_name(name: &str) -> Result<String, CommandError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(CommandError::new(
            CommandErrorCode::AgentProfileValidationFailed,
            "Agent Profile 名称不能为空。",
        )
        .with_reason("nameRequired")
        .with_detail(ErrorDetail::new("Field").with_value("name", "name")));
    }

    Ok(trimmed.to_string())
}

fn validate_command(command: &str) -> Result<String, CommandError> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return Err(CommandError::new(
            CommandErrorCode::AgentProfileValidationFailed,
            "Agent command 不能为空。",
        )
        .with_reason("commandRequired")
        .with_detail(ErrorDetail::new("Field").with_value("name", "command")));
    }

    Ok(trimmed.to_string())
}

fn agent_command_error(message: String) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentCommandUnavailable,
        "Agent command 不可用。",
    )
    .with_detail(ErrorDetail::new("Cause").with_value("message", message))
}

fn settings_database_error(error: rusqlite::Error) -> CommandError {
    CommandError::new(
        CommandErrorCode::SettingsPersistenceFailed,
        "设置保存失败。",
    )
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

#[cfg(test)]
#[path = "service_label_tests.rs"]
mod label_tests;

#[cfg(test)]
#[path = "service_seed_preview_tests.rs"]
mod seed_preview_tests;

#[cfg(test)]
#[path = "service_seed_deepseek_tests.rs"]
mod seed_deepseek_tests;

#[cfg(test)]
#[path = "service_seed_antigravity_tests.rs"]
mod seed_antigravity_tests;

#[cfg(test)]
#[path = "service_display_order_tests.rs"]
mod display_order_tests;

#[cfg(test)]
#[path = "service_agent_profile_limit_tests.rs"]
mod agent_profile_limit_tests;
