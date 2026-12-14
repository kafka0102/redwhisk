use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};

use crate::agent::pty_session_manager::PtyExitStatus;

type TerminationHook = Arc<dyn Fn(&Path, i64, PtyExitStatus) + Send + Sync>;

fn hook_registry() -> &'static Mutex<Vec<TerminationHook>> {
    static HOOKS: OnceLock<Mutex<Vec<TerminationHook>>> = OnceLock::new();
    HOOKS.get_or_init(|| Mutex::new(Vec::new()))
}

pub fn register_termination_hook<F>(handler: F)
where
    F: Fn(&Path, i64, PtyExitStatus) + Send + Sync + 'static,
{
    if let Ok(mut guard) = hook_registry().lock() {
        guard.push(Arc::new(handler));
    }
}

pub fn notify(data_dir: &Path, session_id: i64, exit_status: PtyExitStatus) {
    let hooks = match hook_registry().lock() {
        Ok(guard) => guard.clone(),
        Err(_) => return,
    };
    for hook in hooks {
        hook(data_dir, session_id, exit_status);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn termination_hook_notifies_subscribers_only_for_matching_dir() {
        let dir = PathBuf::from("/tmp/redwhisk-termination-hook-test-dir");
        let observed = Arc::new(AtomicUsize::new(0));
        let expected_dir = dir.clone();
        let obs_clone = Arc::clone(&observed);
        register_termination_hook(move |hook_dir, session_id, exit| {
            if hook_dir == expected_dir && session_id == 99 && exit.exit_code == Some(1) {
                obs_clone.fetch_add(1, Ordering::SeqCst);
            }
        });

        notify(
            Path::new("/tmp/other-dir"),
            99,
            PtyExitStatus { exit_code: Some(1) },
        );
        assert_eq!(observed.load(Ordering::SeqCst), 0);

        notify(&dir, 99, PtyExitStatus { exit_code: Some(1) });
        assert_eq!(observed.load(Ordering::SeqCst), 1);
    }
}
