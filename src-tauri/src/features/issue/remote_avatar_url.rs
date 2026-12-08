pub(crate) fn scheme_and_host(external_url: &str, host: &str) -> (String, String) {
    let trimmed = external_url.trim();
    if let Some((scheme, after_scheme)) = split_http_scheme(trimmed) {
        let resolved_host = extract_authority(after_scheme).unwrap_or_else(|| fallback_host(host));
        return (scheme.to_string(), resolved_host);
    }
    ("https".to_string(), fallback_host(host))
}

pub(crate) fn normalize_remote_avatar_url(raw: &str, scheme: &str, host: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_control) {
        return None;
    }
    if let Some(url) = sanitize_absolute_http_url(trimmed) {
        return Some(url);
    }
    let normalized_scheme = normalize_http_scheme(scheme)?;
    if let Some(rest) = trimmed.strip_prefix("//") {
        extract_authority(rest)?;
        return Some(format!("{normalized_scheme}://{rest}"));
    }
    if trimmed.starts_with('/') {
        let resolved_host = fallback_host(host);
        if resolved_host.is_empty() {
            return None;
        }
        return Some(format!("{normalized_scheme}://{resolved_host}{trimmed}"));
    }
    None
}

pub(crate) fn sanitize_stored_remote_avatar_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_control) {
        return None;
    }
    sanitize_absolute_http_url(trimmed)
}

fn sanitize_absolute_http_url(trimmed: &str) -> Option<String> {
    let (scheme, after_scheme) = split_http_scheme(trimmed)?;
    extract_authority(after_scheme)?;
    Some(format!("{scheme}://{after_scheme}"))
}

fn split_http_scheme(value: &str) -> Option<(&'static str, &str)> {
    let (raw_scheme, rest) = value.split_once("://")?;
    let scheme = normalize_http_scheme(raw_scheme)?;
    Some((scheme, rest))
}

fn normalize_http_scheme(scheme: &str) -> Option<&'static str> {
    let trimmed = scheme.trim();
    if trimmed.eq_ignore_ascii_case("https") {
        Some("https")
    } else if trimmed.eq_ignore_ascii_case("http") {
        Some("http")
    } else {
        None
    }
}

fn extract_authority(after_scheme: &str) -> Option<String> {
    let authority = after_scheme
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("")
        .trim();
    (!authority.is_empty()).then(|| authority.to_string())
}

