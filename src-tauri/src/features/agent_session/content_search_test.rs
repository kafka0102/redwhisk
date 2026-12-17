use super::*;
use std::fs;
use std::io::Write;
use tempfile::tempdir;

fn sample_input(query: &str) -> WorkspaceContentSearchInput {
    WorkspaceContentSearchInput {
        project_id: 1,
        session_id: None,
        workspace_path: None,
        query: query.to_string(),
        match_case: false,
        match_whole_word: false,
        use_regex: false,
        include: Vec::new(),
        exclude: Vec::new(),
    }
}

fn write_file(root: &Path, relative: &str, content: &str) {
    let path = root.join(relative);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("mkdir");
    }
    fs::write(&path, content).expect("write");
}

#[test]
fn empty_query_returns_empty_without_scanning() {
    let dir = tempdir().expect("tempdir");
    write_file(dir.path(), "a.ts", "hello world");
    let result = search_workspace_content(dir.path(), &sample_input("   ")).expect("search");
    assert_eq!(result.file_count, 0);
    assert_eq!(result.match_count, 0);
    assert!(!result.truncated);
    assert!(result.files.is_empty());
}

#[test]
fn finds_literal_matches_grouped_by_file() {
    let dir = tempdir().expect("tempdir");
    write_file(
        dir.path(),
        "src/a.ts",
        "const foo = 1;\nconst bar = 2;\nfoo again\n",
    );
    write_file(dir.path(), "src/b.ts", "nope\n");
    write_file(dir.path(), "readme.md", "foo in docs\n");

    let result = search_workspace_content(dir.path(), &sample_input("foo")).expect("search");
    assert_eq!(result.file_count, 2);
    assert_eq!(result.match_count, 3);
    assert!(!result.truncated);

    let paths: Vec<_> = result.files.iter().map(|f| f.file_path.as_str()).collect();
    assert_eq!(paths, vec!["readme.md", "src/a.ts"]);

    let a = result
        .files
        .iter()
        .find(|f| f.file_path == "src/a.ts")
        .expect("a.ts group");
    assert_eq!(a.file_name, "a.ts");
    assert_eq!(a.match_count, 2);
    assert_eq!(a.matches[0].line_number, 1);
    assert_eq!(a.matches[0].line_text, "const foo = 1;");
    assert_eq!(a.matches[1].line_number, 3);
}

#[test]
fn skips_hidden_dirs_binary_and_large_files() {
    let dir = tempdir().expect("tempdir");
    write_file(dir.path(), "keep.ts", "needle here\n");
    write_file(dir.path(), "node_modules/lib.js", "needle hidden\n");
    write_file(dir.path(), "target/out.rs", "needle hidden\n");

    let binary_path = dir.path().join("blob.bin");
    fs::write(&binary_path, b"nee\0dle").expect("binary");

    let large_path = dir.path().join("huge.txt");
    let mut large = fs::File::create(&large_path).expect("create large");
    let chunk = b"needle\n";
    let mut written = 0u64;
    while written <= MAX_TEXT_FILE_BYTES {
        large.write_all(chunk).expect("write chunk");
        written += chunk.len() as u64;
    }

    let result = search_workspace_content(dir.path(), &sample_input("needle")).expect("search");
    assert_eq!(result.file_count, 1);
    assert_eq!(result.files[0].file_path, "keep.ts");
    assert_eq!(result.match_count, 1);
}

fn assert_matched_lines(root: &Path, input: &WorkspaceContentSearchInput, expected: &[u32]) {
    let res = search_workspace_content(root, input).expect("search");
    assert_eq!(res.match_count as usize, expected.len());
    assert_eq!(res.files.len(), 1);
    let lines: Vec<u32> = res.files[0].matches.iter().map(|m| m.line_number).collect();
    assert_eq!(lines, expected);
}

