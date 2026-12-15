use std::sync::OnceLock;

use regex::{Captures, Regex};
use serde_json::{Map, Value};

const REDACTED_SECRET: &str = "[REDACTED_SECRET]";
const REDACTED_PATH: &str = "[REDACTED_PATH]";
const SECRET_KEYS: &str = "token|secret|password|passwd|api_key|apikey|credential|authorization";
const KNOWN_ROOTS: &[&str] = &[
    "Users", "home", "private", "var", "tmp", "opt", "etc", "usr", "bin", "sbin", "Volumes",
    "Library", "System", "root", "mnt", "srv",
];

pub fn sanitize_event_payload(value: Value) -> Value {
    match value {
        Value::String(s) => Value::String(sanitize_text(&s)),
        Value::Array(items) => {
            Value::Array(items.into_iter().map(sanitize_event_payload).collect())
        }
        Value::Object(map) => Value::Object(
            map.into_iter()
                .map(|(k, v)| {
                    if is_secret_key(&k) {
                        (k, Value::String(REDACTED_SECRET.to_string()))
                    } else {
                        (k, sanitize_event_payload(v))
                    }
                })
                .collect::<Map<String, Value>>(),
        ),
        other => other,
    }
}

fn is_secret_key(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    SECRET_KEYS.split('|').any(|needle| lower.contains(needle))
}

fn cached_re<S: AsRef<str>>(slot: &OnceLock<Regex>, build: impl FnOnce() -> S) -> &Regex {
    slot.get_or_init(|| Regex::new(build().as_ref()).expect("valid sanitize regex"))
}

fn kv_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    cached_re(&RE, || {
        let k =
            r#"[^\s"'`;,)\]}<>=:]*(?i:{KEYS})[^\s"'`;,)\]}<>=:]*"#.replace("{KEYS}", SECRET_KEYS);
        r#"(?P<head>(?:^|[\s=:(\[{,;])(?:"{K}"|'{K}'|`{K}`|{K})[ \t]*[:=][ \t]*)(?:(?P<qv>"(?:\\[^\r\n]|[^"\r\n])+|'(?:\\[^\r\n]|[^'\r\n])+|`(?:\\[^\r\n]|[^`\r\n])+)|(?P<uv>\[REDACTED_SECRET\]|[^\s"'`;,)\]}<>]+))"#
            .replace("{K}", &k)
    })
}

pub fn sanitize_text(input: &str) -> String {
    static BEARER_RE: OnceLock<Regex> = OnceLock::new();
    static TOKEN_RE: OnceLock<Regex> = OnceLock::new();
    static PATH_RE: OnceLock<Regex> = OnceLock::new();

    let bearer = cached_re(
        &BEARER_RE,
        || r#"(?P<head>(?:^|[\s"'`=:(\[{,;])(?i:bearer)[ \t]+)(?:\[REDACTED_SECRET\]|[^\s"'`;,)\]}<>]+)"#,
    );
    let token = cached_re(
        &TOKEN_RE,
        || r#"(?P<p>^|[\s"'`=:(\[{,;])(?P<t>(?:sk-|ghp_|gho_|github_pat_|xoxb-|xoxp-|AKIA)[^\s"'`;,)\]}<>]+)"#,
    );
    let path = cached_re(
        &PATH_RE,
        || r#"(?P<p>^|[\s"'`=:(\[{,;])(?:(?P<win>[A-Za-z]:[\\/][^\s"'`;,)\]}<>]+)|/(?P<unix>[A-Za-z0-9._~-][^\s"'`;,)\]}<>]*))"#,
    );

    let s1 = bearer.replace_all(input, |caps: &Captures| {
        format!("{}{REDACTED_SECRET}", &caps["head"])
    });
    let s2 = kv_re().replace_all(&s1, |caps: &Captures| {
        let head = &caps["head"];
        if let Some(qv) = caps.name("qv") {
            format!("{head}{}{REDACTED_SECRET}", &qv.as_str()[..1])
        } else {
            let uv = &caps["uv"];
            if uv.eq_ignore_ascii_case("bearer") || uv == REDACTED_SECRET {
                caps[0].to_string()
            } else {
                format!("{head}{REDACTED_SECRET}")
            }
        }
    });
    let s3 = token.replace_all(&s2, |caps: &Captures| {
        if caps["t"].len() >= 12 {
            format!("{}{REDACTED_SECRET}", &caps["p"])
        } else {
            caps[0].to_string()
        }
    });
    path.replace_all(&s3, |caps: &Captures| {
        let is_unix = caps
            .name("unix")
            .is_some_and(|u| u.as_str().contains('/') || KNOWN_ROOTS.contains(&u.as_str()));
        if caps.name("win").is_some() || is_unix {
            format!("{}{REDACTED_PATH}", &caps["p"])
        } else {
            caps[0].to_string()
        }
    })
    .into_owned()
}

/// 面向 Retro 等环境日志取证的强化脱敏：在 `sanitize_text` 基础上额外覆盖短 `sk-*` 与 `mul_*` 凭据。
pub fn redact_secret_text(input: &str) -> String {
    static EXTRA_TOKEN_RE: OnceLock<Regex> = OnceLock::new();
    let base = sanitize_text(input);
    let extra = cached_re(
        &EXTRA_TOKEN_RE,
        || r#"(?P<p>^|[\s"'`=:(\[{,;])(?P<t>(?:sk-|mul_|ghp_|gho_|github_pat_|xoxb-|xoxp-|AKIA)[A-Za-z0-9_-]{3,})"#,
    );
    extra
        .replace_all(&base, |caps: &Captures| {
            format!("{}{REDACTED_SECRET}", &caps["p"])
        })
        .into_owned()
}
