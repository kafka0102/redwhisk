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

echo "==> 非白名单文件超过 92% 预警线输出 [near-limit] 且退出 0，未超过时静默通过"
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
write_lines_file "${ffs_repo}/src/near-limit.ts" 461
write_lines_file "${ffs_repo}/src/safe-margin.ts" 460
: >"${tmp_dir}/empty-allowlist.txt"

output_regular_near="$(
  FFS_ROOT="${ffs_repo}" FFS_ALLOWLIST="${tmp_dir}/empty-allowlist.txt" \
    bash "${gate}" --files "${ffs_repo}/src/near-limit.ts" 2>&1
)" || fail "非白名单临界文件（461 行 > 92%）应退出 0，实际失败：${output_regular_near}"
[[ "${output_regular_near}" == *"[near-limit]"* ]] || fail "非白名单 461 行应输出 [near-limit]：${output_regular_near}"
[[ "${output_regular_near}" == *"92%"* ]] || fail "非白名单 461 行应提示 92% 预警线：${output_regular_near}"

output_regular_safe="$(
  FFS_ROOT="${ffs_repo}" FFS_ALLOWLIST="${tmp_dir}/empty-allowlist.txt" \
    bash "${gate}" --files "${ffs_repo}/src/safe-margin.ts" 2>&1
)" || fail "非白名单安全文件（460 行 == 92%）应退出 0，实际失败：${output_regular_safe}"
if [[ "${output_regular_safe}" == *"[near-limit]"* ]]; then
  fail "非白名单 460 行不应输出 [near-limit]：${output_regular_safe}"
fi

echo "==> --from HEAD 遇工作区未提交前端源码改动时输出空转告警，干净或仅测试文件不告警"
ffs_git_repo="${tmp_dir}/ffs-git-repo"
ffs_empty_allowlist="${tmp_dir}/ffs-empty-allowlist.txt"
: >"${ffs_empty_allowlist}"
mkdir -p "${ffs_git_repo}/src"
printf 'export const base = 1;\n' >"${ffs_git_repo}/src/index.ts"
git -C "${ffs_git_repo}" init -q
git -C "${ffs_git_repo}" config user.email "redwhisk@example.test"
git -C "${ffs_git_repo}" config user.name "RedWhisk Test"
git -C "${ffs_git_repo}" add .
git -C "${ffs_git_repo}" -c commit.gpgsign=false commit -q -m "init"

out_ffs_clean="$(
  FFS_ROOT="${ffs_git_repo}" FFS_ALLOWLIST="${ffs_empty_allowlist}" \
    bash "${gate}" --from HEAD 2>&1
)" || fail "工作区干净时 --from HEAD 应退出 0：${out_ffs_clean}"
if [[ "${out_ffs_clean}" == *"[告警]"* ]]; then
  fail "工作区干净时 --from HEAD 不应告警：${out_ffs_clean}"
fi

printf 'export const t = 1;\n' >"${ffs_git_repo}/src/foo.test.ts"
out_ffs_test_only="$(
  FFS_ROOT="${ffs_git_repo}" FFS_ALLOWLIST="${ffs_empty_allowlist}" \
    bash "${gate}" --from HEAD 2>&1
)" || fail "仅有非受管测试文件改动时 --from HEAD 应退出 0：${out_ffs_test_only}"
if [[ "${out_ffs_test_only}" == *"[告警]"* ]]; then
  fail "仅有非受管测试文件改动时 --from HEAD 不应告警：${out_ffs_test_only}"
fi

printf 'export const extra = 2;\n' >"${ffs_git_repo}/src/extra.ts"
out_ffs_dirty="$(
  FFS_ROOT="${ffs_git_repo}" FFS_ALLOWLIST="${ffs_empty_allowlist}" \
    bash "${gate}" --from HEAD 2>&1
)" || fail "工作区有未提交前端源码改动时 --from HEAD 仍应退出 0 并告警：${out_ffs_dirty}"
[[ "${out_ffs_dirty}" == *"[告警]"* ]] || fail "未提交前端改动跑 --from HEAD 应输出 [告警]：${out_ffs_dirty}"
[[ "${out_ffs_dirty}" == *"未检查未提交改动"* ]] || fail "缺少空转说明：${out_ffs_dirty}"
[[ "${out_ffs_dirty}" == *"bash scripts/check-frontend-file-size.sh"* ]] || fail "缺少无 --from 指引：${out_ffs_dirty}"

echo "==> 前端测试文件大小 1500 行棘轮"
test_gate_repo="${tmp_dir}/test-gate-repo"
mkdir -p "${test_gate_repo}/src/features/demo"
printf 'export const demo = 1;\n' >"${test_gate_repo}/src/features/demo/demo.ts"
write_lines_file "${test_gate_repo}/src/features/demo/allowlisted-large.test.tsx" 1520
git -C "${test_gate_repo}" init -q
git -C "${test_gate_repo}" config user.email "redwhisk@example.test"
git -C "${test_gate_repo}" config user.name "RedWhisk Test"
git -C "${test_gate_repo}" add .
git -C "${test_gate_repo}" -c commit.gpgsign=false commit -q -m "init test allowlist baseline"

