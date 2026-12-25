use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use super::hash::{is_path_strictly_inside_root, managed_skills_root, sanitize_skill_dir_name};
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::db::saved_agent_skill_repository::{SavedAgentSkillRepository, SavedAgentSkillRow};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::saved_agent_skill::{SavedAgentSkillRecord, SkillSourceKind};

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

pub struct StagingDirGuard {
    path: Option<PathBuf>,
}

impl StagingDirGuard {
    pub fn create_in(parent: &Path, prefix: &str) -> Result<Self, CommandError> {
        let dir = create_unique_dir(parent, prefix)?;
        Ok(Self { path: Some(dir) })
    }

    pub fn path(&self) -> &Path {
        self.path.as_deref().expect("staging dir path")
    }

    pub fn keep(mut self) -> PathBuf {
        self.path.take().expect("staging dir path")
    }
}

impl Drop for StagingDirGuard {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = fs::remove_dir_all(path);
        }
    }
}

pub fn ensure_skills_root(data_dir: &Path) -> Result<PathBuf, CommandError> {
    let root = managed_skills_root(data_dir);
    fs::create_dir_all(&root)
        .map_err(|err| persist_err("Failed to create managed skills directory.", err))?;
    Ok(root)
}

pub fn create_staging_dir(skills_root: &Path) -> Result<StagingDirGuard, CommandError> {
    StagingDirGuard::create_in(skills_root, ".staging-")
}

pub fn create_unique_dir(parent: &Path, prefix: &str) -> Result<PathBuf, CommandError> {
    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    for _ in 0..64 {
        let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let candidate = parent.join(format!("{prefix}{pid}-{nanos}-{seq}"));
        match fs::create_dir(&candidate) {
            Ok(()) => return Ok(candidate),
            Err(err) if err.kind() == ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(persist_err("Failed to create temporary directory.", err)),
        }
    }
    Err(CommandError::new(
        CommandErrorCode::SettingsPersistenceFailed,
        "Exhausted attempts creating temporary skill directory.",
    ))
}

pub fn resolve_existing_or_new_managed_dir(
    skills_root: &Path,
    existing: &SavedAgentSkillRow,
) -> PathBuf {
    if existing.source_kind == SkillSourceKind::Managed {
        if let Some(path_str) = existing.managed_path.as_deref() {
            let candidate = Path::new(path_str);
            if is_path_strictly_inside_root(candidate, skills_root) {
                return candidate.to_path_buf();
            }
        }
    }
    allocate_unique_skill_dir(skills_root, &existing.name)
}

pub fn allocate_unique_skill_dir(skills_root: &Path, skill_name: &str) -> PathBuf {
    let base = sanitize_skill_dir_name(skill_name);
    let direct = skills_root.join(&base);
    if !direct.exists() {
        return direct;
    }
    let mut index = 2usize;
    loop {
        let candidate = skills_root.join(format!("{base}-{index}"));
        if !candidate.exists() {
            return candidate;
        }
        index += 1;
    }
}

pub fn replace_dir_atomically(
    staging: StagingDirGuard,
    skills_root: &Path,
    target_dir: &Path,
) -> Result<(), CommandError> {
    let staging_path = staging.keep();
    let backup_path = if target_dir.exists() {
        let pid = std::process::id();
        let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let backup = skills_root.join(format!(".backup-{pid}-{seq}"));
        if backup.exists() {
            let _ = fs::remove_dir_all(&backup);
        }
        fs::rename(target_dir, &backup).map_err(|err| {
            let _ = fs::remove_dir_all(&staging_path);
            persist_err("Failed to move existing skill directory.", err)
        })?;
        Some(backup)
    } else {
        None
    };

    if let Err(err) = fs::rename(&staging_path, target_dir) {
        if let Some(backup) = backup_path {
            let _ = fs::rename(&backup, target_dir);
        }
        let _ = fs::remove_dir_all(&staging_path);
        return Err(persist_err("Failed to place managed skill directory.", err));
    }

    if let Some(backup) = backup_path {
        let _ = fs::remove_dir_all(&backup);
    }
    Ok(())
}

pub fn write_file_atomically(path: &Path, bytes: &[u8]) -> Result<(), CommandError> {
    let parent = path.parent().ok_or_else(|| {
        CommandError::new(
            CommandErrorCode::SettingsPersistenceFailed,
            "Skill file has no parent directory.",
        )
        .with_reason("skillContentReadFailed")
    })?;
    let pid = std::process::id();
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_path = parent.join(format!(".SKILL.md.tmp.{pid}.{seq}"));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp_path)
        .map_err(|err| persist_err("Failed to create temporary skill file.", err))?;
    if let Err(err) = file.write_all(bytes).and_then(|()| file.sync_all()) {
        drop(file);
        let _ = fs::remove_file(&tmp_path);
        return Err(persist_err("Failed to write skill file content.", err));
    }
    drop(file);
    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(persist_err("Failed to replace skill file content.", err));
    }
    Ok(())
}

pub fn persist_err(message: &str, error: impl std::fmt::Display) -> CommandError {
    CommandError::new(CommandErrorCode::SettingsPersistenceFailed, message)
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

pub(super) fn open_managed_database(
    data_dir: impl AsRef<Path>,
) -> Result<crate::db::connection::Database, CommandError> {
    let database = DatabaseConfig::new(data_dir)
        .open()
        .map_err(CommandError::from)?;
    MigrationRunner::default()
        .run(&database.connection)
        .map_err(|err| persist_err("Failed to run database migrations.", err))?;
    Ok(database)
}

pub(super) fn find_active_skill(
    repo: &SavedAgentSkillRepository<'_>,
    id: i64,
) -> Result<SavedAgentSkillRow, CommandError> {
    match repo.find_skill_by_id(id).map_err(settings_db_error)? {
        Some(row) if row.del == 0 => Ok(row),
        _ => Err(skill_not_found(id)),
    }
}

pub(super) fn saved_agent_skill_record_from_row(row: SavedAgentSkillRow) -> SavedAgentSkillRecord {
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

pub(super) fn skill_not_found(id: i64) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentProfileValidationFailed,
        "Skill not found or already deleted.",
    )
    .with_reason("skillNotFound")
    .with_detail(ErrorDetail::new("SavedAgentSkill").with_value("savedAgentSkillId", id))
}

pub(super) fn settings_db_error(error: rusqlite::Error) -> CommandError {
    persist_err("Failed to persist skill settings.", error)
}
