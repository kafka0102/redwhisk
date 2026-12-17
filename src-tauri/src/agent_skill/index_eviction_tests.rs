use std::fs;
use std::time::{Duration, Instant};

use crate::types::agent_profile::AgentType;
use crate::types::agent_skill::{AgentSkillRefreshStatus, AgentSkillScope};

use super::{test_skill as skill, AgentSkillIndex, DEFAULT_SKILL_CACHE_TTL};

#[test]
fn worktrees_cache_evicts_least_recently_used_beyond_64_and_refreshes_on_read() {
    let index = AgentSkillIndex::default();
    let t0 = Instant::now();

    for i in 1..=64 {
        let ws = format!("/tmp/nonexistent-lru-wt-{i}");
        let s = skill(
            &format!("skill-{i}"),
            AgentType::Codex,
            AgentSkillScope::Project,
            Some(1),
            &format!("{ws}/SKILL.md"),
        );
        index.replace_worktree_at(1, &ws, vec![s], t0 + Duration::from_secs(i));
    }
    assert_eq!(index.worktree_cache_len(), 64);

    // 读回第 1 个 worktree，刷新其访问活跃度
    let (resp, _) = index.list_for_workspace(
        None,
        Some(1),
        Some("/tmp/nonexistent-lru-wt-1"),
        t0 + Duration::from_secs(65),
        DEFAULT_SKILL_CACHE_TTL,
    );
    assert!(resp.skills.iter().any(|s| s.name == "skill-1"));

    // 插入第 65 个 worktree，应淘汰最久未访问的第 2 个，保留第 1 个与第 65 个
    let ws65 = "/tmp/nonexistent-lru-wt-65";
    let s65 = skill(
        "skill-65",
        AgentType::Codex,
        AgentSkillScope::Project,
        Some(1),
        &format!("{ws65}/SKILL.md"),
    );
    index.replace_worktree_at(1, ws65, vec![s65], t0 + Duration::from_secs(66));

    assert_eq!(index.worktree_cache_len(), 64);
    assert_eq!(
        index.worktree_status(1, "/tmp/nonexistent-lru-wt-2"),
        AgentSkillRefreshStatus::Idle,
        "第 2 个最久未访问 worktree 应被 LRU 淘汰"
    );
    assert!(!index.contains_worktree(1, "/tmp/nonexistent-lru-wt-2"));
    assert!(index.contains_worktree(1, "/tmp/nonexistent-lru-wt-1"));
    assert!(index.contains_worktree(1, ws65));
}

#[test]
fn entry_mut_update_refreshes_lru_and_remove_worktree_and_project_isolate_targets() {
    let index = AgentSkillIndex::default();
    let t0 = Instant::now();

    for i in 1..=64 {
        let ws = format!("/tmp/nonexistent-upd-wt-{i}");
        index.replace_worktree_at(
            1,
            &ws,
            vec![skill(
                &format!("s-{i}"),
                AgentType::Codex,
                AgentSkillScope::Project,
                Some(1),
                &format!("{ws}/SKILL.md"),
            )],
            t0 + Duration::from_secs(i),
        );
    }
    // 写路径更新第 1 个后，再插入第 65 个应淘汰第 2 个
    index.set_worktree_loading(1, "/tmp/nonexistent-upd-wt-1");
    index.replace_worktree_at(1, "/tmp/nonexistent-upd-wt-65", vec![], t0);
    assert_eq!(index.worktree_cache_len(), 64);
    assert!(index.contains_worktree(1, "/tmp/nonexistent-upd-wt-1"));
    assert!(!index.contains_worktree(1, "/tmp/nonexistent-upd-wt-2"));

    // remove_worktree：归一化末尾斜杠 + 空白跳过 + 已删目录 parent canonicalize 兜底
    let idx = AgentSkillIndex::default();
    let tmp = tempfile::tempdir().expect("tempdir");
    let real_wt = tmp.path().join("wt-real");
    fs::create_dir_all(&real_wt).expect("mkdir");
    let real_wt_str = real_wt.to_string_lossy().to_string();
    let real_wt_canon = fs::canonicalize(&real_wt)
        .expect("canonicalize")
        .to_string_lossy()
        .to_string();

    idx.replace_worktree_at(1, &real_wt_str, vec![], t0);
    idx.replace_worktree_at(1, "/tmp/nonexistent-keep-1", vec![], t0);
    idx.replace_worktree_at(2, &real_wt_str, vec![], t0);
    idx.replace_project_at(1, vec![], t0);
    idx.replace_project_at(2, vec![], t0);

    idx.remove_worktree(1, "   ");
    assert_eq!(idx.worktree_cache_len(), 3);

    // 删除磁盘目录后传入非规范 raw 路径 + 末尾斜杠仍能精准移除
    fs::remove_dir_all(&real_wt).expect("rmdir");
    idx.remove_worktree(1, &format!("  {real_wt_str}///  "));
    assert!(!idx.contains_worktree(1, &real_wt_canon));
    assert!(idx.contains_worktree(1, "/tmp/nonexistent-keep-1"));
    assert!(idx.contains_worktree(2, &real_wt_canon));

    // remove_project 仅清理目标项目 projects 与 worktrees，不影响他项目
    idx.remove_project(1);
    assert!(!idx.contains_project(1));
    assert!(!idx.contains_worktree(1, "/tmp/nonexistent-keep-1"));
    assert!(idx.contains_project(2));
    assert!(idx.contains_worktree(2, &real_wt_canon));
    assert_eq!(idx.worktree_cache_len(), 1);
}
