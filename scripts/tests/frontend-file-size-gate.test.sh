#!/usr/bin/env bash
# 契约测试：前端文件大小白名单棘轮。
#
# 直接调用真实脚本，用临时白名单（FFS_ALLOWLIST）+ 真实源码文件断言四种判定：
# 登记值足够 → 通过；文件长过登记值 → 失败；已登记文件回到阈值内 → 要求删除条目；
# 条目缺少可解析行数 → 失败（避免格式漂移让棘轮静默失效）。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "${repo_root}"

gate="scripts/check-frontend-file-size.sh"
allowlisted_file="src/features/agents/session-workspace/use-session-workspace-cache.ts"
small_file="src/features/agents/message-stream/session-file-links.ts"

tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

write_allowlist() {
  printf '%s\n' "$1" >"${tmp_dir}/allowlist.txt"
}

run_gate() {
  FFS_ALLOWLIST="${tmp_dir}/allowlist.txt" bash "${gate}" --files "$1" 2>&1
}

listed_lines="$(wc -l <"${allowlisted_file}" | tr -d '[:space:]')"
small_lines="$(wc -l <"${small_file}" | tr -d '[:space:]')"

echo "==> 登记值高于实际行数时通过"
write_allowlist "${allowlisted_file} # $((listed_lines + 5)) lines, registered 2026-10-24"
output="$(run_gate "${allowlisted_file}")" || fail "登记值足够时应通过，实际失败：${output}"
[[ "${output}" == *"[allowlisted]"* ]] || fail "缺少 [allowlisted] 输出：${output}"

echo "==> 实际行数涨过登记值时失败"
write_allowlist "${allowlisted_file} # $((listed_lines - 1)) lines, registered 2026-10-24"
if output="$(run_gate "${allowlisted_file}")"; then
  fail "实际行数超过登记值时应失败：${output}"
fi
[[ "${output}" == *"登记行数"* ]] || fail "缺少棘轮违规提示：${output}"

echo "==> 已回到阈值以内的文件必须删除登记"
write_allowlist "${small_file} # ${small_lines} lines, registered 2026-10-24"
if output="$(run_gate "${small_file}")"; then
  fail "低于阈值的登记应失败：${output}"
fi
[[ "${output}" == *"删除白名单条目"* ]] || fail "缺少删除条目提示：${output}"

echo "==> 登记行数无法解析时失败"
write_allowlist "${allowlisted_file}"
if output="$(run_gate "${allowlisted_file}")"; then
  fail "缺少登记行数时应失败：${output}"
fi
[[ "${output}" == *"缺少可解析的登记行数"* ]] || fail "缺少格式违规提示：${output}"

echo "==> 白名单距棘轮 ≤20 行输出 [near-limit]，超过 20 行不输出 [near-limit]"
write_allowlist "${allowlisted_file} # $((listed_lines + 5)) lines, registered 2026-10-24"
output_near="$(run_gate "${allowlisted_file}")" || fail "白名单临界应通过，实际失败：${output_near}"
[[ "${output_near}" == *"[allowlisted]"* ]] || fail "缺少 [allowlisted] 输出：${output_near}"
[[ "${output_near}" == *"[near-limit]"* ]] || fail "白名单距棘轮 ≤20 行应输出 [near-limit]：${output_near}"

write_allowlist "${allowlisted_file} # $((listed_lines + 25)) lines, registered 2026-10-24"
output_safe="$(run_gate "${allowlisted_file}")" || fail "白名单安全裕度应通过，实际失败：${output_safe}"
[[ "${output_safe}" == *"[allowlisted]"* ]] || fail "缺少 [allowlisted] 输出：${output_safe}"
if [[ "${output_safe}" == *"[near-limit]"* ]]; then
  fail "白名单距棘轮 >20 行不应输出 [near-limit]：${output_safe}"
fi

echo "==> 非白名单文件距 500 阈值 ≤20 行输出 [near-limit] 且退出 0，超过 20 行静默通过"
ffs_repo="${tmp_dir}/ffs-repo"
mkdir -p "${ffs_repo}/src"
write_lines_file() {
  local target="$1" count="$2"
  : >"${target}"
  local i=1
  while (( i <= count )); do
    printf 'export const line_%d = %d;\n' "${i}" "${i}" >>"${target}"
    i=$((i + 1))
  done
}
write_lines_file "${ffs_repo}/src/near-limit.ts" 485
write_lines_file "${ffs_repo}/src/safe-margin.ts" 450
: >"${tmp_dir}/empty-allowlist.txt"

output_regular_near="$(
  FFS_ROOT="${ffs_repo}" FFS_ALLOWLIST="${tmp_dir}/empty-allowlist.txt" \
    bash "${gate}" --files "${ffs_repo}/src/near-limit.ts" 2>&1
)" || fail "非白名单临界文件（485 行）应退出 0，实际失败：${output_regular_near}"
[[ "${output_regular_near}" == *"[near-limit]"* ]] || fail "非白名单 485 行应输出 [near-limit]：${output_regular_near}"

output_regular_safe="$(
  FFS_ROOT="${ffs_repo}" FFS_ALLOWLIST="${tmp_dir}/empty-allowlist.txt" \
    bash "${gate}" --files "${ffs_repo}/src/safe-margin.ts" 2>&1
)" || fail "非白名单安全文件（450 行）应退出 0，实际失败：${output_regular_safe}"
if [[ "${output_regular_safe}" == *"[near-limit]"* ]]; then
  fail "非白名单 450 行不应输出 [near-limit]：${output_regular_safe}"
fi

echo "PASS: 前端文件大小白名单棘轮行为符合预期"
