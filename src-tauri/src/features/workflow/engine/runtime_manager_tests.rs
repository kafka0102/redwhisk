use std::sync::{Arc, Barrier};
use std::thread;

use super::runtime_manager::WorkflowRuntimeManager;

#[test]
fn run_and_issue_locks_use_weak_refs_and_keep_concurrent_mutual_exclusion() {
    let manager = WorkflowRuntimeManager::new();

    let l1 = manager.run_lock(10);
    let l2 = manager.run_lock(10);
    assert!(Arc::ptr_eq(&l1, &l2), "同 run_id 必须返回同一 Mutex");
    assert_eq!(
        Arc::strong_count(&l1),
        2,
        "锁表仅持 Weak，强引用计数应仅来自调用方"
    );
    let weak_run = Arc::downgrade(&l1);
    drop(l1);
    drop(l2);
    assert_eq!(
        weak_run.strong_count(),
        0,
        "释放全部调用方 Arc 后底层 Mutex 应立即回收"
    );

    // 下次访问任意键时应自动清理死弱引用，表长不会随历史 ID 膨胀
    for id in 100..150 {
        let _guard = manager.run_lock(id);
    }
    assert!(!manager.contains_run_lock(10));
    assert_eq!(manager.run_lock_table_len(), 1);

    let il1 = manager.issue_lock(20);
    let il2 = manager.issue_lock(20);
    assert!(Arc::ptr_eq(&il1, &il2), "同 issue_id 必须返回同一 Mutex");
    assert_eq!(
        Arc::strong_count(&il1),
        2,
        "issue_locks 仅持 Weak，强引用计数应仅来自调用方"
    );
    let weak_issue = Arc::downgrade(&il1);
    drop(il1);
    drop(il2);
    assert_eq!(
        weak_issue.strong_count(),
        0,
        "释放全部调用方 Arc 后 issue 锁应立即回收"
    );
    for id in 200..220 {
        let _guard = manager.issue_lock(id);
    }
    assert!(!manager.contains_issue_lock(20));
    assert_eq!(manager.issue_lock_table_len(), 1);

    manager.shutdown_all();
    assert_eq!(manager.run_lock_table_len(), 0);
    assert_eq!(manager.issue_lock_table_len(), 0);

    // 已清理后的 run_id 重入加锁仍保持并发互斥
    let counter = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let barrier = Arc::new(Barrier::new(4));
    let mut handles = Vec::new();
    for _ in 0..4 {
        let mgr = manager.clone();
        let c = Arc::clone(&counter);
        let b = Arc::clone(&barrier);
        handles.push(thread::spawn(move || {
            b.wait();
            let lock = mgr.run_lock(10);
            let _g = lock.lock().unwrap();
            let prev = c.load(std::sync::atomic::Ordering::SeqCst);
            thread::yield_now();
            c.store(prev + 1, std::sync::atomic::Ordering::SeqCst);
        }));
    }
    for h in handles {
        h.join().unwrap();
    }
    assert_eq!(counter.load(std::sync::atomic::Ordering::SeqCst), 4);
}
