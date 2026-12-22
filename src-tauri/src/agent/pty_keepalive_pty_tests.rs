use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::super::command_detector::{
    pin_test_interactive_shell_path, resolve_interactive_shell_path_without_cache,
};
use super::super::pty_session_manager::{PtyCommandMode, PtySessionManager, PtySpawnRequest};
use super::super::test_support::{pty_test_lock, PTY_PROBE_TIMEOUT};
use super::shell_quote;

struct EnvGuard(Vec<(&'static str, Option<OsString>)>);

impl EnvGuard {
    fn apply(vars: &[(&'static str, Option<&OsStr>)]) -> Self {
        let saved = vars
            .iter()
            .map(|&(key, value)| {
                let prev = std::env::var_os(key);
                match value {
                    Some(val) => std::env::set_var(key, val),
                    None => std::env::remove_var(key),
                }
                (key, prev)
            })
            .collect();
        Self(saved)
    }
}

impl Drop for EnvGuard {
    fn drop(&mut self) {
        for (key, value) in self.0.drain(..).rev() {
            match value {
                Some(val) => std::env::set_var(key, val),
                None => std::env::remove_var(key),
            }
        }
    }
}

struct SessionGuard<'a>(&'a PtySessionManager, i64);

impl Drop for SessionGuard<'_> {
    fn drop(&mut self) {
        let _ = self.0.kill(self.1);
    }
}

fn make_layout(home_name: &str, tmp_name: &str) -> (tempfile::TempDir, PathBuf, PathBuf) {
    let temp = tempfile::tempdir().expect("temp dir");
    let home = temp.path().join(home_name);
    let tmp_dir = temp.path().join(tmp_name);
    std::fs::create_dir_all(&home).expect("create home");
    std::fs::create_dir_all(&tmp_dir).expect("create tmp dir");
    (temp, home, tmp_dir)
}

fn spawn_interactive<'a>(
    manager: &'a PtySessionManager,
    id: i64,
    command: &str,
    cwd: &Path,
    log_path: &Path,
) -> SessionGuard<'a> {
    let req = PtySpawnRequest {
        mode: PtyCommandMode::InteractiveRun,
        command: command.to_string(),
        working_dir: cwd.to_string_lossy().into_owned(),
        log_path: log_path.to_string_lossy().into_owned(),
        discard_log: false,
        initial_prompt: None,
        rows: 24,
        cols: 160,
        startup_check_total_ms: 200,
        startup_check_interval_ms: 20,
        extra_env: Vec::new(),
    };
    let pending = manager.spawn_pending(&req).expect("spawn pending failed");
    manager.register(id, pending, |_| {}).expect("register");
    SessionGuard(manager, id)
}