#[test]
fn match_case_and_whole_word_reject_preceding_distractor_lines() {
    let dir = tempdir().expect("tempdir");
    write_file(dir.path(), "words.ts", "Food\nfood\nFOO\nFoo\n");

    let mut input = sample_input("Foo");
    input.match_case = true;
    assert_matched_lines(dir.path(), &input, &[1, 4]);

    input.match_whole_word = true;
    assert_matched_lines(dir.path(), &input, &[4]);

    input.match_case = false;
    assert_matched_lines(dir.path(), &input, &[3, 4]);

    // !use_regex + match_whole_word 必须转义正则元字符
    write_file(dir.path(), "dot.ts", "fooxbar\nfoo.bar\n");
    let mut escaped = sample_input("foo.bar");
    escaped.match_whole_word = true;
    assert_matched_lines(dir.path(), &escaped, &[2]);
}

#[test]
fn regex_respects_match_case_and_whole_word_on_independent_lines() {
    let dir = tempdir().expect("tempdir");
    write_file(dir.path(), "re_case.ts", "re_match_123\nRE_MATCH_456\n");
    write_file(
        dir.path(),
        "re_word.ts",
        "foo_123_extra\nprefix_foo_123\nfoo_123\n",
    );
    write_file(
        dir.path(),
        "re_alt.ts",
        "alpha_1_extra\nmy_beta_2\nbeta_2\n",
    );

    let mut re = sample_input(r"RE_MATCH_\d+");
    re.use_regex = true;
    assert_matched_lines(dir.path(), &re, &[1, 2]);

    re.match_case = true;
    assert_matched_lines(dir.path(), &re, &[2]);

    let mut re_whole = sample_input(r"foo_\d+");
    re_whole.use_regex = true;
    re_whole.match_whole_word = true;
    let rw_result = search_workspace_content(dir.path(), &re_whole).expect("regex whole");
    assert_eq!(rw_result.match_count, 1);
    let m = &rw_result.files[0].matches[0];
    assert_eq!(m.line_number, 3);
    assert_eq!(
        &m.line_text[m.match_start.expect("s") as usize..m.match_end.expect("e") as usize],
        "foo_123"
    );

    // 验证 \b(?:{query})\b 的非捕获分组语义
    let mut re_alt = sample_input(r"alpha_\d+|beta_\d+");
    re_alt.use_regex = true;
    re_alt.match_whole_word = true;
    assert_matched_lines(dir.path(), &re_alt, &[3]);
}

#[test]
fn invalid_regex_returns_command_error() {
    let dir = tempdir().expect("tempdir");
    write_file(dir.path(), "a.ts", "x");
    let mut input = sample_input("(");
    input.use_regex = true;
    let error = search_workspace_content(dir.path(), &input).expect_err("invalid regex");
    assert_eq!(error.reason.as_deref(), Some("invalidSearchRegex"));
}

#[test]
fn respects_include_and_exclude_filters() {
    let dir = tempdir().expect("tempdir");
    write_file(dir.path(), "src/a.ts", "hit\n");
    write_file(dir.path(), "src/b.js", "hit\n");
    write_file(dir.path(), "docs/a.md", "hit\n");

    let mut input = sample_input("hit");
    input.include = vec!["**/*.ts".to_string(), "**/*.md".to_string()];
    input.exclude = vec!["docs/**".to_string()];
    let result = search_workspace_content(dir.path(), &input).expect("filtered");
    assert_eq!(result.file_count, 1);
    assert_eq!(result.files[0].file_path, "src/a.ts");
}

#[test]
fn truncates_when_limits_hit() {
    let dir = tempdir().expect("tempdir");
    // 超过每文件 50 条：一个文件 60 行匹配
    let many_lines = (0..60)
        .map(|i| format!("match line {i}"))
        .collect::<Vec<_>>()
        .join("\n");
    write_file(dir.path(), "many.ts", &many_lines);

    let result = search_workspace_content(dir.path(), &sample_input("match")).expect("search");
    assert!(result.truncated);
    assert_eq!(result.files.len(), 1);
    assert_eq!(result.files[0].matches.len(), MAX_MATCHES_PER_FILE);
    assert_eq!(result.match_count as usize, MAX_MATCHES_PER_FILE);
}

