use std::fs;

use tempfile::tempdir;

use super::{get_skill_usage_ranking_in_data_dir, SKILL_USAGE_UPDATED_EVENT};
use crate::db::connection::DatabaseConfig;
use crate::db::skill_usage_repository::SkillUsageRepository;
use crate::types::errors::CommandErrorCode;
use crate::types::skill_usage::{
    GetSkillUsageRankingInput, SkillUsageScene, SkillUsageUpdatedEvent,
};

#[test]
fn get_skill_usage_ranking_in_data_dir_returns_isolated_scene_stats_and_team_rankings() {
    let temp = tempdir().expect("temp dir");
    let db = DatabaseConfig::new(temp.path())
        .open_or_migrate_with(|err| err.to_string(), |err| err.to_string())
        .expect("init db");
    let repo = SkillUsageRepository::new(&db.connection);
    repo.record_usage_batch(SkillUsageScene::IssueLaunch, &["TDD".into()], 1000)
        .expect("record issue_launch");
    repo.record_usage_batch(SkillUsageScene::SessionComposer, &["Review".into()], 2000)
        .expect("record session_composer");

    let launch = get_skill_usage_ranking_in_data_dir(
        temp.path(),
        GetSkillUsageRankingInput {
            scene: SkillUsageScene::IssueLaunch,
        },
    )
    .expect("query issue_launch");
    assert_eq!(launch.scene, SkillUsageScene::IssueLaunch);
    assert_eq!(launch.recent_usage.len(), 1);
    assert_eq!(launch.recent_usage[0].skill_key, "tdd");

    let composer = get_skill_usage_ranking_in_data_dir(
        temp.path(),
        GetSkillUsageRankingInput {
            scene: SkillUsageScene::SessionComposer,
        },
    )
    .expect("query session_composer");
    assert_eq!(composer.scene, SkillUsageScene::SessionComposer);
    assert_eq!(composer.recent_usage.len(), 1);
    assert_eq!(composer.recent_usage[0].skill_key, "review");

    let payload = serde_json::to_value(SkillUsageUpdatedEvent {
        scene: SkillUsageScene::SessionComposer,
    })
    .expect("serialize event");
    assert_eq!(SKILL_USAGE_UPDATED_EVENT, "skill-usage-updated");
    assert_eq!(payload["scene"], "session_composer");
}

#[test]
fn get_skill_usage_ranking_returns_settings_persistence_error_when_data_dir_is_invalid() {
    let temp = tempdir().expect("temp dir");
    let invalid_data_dir = temp.path().join("not-a-directory");
    fs::write(&invalid_data_dir, b"file").expect("create regular file");

    let err = get_skill_usage_ranking_in_data_dir(
        &invalid_data_dir,
        GetSkillUsageRankingInput {
            scene: SkillUsageScene::IssueLaunch,
        },
    )
    .expect_err("get_skill_usage_ranking must fail when data_dir is not a directory");
    assert_eq!(err.code, CommandErrorCode::SettingsPersistenceFailed);
    assert_eq!(err.reason.as_deref(), Some("skillUsageQueryFailed"));
}
