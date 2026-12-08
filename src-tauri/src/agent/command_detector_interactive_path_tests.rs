use std::env;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::time::{Duration, Instant};

use super::*;
use crate::agent::test_support::pty_test_lock;

#[test]
fn resolve_interactive_shell_path_defaults_to_env_path_in_tests_and_respects_pin() {
    let _guard = pty_test_lock();
    let expected_env_path = env::var_os("PATH");

    assert_eq!(resolve_interactive_shell_path(), expected_env_path);
    assert_eq!(resolved_interactive_shell_path(), None);

    let outer = pin_test_interactive_shell_path(Some(OsString::from("/pinned/bin")));
    assert_eq!(
        resolve_interactive_shell_path().as_deref(),
        Some(OsStr::new("/pinned/bin"))
    );

    let inner = pin_test_interactive_shell_path(None);
    assert_eq!(resolve_interactive_shell_path(), None);

    drop(inner);
    assert_eq!(
        resolve_interactive_shell_path().as_deref(),
        Some(OsStr::new("/pinned/bin"))
    );

    drop(outer);
    assert_eq!(resolve_interactive_shell_path(), expected_env_path);
}

#[test]
fn resolve_interactive_shell_path_loads_zshrc_directories() {
    // 模拟 GUI 启动：父进程只有 launchd 极简 PATH，nvm node 目录写在 .zshrc。
    // resolve_interactive_shell_path 应通过 -lic 加载 .zshrc，返回含该目录的 PATH。
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let bin_dir = temp_dir.path().join("bin");
    fs::create_dir_all(&bin_dir).expect("bin dir");
    fs::write(
        temp_dir.path().join(".zshrc"),
        format!("export PATH=\"{}:$PATH\"\n", bin_dir.display()),
    )
    .expect("zshrc");

    let path = resolve_interactive_shell_path_with_shells_and_env(
        &["/bin/zsh".to_string()],
        &[
            ("HOME", temp_dir.path().as_os_str()),
            ("ZDOTDIR", temp_dir.path().as_os_str()),
            ("PATH", OsStr::new("/usr/bin:/bin:/usr/sbin:/sbin")),
        ],
    )
    .expect("resolved interactive path");

    assert!(
        env::split_paths(&path).any(|entry| entry == bin_dir),
        "resolved PATH should include directory exported by .zshrc, got: {path:?}"
    );
}

#[test]
fn resolve_interactive_shell_path_uses_tty_when_non_tty_rc_blocks() {
    // 复现 GUI 终端找不到 pnpm：.zshrc 只在 TTY 下写入 PATH，非 TTY 则卡住。
    // 管道 -lic 会走卡住分支并超时；PTY 解析应拿到目录。
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let bin_dir = temp_dir.path().join("bin");
    fs::create_dir_all(&bin_dir).expect("bin dir");
    fs::write(
        temp_dir.path().join(".zshrc"),
        format!(
            "if [[ -t 0 ]]; then export PATH=\"{}:$PATH\"; else sleep 20; fi\n",
            bin_dir.display()
        ),
    )
    .expect("zshrc");

    let started = Instant::now();
    let path = resolve_interactive_shell_path_with_shells_and_env(
        &["/bin/zsh".to_string()],
        &[
            ("HOME", temp_dir.path().as_os_str()),
            ("ZDOTDIR", temp_dir.path().as_os_str()),
            ("PATH", OsStr::new("/usr/bin:/bin:/usr/sbin:/sbin")),
        ],
    )
    .expect("resolved interactive path via TTY");

    assert!(
        started.elapsed() < Duration::from_secs(6),
        "must resolve via PTY when non-TTY hangs, took {:?}",
        started.elapsed()
    );
    assert!(
        env::split_paths(&path).any(|entry| entry == bin_dir),
        "PTY resolved PATH should include directory exported by .zshrc, got: {path:?}"
    );
}

#[test]
fn resolve_interactive_shell_path_returns_none_when_shell_missing() {
    // 不可用的 shell 应优雅返回 None，由调用方回退到继承的 PATH。
    let path = resolve_interactive_shell_path_with_shells_and_env(
        &["/path/that/does/not/exist/redwhisk-shell".to_string()],
        &[],
    );
    assert!(path.is_none(), "missing shell should return None");
}

#[test]
fn resolve_interactive_shell_path_retries_transient_probe_failure() {
    // 线上事故复现：GUI 启动恢复多个项目终端时，交互式 PTY 探测在负载下首次失败
    // （这里用「首次 PTY 探测不输出 marker」等价表达）。旧实现立刻把 login `-lc`
    // PATH 当成交互式 PATH 返回并缓存，之后所有 spawn 都拿到没有 nvm/node 的
    // PATH，报 `env: node: No such file or directory`（终端启动命令）与
    // `codex: No such file or directory`（Agent 会话）。
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let bin_dir = temp_dir.path().join("bin");
    fs::create_dir_all(&bin_dir).expect("bin dir");
    fs::write(
        temp_dir.path().join(".zshrc"),
        format!(
            "if [[ -t 0 ]]; then\n  if [[ -f \"$HOME/.probe-attempted\" ]]; then\n    export PATH=\"{bin}:$PATH\"\n  else\n    : > \"$HOME/.probe-attempted\"\n    exit 0\n  fi\nfi\n",
            bin = bin_dir.display()
        ),
    )
    .expect("zshrc");

    let path = resolve_interactive_shell_path_with_shells_and_env(
        &["/bin/zsh".to_string()],
        &[
            ("HOME", temp_dir.path().as_os_str()),
            ("ZDOTDIR", temp_dir.path().as_os_str()),
            ("PATH", OsStr::new("/usr/bin:/bin:/usr/sbin:/sbin")),
        ],
    )
    .expect("transient failure should be retried");

    assert!(
        env::split_paths(&path).any(|entry| entry == bin_dir),
        "transient failure should retry instead of falling back to login PATH, got: {path:?}"
    );
}

#[test]
fn interactive_path_fallback_is_not_cacheable() {
    // 持久失败时才允许回退 login PATH，但它不是交互式 PATH，绝不能写进缓存：
    // 一旦缓存，整个进程后续 spawn 都缺 .zshrc 写入的目录（nvm/node/pnpm）。
    let resolution = resolve_interactive_path_with(
        |_deadline| None,
        || Some(OsString::from("/usr/local/bin:/usr/bin:/bin")),
    );

    assert_eq!(
        resolution.path.as_deref(),
        Some(OsStr::new("/usr/local/bin:/usr/bin:/bin")),
        "persistent interactive failure should keep login fallback PATH for current spawn"
    );
    assert!(
        !resolution.cacheable,
        "login fallback PATH must not be marked cacheable"
    );
}

#[test]
fn interactive_path_resolution_marks_pty_result_cacheable() {
    let resolution = resolve_interactive_path_with(
        |_deadline| Some(OsString::from("/nvm/bin:/usr/bin:/bin")),
        || panic!("login fallback should not run when interactive probe succeeds"),
    );

    assert_eq!(
        resolution.path.as_deref(),
        Some(OsStr::new("/nvm/bin:/usr/bin:/bin"))
    );
    assert!(
        resolution.cacheable,
        "interactive PTY probe result should be cacheable"
    );
}
