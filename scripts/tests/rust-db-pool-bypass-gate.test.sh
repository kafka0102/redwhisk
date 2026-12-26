#!/usr/bin/env bash
# 契约测试：check-rust-db-pool-bypass.sh 全量拦截白名单外绕过连接池的 DatabaseConfig::open() 与 MigrationRunner::default()/new()，
# 并正确支持 --cached、--from、-h/--help、跨行/变量绑定检测、精确白名单放行与注释/字符串/测试豁免。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
gate="${repo_root}/scripts/check-rust-db-pool-bypass.sh"

tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

init_repo() {
  local dir="$1"
  mkdir -p "${dir}/src-tauri/src/db" "${dir}/src-tauri/src/features/demo"
  git -C "${dir}" init -q -b main
  git -C "${dir}" config user.email "redwhisk@example.test"
  git -C "${dir}" config user.name "RedWhisk Test"
  cat >"${dir}/src-tauri/src/local_data_service.rs" <<'EOF'
use std::path::Path;

pub struct LocalDataService;

impl LocalDataService {
    pub fn new() -> Self {
        let _runner = MigrationRunner::default();
        Self
    }

    pub fn initialize(data_dir: &Path) {
        let _db = DatabaseConfig::new(data_dir).open();
    }
}
EOF
  cat >"${dir}/src-tauri/src/db/connection.rs" <<'EOF'
pub struct DatabaseConfig;

impl DatabaseConfig {
    pub fn open(&self) {}

    pub fn open_or_migrate_with(&self) {
        let _db = self.open();
        let _r = crate::db::migrations::MigrationRunner::default();
    }
}
EOF
  cat >"${dir}/src-tauri/src/db/migrations.rs" <<'EOF'
pub struct MigrationRunner;

pub fn setup() {
    let _r = MigrationRunner::default();
    let _db = DatabaseConfig::new("tmp").open();
}
EOF
  cat >"${dir}/src-tauri/src/features/demo/mod.rs" <<'EOF'
#[cfg(test)]
mod behavior;

pub fn ok_pooled(data_dir: &std::path::Path) {
    let _db = DatabaseConfig::new(data_dir).open_or_migrate_with(|e| e, |e| e);
    let _ = open_initialized(&DatabaseConfig::new(data_dir));
    let _ = std::fs::OpenOptions::new().read(true).open(data_dir);
}
EOF
  git -C "${dir}" add src-tauri/src
  git -C "${dir}" commit -q -m "base"
}

run_gate() {
  local dir="$1"
  shift
  RDBP_ROOT="${dir}" bash "${gate}" "$@" 2>&1
}

echo "==> 1. -h/--help、未知参数、空 --from 与参数冲突"
help_out="$(bash "${gate}" --help)"
[[ "${help_out}" == *"--cached"* && "${help_out}" == *"--from"* ]] || fail "--help 缺少模式说明：${help_out}"
if bash "${gate}" --unknown >/dev/null 2>&1; then
  fail "未知参数应失败"
fi
if bash "${gate}" --from >/dev/null 2>&1; then
  fail "缺少 ref 的 --from 应失败"
fi
if bash "${gate}" --cached --from HEAD >/dev/null 2>&1; then
  fail "--cached 与 --from 冲突应失败"
fi

echo "==> 2. 白名单与合法池化调用必须通过"
sample="${tmp_dir}/repo"
init_repo "${sample}"
out="$(run_gate "${sample}")" || fail "白名单与合法池化代码应通过：${out}"
[[ "${out}" == *"通过"* ]] || fail "通过时应输出确认文案：${out}"

echo "==> 3. 注释、字符串、raw string、字符字面量、测试文件与 #[cfg(test)] 均豁免"
mkdir -p "${sample}/src-tauri/src/features/demo/behavior"
cat >"${sample}/src-tauri/src/features/demo/behavior/support.rs" <<'EOF'
pub fn fixture() {
    let _db = DatabaseConfig::new("tmp").open();
    let _m = MigrationRunner::default();
}
EOF
cat >"${sample}/src-tauri/src/features/demo/service_tests.rs" <<'EOF'
pub fn helper() {
    let _db = DatabaseConfig::new("tmp").open();
    let _m = MigrationRunner::default();
}
EOF
cat >"${sample}/src-tauri/src/features/demo/exempt.rs" <<'EOF'
pub fn ok_literals() {
    // DatabaseConfig::new("a").open()
    /* MigrationRunner::default() /* nested */ */
    let _s1 = "DatabaseConfig::new(\"a\").open() MigrationRunner::default()";
    let _s2 = r#"DatabaseConfig::new("a").open() MigrationRunner::default()"#;
    let _c1 = '}';
    let _c2 = '"';
}

