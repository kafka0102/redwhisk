use super::{build_shell_keepalive_command_line, shell_quote};

fn expected_printf(lines: &[&str], target: &str) -> String {
    let quoted_lines = lines
        .iter()
        .map(|line| shell_quote(line))
        .collect::<Vec<_>>()
        .join(" ");
    format!("printf '%s\\n' {quoted_lines} > {target}")
}

fn assert_zsh_contract(shell: &str, command: &str) {
    let line = build_shell_keepalive_command_line(command, shell);
    let prefix = format!("trap ':' INT TERM QUIT\n{command}\ntrap '' INT TERM QUIT");
    assert!(
        line.starts_with(&prefix),
        "zsh keepalive must separate outer command with newlines and guard transition: {line}"
    );
    let seed_part = &line[prefix.len()..];
    assert!(
        !line[..prefix.find("\ntrap ''").expect("trap '' transition")].contains("trap ''"),
        "command itself must never run under trap '': {line}"
    );
    assert!(
        seed_part.contains(&format!(
            "export REDWHISK_LAUNCH_HISTORY_SEED={}",
            shell_quote(command)
        )),
        "zsh must export shell-quoted launch command: {line}"
    );
    assert!(
        seed_part.contains(r#"_rw_tmp="${TMPDIR:-/tmp}"; _rw_tmp="${_rw_tmp%/}""#),
        "zsh must normalize TMPDIR trailing slash: {line}"
    );
    assert!(
        seed_part.contains(&format!(
            r#"_rw_dir=$(mktemp -d "${{_rw_tmp:-/tmp}}/rw-term-hist.XXXXXX") || exec {shell} -li"#
        )),
        "zsh must fall back to exec {shell} -li if mktemp fails: {line}"
    );
    assert!(seed_part.contains(r#"export _RW_PROXY_DIR="$_rw_dir""#));
    assert!(seed_part.contains(r#"export _RW_ORIG_ZDOTDIR_SET="${ZDOTDIR+1}""#));
    assert!(seed_part.contains(r#"export _RW_ORIG_ZDOTDIR="${ZDOTDIR-}""#));
    assert!(
        !seed_part.contains("printf '%s\\n' \""),
        "zsh printf payloads must not use double-quoted nested escaping: {line}"
    );

    let zshenv = expected_printf(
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
    let zprofile = expected_printf(
        &[
            r#"[[ -r "${_rw_user_zdot:-$HOME}/.zprofile" ]] && source "${_rw_user_zdot:-$HOME}/.zprofile""#,
        ],
        r#""$_rw_dir/.zprofile""#,
    );
    let zshrc = expected_printf(
        &[
            r#"if [[ "${HISTFILE:-}" == "$_RW_PROXY_DIR/"* ]]; then HISTFILE="${_rw_user_zdot:-$HOME}/.zsh_history"; fi"#,
            r#"[[ -r "${_rw_user_zdot:-$HOME}/.zshrc" ]] && source "${_rw_user_zdot:-$HOME}/.zshrc""#,
            r#"_rw_seed_hist() { emulate -L zsh; precmd_functions=("${(@)precmd_functions:#_rw_seed_hist}"); unfunction _rw_seed_hist 2>/dev/null; if [[ -n "${REDWHISK_LAUNCH_HISTORY_SEED:-}" ]]; then print -s -- "$REDWHISK_LAUNCH_HISTORY_SEED"; unset REDWHISK_LAUNCH_HISTORY_SEED; fi; }"#,
            "precmd_functions+=(_rw_seed_hist)",
        ],
        r#""$_rw_dir/.zshrc""#,
    );
    let zlogin = expected_printf(
        &[
            r#"[[ -r "${_rw_user_zdot:-$HOME}/.zlogin" ]] && source "${_rw_user_zdot:-$HOME}/.zlogin""#,
            r#"if [[ -n "${_rw_user_zdot_set:-}" ]]; then export ZDOTDIR="$_rw_user_zdot"; else unset ZDOTDIR; fi"#,
            r#"command rm -rf "$_RW_PROXY_DIR""#,
            "unset _rw_user_zdot _rw_user_zdot_set _RW_PROXY_DIR",
            "trap - INT",
        ],
        r#""$_rw_dir/.zlogin""#,
    );

    assert!(seed_part.contains(&zshenv), "missing proxy .zshenv: {line}");
    assert!(
        seed_part.contains(&zprofile),
        "missing proxy .zprofile: {line}"
    );
    assert!(seed_part.contains(&zshrc), "missing proxy .zshrc: {line}");
    assert!(seed_part.contains(&zlogin), "missing proxy .zlogin: {line}");
    assert!(
        seed_part.ends_with(&format!(r#"ZDOTDIR="$_rw_dir" exec {shell} -li"#)),
        "zsh must exec interactive login shell with proxy ZDOTDIR: {line}"
    );
}

fn assert_bash_contract(shell: &str, command: &str) {
    let line = build_shell_keepalive_command_line(command, shell);
    let prefix = format!("trap ':' INT TERM QUIT\n{command}\n");
    assert!(
        line.starts_with(&prefix),
        "bash keepalive must wrap command with trap ':' INT TERM QUIT and newlines: {line}"
    );
    let seed_part = &line[prefix.len()..];
    let rc_printf_start = seed_part
        .find("printf '%s\\n' ")
        .expect("bash must write temp rcfile with printf");
    let after_rc_write = &seed_part[seed_part
        .find(r#" > "$_rw_rc""#)
        .expect("bash must redirect printf to _rw_rc")..];
    assert!(
        !seed_part[..rc_printf_start].contains("trap ''"),
        "bash must never set trap '' before exec: {line}"
    );
    assert!(
        !after_rc_write.contains("trap ''"),
        "bash must never set trap '' after writing rcfile before exec: {line}"
    );
    assert!(
        seed_part.contains(&format!(
            "export REDWHISK_LAUNCH_HISTORY_SEED={}",
            shell_quote(command)
        )),
        "bash must export shell-quoted launch command: {line}"
    );
    assert!(
        seed_part.contains(r#"_rw_tmp="${TMPDIR:-/tmp}"; _rw_tmp="${_rw_tmp%/}""#),
        "bash must normalize TMPDIR trailing slash: {line}"
    );
    assert!(
        seed_part.contains(&format!(
            r#"_rw_rc=$(mktemp "${{_rw_tmp:-/tmp}}/rw-term-hist.XXXXXX") || {{ trap - INT TERM QUIT; exec {shell} -li; }}"#
        )),
        "bash must restore traps and fall back to exec {shell} -li on mktemp failure: {line}"
    );
    assert!(seed_part.contains(r#"export _RW_RC_FILE="$_rw_rc""#));
    assert!(
        !seed_part.contains("printf '%s\\n' \""),
        "bash printf payload must not use double-quoted nested escaping: {line}"
    );

    let rcfile = expected_printf(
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
    assert!(
        seed_part.contains(&rcfile),
        "missing bash proxy rcfile: {line}"
    );
    assert!(
        seed_part.ends_with(&format!(
            r#"trap - INT TERM QUIT; exec {shell} --rcfile "$_rw_rc" -i"#
        )),
        "bash must reset traps right before exec --rcfile -i: {line}"
    );
}

#[test]
fn build_shell_keepalive_command_line_plain_shell_for_empty_or_shell() {
    assert_eq!(
        build_shell_keepalive_command_line("", "/bin/zsh"),
        "exec /bin/zsh -li"
    );
    assert_eq!(
        build_shell_keepalive_command_line("   ", "/bin/zsh"),
        "exec /bin/zsh -li"
    );
    assert_eq!(
        build_shell_keepalive_command_line("/bin/zsh", "/bin/zsh"),
        "exec /bin/zsh -li"
    );
}

#[test]
fn build_shell_keepalive_command_line_runs_command_then_zsh_and_zsh_versioned() {
    assert_zsh_contract("/bin/zsh", "grok");
    assert_zsh_contract("/bin/zsh", "grok --model x");
    assert_zsh_contract("/opt/homebrew/bin/zsh-5.9", "pnpm dev");
}

#[test]
fn build_shell_keepalive_command_line_runs_command_then_bash_and_bash_versioned() {
    assert_bash_contract("/bin/bash", "pnpm dev:admin-api");
    assert_bash_contract("/opt/homebrew/bin/bash-5.2", "echo hi");
}

#[test]
fn build_shell_keepalive_command_line_falls_back_for_other_shells_and_root_path() {
    assert_eq!(
        build_shell_keepalive_command_line("echo ok", "/usr/local/bin/fish"),
        "trap ':' INT TERM QUIT\necho ok\ntrap - INT TERM QUIT\nexec /usr/local/bin/fish -li"
    );
    assert_eq!(
        build_shell_keepalive_command_line("echo ok", "/"),
        "trap ':' INT TERM QUIT\necho ok\ntrap - INT TERM QUIT\nexec / -li"
    );
    assert_eq!(
        build_shell_keepalive_command_line("echo ok", "/bin/sh"),
        "trap ':' INT TERM QUIT\necho ok\ntrap - INT TERM QUIT\nexec /bin/sh -li"
    );
}

#[test]
fn build_shell_keepalive_command_line_quotes_history_seed_and_separates_special_chars() {
    let command = "echo 'x' \"y\"; # trailing comment";
    let zsh_line = build_shell_keepalive_command_line(command, "/bin/zsh");
    assert!(
        zsh_line.starts_with(
            "trap ':' INT TERM QUIT\necho 'x' \"y\"; # trailing comment\ntrap '' INT TERM QUIT"
        ),
        "comment and trailing semicolon must not swallow seed script: {zsh_line}"
    );
    assert!(
        zsh_line.contains(&format!(
            "export REDWHISK_LAUNCH_HISTORY_SEED={}",
            shell_quote(command)
        )),
        "history seed must shell-quote special characters: {zsh_line}"
    );

    let bash_line = build_shell_keepalive_command_line(command, "/bin/bash");
    assert!(
        bash_line.starts_with("trap ':' INT TERM QUIT\necho 'x' \"y\"; # trailing comment\n"),
        "bash command with comment and semicolon must stay newline-separated: {bash_line}"
    );
    assert!(
        bash_line.contains(&format!(
            "export REDWHISK_LAUNCH_HISTORY_SEED={}",
            shell_quote(command)
        )),
        "bash history seed must shell-quote special characters: {bash_line}"
    );
}
