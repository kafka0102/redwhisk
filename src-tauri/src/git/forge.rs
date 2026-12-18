//! 从 git remote 识别 GitHub / GitLab，并查看本机 gh / glab 是否可用。

use std::ffi::OsString;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use super::command::{run_git, GitCommandError};

/// `auth status` 会访问远端；离线或凭据失效时 glab 要等满 30 秒才返回。
/// 状态展示只需要一个可用/不可用的判定，给短超时避免拖住设置页。
const CLI_AUTH_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ForgeHost {
    Github,
    Gitlab,
    None,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForgeStatus {
    pub host: ForgeHost,
    pub remote_label: Option<String>,
    pub cli_installed: bool,
    pub cli_authenticated: bool,
    pub repo_default_branch: Option<String>,
}

impl ForgeHost {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Github => "github",
            Self::Gitlab => "gitlab",
            Self::None => "none",
        }
    }

    pub fn cli_name(self) -> Option<&'static str> {
        match self {
            Self::Github => Some("gh"),
            Self::Gitlab => Some("glab"),
            Self::None => None,
        }
    }

    /// 持久化来源类别。无 remote 与非 GitHub/GitLab 记为 other，不使用响应里的 none。
    pub fn stored_class(self) -> &'static str {
        match self {
            Self::Github => "github",
            Self::Gitlab => "gitlab",
            Self::None => "other",
        }
    }
}

impl ForgeStatus {
    pub fn ready(&self) -> bool {
        self.host != ForgeHost::None && self.cli_installed && self.cli_authenticated
    }

    pub fn known(&self) -> bool {
        self.host != ForgeHost::None
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForgeStatusDto {
    pub host: String,
    pub remote_label: Option<String>,
    pub cli_installed: bool,
    pub cli_authenticated: bool,
    pub repo_default_branch: Option<String>,
}

impl From<ForgeStatus> for ForgeStatusDto {
    fn from(status: ForgeStatus) -> Self {
        Self {
            host: status.host.as_str().to_string(),
            remote_label: status.remote_label,
            cli_installed: status.cli_installed,
            cli_authenticated: status.cli_authenticated,
            repo_default_branch: status.repo_default_branch,
        }
    }
}

/// 只读 git remote 的识别结果，不启动 gh / glab。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForgeRemoteStatus {
    pub host: ForgeHost,
    pub remote_label: Option<String>,
    pub repo_default_branch: Option<String>,
}

/// 只读 git remote 的连接身份，不启动 gh / glab。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForgeRemoteIdentity {
    pub host: ForgeHost,
    pub host_url: String,
    pub repo_path: String,
}

pub fn resolve_forge_remote_identity(repo_path: &Path) -> Option<ForgeRemoteIdentity> {
    let remote = inspect_forge_remote(repo_path);
    let label = remote.remote_label?;
    let (host_name, repo_slug) = label.split_once('/')?;
    if remote.host == ForgeHost::None || host_name.is_empty() || repo_slug.is_empty() {
        return None;
    }
    Some(ForgeRemoteIdentity {
        host: remote.host,
        host_url: format!("https://{host_name}"),
        repo_path: repo_slug.to_string(),
    })
}

pub fn inspect_forge(repo_path: &Path) -> ForgeStatus {
    let remote = inspect_forge_remote(repo_path);
    let Some(cli) = remote.host.cli_name() else {
        return ForgeStatus {
            host: ForgeHost::None,
            remote_label: remote.remote_label,
            cli_installed: false,
            cli_authenticated: false,
            repo_default_branch: None,
        };
    };
    let cli_installed = cli_is_installed(cli);
    let cli_authenticated = cli_installed && cli_is_authenticated(cli);
    ForgeStatus {
        host: remote.host,
        remote_label: remote.remote_label,
        cli_installed,
        cli_authenticated,
        repo_default_branch: remote.repo_default_branch,
    }
}

pub fn inspect_forge_remote(repo_path: &Path) -> ForgeRemoteStatus {
    match resolve_remote_forge(repo_path) {
        Some((host, label)) => ForgeRemoteStatus {
            host,
            remote_label: Some(label),
            repo_default_branch: repo_default_branch(repo_path),
        },
        None => ForgeRemoteStatus {
            host: ForgeHost::None,
            remote_label: None,
            repo_default_branch: None,
        },
    }
}

pub fn detect_forge_host(repo_path: &Path) -> ForgeHost {
    resolve_remote_forge(repo_path)
        .map(|(host, _)| host)
        .unwrap_or(ForgeHost::None)
}

fn resolve_remote_forge(repo_path: &Path) -> Option<(ForgeHost, String)> {
    let remote = resolve_remote_url(repo_path).ok().flatten()?;
    parse_forge_url(&remote)
}

