use std::fs;
use std::path::PathBuf;

use super::git_and_lifecycle_tests::{commit_file, git_install, init_git_repo, zip_install};
use super::lifecycle::{
    delete_saved_agent_skill_with_cleanup_in_data_dir,
    get_saved_agent_skill_delete_impact_in_data_dir, read_saved_agent_skill_content_in_data_dir,
    update_managed_skill_content_in_data_dir,
};
use super::zip_security_tests::{build_zip, ZipSpecEntry};
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::db::project_label_repository::ProjectLabelRepository;
use crate::db::saved_agent_skill_repository::{SaveDualTrackSkillInput, SavedAgentSkillRepository};
use crate::features::settings::SettingsService;
use crate::types::agent_profile::AgentType;
use crate::types::agent_skill::AgentSkillScope;
use crate::types::managed_skill::{
    GetSavedAgentSkillDeleteImpactInput, ReadSavedAgentSkillContentInput,
    UpdateManagedSkillContentInput, UpdateManagedSkillInput,
};
use crate::types::project_label::ProjectLabelScope;
use crate::types::saved_agent_skill::{
    DeleteSavedAgentSkillInput, SaveSavedAgentSkillInput, SavedAgentSkillPath, SkillSourceKind,
};

#[test]
fn zip_install_git_update_and_managed_content_edit_lifecycle() {
    let data = tempfile::tempdir().expect("data");
    let zip_err =
        zip_install(data.path(), "   ").expect_err("install_skill_from_zip empty path must fail");
    assert_eq!(zip_err.reason.as_deref(), Some("skillArchiveInvalid"));

    let zip_path = data.path().join("pack.zip");
    let zip_bytes = build_zip(&[ZipSpecEntry {
        name: b"SKILL.md",
        payload: b"---\nname: zip-skill\ndescription: From zip\n---\n# Zip\n".to_vec(),
        deflate: false,
        unix_mode: 0o100644,
        declared_uncomp_size: None,
    }]);
    fs::write(&zip_path, zip_bytes).expect("write zip");

    let zip_skill = zip_install(data.path(), &zip_path.to_string_lossy())
        .expect("install zip")
        .skill
        .expect("zip skill");

    let non_git_err = super::installer::update_managed_skill_in_data_dir(
        data.path(),
        UpdateManagedSkillInput { id: zip_skill.id },
    )
    .expect_err("update_managed_skill must reject zip skill");
    assert_eq!(non_git_err.reason.as_deref(), Some("skillNotManaged"));

    let repo = init_git_repo(&[(
        "SKILL.md",
        "---\nname: updatable\ndescription: v1\n---\n# V1\n",
    )]);
    let git_skill = git_install(data.path(), &repo.path().to_string_lossy(), None)
        .expect("install git")
        .skill
        .expect("git skill");

    let no_change = super::installer::update_managed_skill_in_data_dir(
        data.path(),
        UpdateManagedSkillInput { id: git_skill.id },
    )
    .expect("update unchanged");
    assert!(!no_change.updated);

    commit_file(
        repo.path(),
        "SKILL.md",
        "---\nname: updatable\ndescription: v2\n---\n# V2\n",
    );
    let updated = super::installer::update_managed_skill_in_data_dir(
        data.path(),
        UpdateManagedSkillInput { id: git_skill.id },
    )
    .expect("update changed");
    assert!(updated.updated);
    assert_ne!(updated.previous_sha256, updated.current_sha256);

    let read_missing = read_saved_agent_skill_content_in_data_dir(
        data.path(),
        ReadSavedAgentSkillContentInput { id: 999_999 },
    )
    .expect_err("read_saved_agent_skill_content missing must fail");
    assert_eq!(read_missing.reason.as_deref(), Some("skillNotFound"));

    let read_ok = read_saved_agent_skill_content_in_data_dir(
        data.path(),
        ReadSavedAgentSkillContentInput { id: git_skill.id },
    )
    .expect("read managed");
    assert!(read_ok.editable);
    assert!(read_ok.content.contains("# V2"));

    let edit_missing = update_managed_skill_content_in_data_dir(
        data.path(),
        UpdateManagedSkillContentInput {
            id: 999_999,
            content: "x".into(),
        },
    )
    .expect_err("update_managed_skill_content missing must fail");
    assert_eq!(edit_missing.reason.as_deref(), Some("skillNotFound"));

    let edited = update_managed_skill_content_in_data_dir(
        data.path(),
        UpdateManagedSkillContentInput {
            id: git_skill.id,
            content: "---\nname: updatable\ndescription: Edited summary\n---\n# Edited\n".into(),
        },
    )
    .expect("edit managed");
    assert_eq!(edited.skill.summary, "Edited summary");
    assert_ne!(edited.skill.content_sha256, updated.current_sha256);

    let managed_dir = PathBuf::from(edited.skill.managed_path.expect("managed path"));
    assert!(managed_dir.is_dir());
    SettingsService::delete_saved_agent_skill_in_data_dir(
        data.path(),
        DeleteSavedAgentSkillInput { id: git_skill.id },
    )
    .expect("delete managed skill");
    assert!(
        !managed_dir.exists(),
        "managed dir inside data_dir/skills must be deleted"
    );
}

