#!/usr/bin/env bash
# 契约测试：check-rust-db-query-guards.sh 拦截新增 SELECT FROM projects 漏过滤 removed_at，以及 db/ 下 decode_*/from_str().unwrap_or_default() 吞错。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
gate="${repo_root}/scripts/check-rust-db-query-guards.sh"

tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

init_repo() {
  local dir="$1"
  mkdir -p "${dir}/src-tauri/src/db" "${dir}/src-tauri/src/features/workflow"
  git -C "${dir}" init -q -b main
  git -C "${dir}" config user.email "redwhisk@example.test"
  git -C "${dir}" config user.name "RedWhisk Test"
  cat >"${dir}/src-tauri/src/db/workflow_ref_queries.rs" <<'EOF'
pub fn ok_query() {
    let _sql = "SELECT name FROM projects WHERE default_workflow_id = ?1 AND removed_at IS NULL";
}
EOF
  git -C "${dir}" add src-tauri/src
  git -C "${dir}" commit -q -m "base"
}

run_gate() {
  local dir="$1"
  shift
  RDG_ROOT="${dir}" bash "${gate}" "$@" 2>&1
}

echo "==> 1. 合法过滤 removed_at IS NULL 与 ? 错误传播必须通过"
sample="${tmp_dir}/repo"
init_repo "${sample}"
cat >>"${sample}/src-tauri/src/db/workflow_ref_queries.rs" <<'EOF'

pub fn ok_decode(raw: &str) -> Result<Vec<String>, serde_json::Error> {
    serde_json::from_str(raw)
}
EOF
output="$(run_gate "${sample}")" || fail "合法代码应通过：${output}"

echo "==> 2. 新增 SELECT FROM projects 漏过滤 removed_at 必须失败"
cat >>"${sample}/src-tauri/src/db/workflow_ref_queries.rs" <<'EOF'

pub fn leaky_projects() {
    let _sql = "SELECT id, name FROM projects WHERE default_workflow_id = ?1";
}
EOF
if output="$(run_gate "${sample}")"; then
  fail "漏过滤 removed_at 应失败：${output}"
fi
[[ "${output}" == *"workflow_ref_queries.rs:"* && "${output}" == *"removed_at"* ]] ||
  fail "失败信息应定位到 workflow_ref_queries.rs 与 removed_at：${output}"

echo "==> 3. 添加 // allow-removed-projects: 显式豁免注释应通过"
git -C "${sample}" checkout -q -- src-tauri/src/db/workflow_ref_queries.rs
cat >>"${sample}/src-tauri/src/db/workflow_ref_queries.rs" <<'EOF'

pub fn explicit_include_removed() {
    // allow-removed-projects: 需要读取已移除项目完成迁移对账
    let _sql = "SELECT id, name FROM projects WHERE id = ?1";
}
EOF
output="$(run_gate "${sample}")" || fail "带 allow-removed-projects 豁免应通过：${output}"

echo "==> 4. db/ 新增 decode_*().unwrap_or_default() 与 serde_json::from_str().unwrap_or_default() 必须失败"
git -C "${sample}" checkout -q -- src-tauri/src/db/workflow_ref_queries.rs
cat >>"${sample}/src-tauri/src/db/workflow_ref_queries.rs" <<'EOF'

pub fn bad_swallow(nodes_json: &str) -> Vec<String> {
    decode_workflow_nodes(nodes_json).unwrap_or_default()
}
EOF
if output="$(run_gate "${sample}")"; then
  fail "decode_workflow_nodes().unwrap_or_default() 应失败：${output}"
fi
[[ "${output}" == *".unwrap_or_default()"* ]] || fail "缺少 unwrap_or_default 报错信息：${output}"

git -C "${sample}" checkout -q -- src-tauri/src/db/workflow_ref_queries.rs
cat >>"${sample}/src-tauri/src/db/workflow_ref_queries.rs" <<'EOF'

pub fn bad_json_swallow(raw: &str) -> Vec<String> {
    serde_json::from_str(raw)
        .unwrap_or_default()
}
EOF
if output="$(run_gate "${sample}")"; then
  fail "跨行 serde_json::from_str().unwrap_or_default() 应失败：${output}"
fi

echo "==> 5. *_tests.rs、#[cfg(test)] 块与 --cached / --from 模式正确工作"
git -C "${sample}" checkout -q -- src-tauri/src/db/workflow_ref_queries.rs
cat >>"${sample}/src-tauri/src/db/workflow_ref_queries.rs" <<'EOF'

#[cfg(test)]
mod tests {
    #[test]
    fn allow_in_tests() {
        let _sql = "SELECT id FROM projects";
        let _v: Vec<String> = serde_json::from_str("[]").unwrap_or_default();
    }
}
EOF
cat >"${sample}/src-tauri/src/db/extra_tests.rs" <<'EOF'
#[test]
fn extra_test() {
    let _sql = "SELECT name FROM projects";
}
EOF
output="$(run_gate "${sample}")" || fail "测试块与 *_tests.rs 应豁免：${output}"

git -C "${sample}" add src-tauri/src
git -C "${sample}" commit -q -m "tests"
base_sha="$(git -C "${sample}" rev-parse HEAD)"

cat >"${sample}/src-tauri/src/db/staged_bad.rs" <<'EOF'
pub fn staged_fn() {
    let _sql = "SELECT id FROM projects WHERE id = ?1";
}
EOF
git -C "${sample}" add src-tauri/src/db/staged_bad.rs
if output="$(run_gate "${sample}" --cached)"; then
  fail "--cached 应拦截暂存区违规：${output}"
fi
git -C "${sample}" commit -q -m "bad commit"
if output="$(run_gate "${sample}" --from "${base_sha}")"; then
  fail "--from 应拦截已提交违规：${output}"
fi

echo "PASS: Rust 数据库查询护栏（working / --cached / --from / test 豁免）全部通过"
