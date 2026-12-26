#!/usr/bin/env bash
# 契约测试：scripts/lib/rust_source_scan.py 的词法剥离与项级 #[cfg(test)] 作用域解析。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export PYTHONPATH="${repo_root}/scripts/lib${PYTHONPATH:+:${PYTHONPATH}}"

python3 - <<'PY'
from rust_source_scan import (
    analyze_rust_structure,
    extract_cjk_literals_from_lines,
    is_test_file,
    peek_cfg_test_target_is_item,
    strip_comments_and_strings,
)

# 1. is_test_file 路径规则
assert is_test_file("src-tauri/src/features/demo/foo_tests.rs")
assert is_test_file("src-tauri/src/features/demo/tests/case.rs")
assert is_test_file("src-tauri/src/features/demo/bar_tests/case.rs")
assert is_test_file("src-tauri/src/features/demo/tests_meta.rs")
assert not is_test_file("src-tauri/src/features/demo/latest_output_writer.rs")

# 2. 巢状块注释、raw string 与字符字面量保持行号 1:1
raw = """fn a() {
    // comment {
    /* outer /* inner */ still comment } */
    let _r = r#"not } code"#;
    let _c1 = '}';
    let _c2 = '"';
    let _ok = 1;
}
"""
stripped, starts = strip_comments_and_strings(raw)
assert stripped.count("\n") == raw.count("\n")
assert "_ok" in stripped and "inner" not in stripped and "not }" not in stripped

# 3. mod 内 #[cfg(test)] impl / trait where 子句逗号完整豁免
mod_where = """mod inner {
    #[cfg(test)]
    impl<T, U> Foo<T, U>
    where
        T: Clone,
        U: std::fmt::Debug,
    {
        fn test_only() {
            let _ = DatabaseConfig::new(d).open();
        }
    }

    #[cfg(test)]
    trait Helper<T, U>
    where
        T: Clone,
        U: std::fmt::Debug,
    {
        fn helper() {
            let _ = MigrationRunner::default();
        }
    }

    fn real_prod() {
        let _ = ok_call();
    }
}
"""
parsed = analyze_rust_structure(mod_where)
assert "DatabaseConfig" not in parsed.prod_text
assert "MigrationRunner" not in parsed.prod_text
assert "ok_call" in parsed.prod_text

# 4. 结构体字段 / match 分支 / 结构体字面量 #[cfg(test)] 不向后续生产代码泄漏
non_item = """pub struct S {
    #[cfg(test)]
    flag: std::collections::HashMap<String, usize>,
    #[cfg(test)]
    pub visible: bool,
}
impl S {
    pub fn prod(x: i32) {
        match x {
            #[cfg(test)]
            1 => x < 10,
            #[cfg(test)]
            2 => x << 2,
            _ => {
                let _ = DatabaseConfig::new(x).open();
                false
            }
        };
        let _s = S {
            #[cfg(test)]
            flag: x < 10,
            prod: {
                let _ = MigrationRunner::default();
            },
        };
    }
}
"""
parsed_non_item = analyze_rust_structure(non_item)
assert "DatabaseConfig" in parsed_non_item.prod_text
assert "MigrationRunner" in parsed_non_item.prod_text
assert "ok_missing" not in parsed_non_item.prod_text

# 5. 连续属性 + 修饰符的项级 #[cfg(test)] 识别与分号外部 mod 声明
item_chain = """#[cfg(test)]
#[allow(dead_code)]
pub(crate) async unsafe fn test_fn() {
    let _ = DatabaseConfig::new(x).open();
}

#[cfg(test)]
#[path = "custom_tests.rs"]
mod foo;

pub fn prod_after() {
    let _ = MigrationRunner::default();
}
"""
parsed_chain = analyze_rust_structure(item_chain)
assert "DatabaseConfig" not in parsed_chain.prod_text
assert "MigrationRunner" in parsed_chain.prod_text
assert parsed_chain.mod_decls == [("foo", "custom_tests.rs", True)]

# 6. peek_cfg_test_target_is_item 区分 const fn / const 项与 pub 字段
for snippet, expected in [
    ("pub const fn foo() {}", True),
    ("const X: i32 = 1;", True),
    ("pub(crate) flag: bool,", False),
    ("1 => x < 10,", False),
    ("#[allow(dead_code)]\n#[inline]\nfn helper() {}", True),
]:
    st, _ = strip_comments_and_strings(snippet)
    actual = peek_cfg_test_target_is_item(snippet, st, 0)
    assert actual == expected, f"snippet={snippet!r} expected={expected} actual={actual}"

# 7. extract_cjk_literals_from_lines 排除注释并保留重复次数
lits = extract_cjk_literals_from_lines(
    [
        '// "注释中文"',
        'let a = "错误";',
        'let b = "错误";',
        'let c = "english";',
    ]
)
assert lits == ["错误", "错误"], f"unexpected literals: {lits}"

# 8. 文件级 #![cfg(test)]
file_test = '#![cfg(all(test, unix))]\nfn f() { let _ = DatabaseConfig::new(x).open(); }\n'
parsed_file = analyze_rust_structure(file_test)
assert parsed_file.file_is_cfg_test
assert "DatabaseConfig" not in parsed_file.prod_text

print("PASS: rust-source-scan")
PY