#[cfg(test)]

#[allow(dead_code)]
fn test_only_helper() {
    let _db = DatabaseConfig::new("tmp").open();
    let _m = MigrationRunner::default();
}

pub fn still_clean() {
    let _ = open_initialized(&DatabaseConfig::new("tmp"));
}

#[cfg(test)]
mod tests {
    fn open_for_test() {
        let _db = DatabaseConfig::new("tmp").open();
        let _m = MigrationRunner::default();
    }
}
EOF
out="$(run_gate "${sample}")" || fail "豁免用例不应误报：${out}"

echo "==> 4. 拦截单行与跨行 DatabaseConfig::new(...).open()"
cat >"${sample}/src-tauri/src/features/demo/bypass_chain.rs" <<'EOF'
pub fn single_line(data_dir: &std::path::Path) {
    let _db = DatabaseConfig::new(data_dir).open();
}

pub fn multi_line(data_dir: &std::path::Path) {
    let _db = DatabaseConfig::new(
        data_dir,
    )
        .open();
}
EOF
if out="$(run_gate "${sample}")"; then
  fail "单行/跨行 DatabaseConfig::new(...).open() 应失败：${out}"
fi
[[ "${out}" == *"bypass_chain.rs:2"* && "${out}" == *"bypass_chain.rs:6"* && "${out}" == *".open() 2 处"* ]] ||
  fail "未精确报告两处链式绕池：${out}"
rm -f "${sample}/src-tauri/src/features/demo/bypass_chain.rs"

echo "==> 5. 拦截同函数内 let handle = DatabaseConfig::new(...); handle.open()"
cat >"${sample}/src-tauri/src/features/demo/bypass_var.rs" <<'EOF'
pub fn via_var(data_dir: &std::path::Path) {
    let handle = DatabaseConfig::new(data_dir);
    let _db = handle.open();
}
EOF
if out="$(run_gate "${sample}")"; then
  fail "同函数绑定变量后调用 .open() 应失败：${out}"
fi
[[ "${out}" == *"bypass_var.rs:3"* && "${out}" == *"handle.open()"* ]] ||
  fail "未精确报告变量绑定绕池：${out}"
rm -f "${sample}/src-tauri/src/features/demo/bypass_var.rs"

echo "==> 6. 拦截 MigrationRunner::default() 与 MigrationRunner::new() 以及白名单文件内的非白名单函数"
cat >>"${sample}/src-tauri/src/local_data_service.rs" <<'EOF'

impl LocalDataService {
    pub fn sneaky(data_dir: &Path) {
        let _r = MigrationRunner::default();
        let _r2 = MigrationRunner::new();
        let _db = DatabaseConfig::new(data_dir).open();
    }
}
EOF
if out="$(run_gate "${sample}")"; then
  fail "白名单文件中的非白名单函数 sneaky 应失败：${out}"
fi
[[ "${out}" == *"fn sneaky"* && "${out}" == *".open() 1 处"* && "${out}" == *"MigrationRunner 2 处"* ]] ||
  fail "未精确拦截 sneaky 函数：${out}"
git -C "${sample}" checkout -q -- src-tauri/src/local_data_service.rs

echo "==> 7. 验证 #[cfg(test)] 单函数后的生产函数仍被拦截"
cat >>"${sample}/src-tauri/src/features/demo/exempt.rs" <<'EOF'

pub fn leaky_after_cfg_test() {
    let _m = MigrationRunner::default();
}
EOF
if out="$(run_gate "${sample}")"; then
  fail "#[cfg(test)] 单函数后的生产代码绕池应失败：${out}"
fi
[[ "${out}" == *"leaky_after_cfg_test"* ]] || fail "未定位到 leaky_after_cfg_test：${out}"
rm -f "${sample}/src-tauri/src/features/demo/exempt.rs"

echo "==> 8. --cached 模式检查暂存区索引快照"
cat >"${sample}/src-tauri/src/features/demo/staged_case.rs" <<'EOF'
pub fn bypass_staged(data_dir: &std::path::Path) {
    let _db = DatabaseConfig::new(data_dir).open();
}
EOF
git -C "${sample}" add src-tauri/src/features/demo/staged_case.rs
# 即使工作区已修复，--cached 仍须拦截暂存区中的绕池代码
cat >"${sample}/src-tauri/src/features/demo/staged_case.rs" <<'EOF'
pub fn bypass_staged(data_dir: &std::path::Path) {
    let _db = DatabaseConfig::new(data_dir).open_or_migrate_with(|e| e, |e| e);
}
EOF
if out="$(run_gate "${sample}" --cached)"; then
  fail "--cached 应拦截暂存区绕池代码：${out}"