#[test]
fn empty_include_and_exclude_means_all_eligible() {
    let dir = tempdir().expect("tempdir");
    write_file(dir.path(), "src/a.ts", "hit\n");
    write_file(dir.path(), "docs/a.md", "hit\n");

    let result = search_workspace_content(dir.path(), &sample_input("hit")).expect("all");
    assert_eq!(result.file_count, 2);
}

#[test]
fn exclude_wins_over_include_when_both_match() {
    let dir = tempdir().expect("tempdir");
    write_file(dir.path(), "src/keep.ts", "hit\n");
    write_file(dir.path(), "src/drop.test.ts", "hit\n");

    let mut input = sample_input("hit");
    input.include = vec!["**/*.ts".to_string()];
    input.exclude = vec!["**/*.test.ts".to_string()];
    let result = search_workspace_content(dir.path(), &input).expect("filtered");
    assert_eq!(result.file_count, 1);
    assert_eq!(result.files[0].file_path, "src/keep.ts");
}

#[test]
fn multiple_include_tags_are_or() {
    let dir = tempdir().expect("tempdir");
    write_file(dir.path(), "a.ts", "hit\n");
    write_file(dir.path(), "b.rs", "hit\n");
    write_file(dir.path(), "c.md", "hit\n");

    let mut input = sample_input("hit");
    input.include = vec!["**/*.ts".to_string(), "**/*.rs".to_string()];
    let result = search_workspace_content(dir.path(), &input).expect("or include");
    let mut paths: Vec<_> = result.files.iter().map(|f| f.file_path.as_str()).collect();
    paths.sort();
    assert_eq!(paths, vec!["a.ts", "b.rs"]);
}

#[test]
fn compiled_glob_filters_rules_and_edge_cases() {
    let empty = CompiledGlobFilters::compile(&[], &[]);
    assert!(empty.matches("src/a.ts"));
    assert!(empty.matches("readme.md"));

    // include 非空但全为空白时，必须拒绝所有文件
    let blank_include = CompiledGlobFilters::compile(&["   ".to_string()], &[]);
    assert!(!blank_include.matches("src/a.ts"));
    assert!(!blank_include.matches("readme.md"));

    // exclude 优先于 include、空白 exclude 不生效、多 include 取并集
    let combined = CompiledGlobFilters::compile(
        &["**/*.ts".to_string(), "**/*.rs".to_string()],
        &["   ".to_string(), "**/*.test.ts".to_string()],
    );
    assert!(combined.matches("src/a.ts"));
    assert!(combined.matches("src/lib.rs"));
    assert!(!combined.matches("src/a.test.ts"));
    assert!(!combined.matches("docs/a.md"));

    // 单 * 不跨 /，** 与 **/ 跨段
    let single_star = CompiledGlobFilters::compile(&["src/*.ts".to_string()], &[]);
    assert!(single_star.matches("src/a.ts"));
    assert!(!single_star.matches("src/nested/a.ts"));

    let double_star = CompiledGlobFilters::compile(&["docs/**".to_string()], &[]);
    assert!(double_star.matches("docs/a.md"));
    assert!(double_star.matches("docs/sub/b.md"));
    assert!(!double_star.matches("src/docs/a.md"));

    // 正则元字符字面转义
    let escaped = CompiledGlobFilters::compile(&["a+b(1)[x].ts".to_string()], &[]);
    assert!(escaped.matches("a+b(1)[x].ts"));
    assert!(!escaped.matches("ab1x.ts"));
    assert!(!escaped.matches("a+b(1)[x]zts"));
}

#[test]
fn whitespace_only_include_rejects_all_files_end_to_end() {
    let dir = tempdir().expect("tempdir");
    write_file(dir.path(), "a.ts", "hit\n");

    let mut input = sample_input("hit");
    input.include = vec!["   ".to_string()];
    let result = search_workspace_content(dir.path(), &input).expect("search");
    assert_eq!(result.file_count, 0);
    assert_eq!(result.match_count, 0);
}

