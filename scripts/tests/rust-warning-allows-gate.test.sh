#!/usr/bin/env bash
# 契约测试：禁止在 src-tauri/src 新增 #[allow(dead_code|unused_imports|unused)] 压制 warnings = "deny"。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
gate="${repo_root}/scripts/check-rust-warning-allows.sh"

tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

init_repo() {
  local dir="$1"
  mkdir -p "${dir}/src-tauri/src"
  git -C "${dir}" init -q -b main
  git -C "${dir}" config user.email "redwhisk@example.test"
  git -C "${dir}" config user.name "RedWhisk Test"
  cat >"${dir}/src-tauri/src/lib.rs" <<'EOF'
#[allow(dead_code)]
fn legacy_existing() {}
EOF
  git -C "${dir}" add src-tauri/src/lib.rs
  git -C "${dir}" commit -q -m "base"
}

run_gate() {
  local dir="$1"
  shift
  RWA_ROOT="${dir}" bash "${gate}" "$@" 2>&1
}

echo "==> 既有基线中的 #[allow(dead_code)] 不误报"
sample="${tmp_dir}/repo"
init_repo "${sample}"
output="$(run_gate "${sample}")" || fail "基线未改时应通过：${output}"

echo "==> 合法 #[cfg(test)]、测试文件 clippy allow、注释与字符串通过"
cat >>"${sample}/src-tauri/src/lib.rs" <<'EOF'
#[cfg(test)]
fn only_for_tests() {}

#[cfg(test)]
mod clippy_in_tests {
    #[allow(clippy::too_many_arguments)]
    fn fixture_helper() {}
}

// #[allow(dead_code)]
/*
 * #[allow(dead_code)]
 */
fn comment_ignored() -> &'static str {
    let _raw = r#"#[allow(dead_code)] #[allow(unused)] #[allow(clippy::too_many_arguments)]"#;
    "#[allow(dead_code)] #[allow(unused_imports)] #[allow(clippy::needless_return)]"
}
EOF
cat >"${sample}/src-tauri/src/sample_tests.rs" <<'EOF'
#[allow(clippy::too_many_arguments)]
fn test_file_fixture() {}
EOF
output="$(run_gate "${sample}")" || fail "合法改动应通过：${output}"
rm -f "${sample}/src-tauri/src/sample_tests.rs"

echo "==> 生产新增 clippy::* allow（含 cfg_attr 与跨行）必须失败，测试文件新增 dead_code 仍失败"
for bad_clippy in \
  '#[allow(clippy::too_many_arguments)]' \
  '#[allow(clippy::needless_return)]' \
  '#[cfg_attr(not(test), allow(clippy::too_many_arguments))]' \
  $'#[allow(\n    clippy::too_many_arguments,\n)]'; do
  git -C "${sample}" checkout -q -- src-tauri/src/lib.rs
  printf '%s\nfn suppressed_clippy() {}\n' "${bad_clippy}" >>"${sample}/src-tauri/src/lib.rs"
  if output="$(run_gate "${sample}")"; then
    fail "生产新增 ${bad_clippy} 应失败：${output}"
  fi
  [[ "${output}" == *"clippy::"* && "${output}" == *"lib.rs:"* ]] || fail "失败提示缺少 clippy 说明或行号：${output}"
done
git -C "${sample}" checkout -q -- src-tauri/src/lib.rs
printf '#[allow(dead_code)]\nfn bad_test_dead_code() {}\n' >"${sample}/src-tauri/src/sample_tests.rs"
if output="$(run_gate "${sample}")"; then
  fail "测试文件新增 #[allow(dead_code)] 仍应失败：${output}"
fi
rm -f "${sample}/src-tauri/src/sample_tests.rs"

echo "==> 工作区新增多种禁止 allow（含 cfg_attr 与跨行）均失败"
for bad_attr in \
  '#[allow(dead_code)]' \
  '#[allow(unused_imports)]' \
  '#[allow(unused)]' \
  '#[allow(clippy::too_many_arguments, rust::dead_code)]' \
  '#![allow(dead_code)]' \
  '#[cfg_attr(not(test), allow(dead_code))]' \
  $'#[cfg_attr(\n    not(test),\n    allow(dead_code)\n)]' \
  $'#[allow(\n    rust::unused_imports,\n)]'; do
  git -C "${sample}" checkout -q -- src-tauri/src/lib.rs
  printf '%s\nfn suppressed() {}\n' "${bad_attr}" >>"${sample}/src-tauri/src/lib.rs"
  if output="$(run_gate "${sample}")"; then
    fail "工作区新增 ${bad_attr} 应失败：${output}"
  fi
  [[ "${output}" == *"#[cfg(test)]"* ]] || fail "失败提示应给出正向指引 #[cfg(test)]：${output}"
  [[ "${output}" == *"lib.rs:"* ]] || fail "失败提示应包含文件与行号：${output}"
done

echo "==> --cached 模式拦下暂存违例且放行合法暂存"
git -C "${sample}" add src-tauri/src/lib.rs
if output="$(run_gate "${sample}" --cached)"; then
  fail "--cached 新增违例应失败：${output}"
fi
git -C "${sample}" reset -q HEAD src-tauri/src/lib.rs
git -C "${sample}" checkout -q -- src-tauri/src/lib.rs

echo "==> 未跟踪新 .rs 文件新增违例失败"
printf '#[allow(unused_imports)]\nuse std::fmt;\n' >"${sample}/src-tauri/src/new_mod.rs"
if output="$(run_gate "${sample}")"; then
  fail "未跟踪新文件新增违例应失败：${output}"
fi
[[ "${output}" == *"new_mod.rs:"* ]] || fail "未跟踪失败应点名 new_mod.rs：${output}"
rm -f "${sample}/src-tauri/src/new_mod.rs"

echo "==> --from <base> 模式拦截提交历史中新增的违例"
base_sha="$(git -C "${sample}" rev-parse HEAD)"
printf '#[allow(dead_code)]\nfn added_later() {}\n' >>"${sample}/src-tauri/src/lib.rs"
git -C "${sample}" add src-tauri/src/lib.rs
git -C "${sample}" commit -q -m "bad commit"
if output="$(run_gate "${sample}" --from "${base_sha}")"; then
  fail "--from 应拦截后续提交中新增的 #[allow(dead_code)]：${output}"
fi

echo "==> 缺少 --from 参数报错"
if run_gate "${sample}" --from >/dev/null 2>&1; then
  fail "缺少 --from 参数应失败"
fi

echo "PASS: rust-warning-allows-gate"