pub fn repo_default_branch(repo_path: &Path) -> Option<String> {
    let symbolic = run_git(
        repo_path,
        &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
    )
    .ok()?;
    let name = symbolic.trim();
    name.strip_prefix("origin/")
        .map(str::to_string)
        .or_else(|| (!name.is_empty()).then(|| name.to_string()))
}

fn resolve_remote_url(repo_path: &Path) -> Result<Option<String>, GitCommandError> {
    let output = run_git(repo_path, &["remote"])?;
    let names: Vec<&str> = output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    if names.is_empty() {
        return Ok(None);
    }
    let preferred = if names.iter().any(|name| *name == "origin") {
        "origin"
    } else {
        names[0]
    };
    Ok(Some(run_git(repo_path, &["remote", "get-url", preferred])?))
}

pub fn parse_forge_url(url: &str) -> Option<(ForgeHost, String)> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return None;
    }
    let (host, path) = split_remote(trimmed)?;
    let host_name = host.split('@').next_back()?.trim();
    let forge = if host_name.eq_ignore_ascii_case("github.com")
        || host_name.eq_ignore_ascii_case("www.github.com")
    {
        ForgeHost::Github
    } else if host_name.eq_ignore_ascii_case("gitlab.com")
        || host_name.to_ascii_lowercase().contains("gitlab.")
        || host_name.to_ascii_lowercase().starts_with("gitlab")
    {
        ForgeHost::Gitlab
    } else {
        return None;
    };
    let label_path = path
        .trim_matches('/')
        .trim_end_matches(".git")
        .trim_matches('/');
    if label_path.is_empty() {
        return None;
    }
    Some((forge, format!("{host_name}/{label_path}")))
}

fn split_remote(url: &str) -> Option<(String, String)> {
    if let Some(rest) = url.strip_prefix("git@") {
        let (host, path) = rest.split_once(':')?;
        return Some((host.to_string(), path.to_string()));
    }
    let without_scheme = url.split_once("://").map(|(_, rest)| rest).unwrap_or(url);
    let (host, path) = without_scheme.split_once('/')?;
    let host = host.split('@').next_back()?.to_string();
    Some((host, path.to_string()))
}

fn cli_command(cli: &str, args: &[&str]) -> Command {
    let mut command = Command::new(cli);
    command.args(args);
    if let Some(path) = crate::agent::command_detector::resolve_interactive_shell_path() {
        command.env("PATH", path);
    }
    command
}