#[test]
fn build_matcher_routes_variants_without_case_lowering_branch() {
    match build_matcher("Foo", false, false, false).expect("case-insensitive literal") {
        Matcher::Regex(_) => {}
        Matcher::Literal(_) => panic!("expected regex matcher for case-insensitive search"),
    }

    match build_matcher("Foo", true, false, false).expect("case-sensitive literal") {
        Matcher::Literal(needle) => assert_eq!(needle, "Foo"),
        Matcher::Regex(_) => panic!("expected literal matcher for case-sensitive plain search"),
    }

    match build_matcher("Foo", true, true, false).expect("whole word") {
        Matcher::Regex(_) => {}
        Matcher::Literal(_) => panic!("expected regex matcher for whole-word search"),
    }

    match build_matcher("Foo.*", true, false, true).expect("regex") {
        Matcher::Regex(_) => {}
        Matcher::Literal(_) => panic!("expected regex matcher for regex search"),
    }
}

#[test]
fn unicode_case_insensitive_search_preserves_exact_byte_offsets() {
    let dir = tempdir().expect("tempdir");
    write_file(
        dir.path(),
        "unicode.txt",
        "İ foo\nẞ foo\nStraße\n前缀 FooBar\n",
    );

    let foo_result = search_workspace_content(dir.path(), &sample_input("foo")).expect("foo");
    assert_eq!(foo_result.match_count, 3);
    let matches = &foo_result.files[0].matches;
    for m in matches {
        let start = m.match_start.expect("start") as usize;
        let end = m.match_end.expect("end") as usize;
        let slice = &m.line_text[start..end];
        if m.line_number == 4 {
            assert_eq!(slice, "Foo");
        } else {
            assert_eq!(slice, "foo");
        }
    }

    let strasse_result =
        search_workspace_content(dir.path(), &sample_input("straße")).expect("strasse");
    assert_eq!(strasse_result.match_count, 1);
    let m = &strasse_result.files[0].matches[0];
    let start = m.match_start.expect("start") as usize;
    let end = m.match_end.expect("end") as usize;
    assert_eq!(&m.line_text[start..end], "Straße");

    let cjk_result = search_workspace_content(dir.path(), &sample_input("foobar")).expect("foobar");
    assert_eq!(cjk_result.match_count, 1);
    let m = &cjk_result.files[0].matches[0];
    let start = m.match_start.expect("start") as usize;
    let end = m.match_end.expect("end") as usize;
    assert_eq!(&m.line_text[start..end], "FooBar");

    // 大小写不敏感纯字面模式必须转义正则元字符
    write_file(dir.path(), "meta.txt", "x ab1 y\nx A+B(1) y\n");
    let meta_result = search_workspace_content(dir.path(), &sample_input("a+b(1)")).expect("meta");
    assert_eq!(meta_result.match_count, 1);
    assert_eq!(meta_result.files[0].matches[0].line_number, 2);
}

#[test]
fn match_case_literal_search_is_exact_on_unicode_lines() {
    let dir = tempdir().expect("tempdir");
    write_file(dir.path(), "case.txt", "İ foo Foo\n");

    let mut input = sample_input("Foo");
    input.match_case = true;
    let result = search_workspace_content(dir.path(), &input).expect("case");
    assert_eq!(result.match_count, 1);
    let m = &result.files[0].matches[0];
    let start = m.match_start.expect("start") as usize;
    let end = m.match_end.expect("end") as usize;
    assert_eq!(&m.line_text[start..end], "Foo");
}

#[test]
fn is_binary_bytes_only_checks_nul_byte() {
    assert!(is_binary_bytes(b"nee\0dle"));
    assert!(!is_binary_bytes(b"\xff\xfeabc"));
    assert!(!is_binary_bytes(b"plain text"));
}

#[test]
fn skips_non_utf8_files_without_nul_during_search() {
    let dir = tempdir().expect("tempdir");
    write_file(dir.path(), "valid.txt", "needle here\n");
    fs::write(dir.path().join("invalid_utf8.txt"), b"\xff\xfe needle\n").expect("write");

    let result = search_workspace_content(dir.path(), &sample_input("needle")).expect("search");
    assert_eq!(result.file_count, 1);
    assert_eq!(result.files[0].file_path, "valid.txt");
}

