#!/usr/bin/env bash
# 契约测试：check-rust-session-lease-bypass.sh 拦截白名单之外直接 UPDATE agent_sessions 设置 del = 1 或 status = 'closed'。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
gate="${repo_root}/scripts/check-rust-session-lease-bypass.sh"

tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

init_repo() {
  local dir="$1"
  mkdir -p "${dir}/src-tauri/src/db" "${dir}/src-tauri/src/features/issue"
  git -C "${dir}" init -q -b main
  git -C "${dir}" config user.email "redwhisk@example.test"
  git -C "${dir}" config user.name "RedWhisk Test"
  cat >"${dir}/src-tauri/src/db/agent_session_repository.rs" <<'EOF'
pub fn soft_delete_in_transaction() {
    let _sql = "UPDATE agent_sessions SET del = 1 WHERE id = ?1";
}
EOF
  cat >"${dir}/src-tauri/src/features/issue/service.rs" <<'EOF'
pub fn ok_fn() {
    let _sql = "UPDATE issues SET status = 'completed' WHERE id = ?1";
}
EOF
  git -C "${dir}" add src-tauri/src
  git -C "${dir}" commit -q -m "base"
}

run_gate() {
  local dir="$1"
  shift
  RSL_ROOT="${dir}" bash "${gate}" "$@" 2>&1
}

echo "==> 1. 合法白名单仓库方法修改必须通过"
sample="${tmp_dir}/repo"
init_repo "${sample}"
cat >>"${sample}/src-tauri/src/db/agent_session_repository.rs" <<'EOF'

pub fn mark_completed_in_transaction() {
    let _sql = "UPDATE agent_sessions
                SET status = 'closed'
                WHERE id = ?1 AND del = 0";
}
EOF
output="$(run_gate "${sample}")" || fail "合法白名单仓库方法应通过：${output}"

echo "==> 2. 非白名单生产文件新增 UPDATE agent_sessions SET del = 1 必须失败"
cat >>"${sample}/src-tauri/src/features/issue/service.rs" <<'EOF'

pub fn bad_soft_delete() {
    let _sql = "UPDATE agent_sessions
                SET del = 1
                WHERE issue_id = ?1";
}
EOF
if output="$(run_gate "${sample}")"; then
  fail "非白名单函数新增 del = 1 应失败：${output}"
fi
[[ "${output}" == *"service.rs:"* && "${output}" == *"bad_soft_delete"* ]] ||
  fail "失败信息应定位到 service.rs 与 bad_soft_delete：${output}"

echo "==> 3. 非白名单生产文件新增 UPDATE agent_sessions SET status = 'closed' 必须失败"
git -C "${sample}" checkout -q -- src-tauri/src/features/issue/service.rs
cat >>"${sample}/src-tauri/src/features/issue/service.rs" <<'EOF'

pub fn bad_close_session() {
    let _sql = "UPDATE agent_sessions SET status = 'closed' WHERE id = ?1";
}
EOF
if output="$(run_gate "${sample}")"; then
  fail "非白名单函数新增 status = 'closed' 应失败：${output}"
fi
[[ "${output}" == *"bad_close_session"* ]] ||
  fail "失败信息应定位到 bad_close_session：${output}"

echo "==> 4. *_tests.rs 与 #[cfg(test)] 测试块内写该 SQL 必须豁免通过"
git -C "${sample}" checkout -q -- src-tauri/src/features/issue/service.rs
cat >>"${sample}/src-tauri/src/features/issue/service.rs" <<'EOF'

#[cfg(test)]
mod tests {
    #[test]
    fn seed_closed_session() {
        let _sql = "UPDATE agent_sessions SET status = 'closed', del = 1 WHERE id = 1";
    }
}
EOF
cat >"${sample}/src-tauri/src/features/issue/extra_tests.rs" <<'EOF'
#[test]
fn test_helper_update() {
    let _sql = "UPDATE agent_sessions SET del = 1 WHERE id = 2";
}
EOF
output="$(run_gate "${sample}")" || fail "测试文件与 #[cfg(test)] 内写 SQL 应豁免通过：${output}"

echo "==> 5. --from HEAD~1 模式拦截已提交的违规函数"
git -C "${sample}" add src-tauri/src
git -C "${sample}" commit -q -m "ok changes"
base_sha="$(git -C "${sample}" rev-parse HEAD)"
cat >"${sample}/src-tauri/src/features/issue/leak.rs" <<'EOF'
pub fn leaky_cleanup() {
    let _sql = r#"UPDATE agent_sessions SET del = 1 WHERE id = ?1"#;
}
EOF
git -C "${sample}" add src-tauri/src/features/issue/leak.rs
git -C "${sample}" commit -q -m "leaky cleanup"
if output="$(run_gate "${sample}" --from "${base_sha}")"; then
  fail "--from 应拦截已提交的绕过函数：${output}"
fi
[[ "${output}" == *"leak.rs:"* && "${output}" == *"leaky_cleanup"* ]] ||
  fail "--from 失败应定位到 leak.rs 与 leaky_cleanup：${output}"

echo "PASS: rust-session-lease-bypass-gate"