#[cfg(test)]
thread_local! {
    static TEST_CLI_SEARCH_PATH: std::cell::RefCell<Option<Option<OsString>>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub(crate) struct TestForgeCliSearchPathGuard {
    previous: Option<Option<OsString>>,
}

#[cfg(test)]
impl Drop for TestForgeCliSearchPathGuard {
    fn drop(&mut self) {
        TEST_CLI_SEARCH_PATH.with(|slot| *slot.borrow_mut() = self.previous.take());
    }
}

/// 测试专用：固定当前线程 `cli_is_installed` 的搜索路径（`None` 表示空搜索路径），
/// 不修改进程级 `PATH`，避免与并发单测产生 `PATH` 竞态；drop 时恢复先前覆盖。
#[cfg(test)]
pub(crate) fn pin_test_forge_cli_search_path(
    path: Option<OsString>,
) -> TestForgeCliSearchPathGuard {
    let previous = TEST_CLI_SEARCH_PATH.with(|slot| slot.replace(Some(path)));
    TestForgeCliSearchPathGuard { previous }
}

/// 只做 PATH 查找，不启动 CLI。`auth status` / `--version` 都可能触发
/// 包装脚本、冷启动或网络等待，不能用于「是否安装」这种高频判断。
pub fn cli_is_installed(cli: &str) -> bool {
    let search_paths = cli_search_paths();
    search_paths.iter().any(|path| {
        std::env::split_paths(path)
            .any(|dir| !dir.as_os_str().is_empty() && dir.join(cli).is_file())
    })
}

fn cli_search_paths() -> Vec<OsString> {
    #[cfg(test)]
    if let Some(overridden) = TEST_CLI_SEARCH_PATH.with(|slot| slot.borrow().clone()) {
        return overridden.into_iter().collect();
    }
    let mut search_paths: Vec<OsString> = Vec::new();
    // Forge connection inspection runs in a blocking background command. Waiting for the
    // interactive PATH here prevents a cold GUI PATH from being cached as `cli_missing`.
    if let Some(path) = crate::agent::command_detector::resolve_interactive_shell_path() {
        search_paths.push(path);
    }
    if let Some(path) = std::env::var_os("PATH") {
        search_paths.push(path);
    }
    search_paths
}

fn cli_is_authenticated(cli: &str) -> bool {
    crate::agent::command_lookup_process::output_with_timeout(
        cli_command(cli, &["auth", "status"]),
        CLI_AUTH_TIMEOUT,
    )
    .map(|output| output.status.success())
    .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use std::ffi::OsString;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;

    use tempfile::tempdir;

    use crate::agent::command_detector::pin_test_interactive_shell_path;

    use super::{
        cli_command, cli_is_installed, detect_forge_host, inspect_forge_remote, parse_forge_url,
        pin_test_forge_cli_search_path, ForgeHost,
    };

    #[test]
    fn cli_installation_probe_uses_the_resolved_interactive_path() {
        let temp = tempdir().expect("temp dir");
        let cli = temp.path().join("redwhisk-forge-probe");
        fs::write(&cli, "#!/bin/sh\nexit 0\n").expect("probe");
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o755)).expect("chmod probe");
        let path = std::env::join_paths([
            temp.path(),
            std::path::Path::new("/usr/bin"),
            std::path::Path::new("/bin"),
        ])
        .expect("join path");
        let _pin = pin_test_interactive_shell_path(Some(path));

        assert!(cli_is_installed("redwhisk-forge-probe"));
    }

    #[test]
    fn pin_test_forge_cli_search_path_isolates_current_thread_and_restores_nested_guards() {
        let temp = tempdir().expect("temp dir");
        let cli = temp.path().join("redwhisk-forge-probe");
        fs::write(&cli, "#!/bin/sh\nexit 0\n").expect("probe");
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o755)).expect("chmod probe");
        let path_with_probe = std::env::join_paths([
            temp.path(),
            std::path::Path::new("/usr/bin"),
            std::path::Path::new("/bin"),
        ])
        .expect("join path");
        let _interactive_pin = pin_test_interactive_shell_path(Some(path_with_probe.clone()));

        assert!(cli_is_installed("redwhisk-forge-probe"));

        let outer = pin_test_forge_cli_search_path(None);
        assert!(!cli_is_installed("redwhisk-forge-probe"));

        let worker_path = path_with_probe.clone();
        let other_thread_sees_probe = std::thread::spawn(move || {
            let _worker_interactive = pin_test_interactive_shell_path(Some(worker_path));
            cli_is_installed("redwhisk-forge-probe")
        })
        .join()
        .expect("join worker thread");
        assert!(other_thread_sees_probe);

        let inner = pin_test_forge_cli_search_path(Some(path_with_probe));
        assert!(cli_is_installed("redwhisk-forge-probe"));
        assert!(!cli_is_installed("redwhisk-missing-probe"));

        drop(inner);
        assert!(!cli_is_installed("redwhisk-forge-probe"));

        drop(outer);
        assert!(cli_is_installed("redwhisk-forge-probe"));
    }

    #[test]
    fn cli_auth_probe_uses_the_resolved_interactive_path() {
        let pinned_path = OsString::from("/redwhisk/pinned/bin:/usr/bin:/bin");
        let _pin = pin_test_interactive_shell_path(Some(pinned_path.clone()));
        let command = cli_command("gh", &["auth", "status"]);
        let path_env = command
            .get_envs()
            .find(|(key, _)| *key == "PATH")
            .map(|(_, value)| value.map(std::ffi::OsStr::to_os_string));

        assert_eq!(path_env, Some(Some(pinned_path)));
    }

    #[test]
    fn parses_github_and_gitlab_urls() {
        assert_eq!(
            parse_forge_url("git@github.com:acme/redwhisk.git").map(|(_, label)| label),
            Some("github.com/acme/redwhisk".to_string())
        );
        assert_eq!(
            parse_forge_url("https://gitlab.example.com/acme/redwhisk.git").map(|(host, _)| host),
            Some(ForgeHost::Gitlab)
        );
        assert!(parse_forge_url("https://bitbucket.org/acme/redwhisk.git").is_none());
    }

    #[test]
    fn detects_host_from_git_remote_without_cli() {
        let temp = tempdir().expect("temp dir");
        let repo = temp.path().join("repo");
        std::fs::create_dir_all(&repo).expect("repo dir");
        assert!(Command::new("git")
            .arg("init")
            .arg(&repo)
            .status()
            .expect("git init")
            .success());
        assert!(Command::new("git")
            .arg("-C")
            .arg(&repo)
            .args([
                "remote",
                "add",
                "origin",
                "git@gitlab.com:acme/redwhisk.git",
            ])
            .status()
            .expect("git remote add")
            .success());

        assert_eq!(detect_forge_host(&repo), ForgeHost::Gitlab);
        assert_eq!(inspect_forge_remote(&repo).host, ForgeHost::Gitlab);
    }
}