#[test]
fn enforces_exact_text_byte_limit_and_skips_all_hidden_dirs() {
    let dir = tempdir().expect("tempdir");
    let suffix = b"needle";
    let exact_len = MAX_TEXT_FILE_BYTES as usize;
    let mut exact_bytes = vec![b'a'; exact_len - suffix.len()];
    exact_bytes.extend_from_slice(suffix);
    fs::write(dir.path().join("exact.txt"), exact_bytes).expect("exact");

    let mut over_bytes = vec![b'a'; exact_len + 1 - suffix.len()];
    over_bytes.extend_from_slice(suffix);
    fs::write(dir.path().join("over.txt"), over_bytes).expect("over");

    for hidden in [".git", "dist", "build", ".next", ".turbo", ".vite"] {
        write_file(dir.path(), &format!("{hidden}/ignored.txt"), "needle\n");
    }

    // 未命中 glob 过滤的超大 / 非 UTF-8 文件不参与读取，不影响命中文件
    let mut ignored_huge = vec![b'a'; exact_len + 10];
    ignored_huge.extend_from_slice(b"needle\n");
    fs::write(dir.path().join("ignored.log"), ignored_huge).expect("ignored huge");
    fs::write(dir.path().join("ignored_bad.log"), b"\xff\xfe needle\n").expect("ignored bad");

    let mut input = sample_input("needle");
    input.include = vec!["*.txt".to_string()];
    let result = search_workspace_content(dir.path(), &input).expect("search");
    assert_eq!(result.file_count, 1);
    assert_eq!(result.files[0].file_path, "exact.txt");
}

#[cfg(unix)]
#[test]
fn skips_symlink_files_and_symlink_directories() {
    let root = tempdir().expect("root");
    let external = tempdir().expect("external");
    write_file(external.path(), "ext_dir/inside.txt", "needle\n");
    write_file(external.path(), "ext_file.txt", "needle\n");
    write_file(root.path(), "real.txt", "needle\n");

    std::os::unix::fs::symlink(
        external.path().join("ext_dir"),
        root.path().join("linked_dir"),
    )
    .expect("symlink dir");
    std::os::unix::fs::symlink(
        external.path().join("ext_file.txt"),
        root.path().join("linked_file.txt"),
    )
    .expect("symlink file");

    let result = search_workspace_content(root.path(), &sample_input("needle")).expect("search");
    assert_eq!(result.file_count, 1);
    assert_eq!(result.files[0].file_path, "real.txt");
}

#[test]
fn truncates_at_max_result_files_and_max_total_matches() {
    let dir_files = tempdir().expect("files limit");
    for idx in 0..=MAX_RESULT_FILES {
        write_file(
            dir_files.path(),
            &format!("f_{idx:03}.txt"),
            "hit 1\nhit 2\n",
        );
    }
    let files_res =
        search_workspace_content(dir_files.path(), &sample_input("hit")).expect("files limit");
    assert!(files_res.truncated);
    assert_eq!(files_res.file_count as usize, MAX_RESULT_FILES);
    assert_eq!(files_res.match_count as usize, MAX_RESULT_FILES * 2);

    let dir_total = tempdir().expect("total limit");
    let fifty_hits = (0..MAX_MATCHES_PER_FILE)
        .map(|i| format!("hit {i}"))
        .collect::<Vec<_>>()
        .join("\n");
    let total_files = MAX_TOTAL_MATCHES / MAX_MATCHES_PER_FILE + 1;
    for idx in 0..total_files {
        write_file(dir_total.path(), &format!("t_{idx:02}.txt"), &fifty_hits);
    }
    let total_res =
        search_workspace_content(dir_total.path(), &sample_input("hit")).expect("total limit");
    assert!(total_res.truncated);
    assert_eq!(total_res.match_count as usize, MAX_TOTAL_MATCHES);
    assert_eq!(
        total_res.file_count as usize,
        MAX_TOTAL_MATCHES / MAX_MATCHES_PER_FILE
    );
}
