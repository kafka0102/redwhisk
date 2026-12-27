use std::collections::{BTreeMap, BTreeSet};

const MIGRATION_LIST_TAIL_RS: &str = include_str!("migration_list_tail.rs");
const MIGRATION_0084_SQL: &str = include_str!("../../migrations/0084_hot_path_query_indexes.sql");
const MIGRATION_0086_SQL: &str =
    include_str!("../../migrations/0086_outbox_pending_sending_index.sql");
const MIGRATION_0087_SQL: &str =
    include_str!("../../migrations/0087_remote_close_retry_and_closed_sync_backfill.sql");
const MIGRATION_0088_SQL: &str =
    include_str!("../../migrations/0088_scale_perf_indexes_and_soft_delete_gc.sql");

const SQL_KEYWORDS: &[&str] = &[
    "and",
    "as",
    "asc",
    "between",
    "by",
    "case",
    "cast",
    "coalesce",
    "collate",
    "current_time",
    "current_timestamp",
    "desc",
    "distinct",
    "else",
    "end",
    "exists",
    "false",
    "from",
    "glob",
    "in",
    "integer",
    "is",
    "isnull",
    "like",
    "limit",
    "lower",
    "max",
    "min",
    "not",
    "notnull",
    "null",
    "or",
    "order",
    "real",
    "select",
    "strftime",
    "text",
    "then",
    "true",
    "upper",
    "when",
    "where",
];

fn strip_sql_comments_and_strings(sql: &str) -> String {
    let bytes = sql.as_bytes();
    let mut out = String::with_capacity(sql.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'-' && i + 1 < bytes.len() && bytes[i + 1] == b'-' {
            i += 2;
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            out.push('\n');
            continue;
        }
        if bytes[i] == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                if bytes[i] == b'\n' {
                    out.push('\n');
                }
                i += 1;
            }
            i = (i + 2).min(bytes.len());
            out.push(' ');
            continue;
        }
        if bytes[i] == b'\'' {
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\'' {
                    if i + 1 < bytes.len() && bytes[i + 1] == b'\'' {
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                i += 1;
            }
            out.push_str(" '' ");
            continue;
        }
        out.push(bytes[i] as char);
        i += 1;
    }
    out
}

fn is_ident_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_'
}

fn is_sql_keyword(token: &str) -> bool {
    let lower = token.to_ascii_lowercase();
    SQL_KEYWORDS.contains(&lower.as_str())
}

fn split_statements(cleaned: &str) -> Vec<String> {
    cleaned
        .split(';')
        .map(str::trim)
        .filter(|stmt| !stmt.is_empty())
        .map(str::to_string)
        .collect()
}

fn tokenize_words(input: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if is_ident_char(ch) {
            let mut word = String::new();
            word.push(ch);
            while let Some(&next) = chars.peek() {
                if is_ident_char(next) {
                    word.push(next);
                    chars.next();
                } else {
                    break;
                }
            }
            words.push(word);
        }
    }
    words
}

fn find_matching_paren(input: &str, open_idx: usize) -> Option<usize> {
    let mut depth = 0usize;
    for (offset, ch) in input[open_idx..].char_indices() {
        if ch == '(' {
            depth += 1;
        } else if ch == ')' {
            depth -= 1;
            if depth == 0 {
                return Some(open_idx + offset);
            }
        }
    }
    None
}

fn collect_expr_columns(
    expr: &str,
    default_table: &str,
    aliases: &BTreeMap<String, String>,
    out: &mut BTreeSet<(String, String)>,
) {
    let bytes = expr.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let ch = bytes[i] as char;
        if !(ch.is_ascii_alphabetic() || ch == '_') {
            i += 1;
            continue;
        }
        let start = i;
        while i < bytes.len() && is_ident_char(bytes[i] as char) {
            i += 1;
        }
        let ident = &expr[start..i];
        if i < bytes.len() && bytes[i] == b'.' {
            i += 1;
            let col_start = i;
            while i < bytes.len() && is_ident_char(bytes[i] as char) {
                i += 1;
            }
            let col = &expr[col_start..i];
            if !col.is_empty() {
                let table = aliases
                    .get(&ident.to_ascii_lowercase())
                    .map(String::as_str)
                    .unwrap_or(ident);
                out.insert((table.to_ascii_lowercase(), col.to_ascii_lowercase()));
            }
            continue;
        }
        let after = expr[i..].trim_start();
        if after.starts_with('(') || is_sql_keyword(ident) {
            continue;
        }
        let lower = ident.to_ascii_lowercase();
        if aliases.contains_key(&lower) {
            continue;
        }
        out.insert((default_table.to_ascii_lowercase(), lower));
    }
}

