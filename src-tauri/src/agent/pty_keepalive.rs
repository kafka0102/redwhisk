use std::path::Path;

/// 构造「执行 command 后落到交互式 login shell」的 `-lc` 命令串。
/// command 为空或就是 shell 本身时，直接进入纯交互式 login shell。
///
/// 非交互 `-lc` 包装 shell 不开启作业控制，与前台 command 共处同一前台进程组。
/// 运行 command 期间安装 `trap ':' INT TERM QUIT` 捕获空操作（POSIX `exec` 时子进程
/// 恢复 `SIG_DFL`，业务命令仍可正常响应 `Ctrl+C` 与 `SIGTERM`）。外层以换行分隔，
/// 避免业务命令末尾 `;` 或 `# comment` 导致语法错误或吞掉后续脚本。
pub(crate) fn build_shell_keepalive_command_line(command: &str, shell: &str) -> String {
    let trimmed = command.trim();
    if trimmed.is_empty() || trimmed == shell {
        format!("exec {shell} -li")
    } else {
        let seed_exec = build_interactive_history_seed_exec(shell, trimmed);
        format!("trap ':' INT TERM QUIT\n{trimmed}\n{seed_exec}")
    }
}

/// 将多行脚本编码为单引号字面量 `printf '%s\n' ... > <target>`，避免双引号嵌套转义。
fn format_printf_lines(lines: &[&str], target: &str) -> String {
    let args = lines
        .iter()
        .map(|line| shell_quote(line))
        .collect::<Vec<_>>()
        .join(" ");
    format!("printf '%s\\n' {args} > {target}")
}

/// 构造「将 launch command 写入交互 shell 内存 history 后 exec」的片段。
///
/// 通过环境变量 `REDWHISK_LAUNCH_HISTORY_SEED` 传递命令原文，避免把任意用户输入
/// 再次拼进生成的 rc 文件时出现嵌套引号问题。
fn build_interactive_history_seed_exec(shell: &str, command: &str) -> String {
    let quoted = shell_quote(command);
    let basename = Path::new(shell)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(shell);

    if basename == "zsh" || basename.starts_with("zsh-") {
        build_zsh_history_seed_exec(shell, &quoted)
    } else if basename == "bash" || basename.starts_with("bash-") {
        build_bash_history_seed_exec(shell, &quoted)
    } else {
        format!("trap - INT TERM QUIT\nexec {shell} -li")
    }
}

fn build_zsh_history_seed_exec(shell: &str, quoted_command: &str) -> String {
    let zshenv = format_printf_lines(
        &[
            "trap '' INT",
            r#"if [[ -n "${_RW_ORIG_ZDOTDIR_SET:-}" ]]; then export ZDOTDIR="$_RW_ORIG_ZDOTDIR"; else unset ZDOTDIR; fi"#,
            r#"_rw_env_dir="${ZDOTDIR:-$HOME}""#,
            r#"[[ -r "$_rw_env_dir/.zshenv" ]] && source "$_rw_env_dir/.zshenv""#,
            r#"_rw_user_zdot_set="${ZDOTDIR+1}""#,
            r#"_rw_user_zdot="${ZDOTDIR:-$HOME}""#,
            r#"export ZDOTDIR="$_RW_PROXY_DIR""#,
            "unset _rw_env_dir _RW_ORIG_ZDOTDIR _RW_ORIG_ZDOTDIR_SET",
        ],
        r#""$_rw_dir/.zshenv""#,
    );
    let zprofile = format_printf_lines(
        &[
            r#"[[ -r "${_rw_user_zdot:-$HOME}/.zprofile" ]] && source "${_rw_user_zdot:-$HOME}/.zprofile""#,
        ],
        r#""$_rw_dir/.zprofile""#,
    );
    let zshrc = format_printf_lines(
        &[
            r#"if [[ "${HISTFILE:-}" == "$_RW_PROXY_DIR/"* ]]; then HISTFILE="${_rw_user_zdot:-$HOME}/.zsh_history"; fi"#,
            r#"[[ -r "${_rw_user_zdot:-$HOME}/.zshrc" ]] && source "${_rw_user_zdot:-$HOME}/.zshrc""#,
            r#"_rw_seed_hist() { emulate -L zsh; precmd_functions=("${(@)precmd_functions:#_rw_seed_hist}"); unfunction _rw_seed_hist 2>/dev/null; if [[ -n "${REDWHISK_LAUNCH_HISTORY_SEED:-}" ]]; then print -s -- "$REDWHISK_LAUNCH_HISTORY_SEED"; unset REDWHISK_LAUNCH_HISTORY_SEED; fi; }"#,
            "precmd_functions+=(_rw_seed_hist)",
        ],
        r#""$_rw_dir/.zshrc""#,
    );
    let zlogin = format_printf_lines(
        &[
            r#"[[ -r "${_rw_user_zdot:-$HOME}/.zlogin" ]] && source "${_rw_user_zdot:-$HOME}/.zlogin""#,
            r#"if [[ -n "${_rw_user_zdot_set:-}" ]]; then export ZDOTDIR="$_rw_user_zdot"; else unset ZDOTDIR; fi"#,
            r#"command rm -rf "$_RW_PROXY_DIR""#,
            "unset _rw_user_zdot _rw_user_zdot_set _RW_PROXY_DIR",
            "trap - INT",
        ],
        r#""$_rw_dir/.zlogin""#,
    );

    // 过渡期与 zsh 启动极早期使用 trap '' 屏蔽 INT/TERM/QUIT；代理 .zshenv 首行再次
    // 锁住 INT（zsh 启动期会重写继承的 SIG_IGN(INT)），.zlogin 末尾恢复 SIG_DFL(INT)。
    format!(
        "trap '' INT TERM QUIT\nexport REDWHISK_LAUNCH_HISTORY_SEED={quoted_command}; _rw_tmp=\"${{TMPDIR:-/tmp}}\"; _rw_tmp=\"${{_rw_tmp%/}}\"; _rw_dir=$(mktemp -d \"${{_rw_tmp:-/tmp}}/rw-term-hist.XXXXXX\") || exec {shell} -li; export _RW_PROXY_DIR=\"$_rw_dir\"; export _RW_ORIG_ZDOTDIR_SET=\"${{ZDOTDIR+1}}\"; export _RW_ORIG_ZDOTDIR=\"${{ZDOTDIR-}}\"; {zshenv}; {zprofile}; {zshrc}; {zlogin}; ZDOTDIR=\"$_rw_dir\" exec {shell} -li"
    )
}

