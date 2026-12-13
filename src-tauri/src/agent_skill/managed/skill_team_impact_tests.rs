use crate::agent_skill::managed::lifecycle::{
    delete_saved_agent_skill_with_cleanup_in_data_dir,
    get_saved_agent_skill_delete_impact_in_data_dir,
};
use crate::db::agent_team_repository::{
    AgentTeamRepository, SaveAgentTeamDbInput, SaveAgentTeamDbMember,
};
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::db::project_label_links_repository::ProjectLabelLinksRepository;
use crate::db::project_label_repository::ProjectLabelRepository;
use crate::db::saved_agent_skill_repository::{SaveDualTrackSkillInput, SavedAgentSkillRepository};
use crate::types::agent_skill::AgentSkillScope;
use crate::types::agent_team::ToolPermission;
use crate::types::managed_skill::GetSavedAgentSkillDeleteImpactInput;
use crate::types::project_label::ProjectLabelScope;
use crate::types::saved_agent_skill::{DeleteSavedAgentSkillInput, SkillSourceKind};

#[test]
fn skill_delete_impact_aggregates_team_and_label_refs_and_cleanup_recomputes_workflow_skill() {
    let data = tempfile::tempdir().expect("data dir");
    let db = DatabaseConfig::new(data.path()).open().expect("open db");
    MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");

    let skill_repo = SavedAgentSkillRepository::new(&db.connection);
    let skill_a = skill_repo
        .save_dual_track_skill(SaveDualTrackSkillInput {
            id: None,
            name: "tdd",
            scope: &AgentSkillScope::Global,
            project_id: None,
            skill_paths: &[],
            source_kind: SkillSourceKind::Local,
            source_origin: "local_manual",
            source_url: None,
            managed_path: None,
            content_sha256: None,
            summary: "",
        })
        .expect("save skill a");
    let skill_b = skill_repo
        .save_dual_track_skill(SaveDualTrackSkillInput {
            id: None,
            name: "code-review",
            scope: &AgentSkillScope::Global,
            project_id: None,
            skill_paths: &[],
            source_kind: SkillSourceKind::Local,
            source_origin: "local_manual",
            source_url: None,
            managed_path: None,
            content_sha256: None,
            summary: "",
        })
        .expect("save skill b");

    let team_repo = AgentTeamRepository::new(&db.connection);
    let team = team_repo
        .save_team(&SaveAgentTeamDbInput {
            id: None,
            name: "质量小队",
            description: "",
            enable_leader: false,
            leader_member_index: None,
            max_dispatch_rounds: 6,
            members: &[SaveAgentTeamDbMember {
                id: None,
                name: "测试专家",
                abbr: "测",
                avatar_color: "#2563eb",
                summary: "",
                agent_profile_id: None,
                default_model: None,
                tool_permission: ToolPermission::ReadWrite,
                instructions: "",
                required_skill_ids: &[skill_a.id],
                available_skill_ids: &[skill_b.id],
            }],
        })
        .expect("create team");

    let label_repo = ProjectLabelRepository::new(&db.connection);
    let links_repo = ProjectLabelLinksRepository::new(&db.connection);
    let multi_label = label_repo
        .save_label(
            None,
            "quality",
            &ProjectLabelScope::Global,
            None,
            "#2563eb",
            Some("tdd"),
        )
        .expect("save multi label");
    links_repo
        .replace_label_links(multi_label.id, &[], &[skill_a.id, skill_b.id])
        .expect("replace links");
    label_repo
        .save_label(
            None,
            "legacy-only",
            &ProjectLabelScope::Global,
            None,
            "#0f766e",
            Some("tdd"),
        )
        .expect("save legacy label");
    drop(db);

    let impact = get_saved_agent_skill_delete_impact_in_data_dir(
        data.path(),
        GetSavedAgentSkillDeleteImpactInput { id: skill_a.id },
    )
    .expect("impact");
    assert_eq!(impact.team_member_refs.len(), 1);
    assert_eq!(impact.team_member_refs[0].team_id, team.id);
    assert_eq!(impact.team_member_refs[0].team_name, "质量小队");
    assert_eq!(impact.team_member_refs[0].member_id, team.members[0].id);
    assert_eq!(impact.team_member_refs[0].member_name, "测试专家");
    assert_eq!(
        impact.label_refs,
        vec!["quality".to_string(), "legacy-only".to_string()]
    );

    delete_saved_agent_skill_with_cleanup_in_data_dir(
        data.path(),
        DeleteSavedAgentSkillInput { id: skill_a.id },
    )
    .expect("delete skill a");

    let after_db = DatabaseConfig::new(data.path()).open().expect("reopen db");
    let updated_team = AgentTeamRepository::new(&after_db.connection)
        .find_team_by_id(team.id)
        .expect("query team")
        .expect("team exists");
    assert!(updated_team.members[0].required_skill_ids.is_empty());
    assert_eq!(
        updated_team.members[0].available_skill_ids,
        vec![skill_b.id]
    );

    let after_links = ProjectLabelLinksRepository::new(&after_db.connection)
        .get_label_links(multi_label.id)
        .expect("label links");
    assert_eq!(after_links.skill_ids, vec![skill_b.id]);

    let labels = ProjectLabelRepository::new(&after_db.connection)
        .list_labels_by_scope(&ProjectLabelScope::Global, None)
        .expect("list labels");
    let quality_row = labels
        .iter()
        .find(|l| l.name == "quality")
        .expect("quality");
    assert_eq!(quality_row.workflow_skill.as_deref(), Some("code-review"));
    let legacy_row = labels
        .iter()
        .find(|l| l.name == "legacy-only")
        .expect("legacy-only");
    assert_eq!(legacy_row.workflow_skill, None);
}
