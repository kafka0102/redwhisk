use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::db::user_profile_repository::UserProfileRepository;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::user_profile::{
    UpdateUserProfileInput, UserProfileChangedEvent, UserProfileRecord,
};

const AVATARS_DIRECTORY_NAME: &str = "avatars";
const MAX_NAME_LENGTH: usize = 20;
static AVATAR_FILE_SEQUENCE: AtomicU64 = AtomicU64::new(1);

pub struct UserProfileService<'connection> {
    repository: UserProfileRepository<'connection>,
    data_dir: PathBuf,
}

impl<'connection> UserProfileService<'connection> {
    pub fn new(repository: UserProfileRepository<'connection>, data_dir: impl AsRef<Path>) -> Self {
        Self {
            repository,
            data_dir: data_dir.as_ref().to_path_buf(),
        }
    }

    pub fn get_profile(&self) -> Result<UserProfileRecord, CommandError> {
        self.repository
            .get_profile()
            .map_err(profile_database_error)
    }

    pub fn update_profile(
        &self,
        input: UpdateUserProfileInput,
    ) -> Result<UserProfileRecord, CommandError> {
        if let Some(name) = input.name {
            self.repository
                .save_name(&validate_name(&name)?)
                .map_err(profile_database_error)?;
        }

        if let Some(source_path) = input.avatar_source_path {
            let avatar_path = self.save_avatar(&source_path)?;
            self.repository
                .save_avatar_path(&avatar_path.to_string_lossy())
                .map_err(profile_database_error)?;
        }

        self.get_profile()
    }

    fn save_avatar(&self, source_path: &str) -> Result<PathBuf, CommandError> {
        let source_path = Path::new(source_path);
        let extension = image_extension(source_path)?;
        let avatars_dir = self.data_dir.join(AVATARS_DIRECTORY_NAME);
        fs::create_dir_all(&avatars_dir).map_err(profile_avatar_error)?;
        let avatar_path = avatars_dir.join(next_avatar_filename(&extension));
        let (width, height) = read_image_dimensions(source_path)?;

        if width == height {
            fs::copy(source_path, &avatar_path).map_err(profile_avatar_error)?;
        } else {
            let side = width.min(height).to_string();
            let source_path_string = source_path.to_string_lossy().to_string();
            let avatar_path_string = avatar_path.to_string_lossy().to_string();
            let output = Command::new("sips")
                .args([
                    "--cropToHeightWidth",
                    &side,
                    &side,
                    &source_path_string,
                    "--out",
                    &avatar_path_string,
                ])
                .output()
                .map_err(profile_avatar_error)?;
            if !output.status.success() {
                return Err(profile_avatar_error(String::from_utf8_lossy(
                    &output.stderr,
                )));
            }
        }

        // 新头像落盘后再清理旧 `profile*` 头像，避免失败时丢失原有头像，并打破 WebView 缓存。
        cleanup_previous_avatars(&avatars_dir, &avatar_path);
        Ok(avatar_path)
    }
}

impl UserProfileService<'_> {
    pub fn get_profile_in_data_dir(
        data_dir: impl AsRef<Path>,
    ) -> Result<UserProfileRecord, CommandError> {
        let database = open_user_profile_database(data_dir.as_ref())?;
        UserProfileService::new(UserProfileRepository::new(&database.connection), data_dir)
            .get_profile()
    }

    pub fn update_profile_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: UpdateUserProfileInput,
    ) -> Result<UserProfileRecord, CommandError> {
        let database = open_user_profile_database(data_dir.as_ref())?;
        UserProfileService::new(UserProfileRepository::new(&database.connection), data_dir)
            .update_profile(input)
    }
}

fn image_extension(path: &Path) -> Result<String, CommandError> {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase);
    match extension.as_deref() {
        Some("png" | "jpg" | "jpeg" | "webp") => Ok(extension.expect("checked")),
        _ => Err(CommandError::new(
            CommandErrorCode::UserProfileValidationFailed,
            "头像必须是 PNG、JPG 或 WebP 图片。",
        )
        .with_reason("avatarFormatInvalid")),
    }
}