empty_src_allow="${tmp_dir}/test-gate-empty-src.txt"
test_allow="${tmp_dir}/test-gate-allowlist.txt"
: >"${empty_src_allow}"

write_lines_file "${test_gate_repo}/src/features/demo/safe-test.test.tsx" 1380
write_lines_file "${test_gate_repo}/src/features/demo/near-test.test.tsx" 1381
printf 'src/features/demo/allowlisted-large.test.tsx # 1520 lines, registered 2026-12-11\n' >"${test_allow}"

out_test_safe="$(
  FFS_ROOT="${test_gate_repo}" FFS_ALLOWLIST="${empty_src_allow}" FFS_TEST_ALLOWLIST="${test_allow}" \
    bash "${gate}" --files "${test_gate_repo}/src/features/demo/safe-test.test.tsx" 2>&1
)" || fail "1380 行测试文件应退出 0：${out_test_safe}"
if [[ "${out_test_safe}" == *"[near-limit]"* ]]; then
  fail "1380 行测试文件不应输出 [near-limit]：${out_test_safe}"
fi

out_test_near="$(
  FFS_ROOT="${test_gate_repo}" FFS_ALLOWLIST="${empty_src_allow}" FFS_TEST_ALLOWLIST="${test_allow}" \
    bash "${gate}" --files "${test_gate_repo}/src/features/demo/near-test.test.tsx" 2>&1
)" || fail "1381 行测试文件应通过并触发 [near-limit]：${out_test_near}"
[[ "${out_test_near}" == *"[near-limit]"* ]] || fail "1381 行测试文件缺少 [near-limit]：${out_test_near}"
[[ "${out_test_near}" == *"拆建同目录聚焦"* ]] || fail "1381 行测试文件缺少拆建同目录聚焦提示：${out_test_near}"

write_lines_file "${test_gate_repo}/src/features/demo/unlisted-over.test.tsx" 1501
if out_test_over="$(
  FFS_ROOT="${test_gate_repo}" FFS_ALLOWLIST="${empty_src_allow}" FFS_TEST_ALLOWLIST="${test_allow}" \
    bash "${gate}" --files "${test_gate_repo}/src/features/demo/unlisted-over.test.tsx" 2>&1
)"; then
  fail "1501 行未登记测试文件应失败：${out_test_over}"
fi
[[ "${out_test_over}" == *"测试文件阈值 1500"* ]] || fail "缺少测试文件阈值 1500 提示：${out_test_over}"
rm -f "${test_gate_repo}/src/features/demo/unlisted-over.test.tsx"

out_test_allow_ok="$(
  FFS_ROOT="${test_gate_repo}" FFS_ALLOWLIST="${empty_src_allow}" FFS_TEST_ALLOWLIST="${test_allow}" \
    bash "${gate}" --files "${test_gate_repo}/src/features/demo/allowlisted-large.test.tsx" 2>&1
)" || fail "白名单登记值足够时测试文件应通过：${out_test_allow_ok}"
[[ "${out_test_allow_ok}" == *"[allowlisted]"* ]] || fail "缺少测试文件 [allowlisted]：${out_test_allow_ok}"

printf 'src/features/demo/allowlisted-large.test.tsx # 1519 lines, registered 2026-12-11\n' >"${test_allow}"
if out_test_allow_grown="$(
  FFS_ROOT="${test_gate_repo}" FFS_ALLOWLIST="${empty_src_allow}" FFS_TEST_ALLOWLIST="${test_allow}" \
    bash "${gate}" --files "${test_gate_repo}/src/features/demo/allowlisted-large.test.tsx" 2>&1
)"; then
  fail "测试文件超过登记行数时应失败：${out_test_allow_grown}"
fi
[[ "${out_test_allow_grown}" == *"登记行数"* ]] || fail "缺少测试文件登记行数棘轮提示：${out_test_allow_grown}"

write_lines_file "${test_gate_repo}/src/features/demo/shrunk.test.ts" 1490
printf 'src/features/demo/shrunk.test.ts # 1510 lines, registered 2026-12-11\n' >"${test_allow}"
if out_test_shrunk="$(
  FFS_ROOT="${test_gate_repo}" FFS_ALLOWLIST="${empty_src_allow}" FFS_TEST_ALLOWLIST="${test_allow}" \
    bash "${gate}" --files "${test_gate_repo}/src/features/demo/shrunk.test.ts" 2>&1
)"; then
  fail "测试文件缩回 1500 以内时应要求删白名单：${out_test_shrunk}"
fi
[[ "${out_test_shrunk}" == *"删除白名单条目"* ]] || fail "缺少测试文件删白名单提示：${out_test_shrunk}"