fi
[[ "${out}" == *"staged_case.rs:2"* ]] || fail "--cached 输出缺少定位：${out}"

# 仅工作区未暂存绕池时，--cached 对干净暂存区应放行
git -C "${sample}" add src-tauri/src/features/demo/staged_case.rs
out="$(run_gate "${sample}" --cached)" || fail "--cached 干净暂存区应通过：${out}"
cat >>"${sample}/src-tauri/src/features/demo/staged_case.rs" <<'EOF'
pub fn unstaged_bypass() {
    let _m = MigrationRunner::default();
}
EOF
out="$(run_gate "${sample}" --cached)" || fail "--cached 不应读取未暂存工作区：${out}"
if out="$(run_gate "${sample}")"; then
  fail "默认全量扫描应拦截工作区未暂存绕池：${out}"
fi

echo "==> 9. --from <ref> 模式检查 <ref>...HEAD 触及文件的 HEAD 快照"
git -C "${sample}" add src-tauri/src/features/demo/staged_case.rs
git -C "${sample}" commit -q -m "introduce bypass"
if out="$(run_gate "${sample}" --from HEAD~1)"; then
  fail "--from HEAD~1 应拦截提交中的绕池代码：${out}"
fi
[[ "${out}" == *"unstaged_bypass"* ]] || fail "--from 输出缺少 unstaged_bypass 定位：${out}"

cat >"${sample}/src-tauri/src/features/demo/staged_case.rs" <<'EOF'
pub fn bypass_staged(data_dir: &std::path::Path) {
    let _db = DatabaseConfig::new(data_dir).open_or_migrate_with(|e| e, |e| e);
}
EOF
git -C "${sample}" add src-tauri/src/features/demo/staged_case.rs
git -C "${sample}" commit -q -m "fix bypass"
out="$(run_gate "${sample}" --from HEAD~1)" || fail "--from HEAD~1 修复后应通过：${out}"

echo "==> 10. 拦截结构体字段 #[cfg(test)] 后的生产绕池（含无尾逗号与连续属性/泛型逗号）"
cat >"${sample}/src-tauri/src/features/demo/cfg_test_struct.rs" <<'EOF'
pub struct WithComma {
    #[cfg(test)]
    flag: bool,
}

impl WithComma {
    pub fn prod_after_field(data_dir: &std::path::Path) {
        let _ = DatabaseConfig::new(data_dir).open();
    }
}

pub struct WithoutComma {
    #[cfg(test)]
    flag: bool
}

impl WithoutComma {
    pub fn prod_after_unterminated_field(data_dir: &std::path::Path) {
        let _ = DatabaseConfig::new(data_dir).open();
    }
}

pub struct StackedGeneric {
    #[cfg(test)]
    #[allow(dead_code)]
    map: std::collections::HashMap<String, usize>,
}

impl StackedGeneric {
    pub fn prod_after_generic_field(data_dir: &std::path::Path) {
        let _ = DatabaseConfig::new(data_dir).open();
    }
}
EOF
if out="$(run_gate "${sample}")"; then
  fail "结构体字段 #[cfg(test)] 后的生产绕池应失败：${out}"
fi
[[ "${out}" == *"prod_after_field"* && "${out}" == *"prod_after_unterminated_field"* && "${out}" == *"prod_after_generic_field"* ]] ||
  fail "未完整拦截结构体字段 #[cfg(test)] 后的三处生产绕池：${out}"
rm -f "${sample}/src-tauri/src/features/demo/cfg_test_struct.rs"

echo "==> 11. 拦截 match 分支 #[cfg(test)] 后的生产绕池（含守卫 < 比较）"
cat >"${sample}/src-tauri/src/features/demo/cfg_test_match.rs" <<'EOF'
pub fn match_arm(x: i32, data_dir: &std::path::Path) {
    match x {
        #[cfg(test)]
        1 => (),
        _ => {
            let _ = DatabaseConfig::new(data_dir).open();
        }
    }
}

pub fn match_arm_lt_guard(x: i32, data_dir: &std::path::Path) {
    match x {
        #[cfg(test)]
        y if y < 10 => (),
        _ => {
            let _ = DatabaseConfig::new(data_dir).open();
        }
    }
}
EOF
if out="$(run_gate "${sample}")"; then
  fail "match 分支 #[cfg(test)] 后的生产绕池应失败：${out}"
fi
[[ "${out}" == *"match_arm"* && "${out}" == *"match_arm_lt_guard"* && "${out}" == *".open() 2 处"* ]] ||
  fail "未完整拦截 match 分支 #[cfg(test)] 后的两处生产绕池：${out}"
rm -f "${sample}/src-tauri/src/features/demo/cfg_test_match.rs"