fn collect_subquery_aliases(sql: &str) -> BTreeMap<String, String> {
    let words = tokenize_words(sql);
    let mut aliases = BTreeMap::new();
    let mut i = 0;
    while i + 2 < words.len() {
        if words[i].eq_ignore_ascii_case("from") {
            let table = words[i + 1].to_ascii_lowercase();
            if words[i + 2].eq_ignore_ascii_case("as") && i + 3 < words.len() {
                aliases.insert(words[i + 3].to_ascii_lowercase(), table);
                i += 4;
                continue;
            }
            if !is_sql_keyword(&words[i + 2]) {
                aliases.insert(words[i + 2].to_ascii_lowercase(), table);
                i += 3;
                continue;
            }
        }
        i += 1;
    }
    aliases
}

fn find_keyword_pos(haystack: &str, keyword: &str) -> Option<usize> {
    let bytes = haystack.as_bytes();
    let klen = keyword.len();
    let mut i = 0;
    while i + klen <= bytes.len() {
        if let Some(rel) = haystack[i..].find(keyword) {
            let pos = i + rel;
            let before_ok = pos == 0 || !is_ident_char(bytes[pos - 1] as char);
            let after_idx = pos + klen;
            let after_ok = after_idx == bytes.len() || !is_ident_char(bytes[after_idx] as char);
            if before_ok && after_ok {
                return Some(pos);
            }
            i = pos + klen;
        } else {
            break;
        }
    }
    None
}

fn parse_sql_column_dependencies(sql: &str) -> BTreeSet<(String, String)> {
    let cleaned = strip_sql_comments_and_strings(sql);
    let mut added_columns = BTreeSet::new();
    let mut refs = BTreeSet::new();

    for stmt in split_statements(&cleaned) {
        let lower = stmt.to_ascii_lowercase();
        let words = tokenize_words(&stmt);
        if words.is_empty() {
            continue;
        }

        if words.len() >= 5
            && words[0].eq_ignore_ascii_case("alter")
            && words[1].eq_ignore_ascii_case("table")
            && words[3].eq_ignore_ascii_case("add")
        {
            let table = words[2].to_ascii_lowercase();
            let col_idx = if words[4].eq_ignore_ascii_case("column") {
                5
            } else {
                4
            };
            if let Some(col) = words.get(col_idx) {
                added_columns.insert((table, col.to_ascii_lowercase()));
            }
            continue;
        }

        if words[0].eq_ignore_ascii_case("create")
            && (words
                .get(1)
                .is_some_and(|w| w.eq_ignore_ascii_case("index"))
                || (words
                    .get(1)
                    .is_some_and(|w| w.eq_ignore_ascii_case("unique"))
                    && words
                        .get(2)
                        .is_some_and(|w| w.eq_ignore_ascii_case("index"))))
        {
            if let Some(on_idx) = words.iter().position(|w| w.eq_ignore_ascii_case("on")) {
                if let Some(table) = words.get(on_idx + 1) {
                    let table_lower = table.to_ascii_lowercase();
                    if let Some(open_pos) = stmt.find('(') {
                        if let Some(close_pos) = find_matching_paren(&stmt, open_pos) {
                            let aliases = BTreeMap::new();
                            collect_expr_columns(
                                &stmt[open_pos + 1..close_pos],
                                &table_lower,
                                &aliases,
                                &mut refs,
                            );
                            let tail = &stmt[close_pos + 1..];
                            let tail_lower = tail.to_ascii_lowercase();
                            if let Some(where_pos) = find_keyword_pos(&tail_lower, "where") {
                                collect_expr_columns(
                                    &tail[where_pos + 5..],
                                    &table_lower,
                                    &aliases,
                                    &mut refs,
                                );
                            }
                        }
                    }
                }
            }
            continue;
        }

        if words[0].eq_ignore_ascii_case("update") {
            if let Some(table) = words.get(1) {
                let table_lower = table.to_ascii_lowercase();
                let mut aliases = collect_subquery_aliases(&stmt);
                aliases.insert(table_lower.clone(), table_lower.clone());
                if let Some(set_pos) = find_keyword_pos(&lower, "set") {
                    let body = &stmt[set_pos + 3..];
                    collect_expr_columns(body, &table_lower, &aliases, &mut refs);
                }
            }
        }
    }

    refs.into_iter()
        .filter(|(table, col)| {
            col != "id" && !added_columns.contains(&(table.clone(), col.clone()))
        })
        .collect()
}