#[test]
fn local_skill_is_read_only_reports_delete_impact_and_safe_delete_preserves_external_files() {
    let data = tempfile::tempdir().expect("data");
    let local_dir = tempfile::tempdir().expect("local");
    let local_md = local_dir.path().join("SKILL.md");
    fs::write(
        &local_md,
        "---\nname: local-ops\ndescription: Local summary\n---\n# Local\n",
    )
    .expect("write local");

    let local_saved = SettingsService::save_saved_agent_skill_in_data_dir(
        data.path(),
        SaveSavedAgentSkillInput {
            id: None,
            name: "local-ops".into(),
            scope: AgentSkillScope::Global,
            project_id: None,
            skill_paths: vec![SavedAgentSkillPath {
                agent_type: AgentType::Codex,
                path: local_md.to_string_lossy().into(),
            }],
        },
    )
    .expect("save local skill");
    assert_eq!(local_saved.source_kind, SkillSourceKind::Local);
    assert_eq!(local_saved.summary, "Local summary");

    let content = read_saved_agent_skill_content_in_data_dir(
        data.path(),
        ReadSavedAgentSkillContentInput { id: local_saved.id },
    )
    .expect("read local");
    assert!(!content.editable);
    assert!(content.content.contains("# Local"));

    let edit_err = update_managed_skill_content_in_data_dir(
        data.path(),
        UpdateManagedSkillContentInput {
            id: local_saved.id,
            content: "hack".into(),
        },
    )
    .expect_err("update_managed_skill_content local must fail");
    assert_eq!(edit_err.reason.as_deref(), Some("skillNotManaged"));

    let outside_dir = tempfile::tempdir().expect("outside");
    let outside_marker = outside_dir.path().join("keep-me.txt");
    fs::write(&outside_marker, "precious").expect("write outside");

    let db = DatabaseConfig::new(data.path()).open().expect("open db");
    MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");
    ProjectLabelRepository::new(&db.connection)
        .save_label(
            None,
            "ops-label",
            &ProjectLabelScope::Global,
            None,
            "#112233",
            Some("local-ops"),
        )
        .expect("save label");
    let escaped = SavedAgentSkillRepository::new(&db.connection)
        .save_dual_track_skill(SaveDualTrackSkillInput {
            id: None,
            name: "escaped-managed",
            scope: &AgentSkillScope::Global,
            project_id: None,
            skill_paths: &[],
            source_kind: SkillSourceKind::Managed,
            source_origin: "zip",
            source_url: None,
            managed_path: Some(&outside_dir.path().to_string_lossy()),
            content_sha256: Some("abc"),
            summary: "",
        })
        .expect("insert escaped");
    drop(db);

    let impact_err = get_saved_agent_skill_delete_impact_in_data_dir(
        data.path(),
        GetSavedAgentSkillDeleteImpactInput { id: 999_999 },
    )
    .expect_err("get_saved_agent_skill_delete_impact missing must fail");
    assert_eq!(impact_err.reason.as_deref(), Some("skillNotFound"));

    let impact = get_saved_agent_skill_delete_impact_in_data_dir(
        data.path(),
        GetSavedAgentSkillDeleteImpactInput { id: local_saved.id },
    )
    .expect("impact");
    assert_eq!(impact.label_refs, vec!["ops-label".to_string()]);

    delete_saved_agent_skill_with_cleanup_in_data_dir(
        data.path(),
        DeleteSavedAgentSkillInput { id: local_saved.id },
    )
    .expect("delete local");
    assert!(
        local_md.is_file(),
        "deleting local skill must never remove disk file"
    );

    let after_db = DatabaseConfig::new(data.path()).open().expect("reopen");
    let refs = ProjectLabelRepository::new(&after_db.connection)
        .list_label_names_referencing_skill("local-ops")
        .expect("refs after delete");
    assert!(refs.is_empty());
    drop(after_db);

    delete_saved_agent_skill_with_cleanup_in_data_dir(
        data.path(),
        DeleteSavedAgentSkillInput { id: escaped.id },
    )
    .expect("delete escaped managed");
    assert!(
        outside_marker.is_file(),
        "out-of-bounds managed_path must never be deleted"
    );
}