fn build_bash_history_seed_exec(shell: &str, quoted_command: &str) -> String {
    let rcfile = format_printf_lines(
        &[
            "trap '' INT",
            r#"[[ -f "$HOME/.bashrc" ]] && . "$HOME/.bashrc""#,
            r#"command rm -f "$_RW_RC_FILE""#,
            "unset _RW_RC_FILE",
            r#"_rw_seed_hist() { if [[ -n "${REDWHISK_LAUNCH_HISTORY_SEED:-}" ]]; then history -s -- "$REDWHISK_LAUNCH_HISTORY_SEED"; unset REDWHISK_LAUNCH_HISTORY_SEED; fi; if [[ "$(declare -p PROMPT_COMMAND 2>/dev/null)" == "declare -a"* ]]; then local _rw_next=(); local _rw_item; for _rw_item in "${PROMPT_COMMAND[@]}"; do [[ "$_rw_item" != "_rw_seed_hist" ]] && _rw_next+=("$_rw_item"); done; PROMPT_COMMAND=("${_rw_next[@]}"); else PROMPT_COMMAND="${PROMPT_COMMAND//_rw_seed_hist;/}"; PROMPT_COMMAND="${PROMPT_COMMAND//;_rw_seed_hist/}"; PROMPT_COMMAND="${PROMPT_COMMAND//_rw_seed_hist/}"; fi; unset -f _rw_seed_hist; }"#,
            r#"if [[ "$(declare -p PROMPT_COMMAND 2>/dev/null)" == "declare -a"* ]]; then PROMPT_COMMAND+=(_rw_seed_hist); else PROMPT_COMMAND="${PROMPT_COMMAND:+${PROMPT_COMMAND%;};}_rw_seed_hist"; fi"#,
            "trap - INT",
        ],
        r#""$_rw_rc""#,
    );

    // POSIX / bash 3.2 会将 exec 前继承的 SIG_IGN 锁死到交互 shell 及后续子进程，
    // 因此此处保持 trap ':' 覆盖 mktemp/printf，并在 exec 前执行 trap - INT TERM QUIT。
    format!(
        "export REDWHISK_LAUNCH_HISTORY_SEED={quoted_command}; _rw_tmp=\"${{TMPDIR:-/tmp}}\"; _rw_tmp=\"${{_rw_tmp%/}}\"; _rw_rc=$(mktemp \"${{_rw_tmp:-/tmp}}/rw-term-hist.XXXXXX\") || {{ trap - INT TERM QUIT; exec {shell} -li; }}; export _RW_RC_FILE=\"$_rw_rc\"; {rcfile}; trap - INT TERM QUIT; exec {shell} --rcfile \"$_rw_rc\" -i"
    )
}

pub(crate) fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\"'\"'"))
}

#[cfg(test)]
#[path = "pty_keepalive_tests.rs"]
mod tests;

#[cfg(all(test, unix))]
#[path = "pty_keepalive_pty_tests.rs"]
mod pty_tests;
