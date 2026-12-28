use rusqlite::{params, Connection};

use super::{SkillUsageRepository, SKILL_USAGE_SCENE_LIMIT};
use crate::db::migrations::MigrationRunner;
use crate::types::skill_usage::SkillUsageScene;

fn open_migrated_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::default()
        .run(&conn)
        .expect("run migrations");
    conn
}

fn insert_team(conn: &Connection, id: i64, name: &str, del: i64) {
    conn.execute(
        "INSERT INTO agent_teams (id, name, is_default, del, created_at, updated_at)
         VALUES (?1, ?2, 0, ?3, 1, 1)",
        params![id, name, del],
    )
    .expect("insert team");
}

fn insert_member(conn: &Connection, id: i64, team_id: i64, name: &str, del: i64) {
    conn.execute(
        "INSERT INTO team_members (id, team_id, name, abbr, avatar_color, del, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'MB', '#000000', ?4, 1, 1)",
        params![id, team_id, name, del],
    )
    .expect("insert member");
}

fn insert_skill(conn: &Connection, id: i64, name: &str, del: i64) {
    conn.execute(
        "INSERT INTO saved_agent_skills (id, name, scope, project_id, skill_paths_json, del, created_at, updated_at)
         VALUES (?1, ?2, 'global', NULL, '[]', ?3, 1, 1)",
        params![id, name, del],
    )
    .expect("insert skill");
}

fn bind_member_skill(conn: &Connection, member_id: i64, skill_id: i64, requirement_kind: &str) {
    conn.execute(
        "INSERT INTO team_member_skills (member_id, skill_id, requirement_kind, sort_order)
         VALUES (?1, ?2, ?3, 0)",
        params![member_id, skill_id, requirement_kind],
    )
    .expect("bind member skill");
}

#[test]
fn record_usage_batch_trims_deduplicates_upserts_and_ignores_empty_inputs() {
    let conn = open_migrated_db();
    let repo = SkillUsageRepository::new(&conn);

    assert!(!repo
        .record_usage_batch(SkillUsageScene::IssueLaunch, &[], 1000)
        .expect("empty batch"));
    assert!(!repo
        .record_usage_batch(
            SkillUsageScene::IssueLaunch,
            &["   ".into(), "\t\n".into()],
            1000,
        )
        .expect("whitespace batch"));
    assert!(repo
        .list_usage_stats(SkillUsageScene::IssueLaunch)
        .expect("list empty")
        .is_empty());

    assert!(repo
        .record_usage_batch(
            SkillUsageScene::IssueLaunch,
            &[
                "  TDD  ".into(),
                "tdd".into(),
                "   ".into(),
                "Review".into(),
            ],
            1000,
        )
        .expect("record first batch"));

    let after_first = repo
        .list_usage_stats(SkillUsageScene::IssueLaunch)
        .expect("list after first");
    assert_eq!(after_first.len(), 2);
    assert_eq!(after_first[0].skill_key, "review");
    assert_eq!(after_first[0].skill_name, "Review");
    assert_eq!(after_first[0].usage_count, 1);
    assert_eq!(after_first[0].last_used_at, 1000);
    assert_eq!(after_first[1].skill_key, "tdd");
    assert_eq!(after_first[1].skill_name, "TDD");
    assert_eq!(after_first[1].usage_count, 1);

    // Older timestamp must not regress last_used_at while usage_count increments and skill_name updates.
    assert!(repo
        .record_usage_batch(SkillUsageScene::IssueLaunch, &["tdd".into()], 500)
        .expect("upsert with older timestamp"));
    let after_older = repo
        .list_usage_stats(SkillUsageScene::IssueLaunch)
        .expect("list after older upsert");
    assert_eq!(after_older[0].skill_key, "tdd");
    assert_eq!(after_older[0].skill_name, "tdd");
    assert_eq!(after_older[0].usage_count, 2);
    assert_eq!(after_older[0].last_used_at, 1000);

    // Newer timestamp advances last_used_at.
    assert!(repo
        .record_usage_batch(SkillUsageScene::IssueLaunch, &["TDD".into()], 2500)
        .expect("upsert with newer timestamp"));
    let after_newer = repo
        .list_usage_stats(SkillUsageScene::IssueLaunch)
        .expect("list after newer upsert");
    assert_eq!(after_newer[0].skill_key, "tdd");
    assert_eq!(after_newer[0].skill_name, "TDD");
    assert_eq!(after_newer[0].usage_count, 3);
    assert_eq!(after_newer[0].last_used_at, 2500);
}