fn parse_guard_columns_for_version(version_const: &str) -> BTreeSet<(String, String)> {
    let needle = format!("if version == {version_const}");
    let start = MIGRATION_LIST_TAIL_RS
        .find(&needle)
        .unwrap_or_else(|| panic!("missing guard block for {version_const}"));
    let rest = &MIGRATION_LIST_TAIL_RS[start + needle.len()..];
    let end = rest
        .find("if version ==")
        .or_else(|| rest.find("Ok(false)"))
        .unwrap_or(rest.len());
    let block = &rest[..end];
    let marker = "table_has_column(connection, \"";
    let mut cols = BTreeSet::new();
    let mut cursor = 0;
    while let Some(rel_idx) = block[cursor..].find(marker) {
        let table_start = cursor + rel_idx + marker.len();
        let table_end = table_start + block[table_start..].find('"').expect("table quote");
        let table = &block[table_start..table_end];
        let after_table = &block[table_end + 1..];
        let col_open = after_table.find('"').expect("column open quote");
        let col_start = col_open + 1;
        let col_end = col_start
            + after_table[col_start..]
                .find('"')
                .expect("column close quote");
        let col = &after_table[col_start..col_end];
        cols.insert((table.to_ascii_lowercase(), col.to_ascii_lowercase()));
        cursor = table_end + 1 + col_end + 1;
    }
    cols
}

#[test]
fn migration_0088_tail_guard_matches_all_sql_column_dependencies() {
    let expected = parse_sql_column_dependencies(MIGRATION_0088_SQL);
    let actual =
        parse_guard_columns_for_version("SCALE_PERF_INDEXES_AND_SOFT_DELETE_GC_MIGRATION_VERSION");
    assert!(
        !expected.is_empty(),
        "0088 SQL parser returned empty dependencies"
    );

    let missing: Vec<_> = expected.difference(&actual).cloned().collect();
    let extra: Vec<_> = actual.difference(&expected).cloned().collect();
    assert!(
        missing.is_empty() && extra.is_empty(),
        "0088 guard mismatch: missing={missing:?}, extra={extra:?}"
    );
}

#[test]
fn historical_tail_guards_0084_0086_0087_match_documented_sentinel_baseline() {
    // 0084/0086/0087 keep sentinel-only guards historically; lock both parsed SQL dependencies
    // and existing guard sets so accidental drift is surfaced without rewriting historical guards.
    let cases = [
        (
            "0084",
            MIGRATION_0084_SQL,
            "HOT_PATH_QUERY_INDEXES_MIGRATION_VERSION",
            vec![("issues", "status_changed_at")],
            true,
        ),
        (
            "0086",
            MIGRATION_0086_SQL,
            "OUTBOX_PENDING_SENDING_INDEX_MIGRATION_VERSION",
            vec![("issue_sync_outbox", "status")],
            true,
        ),
        (
            "0087",
            MIGRATION_0087_SQL,
            "REMOTE_CLOSE_RETRY_AND_CLOSED_SYNC_BACKFILL_MIGRATION_VERSION",
            vec![
                ("issue_actions", "actor_kind"),
                ("issue_completion_flows", "phase"),
                ("issue_external_refs", "remote_state"),
                ("issue_links", "remote_lifecycle"),
                ("issues", "status_changed_at"),
            ],
            false,
        ),
    ];

    for (label, sql, version_const, baseline_pairs, guard_is_subset_of_sql) in cases {
        let sql_deps = parse_sql_column_dependencies(sql);
        let guard_cols = parse_guard_columns_for_version(version_const);
        let expected_guard: BTreeSet<(String, String)> = baseline_pairs
            .into_iter()
            .map(|(t, c)| (t.to_string(), c.to_string()))
            .collect();

        assert!(
            !sql_deps.is_empty(),
            "{label} SQL parser returned empty dependencies"
        );
        assert_eq!(
            guard_cols, expected_guard,
            "{label} historical sentinel guard changed unexpectedly"
        );
        if guard_is_subset_of_sql {
            let unknown: Vec<_> = guard_cols.difference(&sql_deps).cloned().collect();
            assert!(
                unknown.is_empty(),
                "{label} guard references columns not parsed from SQL: {unknown:?}"
            );
        }
    }
}