fn read_image_dimensions(path: &Path) -> Result<(u32, u32), CommandError> {
    let path_string = path.to_string_lossy().to_string();
    let output = Command::new("sips")
        .args(["-g", "pixelWidth", "-g", "pixelHeight", &path_string])
        .output()
        .map_err(profile_avatar_error)?;
    if !output.status.success() {
        return Err(profile_avatar_error(String::from_utf8_lossy(
            &output.stderr,
        )));
    }

    let text = String::from_utf8_lossy(&output.stdout);
    let width = sips_dimension(&text, "pixelWidth")?;
    let height = sips_dimension(&text, "pixelHeight")?;
    Ok((width, height))
}

fn sips_dimension(output: &str, key: &str) -> Result<u32, CommandError> {
    output
        .lines()
        .find_map(|line| line.trim().strip_prefix(key))
        .and_then(|line| line.trim().strip_prefix(':'))
        .and_then(|value| value.trim().parse().ok())
        .ok_or_else(|| profile_avatar_error("无法读取头像尺寸。"))
}

fn validate_name(name: &str) -> Result<String, CommandError> {
    if name.chars().count() <= MAX_NAME_LENGTH {
        return Ok(name.to_string());
    }

    Err(CommandError::new(
        CommandErrorCode::UserProfileValidationFailed,
        "用户名不能超过 20 个字符。",
    )
    .with_reason("nameTooLong")
    .with_detail(ErrorDetail::new("Field").with_value("name", "name")))
}

fn open_user_profile_database(
    data_dir: impl AsRef<Path>,
) -> Result<crate::db::connection::Database, CommandError> {
    let database = DatabaseConfig::new(data_dir)
        .open()
        .map_err(CommandError::from)?;
    MigrationRunner::default()
        .run(&database.connection)
        .map_err(profile_database_error)?;
    Ok(database)
}

fn profile_database_error(error: impl ToString) -> CommandError {
    CommandError::new(
        CommandErrorCode::UserProfilePersistenceFailed,
        "个人资料保存失败。",
    )
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

fn profile_avatar_error(error: impl ToString) -> CommandError {
    CommandError::new(
        CommandErrorCode::UserProfilePersistenceFailed,
        "头像保存失败。",
    )
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}

fn next_avatar_filename(extension: &str) -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let seq = AVATAR_FILE_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    format!("profile-{millis}-{seq}.{extension}")
}

pub(super) fn build_user_profile_changed_event(
    profile: &UserProfileRecord,
) -> UserProfileChangedEvent {
    UserProfileChangedEvent {
        profile_id: profile.id,
        name: profile.name.clone(),
        avatar_path: profile.avatar_path.clone(),
    }
}

fn cleanup_previous_avatars(avatars_dir: &Path, keep_path: &Path) {
    let keep_file_name = keep_path.file_name();
    let Ok(entries) = fs::read_dir(avatars_dir) else {
        return;
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if is_stale_profile_avatar(&path, keep_file_name) {
            let _ = fs::remove_file(path);
        }
    }
}