#[test]
fn record_usage_batch_evicts_oldest_beyond_ten_per_scene_without_affecting_other_scene() {
    let conn = open_migrated_db();
    let repo = SkillUsageRepository::new(&conn);

    assert!(repo
        .record_usage_batch(
            SkillUsageScene::SessionComposer,
            &["composer-keep".into()],
            100,
        )
        .expect("seed session_composer"));

    // Seed 10 rows in issue_launch where "b-old" and "a-old" share the oldest timestamp;
    // eviction retains ORDER BY last_used_at DESC, skill_key ASC LIMIT 10, so "b-old" is evicted.
    // All evicted/tie keys sort lexicographically before "zzz-newest" so dropping last_used_at DESC fails.
    repo.record_usage_batch(SkillUsageScene::IssueLaunch, &["b-old".into()], 100)
        .expect("b-old");
    repo.record_usage_batch(SkillUsageScene::IssueLaunch, &["a-old".into()], 100)
        .expect("a-old");
    for idx in 0..8 {
        let name = format!("s{idx}");
        repo.record_usage_batch(SkillUsageScene::IssueLaunch, &[name], 200 + idx)
            .expect("seed issue_launch row");
    }

    // Adding the 11th skill must evict only "b-old" from issue_launch.
    repo.record_usage_batch(SkillUsageScene::IssueLaunch, &["zzz-newest".into()], 500)
        .expect("insert 11th");

    let launch_keys: Vec<String> = repo
        .list_usage_stats(SkillUsageScene::IssueLaunch)
        .expect("list issue_launch")
        .into_iter()
        .map(|row| row.skill_key)
        .collect();
    assert_eq!(launch_keys.len() as i64, SKILL_USAGE_SCENE_LIMIT);
    assert!(launch_keys.contains(&"a-old".to_string()));
    assert!(launch_keys.contains(&"zzz-newest".to_string()));
    assert!(!launch_keys.contains(&"b-old".to_string()));

    let composer_keys: Vec<String> = repo
        .list_usage_stats(SkillUsageScene::SessionComposer)
        .expect("list session_composer")
        .into_iter()
        .map(|row| row.skill_key)
        .collect();
    assert_eq!(composer_keys, vec!["composer-keep".to_string()]);
}

#[test]
fn list_usage_stats_locks_all_sort_levels_with_reversed_lower_keys() {
    let conn = open_migrated_db();
    let repo = SkillUsageRepository::new(&conn);

    // Highest usage_count wins even with oldest timestamp and largest key.
    conn.execute(
        "INSERT INTO skill_usage_stats (scene, skill_key, skill_name, usage_count, last_used_at)
         VALUES
           ('issue_launch', 'zzz-count3', 'ZZZ', 3, 100),
           ('issue_launch', 'bbb-count2-new', 'BBB', 2, 900),
           ('issue_launch', 'aaa-count2-old', 'AAA', 2, 800),
           ('issue_launch', 'ccc-count2-old', 'CCC', 2, 800)",
        [],
    )
    .expect("seed ranking rows");

    let keys: Vec<String> = repo
        .list_usage_stats(SkillUsageScene::IssueLaunch)
        .expect("list ranked rows")
        .into_iter()
        .map(|row| row.skill_key)
        .collect();
    assert_eq!(
        keys,
        vec![
            "zzz-count3",
            "bbb-count2-new",
            "aaa-count2-old",
            "ccc-count2-old",
        ]
    );
}

#[test]
fn list_team_role_skill_rankings_excludes_soft_deleted_dedups_per_member_and_sorts_strictly() {
    let conn = open_migrated_db();
    conn.execute("DELETE FROM team_member_skills", [])
        .expect("clear seeded team skills");

    insert_team(&conn, 100, "Active Team", 0);
    insert_team(&conn, 101, "Deleted Team", 1);

    insert_member(&conn, 200, 100, "Alice", 0);
    insert_member(&conn, 201, 100, "Bob", 0);
    insert_member(&conn, 202, 100, "Deleted Member", 1);
    insert_member(&conn, 203, 101, "Member Of Deleted Team", 0);

    // Same normalized key across two active skill rows (ids 300 and 301) for same member.
    insert_skill(&conn, 300, "  Beta  ", 0);
    insert_skill(&conn, 301, "beta", 0);
    insert_skill(&conn, 302, "Alpha", 0);
    insert_skill(&conn, 303, "Delta", 0);
    insert_skill(&conn, 304, "Zeta", 0);
    insert_skill(&conn, 305, "Gamma", 0);
    insert_skill(&conn, 306, "Deleted Skill", 1);

    // Beta: Alice binds both rows (available + required -> counts once as required), Bob binds available.
    // => member_count=2, required_member_count=1.
    bind_member_skill(&conn, 200, 300, "available");
    bind_member_skill(&conn, 200, 301, "required");
    bind_member_skill(&conn, 201, 300, "available");

    // Zeta: 2 members, 1 required (ties Beta on counts; loses on skill_key ASC).
    bind_member_skill(&conn, 200, 304, "required");
    bind_member_skill(&conn, 201, 304, "available");

    // Delta: 2 members, 0 required (even though "delta" < "zeta", fewer required ranks below).
    bind_member_skill(&conn, 200, 303, "available");
    bind_member_skill(&conn, 201, 303, "available");

    // Alpha: 1 member, 1 required (fewer members ranks below Delta despite higher required).
    bind_member_skill(&conn, 200, 302, "required");

    // Gamma: bound only by deleted member / deleted team -> excluded.
    bind_member_skill(&conn, 202, 305, "required");
    bind_member_skill(&conn, 203, 305, "required");

    // Deleted Skill: bound by active member -> excluded.
    bind_member_skill(&conn, 200, 306, "required");

    let repo = SkillUsageRepository::new(&conn);
    let rows = repo
        .list_team_role_skill_rankings()
        .expect("list team role rankings");

    let summary: Vec<(&str, &str, i64, i64)> = rows
        .iter()
        .map(|row| {
            (
                row.skill_key.as_str(),
                row.skill_name.as_str(),
                row.member_count,
                row.required_member_count,
            )
        })
        .collect();
    assert_eq!(
        summary,
        vec![
            ("beta", "Beta", 2, 1),
            ("zeta", "Zeta", 2, 1),
            ("delta", "Delta", 2, 0),
            ("alpha", "Alpha", 1, 1),
        ]
    );
}
