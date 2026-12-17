use super::WorktreeIncludeMatcher;

#[test]
fn ignores_empty_whitespace_comment_and_bare_bang_lines() {
    let matcher = WorktreeIncludeMatcher::parse("\n   \n\t \n# comment\n!\n/\n!#literal\n");

    assert!(!matcher.has_positive_rules());
    assert!(!matcher.is_included("anything", false));
}

#[test]
fn parses_crlf_trailing_spaces_and_escaped_prefixes() {
    let matcher = WorktreeIncludeMatcher::parse(
        ".env\r\ncerts/**\r\n!certs/prod.pem\r\n\\#hash.txt\r\n\\!bang.txt\r\ntrailing\\  \r\nplain   \r\nescaped-backslash\\\\ \r\n",
    );

    assert!(matcher.has_positive_rules());
    assert!(matcher.is_included(".env", false));
    assert!(matcher.is_included("nested/.env", false));
    assert!(matcher.is_included("certs/local/a.pem", false));
    assert!(!matcher.is_included("certs/prod.pem", false));
    assert!(!matcher.is_included("certs", true));
    assert!(matcher.is_included("#hash.txt", false));
    assert!(matcher.is_included("!bang.txt", false));
    assert!(matcher.is_included("trailing ", false));
    assert!(!matcher.is_included("trailing  ", false));
    assert!(matcher.is_included("plain", false));
    assert!(!matcher.is_included("plain   ", false));
    assert!(matcher.is_included("escaped-backslash\\", false));
}

#[test]
fn enforces_leading_and_middle_slash_anchoring_and_dir_only_rules() {
    let matcher = WorktreeIncludeMatcher::parse("/root.env\na/mid.txt\nbuild/\n/only-root-dir/\n");

    assert!(matcher.is_included("root.env", false));
    assert!(!matcher.is_included("sub/root.env", false));
    assert!(matcher.is_included("a/mid.txt", false));
    assert!(!matcher.is_included("x/a/mid.txt", false));

    assert!(matcher.is_included("build", true));
    assert!(!matcher.is_included("build", false));
    assert!(matcher.is_included("packages/app/build", true));
    assert!(matcher.is_included("packages/app/build/out.js", false));

    assert!(matcher.is_included("only-root-dir", true));
    assert!(!matcher.is_included("sub/only-root-dir", true));
}

#[test]
fn matches_single_segment_and_double_star_globs() {
    let matcher = WorktreeIncludeMatcher::parse("*.local\nitem?.txt\nlog-[0-9].txt\na**b.txt\n");

    assert!(matcher.is_included("app.local", false));
    assert!(matcher.is_included("dir/app.local", false));
    assert!(matcher.is_included("item1.txt", false));
    assert!(!matcher.is_included("item12.txt", false));
    assert!(!matcher.is_included("item/a.txt", false));
    assert!(matcher.is_included("log-5.txt", false));
    assert!(!matcher.is_included("log-a.txt", false));
    assert!(matcher.is_included("axyb.txt", false));
    assert!(!matcher.is_included("a/b.txt", false));
}

#[test]
fn handles_char_class_negation_leading_bracket_and_malformed_glob_gracefully() {
    let matcher = WorktreeIncludeMatcher::parse(
        "log-[!0-9].txt\n[]x].txt\n[unclosed\nbad[z-a].txt\ntrailing\\\n",
    );

    assert!(matcher.has_positive_rules());
    assert!(matcher.is_included("log-a.txt", false));
    assert!(!matcher.is_included("log-5.txt", false));
    assert!(matcher.is_included("].txt", false));
    assert!(matcher.is_included("x.txt", false));
    assert!(!matcher.is_included("[unclosed", false));
    assert!(!matcher.is_included("bada.txt", false));
}

#[test]
fn supports_double_star_positions_and_rule_override_inheritance() {
    let matcher = WorktreeIncludeMatcher::parse(
        "**/deep.env\na/**/**/b.txt\nd/**/\nsecrets/\n!secrets/sub/\nsecrets/sub/dev.key\n!ordered.env\nordered.env\n",
    );

    assert!(matcher.is_included("deep.env", false));
    assert!(matcher.is_included("x/y/deep.env", false));
    assert!(matcher.is_included("a/b.txt", false));
    assert!(matcher.is_included("a/x/y/b.txt", false));
    assert!(!matcher.is_included("d", true));
    assert!(!matcher.is_included("d/file.txt", false));
    assert!(matcher.is_included("d/sub", true));
    assert!(matcher.is_included("d/sub/file.txt", false));

    assert!(matcher.is_included("secrets/a.key", false));
    assert!(!matcher.is_included("secrets/sub/prod.key", false));
    assert!(matcher.is_included("secrets/sub/dev.key", false));
    assert!(matcher.is_included("ordered.env", false));
}

#[test]
fn parent_dir_rule_overrides_earlier_child_negation() {
    let matcher = WorktreeIncludeMatcher::parse("!secrets/prod.key\nsecrets/\n");

    assert!(matcher.is_included("secrets/prod.key", false));
}