fn fallback_host(host: &str) -> String {
    let trimmed = host.trim().trim_end_matches('/');
    let after_proto = trimmed
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or(trimmed);
    after_proto
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("")
        .trim()
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::{normalize_remote_avatar_url, sanitize_stored_remote_avatar_url, scheme_and_host};

    #[test]
    fn extracts_scheme_and_host_from_external_url_or_falls_back_to_host() {
        assert_eq!(
            scheme_and_host(
                "https://gitlab.internal/acme/repo/-/issues/1",
                "fallback.example"
            ),
            ("https".to_string(), "gitlab.internal".to_string())
        );
        assert_eq!(
            scheme_and_host(
                "http://gitlab.internal:8080/acme/repo/-/issues/1",
                "fallback.example"
            ),
            ("http".to_string(), "gitlab.internal:8080".to_string())
        );
        assert_eq!(
            scheme_and_host("", "gitlab.example"),
            ("https".to_string(), "gitlab.example".to_string())
        );
        assert_eq!(
            scheme_and_host("https:///missing-host", "gitlab.example"),
            ("https".to_string(), "gitlab.example".to_string())
        );
        assert_eq!(
            scheme_and_host("ftp://files.example/issue", "https://gitlab.example/"),
            ("https".to_string(), "gitlab.example".to_string())
        );
    }

    #[test]
    fn normalizes_supported_http_https_protocol_relative_and_root_relative_urls() {
        assert_eq!(
            normalize_remote_avatar_url("  https://cdn.example/a.png  ", "http", "fallback"),
            Some("https://cdn.example/a.png".to_string())
        );
        assert_eq!(
            normalize_remote_avatar_url("http://cdn.example/a.png", "https", "fallback"),
            Some("http://cdn.example/a.png".to_string())
        );
        assert_eq!(
            normalize_remote_avatar_url("//cdn.example/a.png", "http", ""),
            Some("http://cdn.example/a.png".to_string())
        );
        assert_eq!(
            normalize_remote_avatar_url("//cdn.example/a.png", "https", ""),
            Some("https://cdn.example/a.png".to_string())
        );
        assert_eq!(
            normalize_remote_avatar_url("/uploads/a.png", "https", "gitlab.internal"),
            Some("https://gitlab.internal/uploads/a.png".to_string())
        );
        assert_eq!(
            normalize_remote_avatar_url("/uploads/a.png", "http", "gitlab.internal:8080"),
            Some("http://gitlab.internal:8080/uploads/a.png".to_string())
        );
    }

    #[test]
    fn rejects_empty_host_unsafe_schemes_and_unrooted_relative_paths() {
        assert_eq!(
            normalize_remote_avatar_url("/uploads/a.png", "https", ""),
            None
        );
        assert_eq!(
            normalize_remote_avatar_url("//cdn.example/a.png", "ftp", "gitlab.internal"),
            None
        );
        assert_eq!(
            normalize_remote_avatar_url("///missing-host.png", "https", "gitlab.internal"),
            None
        );
        assert_eq!(
            normalize_remote_avatar_url("https://", "https", "gitlab.internal"),
            None
        );
        assert_eq!(
            normalize_remote_avatar_url("https:///no-host.png", "https", "gitlab.internal"),
            None
        );
        assert_eq!(
            normalize_remote_avatar_url("javascript:alert(1)", "https", "gitlab.internal"),
            None
        );
        assert_eq!(
            normalize_remote_avatar_url("data:image/png;base64,AAA", "https", "gitlab.internal"),
            None
        );
        assert_eq!(
            normalize_remote_avatar_url("file:///etc/passwd", "https", "gitlab.internal"),
            None
        );
        assert_eq!(
            normalize_remote_avatar_url("uploads/a.png", "https", "gitlab.internal"),
            None
        );
        assert_eq!(
            normalize_remote_avatar_url("   ", "https", "gitlab.internal"),
            None
        );
        assert_eq!(
            normalize_remote_avatar_url("https://cdn.example/a.png\n", "https", "gitlab.internal"),
            Some("https://cdn.example/a.png".to_string())
        );
        assert_eq!(
            normalize_remote_avatar_url("https://cdn.example/\na.png", "https", "gitlab.internal"),
            None
        );
    }

    #[test]
    fn sanitize_stored_remote_avatar_url_allows_only_absolute_http_and_https() {
        assert_eq!(
            sanitize_stored_remote_avatar_url(" https://cdn.example/a.png "),
            Some("https://cdn.example/a.png".to_string())
        );
        assert_eq!(
            sanitize_stored_remote_avatar_url("http://cdn.example/a.png"),
            Some("http://cdn.example/a.png".to_string())
        );
        assert_eq!(
            sanitize_stored_remote_avatar_url("//cdn.example/a.png"),
            None
        );
        assert_eq!(sanitize_stored_remote_avatar_url("/uploads/a.png"), None);
        assert_eq!(
            sanitize_stored_remote_avatar_url("javascript:alert(1)"),
            None
        );
        assert_eq!(
            sanitize_stored_remote_avatar_url("data:image/png;base64,AAA"),
            None
        );
        assert_eq!(
            sanitize_stored_remote_avatar_url("file:///etc/passwd"),
            None
        );
        assert_eq!(
            sanitize_stored_remote_avatar_url("https:///missing-host"),
            None
        );
        assert_eq!(sanitize_stored_remote_avatar_url("   "), None);
        assert_eq!(
            sanitize_stored_remote_avatar_url("https://cdn.example/\na.png"),
            None
        );
        assert_eq!(
            sanitize_stored_remote_avatar_url("https://cdn.example/\ra.png"),
            None
        );
        assert_eq!(
            sanitize_stored_remote_avatar_url("https://cdn.example/\ta.png"),
            None
        );
        assert_eq!(
            sanitize_stored_remote_avatar_url("https://cdn.example/\0a.png"),
            None
        );
    }
}