echo "==> 12. 豁免带 where 子句逗号的 #[cfg(test)] 泛型函数"
cat >"${sample}/src-tauri/src/features/demo/cfg_test_where.rs" <<'EOF'
#[cfg(test)]
fn helper_where<T, U>(data_dir: &std::path::Path)
where
    T: Clone,
    U: std::fmt::Debug,
{
    let _ = DatabaseConfig::new(data_dir).open();
}

pub struct Holder;

impl Holder {
    #[cfg(test)]
    fn method_where<T, U>(data_dir: &std::path::Path)
    where
        T: Clone,
        U: std::fmt::Debug,
    {
        let _ = DatabaseConfig::new(data_dir).open();
    }
}
EOF
out="$(run_gate "${sample}")" || fail "带 where 子句逗号的 #[cfg(test)] 函数应豁免：${out}"
rm -f "${sample}/src-tauri/src/features/demo/cfg_test_where.rs"

echo "==> 13. 拦截带模块路径前缀或 &mut 的 DatabaseConfig::new 变量绑定"
cat >"${sample}/src-tauri/src/features/demo/bypass_qualified_mut.rs" <<'EOF'
pub fn via_qualified(data_dir: &std::path::Path) {
    let handle = crate::db::connection::DatabaseConfig::new(data_dir);
    let _db = handle.open();
}

pub fn via_mut_ref(data_dir: &std::path::Path) {
    let handle = &mut DatabaseConfig::new(data_dir);
    let _db = handle.open();
}
EOF
if out="$(run_gate "${sample}")"; then
  fail "路径前缀与 &mut 变量绑定绕池应失败：${out}"
fi
[[ "${out}" == *"bypass_qualified_mut.rs:3"* && "${out}" == *"bypass_qualified_mut.rs:8"* && "${out}" == *".open() 2 处"* ]] ||
  fail "未精确拦截路径前缀与 &mut 绑定绕池：${out}"
rm -f "${sample}/src-tauri/src/features/demo/bypass_qualified_mut.rs"

echo "==> 14. 豁免 mod 内 #[cfg(test)] impl / trait 的 where 子句逗号"
cat >"${sample}/src-tauri/src/features/demo/cfg_test_mod_where.rs" <<'EOF'
mod inner {
    #[cfg(test)]
    impl<T, U> Foo<T, U>
    where
        T: Clone,
        U: std::fmt::Debug,
    {
        fn helper(data_dir: &std::path::Path) {
            let _ = DatabaseConfig::new(data_dir).open();
        }
    }

    #[cfg(test)]
    trait Helper<T, U>
    where
        T: Clone,
        U: std::fmt::Debug,
    {
        fn open_test(data_dir: &std::path::Path) {
            let _ = MigrationRunner::default();
        }
    }
}
EOF
out="$(run_gate "${sample}")" || fail "mod 内 #[cfg(test)] impl/trait where 逗号应豁免：${out}"
rm -f "${sample}/src-tauri/src/features/demo/cfg_test_mod_where.rs"

echo "==> 15. 拦截 match 分支体/结构体字面量 #[cfg(test)] 含 < 或 << 后的生产绕池"
cat >"${sample}/src-tauri/src/features/demo/cfg_test_expr_lt.rs" <<'EOF'
pub fn match_lt_body(x: i32, data_dir: &std::path::Path) -> bool {
    match x {
        #[cfg(test)]
        1 => x < 10,
        _ => {
            let _ = DatabaseConfig::new(data_dir).open();
            false
        }
    }
}

pub fn match_shl_body(x: i32, data_dir: &std::path::Path) -> i32 {
    match x {
        #[cfg(test)]
        1 => x << 2,
        _ => {
            let _ = DatabaseConfig::new(data_dir).open();
            0
        }
    }
}

pub fn struct_literal_lt(x: i32, data_dir: &std::path::Path) {
    let _s = S {
        #[cfg(test)]
        flag: x < 10,
        prod: {
            let _ = DatabaseConfig::new(data_dir).open();
        },
    };
}
EOF
if out="$(run_gate "${sample}")"; then
  fail "match 分支体/结构体字面量含 < 或 << 后的生产绕池应失败：${out}"
fi
[[ "${out}" == *"match_lt_body"* && "${out}" == *"match_shl_body"* && "${out}" == *"struct_literal_lt"* && "${out}" == *".open() 3 处"* ]] ||
  fail "未完整拦截三处表达式 < / << 后的生产绕池：${out}"
rm -f "${sample}/src-tauri/src/features/demo/cfg_test_expr_lt.rs"

echo "PASS: check-rust-db-pool-bypass.sh 静态防回退守卫契约测试全部通过"
