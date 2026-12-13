use rusqlite::Connection;

use super::ProjectLabelLinksRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_label_repository::ProjectLabelRepository;
use crate::db::workflow_repository::WorkflowRepository;
use crate::types::project_label::ProjectLabelScope;

fn open_db() -> Connection {
    let connection = Connection::open_in_memory().expect("open db");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("fk on");
    MigrationRunner::default()
        .run(&connection)
        .expect("migrations");
    connection
}

#[test]
fn replace_label_links_preserves_order_dedups_and_derives_workflow_skill() {
    let connection = open_db();
    connection
        .execute(
            "INSERT INTO saved_agent_skills (id, name, scope, project_id, skill_paths_json, del, created_at, updated_at)
             VALUES
               (301, 'tdd', 'global', NULL, '[]', 0, 1, 1),
               (302, 'code-review', 'global', NULL, '[]', 0, 1, 1)",
            [],
        )
        .expect("skills");

    let workflows = WorkflowRepository::new(&connection)
        .list_workflows()
        .expect("workflows");
    let wf_1 = workflows[0].id;
    let wf_2 = workflows[1].id;

    let label_repo = ProjectLabelRepository::new(&connection);
    let label = label_repo
        .save_label(
            None,
            "feature",
            &ProjectLabelScope::Global,
            None,
            "#2563eb",
            None,
        )
        .expect("label");

    let links_repo = ProjectLabelLinksRepository::new(&connection);
    let derived = links_repo
        .replace_label_links(label.id, &[wf_2, wf_1, wf_2], &[302, 301, 302])
        .expect("replace links");
    assert_eq!(derived.as_deref(), Some("code-review"));

    let links = links_repo.get_label_links(label.id).expect("get links");
    assert_eq!(links.workflow_ids, vec![wf_2, wf_1]);
    assert_eq!(links.skill_ids, vec![302, 301]);

    let refreshed = label_repo
        .find_label_by_id(label.id)
        .expect("find")
        .expect("exists");
    assert_eq!(refreshed.workflow_skill.as_deref(), Some("code-review"));

    let impact = links_repo
        .get_delete_impact(label.id)
        .expect("delete impact");
    assert_eq!(
        impact.workflow_names,
        vec![workflows[1].name.clone(), workflows[0].name.clone()]
    );
    assert_eq!(
        impact.skill_names,
        vec!["code-review".to_string(), "tdd".to_string()]
    );

    let names_for_302 = links_repo
        .list_label_names_for_skill(302, "code-review")
        .expect("names for skill");
    assert_eq!(names_for_302, vec!["feature".to_string()]);

    links_repo
        .remove_skill_links_and_recompute_workflow_skill(302, "code-review")
        .expect("remove skill 302");
    let after_remove = label_repo
        .find_label_by_id(label.id)
        .expect("find")
        .expect("exists");
    assert_eq!(after_remove.workflow_skill.as_deref(), Some("tdd"));

    links_repo
        .delete_links_for_label(label.id)
        .expect("delete links");
    assert!(links_repo
        .get_label_links(label.id)
        .expect("empty")
        .workflow_ids
        .is_empty());

    assert!(label_repo
        .find_active_duplicate_name_global("FEATURE", None)
        .expect("dup")
        .is_some());
    assert!(label_repo
        .find_active_duplicate_name_global("FEATURE", Some(label.id))
        .expect("exclude self")
        .is_none());
    assert_eq!(label_repo.list_all_active_labels().expect("all").len(), 1);
}