#[test]
fn prunes_heavy_ignored_dirs_for_wide_rules_but_descends_normal_dirs() {
    let matcher = WorktreeIncludeMatcher::parse("**/.env\n*.local\n");

    for heavy in [
        "node_modules",
        "packages/web/node_modules",
        "target",
        ".git",
        ".pnpm-store",
        ".venv",
        "venv",
        "__pycache__",
        ".next",
        ".nuxt",
        ".turbo",
        ".cache",
        "dist",
        "build",
        "out",
        ".gradle",
        "Pods",
        "DerivedData",
    ] {
        assert!(
            !matcher.should_descend_ignored_dir(heavy),
            "expected heavy dir `{heavy}` to be pruned"
        );
    }

    assert!(matcher.should_descend_ignored_dir("secrets"));
    assert!(matcher.should_descend_ignored_dir("certs"));
    assert!(matcher.should_descend_ignored_dir("packages/web/secrets"));
}

#[test]
fn descends_heavy_dir_when_explicitly_matched_or_anchored_prefix_matches() {
    let explicit_matcher = WorktreeIncludeMatcher::parse("node_modules/\n");
    assert!(explicit_matcher.should_descend_ignored_dir("node_modules"));
    assert!(!explicit_matcher.should_descend_ignored_dir("target"));

    let anchored_matcher = WorktreeIncludeMatcher::parse(
        "node_modules/.cache\ndist/assets/**\ntarget/dev-env\na/**/build/keep.js\n",
    );
    assert!(anchored_matcher.should_descend_ignored_dir("node_modules"));
    assert!(anchored_matcher.should_descend_ignored_dir("dist"));
    assert!(anchored_matcher.should_descend_ignored_dir("dist/assets"));
    assert!(anchored_matcher.should_descend_ignored_dir("target"));
    assert!(anchored_matcher.should_descend_ignored_dir("a/pkg/build"));
    assert!(!anchored_matcher.should_descend_ignored_dir("out"));
}

#[test]
fn negated_heavy_dir_rule_cancels_earlier_anchored_descent() {
    let canceled = WorktreeIncludeMatcher::parse("node_modules/.cache\n!node_modules/\n");
    assert!(!canceled.should_descend_ignored_dir("node_modules"));

    let re_enabled = WorktreeIncludeMatcher::parse("!node_modules/\nnode_modules/.cache\n");
    assert!(re_enabled.should_descend_ignored_dir("node_modules"));

    let empty = WorktreeIncludeMatcher::parse("# only comment\n!ignored\n");
    assert!(!empty.should_descend_ignored_dir("secrets"));

    let negated_only_heavy = WorktreeIncludeMatcher::parse("*.local\n!node_modules/.cache\n");
    assert!(!negated_only_heavy.should_descend_ignored_dir("node_modules"));
}

#[test]
fn matches_root_and_standalone_double_star_slash_rules_without_empty_root() {
    let root_all = WorktreeIncludeMatcher::parse("/**\n");
    assert!(root_all.is_included("root.env", false));
    assert!(root_all.is_included("sub/deep.env", false));
    assert!(root_all.is_included("sub", true));
    assert!(!root_all.is_included("", false));
    assert!(!root_all.is_included("/", true));

    let root_dirs = WorktreeIncludeMatcher::parse("/**/\n");
    assert!(root_dirs.is_included("sub", true));
    assert!(root_dirs.is_included("sub/file.txt", false));
    assert!(!root_dirs.is_included("root.txt", false));
    assert!(!root_dirs.is_included("", true));
    assert!(!root_dirs.is_included("/", true));

    let any_dirs = WorktreeIncludeMatcher::parse("**/\n");
    assert!(any_dirs.is_included("sub", true));
    assert!(any_dirs.is_included("sub/file.txt", false));
    assert!(!any_dirs.is_included("root.txt", false));
    assert!(!any_dirs.is_included("", true));
    assert!(!any_dirs.is_included("/", true));
}

#[test]
fn requires_reachable_state_before_propagating_double_star_in_anchored_rules() {
    let double_star_mid = WorktreeIncludeMatcher::parse("a/**/build/keep.js\n");
    assert!(double_star_mid.should_descend_ignored_dir("a"));
    assert!(double_star_mid.should_descend_ignored_dir("a/pkg"));
    assert!(double_star_mid.should_descend_ignored_dir("a/pkg/build"));
    assert!(!double_star_mid.should_descend_ignored_dir("build"));
    assert!(!double_star_mid.should_descend_ignored_dir("x/build"));
}

#[test]
fn only_propagates_double_star_segment_when_checking_anchored_descendant_prefix() {
    let literal_mid = WorktreeIncludeMatcher::parse("a/target/keep.js\n");
    assert!(literal_mid.should_descend_ignored_dir("a"));
    assert!(literal_mid.should_descend_ignored_dir("a/target"));
    assert!(!literal_mid.should_descend_ignored_dir("target"));
}