fn is_stale_profile_avatar(path: &Path, keep_file_name: Option<&OsStr>) -> bool {
    if path.is_dir() || path.file_name() == keep_file_name {
        return false;
    }
    let Some(file_name) = path.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    if !file_name.starts_with("profile") {
        return false;
    }
    let Some(extension) = path.extension().and_then(|ext| ext.to_str()) else {
        return false;
    };
    matches!(
        extension.to_ascii_lowercase().as_str(),
        "png" | "jpg" | "jpeg" | "webp"
    )
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::{
        build_user_profile_changed_event, is_stale_profile_avatar, next_avatar_filename,
        UserProfileService,
    };
    use crate::types::user_profile::{
        UpdateUserProfileInput, UserProfileChangedEvent, UserProfileRecord,
        USER_PROFILE_CHANGED_EVENT,
    };

    const TEST_RECT_PNG: &[u8] = &[
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0x02, 0x08, 0x06, 0x00, 0x00, 0x00, 0x7f,
        0xa8, 0x7d, 0x63, 0x00, 0x00, 0x00, 0x12, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xf8,
        0xcf, 0xc0, 0xf0, 0x1f, 0x19, 0x33, 0xa0, 0x0b, 0x00, 0x00, 0x0f, 0x21, 0x0f, 0xf1, 0x04,
        0x37, 0xc6, 0x9f, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ];

    #[test]
    fn next_avatar_filename_is_unique_across_consecutive_calls() {
        let first = next_avatar_filename("png");
        let second = next_avatar_filename("png");
        assert!(first.starts_with("profile-") && first.ends_with(".png"));
        assert!(second.starts_with("profile-") && second.ends_with(".png"));
        assert_ne!(first, second);
    }

    #[test]
    fn is_stale_profile_avatar_matches_only_other_profile_images() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let current = temp_dir.path().join("profile-100-2.png");
        let legacy = temp_dir.path().join("profile.png");
        let old_webp = temp_dir.path().join("profile-99-1.webp");
        let upper_jpeg = temp_dir.path().join("profile-98-1.JPEG");
        let keep = temp_dir.path().join("keep.png");
        let non_image = temp_dir.path().join("profile-notes.txt");
        let sub_dir = temp_dir.path().join("profile-dir.png");

        for file in [&current, &legacy, &old_webp, &upper_jpeg, &keep, &non_image] {
            fs::write(file, b"stub").expect("write stub file");
        }
        fs::create_dir_all(&sub_dir).expect("create stub dir");

        let keep_name = current.file_name();
        assert!(!is_stale_profile_avatar(&current, keep_name));
        assert!(is_stale_profile_avatar(&legacy, keep_name));
        assert!(is_stale_profile_avatar(&old_webp, keep_name));
        assert!(is_stale_profile_avatar(&upper_jpeg, keep_name));
        assert!(!is_stale_profile_avatar(&keep, keep_name));
        assert!(!is_stale_profile_avatar(&non_image, keep_name));
        assert!(!is_stale_profile_avatar(&sub_dir, keep_name));
    }

    #[test]
    fn non_square_avatar_crop_writes_unique_file_and_cleans_legacy_profile() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let avatars_dir = temp_dir.path().join("avatars");
        fs::create_dir_all(&avatars_dir).expect("create avatars dir");
        let legacy_path = avatars_dir.join("profile.png");
        let keep_path = avatars_dir.join("keep.png");
        fs::write(&legacy_path, b"old").expect("write legacy");
        fs::write(&keep_path, b"keep").expect("write keep");

        let source = temp_dir.path().join("rect.png");
        fs::write(&source, TEST_RECT_PNG).expect("write rect png");

        let profile = UserProfileService::update_profile_in_data_dir(
            temp_dir.path(),
            UpdateUserProfileInput {
                name: None,
                avatar_source_path: Some(source.to_string_lossy().to_string()),
            },
        )
        .expect("crop and save avatar");

        let saved_path = std::path::PathBuf::from(profile.avatar_path.expect("saved avatar path"));
        assert!(saved_path.exists());
        assert_ne!(saved_path, legacy_path);
        assert!(!legacy_path.exists());
        assert!(keep_path.exists());
    }

    #[test]
    fn user_profile_changed_event_serializes_as_camel_case() {
        assert_eq!(USER_PROFILE_CHANGED_EVENT, "user-profile-changed");
        let profile = UserProfileRecord {
            id: 1,
            name: "Alice".to_string(),
            avatar_path: Some("/tmp/profile-1-1.png".to_string()),
        };
        let event = build_user_profile_changed_event(&profile);
        assert_eq!(
            event,
            UserProfileChangedEvent {
                profile_id: 1,
                name: "Alice".to_string(),
                avatar_path: Some("/tmp/profile-1-1.png".to_string()),
            }
        );
        let value = serde_json::to_value(&event).expect("serialize event");
        assert_eq!(
            value,
            serde_json::json!({
                "profileId": 1,
                "name": "Alice",
                "avatarPath": "/tmp/profile-1-1.png",
            })
        );
    }
}
