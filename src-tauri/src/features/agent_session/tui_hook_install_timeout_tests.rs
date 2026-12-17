use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::{query_codex_hooks_feature_with_timeout, CodexFeatureStage, CodexHooksFeature};

#[cfg(unix)]
fn write_executable_script(dir: &Path, name: &str, body: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;

    let path = dir.join(name);
    let mut file = File::create(&path).expect("create script");
    file.write_all(body.as_bytes()).expect("write script");
    file.sync_all().expect("sync script");
    drop(file);
    fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).expect("chmod script");
    path
}

#[cfg(unix)]
#[test]
fn query_codex_hooks_feature_with_timeout_parses_stable_enabled_hooks_line() {
    let dir = tempfile::tempdir().expect("tempdir");
    let script = write_executable_script(
        dir.path(),
        "codex-ok.sh",
        "#!/bin/sh\nprintf 'hooks stable true\\n'\n",
    );

    let feature = query_codex_hooks_feature_with_timeout(&script, Duration::from_secs(2));
    assert_eq!(
        feature,
        Some(CodexHooksFeature {
            stage: CodexFeatureStage::Stable,
            enabled: true,
        })
    );
}

#[cfg(unix)]
#[test]
fn query_codex_hooks_feature_with_timeout_returns_none_on_nonzero_exit() {
    let dir = tempfile::tempdir().expect("tempdir");
    let script = write_executable_script(
        dir.path(),
        "codex-fail.sh",
        "#!/bin/sh\nprintf 'hooks stable true\\n'\nexit 1\n",
    );

    let feature = query_codex_hooks_feature_with_timeout(&script, Duration::from_secs(2));
    assert_eq!(feature, None);
}

#[test]
fn query_codex_hooks_feature_with_timeout_returns_none_when_command_missing() {
    let dir = tempfile::tempdir().expect("tempdir");
    let missing = dir.path().join("missing-codex-binary");

    let feature = query_codex_hooks_feature_with_timeout(&missing, Duration::from_secs(2));
    assert_eq!(feature, None);
}

#[cfg(unix)]
#[test]
fn query_codex_hooks_feature_with_timeout_kills_slow_process_on_timeout() {
    let dir = tempfile::tempdir().expect("tempdir");
    let script = write_executable_script(
        dir.path(),
        "codex-hang.sh",
        "#!/bin/sh\nsleep 5\nprintf 'hooks stable true\\n'\n",
    );

    let started = Instant::now();
    let feature = query_codex_hooks_feature_with_timeout(&script, Duration::from_millis(150));
    let elapsed = started.elapsed();

    assert_eq!(feature, None);
    assert!(
        elapsed < Duration::from_secs(2),
        "expected timeout well below 5s sleep, took {elapsed:?}"
    );
}
