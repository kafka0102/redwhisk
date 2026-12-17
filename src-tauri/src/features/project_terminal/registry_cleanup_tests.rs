use std::sync::{Arc, Barrier};
use std::thread;

use super::registry::{ProjectTerminalRegistry, ProjectTerminalSession};
use super::service::TEMPORARY_PROJECT_TERMINAL_CONFIG_ID;

fn make_session(project_id: i64, config_id: i64, is_active: bool) -> ProjectTerminalSession {
    ProjectTerminalSession {
        project_id,
        config_id,
        agent_session_id: (config_id == TEMPORARY_PROJECT_TERMINAL_CONFIG_ID).then_some(1),
        name: "term".to_string(),
        log_path: String::new(),
        is_active,
        last_access_seq: 0,
    }
}

#[test]
fn mark_inactive_keeps_only_latest_per_config_and_evicts_lru_beyond_64_preserving_active() {
    let reg = ProjectTerminalRegistry::new();

    // 1. 同 (project_id, config_id) 两次退出仅保留最新 1 条非活跃，但不影响同配置活跃会话、其他配置或其他项目
    let cfg_old = reg.allocate_session_id();
    let cfg_new = reg.allocate_session_id();
    let cfg_other = reg.allocate_session_id();
    let cfg_still_active = reg.allocate_session_id();
    let cfg_other_project = reg.allocate_session_id();
    reg.insert(cfg_old, make_session(1, 10, true)).unwrap();
    reg.mark_inactive(cfg_old);
    reg.insert(cfg_other, make_session(1, 11, true)).unwrap();
    reg.mark_inactive(cfg_other);
    reg.insert(cfg_other_project, make_session(2, 10, true))
        .unwrap();
    reg.mark_inactive(cfg_other_project);
    reg.insert(cfg_still_active, make_session(1, 10, true))
        .unwrap();
    reg.insert(cfg_new, make_session(1, 10, true)).unwrap();
    reg.mark_inactive(cfg_new);

    assert_eq!(
        reg.session_count(),
        4,
        "同 (project_id, config_id) 两次退出后仅应保留最新 1 条非活跃，且不误伤同配置活跃会话、其他配置或其他项目"
    );
    assert!(reg.contains_session(cfg_new));
    assert!(reg.contains_session(cfg_still_active));
    assert!(reg.contains_session(cfg_other));
    assert!(reg.contains_session(cfg_other_project));
    assert!(!reg.contains_session(cfg_old));

    // 2. 保持 2 条活跃会话 + 制造 66 条非活跃临时终端并用 find 刷新最老第 1 条
    let reg2 = ProjectTerminalRegistry::new();
    let active_a = reg2.allocate_session_id();
    let active_b = reg2.allocate_session_id();
    reg2.insert(
        active_a,
        make_session(1, TEMPORARY_PROJECT_TERMINAL_CONFIG_ID, true),
    )
    .unwrap();
    reg2.insert(active_b, make_session(2, 20, true)).unwrap();

    let mut temp_ids = Vec::new();
    for _ in 0..66 {
        let sid = reg2.allocate_session_id();
        reg2.insert(
            sid,
            make_session(1, TEMPORARY_PROJECT_TERMINAL_CONFIG_ID, true),
        )
        .unwrap();
        temp_ids.push(sid);
    }
    for &sid in &temp_ids[..64] {
        reg2.mark_inactive(sid);
    }

    // 轮询 find 刷新最老第 1 条非活跃条目
    let polled = reg2.find(1, temp_ids[0]).expect("first should exist");
    assert!(!polled.is_active);

    // 再使第 65、66 条退出：共 66 条非活跃，应淘汰第 2、3 条，保留第 1 条与全部活跃条目
    reg2.mark_inactive(temp_ids[64]);
    reg2.mark_inactive(temp_ids[65]);

    let sessions = reg2.sessions.lock().unwrap();
    let inactive_count = sessions.values().filter(|s| !s.is_active).count();
    assert_eq!(inactive_count, 64, "全局非活跃条目必须收敛到 64 条");
    assert!(sessions.contains_key(&active_a), "活跃临时终端绝不可被淘汰");
    assert!(sessions.contains_key(&active_b), "活跃配置终端绝不可被淘汰");
    assert!(
        sessions.contains_key(&temp_ids[0]),
        "被 find 回看刷新访问序号的第 1 条非活跃终端应保留"
    );
    assert!(
        !sessions.contains_key(&temp_ids[1]),
        "未回看的次老非活跃第 2 条应被 LRU 淘汰"
    );
    assert!(
        !sessions.contains_key(&temp_ids[2]),
        "未回看的第 3 条非活跃终端应被 LRU 淘汰"
    );
}

#[test]
fn locks_reclaim_weak_refs_keep_mutual_exclusion_and_remove_project_or_clear_all() {
    let reg = ProjectTerminalRegistry::new();

    // project_locks / config_locks 并发互斥并在释放后自动回收死弱引用
    let proj_counter = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let cfg_counter = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let barrier = Arc::new(Barrier::new(4));
    let mut handles = Vec::new();
    for _ in 0..4 {
        let r = reg.clone();
        let pc = Arc::clone(&proj_counter);
        let cc = Arc::clone(&cfg_counter);
        let b = Arc::clone(&barrier);
        handles.push(thread::spawn(move || {
            b.wait();
            r.with_project_lock(1, || {
                let prev = pc.load(std::sync::atomic::Ordering::SeqCst);
                thread::yield_now();
                pc.store(prev + 1, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            })
            .unwrap();
            r.with_config_lock(1, 2, || {
                let prev = cc.load(std::sync::atomic::Ordering::SeqCst);
                thread::yield_now();
                cc.store(prev + 1, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            })
            .unwrap();
        }));
    }
    for h in handles {
        h.join().unwrap();
    }
    assert_eq!(proj_counter.load(std::sync::atomic::Ordering::SeqCst), 4);
    assert_eq!(cfg_counter.load(std::sync::atomic::Ordering::SeqCst), 4);

    for pid in 10..30 {
        reg.with_project_lock(pid, || Ok(())).unwrap();
        reg.with_config_lock(pid, pid + 1, || Ok(())).unwrap();
    }
    assert_eq!(reg.project_lock_table_len(), 1);
    assert_eq!(reg.config_lock_table_len(), 1);

    // remove_project 仅清理目标项目会话并清理死弱锁
    let s1 = reg.allocate_session_id();
    let s2 = reg.allocate_session_id();
    let s3 = reg.allocate_session_id();
    reg.insert(s1, make_session(1, 10, true)).unwrap();
    reg.insert(s2, make_session(1, 11, false)).unwrap();
    reg.insert(s3, make_session(2, 10, true)).unwrap();

    let removed_p1 = reg.remove_project(1);
    assert_eq!(removed_p1.len(), 2);
    assert_eq!(reg.project_lock_table_len(), 0);
    assert_eq!(reg.config_lock_table_len(), 0);
    assert!(!reg.contains_session(s1));
    assert!(!reg.contains_session(s2));
    assert!(reg.contains_session(s3));

    let cleared = reg.clear_all();
    assert_eq!(cleared.len(), 1);
    assert_eq!(reg.session_count(), 0);
}