fn wait_for_text(manager: &PtySessionManager, id: i64, needle: &str) -> String {
    let deadline = Instant::now() + PTY_PROBE_TIMEOUT;
    let mut last = String::new();
    while Instant::now() < deadline {
        if let Ok(snapshot) = manager.restore_snapshot(id) {
            let bytes: Vec<u8> = snapshot
                .chunks
                .iter()
                .flat_map(|chunk| chunk.iter().copied())
                .collect();
            last = String::from_utf8_lossy(&bytes).into_owned();
            if last.contains(needle) {
                return last;
            }
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    panic!("session {id} did not emit `{needle}`; snapshot:\n{last}");
}

fn assert_no_temp_leftovers(tmp_dir: &Path) {
    let leftovers: Vec<String> = std::fs::read_dir(tmp_dir)
        .expect("read tmp dir")
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with("rw-term-hist."))
        .collect();
    assert!(leftovers.is_empty(), "leftovers: {leftovers:?}");
}

fn assert_all(output: &str, needles: &[&str]) {
    for needle in needles {
        assert!(output.contains(needle), "missing `{needle}`:\n{output}");
    }
}

fn interrupt_sleep_and_verify(manager: &PtySessionManager, id: i64, probe: &str, expected: &str) {
    manager.write_input(id, "sleep 30\r").expect("sleep");
    std::thread::sleep(Duration::from_millis(150));
    manager.write_input(id, "\x03").expect("interrupt sleep");
    std::thread::sleep(Duration::from_millis(150));
    manager.write_input(id, probe).expect("int probe");
    wait_for_text(manager, id, expected);
}

#[test]
fn zsh_keepalive_survives_pgroup_sigterm_and_startup_sigint_storm() {
    let _env_guard = pty_test_lock();
    let (temp, home, tmp_dir) = make_layout("home with space", "tmp with space");
    std::fs::write(home.join(".zsh_history"), "old_cmd_1\nold_cmd_2\n").expect("history");
    std::fs::write(home.join(".zprofile"), "sleep 0.15\n").expect("zprofile");
    std::fs::write(home.join(".zshrc"), "sleep 0.15\nexport USER_RC_LOADED=1\n").expect("zshrc");

    let script = home.join("pgroup_cmd.sh");
    std::fs::write(
        &script,
        "#!/bin/sh\ntrap '(trap \"\" TERM; sleep 0.08; kill -TERM 0) >/dev/null 2>&1 & kill -TERM 0' INT\nprintf 'RDY_%s\\n' GO\nsleep 30\n",
    )
    .expect("script");
    let launch = format!("sh {}", shell_quote(&script.to_string_lossy()));
    let tmp_slash = format!("{}/", tmp_dir.to_string_lossy());

    let _restore = EnvGuard::apply(&[
        ("SHELL", Some(OsStr::new("/bin/zsh"))),
        ("HOME", Some(home.as_os_str())),
        ("ZDOTDIR", None),
        ("TMPDIR", Some(OsStr::new(&tmp_slash))),
    ]);
    let _path_guard =
        pin_test_interactive_shell_path(resolve_interactive_shell_path_without_cache());

    let manager = PtySessionManager::new();
    let id = 9_101;
    let _session = spawn_interactive(&manager, id, &launch, &home, &temp.path().join("term.log"));

    wait_for_text(&manager, id, "RDY_GO");
    manager.write_input(id, "\x03").expect("ctrl+c");
    for _ in 0..3 {
        std::thread::sleep(Duration::from_millis(40));
        let _ = manager.write_input(id, "\x03");
    }
    std::thread::sleep(Duration::from_millis(550));
    assert!(
        manager.contains(id),
        "zsh session should survive signal storm"
    );

    let probes = concat!(
        "print -r -- 'L''AST='${history[$#history]}\r",
        "print -r -- 'U''RC='${USER_RC_LOADED:-missing} 'Z''D='${ZDOTDIR:-UNSET} 'P''D='${_RW_PROXY_DIR:-UNSET}\r",
        "print -r -- 'P''S1_VAL=['${PS1}']'\r",
        "print -r -- 'H''F=['${HISTFILE:-UNSET}']'\r",
        "fc -l 1 | tr '\\n' '|'; print -r -- ' E''ND_FC'\r",
    );
    manager.write_input(id, probes).expect("zsh probes");
    let output = wait_for_text(&manager, id, "END_FC");
    let hf = format!("HF=[{}/.zsh_history]", home.to_string_lossy());
    let last = format!("LAST={launch}");
    assert_all(
        &output,
        &[
            "URC=1",
            "ZD=UNSET",
            "PD=UNSET",
            &hf,
            "old_cmd_1",
            "old_cmd_2",
            &last,
        ],
    );
    assert!(
        !output.contains("PS1_VAL=[%m%# ]"),
        "degraded PS1:\n{output}"
    );
    assert!(
        !output.contains("locking failed"),
        "locking failed:\n{output}"
    );
    #[cfg(target_os = "macos")]
    assert!(
        output
            .lines()
            .any(|l| l.contains("PS1_VAL=[") && l.contains("%1~")),
        "macOS PS1 missing %1~:\n{output}"
    );
    assert_no_temp_leftovers(&tmp_dir);
    interrupt_sleep_and_verify(&manager, id, "print -r -- 'A''FT_INT=ok'\r", "AFT_INT=ok");
    assert!(manager.contains(id));
}

fn assert_custom_zdotdir_case(id: i64, env_zdot: bool, rc_var: &str) {
    let _env_guard = pty_test_lock();
    let (temp, home, tmp_dir) = make_layout("home dir", "tmp dir");
    let custom_zdot = temp.path().join("custom zdot");
    std::fs::create_dir_all(&custom_zdot).expect("custom zdot");
    std::fs::write(
        custom_zdot.join(".zshrc"),
        format!("export {rc_var}=1\nPS1='%# '\n"),
    )
    .expect("custom zshrc");
    if !env_zdot {
        let content = format!(
            "export ZDOTDIR={}\n",
            shell_quote(&custom_zdot.to_string_lossy())
        );
        std::fs::write(home.join(".zshenv"), content).expect("home zshenv");
    }

    let zdot_val = env_zdot.then_some(custom_zdot.as_os_str());
    let _restore = EnvGuard::apply(&[
        ("SHELL", Some(OsStr::new("/bin/zsh"))),
        ("HOME", Some(home.as_os_str())),
        ("ZDOTDIR", zdot_val),
        ("TMPDIR", Some(tmp_dir.as_os_str())),
    ]);
    let _path_guard =
        pin_test_interactive_shell_path(resolve_interactive_shell_path_without_cache());

    let launch = "printf '%s' 'ZDOT_LAUNCHED'";
    let manager = PtySessionManager::new();
    let _session = spawn_interactive(&manager, id, launch, &home, &temp.path().join("term.log"));
    wait_for_text(&manager, id, "ZDOT_LAUNCHED");
    std::thread::sleep(Duration::from_millis(300));
    let probe = format!(
        "print -r -- 'L''AST='${{history[$#history]}}\rprint -r -- 'R''C='${{{rc_var}:-0}} 'Z''D=['${{ZDOTDIR:-UNSET}}']' 'H''F=['${{HISTFILE:-UNSET}}']' 'E''ND_Z'\r"
    );
    manager.write_input(id, &probe).expect("custom zdot probes");
    let output = wait_for_text(&manager, id, "END_Z");
    let zd = format!("ZD=[{}]", custom_zdot.to_string_lossy());
    let hf = format!("HF=[{}/.zsh_history]", custom_zdot.to_string_lossy());
    let last = format!("LAST={launch}");
    assert_all(&output, &["RC=1", &zd, &hf, &last]);
    assert_no_temp_leftovers(&tmp_dir);
}

#[test]
fn zsh_keepalive_preserves_custom_zdotdir_from_env() {
    assert_custom_zdotdir_case(9_102, true, "ENV_ZDOT_LOADED");
}

#[test]
fn zsh_keepalive_preserves_custom_zdotdir_overridden_by_home_zshenv() {
    assert_custom_zdotdir_case(9_103, false, "ZSHENV_ZDOT_LOADED");
}

#[test]
fn zsh_keepalive_handles_trailing_semicolon_and_comment() {
    let _env_guard = pty_test_lock();
    let (temp, home, tmp_dir) = make_layout("home", "tmp");
    std::fs::write(home.join(".zshrc"), "PS1='%# '\n").expect("zshrc");

    let _restore = EnvGuard::apply(&[
        ("SHELL", Some(OsStr::new("/bin/zsh"))),
        ("HOME", Some(home.as_os_str())),
        ("ZDOTDIR", None),
        ("TMPDIR", Some(tmp_dir.as_os_str())),
    ]);
    let _path_guard =
        pin_test_interactive_shell_path(resolve_interactive_shell_path_without_cache());

    let launch = "printf '%s' 'SEMI_DONE'; # trailing comment";
    let manager = PtySessionManager::new();
    let id = 9_104;
    let _session = spawn_interactive(&manager, id, launch, &home, &temp.path().join("term.log"));
    wait_for_text(&manager, id, "SEMI_DONE");
    std::thread::sleep(Duration::from_millis(300));
    manager
        .write_input(id, "print -r -- 'L''AST='${history[$#history]}\r")
        .expect("probe");
    let output = wait_for_text(&manager, id, &format!("LAST={launch}"));
    assert!(manager.contains(id), "session exited:\n{output}");
    assert_no_temp_leftovers(&tmp_dir);
}

#[test]
fn bash_keepalive_preserves_history_cleans_rc_and_allows_ctrl_c() {
    let _env_guard = pty_test_lock();
    let (temp, home, tmp_dir) = make_layout("bash home", "bash tmp");
    std::fs::write(home.join(".bash_history"), "bash_old_1\nbash_old_2\n").expect("history");
    std::fs::write(
        home.join(".bashrc"),
        "sleep 0.15\nPS1='BASH_OK$ '\nexport BASH_RC_OK=1\n",
    )
    .expect("bashrc");
    let script = home.join("bash_cmd.sh");
    std::fs::write(
        &script,
        "#!/bin/sh\ntrap 'kill -TERM 0' INT\nprintf 'BRDY_%s\\n' GO\nsleep 30\n",
    )
    .expect("script");
    let launch = format!("sh {}", shell_quote(&script.to_string_lossy()));

    let _restore = EnvGuard::apply(&[
        ("SHELL", Some(OsStr::new("/bin/bash"))),
        ("HOME", Some(home.as_os_str())),
        ("TMPDIR", Some(tmp_dir.as_os_str())),
    ]);
    let _path_guard =
        pin_test_interactive_shell_path(resolve_interactive_shell_path_without_cache());

    let manager = PtySessionManager::new();
    let id = 9_105;
    let _session = spawn_interactive(&manager, id, &launch, &home, &temp.path().join("term.log"));
    wait_for_text(&manager, id, "BRDY_GO");
    manager.write_input(id, "\x03").expect("ctrl+c");
    wait_for_text(&manager, id, "BASH_OK$ ");
    assert!(manager.contains(id), "bash session should remain alive");

    let probes = concat!(
        "printf 'L''AST=%s\\n' \"$(fc -ln -1 -1 | sed 's/^[[:space:]]*//')\"\r",
        "printf 'B''RC=%s\\n' \"${BASH_RC_OK:-0}\"\r",
        "fc -ln 1 | sed 's/^[[:space:]]*//'; printf 'E''ND_BH\\n'\r",
    );
    manager.write_input(id, probes).expect("bash probes");
    let output = wait_for_text(&manager, id, "END_BH");
    let last = format!("LAST={launch}");
    assert_all(&output, &["BRC=1", "bash_old_1", "bash_old_2", &last]);
    assert_no_temp_leftovers(&tmp_dir);
    interrupt_sleep_and_verify(&manager, id, "printf 'B''INT=ok\\n'\r", "BINT=ok");
}
