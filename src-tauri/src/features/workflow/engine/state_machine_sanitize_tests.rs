use serde_json::json;

use super::sanitize::{sanitize_event_payload, sanitize_text};
use super::state_machine_test_fixtures::{gate_input, init_input, make_snapshot, node_cfg};
use super::*;
use crate::types::workflow::WorkflowNodeType;

#[test]
fn sanitize_text_redacts_quoted_kv_secrets_and_preserves_quotes() {
    let out = sanitize_text(
        "cmd password=\"hunter2\" token='my_secret_123' api_key: \"super_secret_999\" done",
    );
    for leak in ["hunter2", "my_secret_123", "super_secret_999"] {
        assert!(!out.contains(leak), "leaked {leak}: {out}");
    }
    assert_eq!(
        out,
        "cmd password=\"[REDACTED_SECRET]\" token='[REDACTED_SECRET]' api_key: \"[REDACTED_SECRET]\" done"
    );
}

#[test]
fn sanitize_text_redacts_embedded_json_secrets_without_eating_non_secret_fields() {
    let compact = sanitize_text(r#"payload={"api_key":"super_secret_999"}"#);
    assert!(!compact.contains("super_secret_999"), "leaked: {compact}");
    assert_eq!(compact, r#"payload={"api_key":"[REDACTED_SECRET]"}"#);

    let spaced = sanitize_text(r#"log {"note":"keep_me","password": "abc_123"}"#);
    assert!(!spaced.contains("abc_123"), "leaked: {spaced}");
    assert_eq!(
        spaced,
        r#"log {"note":"keep_me","password": "[REDACTED_SECRET]"}"#
    );

    let value_named_password = sanitize_text(r#"{"field": "password", "other": "keep_me"}"#);
    assert_eq!(
        value_named_password,
        r#"{"field": "password", "other": "keep_me"}"#
    );
}

#[test]
fn sanitize_text_matches_bare_token_prefix_without_kv_prefix() {
    let out = sanitize_text("Detected ghp_1234567890abcdef and sk-proj1234567890 in stdout");
    assert!(!out.contains("ghp_1234567890abcdef"), "leaked: {out}");
    assert!(!out.contains("sk-proj1234567890"), "leaked: {out}");
    assert_eq!(
        out,
        "Detected [REDACTED_SECRET] and [REDACTED_SECRET] in stdout"
    );
}

#[test]
fn sanitize_text_matches_bare_bearer_and_auth_header_without_leaking() {
    let bare = sanitize_text("Using Bearer xyz_token_123 for call");
    assert_eq!(bare, "Using Bearer [REDACTED_SECRET] for call");

    let header = sanitize_text("Authorization: Bearer header_secret_456");
    assert_eq!(header, "Authorization: Bearer [REDACTED_SECRET]");

    let json_auth = sanitize_text(r#"{"authorization": "Bearer json_secret_789"}"#);
    assert!(
        !json_auth.contains("json_secret_789"),
        "leaked: {json_auth}"
    );
    assert_eq!(json_auth, r#"{"authorization": "[REDACTED_SECRET]"}"#);
}

#[test]
fn sanitize_text_matches_single_segment_known_root_paths_independently() {
    let out = sanitize_text("Inspecting /etc and /tmp with /notaroot and src/main.rs");
    assert!(!out.contains("/etc"), "leaked /etc: {out}");
    assert!(!out.contains("/tmp"), "leaked /tmp: {out}");
    assert_eq!(
        out,
        "Inspecting [REDACTED_PATH] and [REDACTED_PATH] with /notaroot and src/main.rs"
    );
}

#[test]
fn sanitize_event_payload_redacts_top_level_and_nested_secret_keys_on_objects() {
    let payload = json!({
        "token": "top_secret_val",
        "safe": "keep_top",
        "meta": {
            "apiKey": "nested_api_key",
            "password": "nested_password",
            "summary": "keep_nested"
        },
        "items": [
            { "credential": "item_secret" }
        ],
        "count": 42,
        "ok": true,
        "extra": null
    });
    let sanitized = sanitize_event_payload(payload);
    assert_eq!(sanitized["token"], "[REDACTED_SECRET]");
    assert_eq!(sanitized["safe"], "keep_top");
    assert_eq!(sanitized["meta"]["apiKey"], "[REDACTED_SECRET]");
    assert_eq!(sanitized["meta"]["password"], "[REDACTED_SECRET]");
    assert_eq!(sanitized["meta"]["summary"], "keep_nested");
    assert_eq!(sanitized["items"][0]["credential"], "[REDACTED_SECRET]");
    assert_eq!(sanitized["count"], 42);
    assert_eq!(sanitized["ok"], true);
    assert_eq!(sanitized["extra"], serde_json::Value::Null);
}

#[test]
fn submit_gate_result_redacts_quoted_and_json_secrets_in_emitted_events() {
    let n0 = node_cfg("n0", WorkflowNodeType::Agent);
    let tr0 =
        initialize_run(init_input(55, make_snapshot(vec![n0], vec![], vec![]))).expect("init");
    let tr1 = submit_gate_result(
        tr0.state,
        gate_input(
            "n0",
            1,
            GateDecisionInput::Pass,
            r#"password="hunter2" {"api_key":"super_secret_999"}"#,
            2_000,
        ),
    )
    .expect("pass");
    let serialized = serde_json::to_string(&tr1.events[0].payload).expect("serialize");
    assert!(!serialized.contains("hunter2"), "leaked: {serialized}");
    assert!(
        !serialized.contains("super_secret_999"),
        "leaked: {serialized}"
    );
}

#[test]
fn sanitize_text_does_not_cross_newline_between_key_and_value() {
    for raw in [
        "password=\nhunter2_next_line",
        "token:\r\nvisible_value",
        "password\n= next_line_secret",
        "api_key:  \n  visible_after_spaces",
    ] {
        assert_eq!(sanitize_text(raw), raw, "must not cross newline: {raw}");
    }
}

#[test]
fn sanitize_text_stops_unclosed_quote_at_newline_without_consuming_next_line() {
    assert_eq!(
        sanitize_text("token=\"unclosed_secret\npublic_line=safe"),
        "token=\"[REDACTED_SECRET]\npublic_line=safe"
    );
    assert_eq!(
        sanitize_text("api_key='unclosed_crlf\r\npublic_line=safe"),
        "api_key='[REDACTED_SECRET]\r\npublic_line=safe"
    );
    assert_eq!(
        sanitize_text("secret=`unclosed_tick\nnext=ok"),
        "secret=`[REDACTED_SECRET]\nnext=ok"
    );
    assert_eq!(
        sanitize_text("password=\"\nnext_line_safe"),
        "password=\"\nnext_line_safe"
    );
}

#[test]
fn sanitize_text_ignores_quoted_keys_containing_delim_or_kv_separator() {
    for raw in [
        r#""api key"=secret"#,
        r#""my token"=secret"#,
        r#""a=token"=secret"#,
        r#""a:token"=secret"#,
    ] {
        assert_eq!(sanitize_text(raw), raw, "must preserve quoted key: {raw}");
    }
}

#[test]
fn sanitize_text_respects_match_bearer_length_and_whitespace_boundaries() {
    for raw in ["Bearer", "auth Bearer", "BearerToken", "public header"] {
        assert_eq!(sanitize_text(raw), raw, "must preserve bearer edge: {raw}");
    }
    assert_eq!(sanitize_text("Bearer x"), "Bearer [REDACTED_SECRET]");
}

#[test]
fn sanitize_text_handles_escaped_quotes_and_backslashes_in_quoted_values() {
    assert_eq!(
        sanitize_text(r#"password="a\"b""#),
        r#"password="[REDACTED_SECRET]""#
    );
    assert_eq!(
        sanitize_text(r#"password="a\\""#),
        r#"password="[REDACTED_SECRET]""#
    );
    assert_eq!(
        sanitize_text(r#"password="a\"#),
        r#"password="[REDACTED_SECRET]"#
    );
}

#[test]
fn sanitize_text_respects_windows_and_unix_abs_path_boundaries() {
    for raw in [r"1:\foo", "//comment", "ab/c", "C:foo"] {
        assert_eq!(sanitize_text(raw), raw, "must preserve non-path: {raw}");
    }
    assert_eq!(sanitize_text("C:/Users/alice/key.pem"), "[REDACTED_PATH]");
}

#[test]
fn sanitize_text_preserves_embedded_tokens_and_relative_paths() {
    for raw in ["ab/c/d", "foo/etc", "xBearer x"] {
        assert_eq!(sanitize_text(raw), raw, "must preserve boundary: {raw}");
    }
}

#[test]
fn sanitize_text_preserves_unclosed_and_mismatched_quoted_keys() {
    for raw in [r#""token =secret"#, r#""token'=secret"#] {
        assert_eq!(
            sanitize_text(raw),
            raw,
            "must preserve bad key quote: {raw}"
        );
    }
}

#[test]
fn sanitize_text_stops_backslash_before_newline_in_unclosed_quoted_value() {
    assert_eq!(
        sanitize_text("password=\"a\\\nnext_safe=1"),
        "password=\"[REDACTED_SECRET]\nnext_safe=1"
    );
    assert_eq!(
        sanitize_text("password=\"a\\\r\nnext_safe=1"),
        "password=\"[REDACTED_SECRET]\r\nnext_safe=1"
    );
}

#[test]
fn sanitize_text_respects_bearer_multi_space_and_empty_boundaries() {
    assert_eq!(sanitize_text("Bearer  x"), "Bearer  [REDACTED_SECRET]");
    for raw in ["Bearer ;", "Bearer \n", "Bearer \nnext_safe"] {
        assert_eq!(sanitize_text(raw), raw, "must preserve empty bearer: {raw}");
    }
}

#[test]
fn sanitize_text_enforces_token_min_length_and_dot_dir_abs_path() {
    for raw in ["sk-123", "sk-12345678", "AKIA123", r"C:\", "/etc_2"] {
        assert_eq!(sanitize_text(raw), raw, "must preserve short/root: {raw}");
    }
    assert_eq!(sanitize_text("sk-123456789"), "[REDACTED_SECRET]");
    assert_eq!(sanitize_text("/.env/prod"), "[REDACTED_PATH]");
    assert_eq!(
        sanitize_text("api_key=plain_secret_123 password=[REDACTED_SECRET]"),
        "api_key=[REDACTED_SECRET] password=[REDACTED_SECRET]"
    );
}

#[test]
fn sanitize_text_is_idempotent_and_redacts_unclosed_placeholders() {
    for redacted in [
        "Authorization: Bearer [REDACTED_SECRET]",
        "Bearer [REDACTED_SECRET]",
        "password=[REDACTED_SECRET]",
    ] {
        let once = sanitize_text(redacted);
        assert_eq!(once, redacted, "first pass changed: {redacted}");
        assert_eq!(
            sanitize_text(&once),
            redacted,
            "second pass changed: {redacted}"
        );
    }
    assert_eq!(
        sanitize_text("password=[REDACTED_SECRET"),
        "password=[REDACTED_SECRET]"
    );
    assert_eq!(
        sanitize_text("password=[REDACTED_SECRET foo"),
        "password=[REDACTED_SECRET] foo"
    );
    assert_eq!(
        sanitize_text("Bearer [REDACTED_SECRET"),
        "Bearer [REDACTED_SECRET]"
    );
}

#[test]
fn sanitize_text_preserves_tokens_with_non_delimiter_prefix() {
    for raw in ["xsk-1234567890", "foo_ghp_1234567890abcdef"] {
        assert_eq!(
            sanitize_text(raw),
            raw,
            "must preserve prefixed token: {raw}"
        );
    }
}

#[test]
fn sanitize_text_handles_case_insensitivity_quoted_keys_and_lone_backslash() {
    assert_eq!(sanitize_text("bearer abc_123"), "bearer [REDACTED_SECRET]");
    assert_eq!(
        sanitize_text("API_KEY=plain_secret"),
        "API_KEY=[REDACTED_SECRET]"
    );
    assert_eq!(
        sanitize_text("Authorization: bearer xyz_123"),
        "Authorization: bearer [REDACTED_SECRET]"
    );
    assert_eq!(sanitize_text("'token'=secret"), "'token'=[REDACTED_SECRET]");
    assert_eq!(sanitize_text("`token`=secret"), "`token`=[REDACTED_SECRET]");
    assert_eq!(
        sanitize_text(r#"password="\"#),
        r#"password="[REDACTED_SECRET]"#
    );
    assert_eq!(
        sanitize_text("password=\"\\\nnext=1"),
        "password=\"[REDACTED_SECRET]\nnext=1"
    );
}