write_lines_file "${test_gate_repo}/src/features/demo/brand-new.test.tsx" 1550
printf 'src/features/demo/brand-new.test.tsx # 1550 lines, registered 2026-12-11\n' >"${test_allow}"
if out_test_new="$(
  FFS_ROOT="${test_gate_repo}" FFS_ALLOWLIST="${empty_src_allow}" FFS_TEST_ALLOWLIST="${test_allow}" \
    bash "${gate}" 2>&1
)"; then
  fail "新建未提交测试文件放入白名单应失败：${out_test_new}"
fi
[[ "${out_test_new}" == *"白名单包含新建文件"* ]] || fail "缺少新建测试文件入白名单报错：${out_test_new}"

echo "==> 新建测试文件默认 1000 行上限 / 900 行预警；--from 模式 1001-1500 仅提示 [new-test-large]"
new_test_repo="${tmp_dir}/new-test-repo"
mkdir -p "${new_test_repo}/src/features/demo"
printf 'export const base = 1;\n' >"${new_test_repo}/src/features/demo/base.ts"
git -C "${new_test_repo}" init -q
git -C "${new_test_repo}" config user.email "redwhisk@example.test"
git -C "${new_test_repo}" config user.name "RedWhisk Test"
git -C "${new_test_repo}" add .
git -C "${new_test_repo}" -c commit.gpgsign=false commit -q -m "init new test repo"

write_lines_file "${new_test_repo}/src/features/demo/new-900.test.ts" 900
out_new_900="$(
  FFS_ROOT="${new_test_repo}" FFS_ALLOWLIST="${empty_src_allow}" FFS_TEST_ALLOWLIST="${empty_src_allow}" \
    bash "${gate}" 2>&1
)" || fail "新建 900 行测试文件应退出 0：${out_new_900}"
if [[ "${out_new_900}" == *"[near-limit]"* ]]; then
  fail "新建 900 行测试文件不应触发 [near-limit]：${out_new_900}"
fi
rm -f "${new_test_repo}/src/features/demo/new-900.test.ts"

write_lines_file "${new_test_repo}/src/features/demo/new-901.test.ts" 901
out_new_901="$(
  FFS_ROOT="${new_test_repo}" FFS_ALLOWLIST="${empty_src_allow}" FFS_TEST_ALLOWLIST="${empty_src_allow}" \
    bash "${gate}" 2>&1
)" || fail "新建 901 行测试文件应通过并预警：${out_new_901}"
[[ "${out_new_901}" == *"[near-limit]"* ]] || fail "新建 901 行测试文件缺少 [near-limit]：${out_new_901}"
[[ "${out_new_901}" == *"900 行预警线"* ]] || fail "新建 901 行测试文件缺少 900 行预警说明：${out_new_901}"
rm -f "${new_test_repo}/src/features/demo/new-901.test.ts"

write_lines_file "${new_test_repo}/src/features/demo/new-1001.test.ts" 1001
if out_new_1001="$(
  FFS_ROOT="${new_test_repo}" FFS_ALLOWLIST="${empty_src_allow}" FFS_TEST_ALLOWLIST="${empty_src_allow}" \
    bash "${gate}" 2>&1
)"; then
  fail "新建未提交 1001 行测试文件应阻断失败：${out_new_1001}"
fi
[[ "${out_new_1001}" == *"新建测试文件上限 1000"* ]] || fail "缺少新建测试文件上限 1000 提示：${out_new_1001}"

git -C "${new_test_repo}" add src/features/demo/new-1001.test.ts
git -C "${new_test_repo}" -c commit.gpgsign=false commit -q -m "add 1001 line test"
out_from_1001="$(
  FFS_ROOT="${new_test_repo}" FFS_ALLOWLIST="${empty_src_allow}" FFS_TEST_ALLOWLIST="${empty_src_allow}" \
    bash "${gate}" --from HEAD~1 2>&1
)" || fail "--from 模式 1001 行新增测试文件应兼容通过：${out_from_1001}"
[[ "${out_from_1001}" == *"[new-test-large]"* ]] || fail "--from 模式 1001 行新增测试文件应提示 [new-test-large]：${out_from_1001}"

write_lines_file "${new_test_repo}/src/features/demo/new-1501.test.ts" 1501
git -C "${new_test_repo}" add src/features/demo/new-1501.test.ts
git -C "${new_test_repo}" -c commit.gpgsign=false commit -q -m "add 1501 line test"
if out_from_1501="$(
  FFS_ROOT="${new_test_repo}" FFS_ALLOWLIST="${empty_src_allow}" FFS_TEST_ALLOWLIST="${empty_src_allow}" \
    bash "${gate}" --from HEAD~1 2>&1
)"; then
  fail "--from 模式 1501 行新增测试文件仍应失败：${out_from_1501}"
fi
[[ "${out_from_1501}" == *"测试文件阈值 1500"* ]] || fail "缺少 1500 阈值提示：${out_from_1501}"

echo "PASS: 前端文件大小白名单棘轮行为符合预期"
