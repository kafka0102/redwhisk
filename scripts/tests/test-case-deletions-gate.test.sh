#!/usr/bin/env bash
# 契约测试：check-test-case-deletions.mjs 拦截既有测试文件批量删减/覆写，允许合法增补、跨文件拆分与显式放行。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
gate="${repo_root}/scripts/check-test-case-deletions.mjs"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

sample="${tmp_dir}/repo"
mkdir -p "${sample}/src/features/demo"
git -C "${sample}" init -q
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"

write_cases() {
  local file_path="$1"
  local start="$2"
  local end="$3"
  {
    printf 'import { describe, expect, it } from "vitest";\n'
    printf 'describe("demo", () => {\n'
    local i
    for ((i = start; i <= end; i += 1)); do
      printf '  it("case-%02d", () => { expect(%d).toBe(%d); });\n' "$i" "$i" "$i"
    done
    printf '});\n'
  } >"${file_path}"
}

test_file="${sample}/src/features/demo/sample.test.ts"
write_cases "${test_file}" 1 10
git -C "${sample}" add .
git -C "${sample}" commit -q -m "base"
base_sha="$(git -C "${sample}" rev-parse HEAD)"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

echo "==> 1. 新增测试用例（10 -> 12 条）通过"
write_cases "${test_file}" 1 12
TEST_DELETION_ROOT="${sample}" node "${gate}" >/dev/null ||
  fail "新增用例不应失败"

echo "==> 2. 合法微调删 1 条（10 -> 9 条）通过"
write_cases "${test_file}" 1 9
TEST_DELETION_ROOT="${sample}" node "${gate}" >/dev/null ||
  fail "微调删 1 条（10%）不应失败"

echo "==> 3. 批量删减/覆写（10 -> 2 条）失败并打印被删用例名"
write_cases "${test_file}" 1 2
set +e
err_out="$(TEST_DELETION_ROOT="${sample}" node "${gate}" 2>&1)"
rc=$?
set -e
if (( rc == 0 )); then
  fail "批量删减（10 -> 2）应失败"
fi
if [[ "${err_out}" != *"case-03"* || "${err_out}" != *"case-10"* ]]; then
  fail "失败输出应列出被删用例名，实际输出: ${err_out}"
fi
if [[ "${err_out}" != *"Allow-Test-Deletions: src/features/demo/sample.test.ts <说明删减或迁移原因>"* ]]; then
  fail "失败输出应包含可直接复制的 Allow-Test-Deletions 逐文件行，实际输出: ${err_out}"
fi

echo "==> 4. --cached 模式：未暂存通过，暂存后失败"
git -C "${sample}" reset -q
TEST_DELETION_ROOT="${sample}" node "${gate}" --cached >/dev/null ||
  fail "未暂存删减时 --cached 不应失败"
git -C "${sample}" add "${test_file}"
if TEST_DELETION_ROOT="${sample}" node "${gate}" --cached >/dev/null 2>&1; then
  fail "暂存批量删减后 --cached 应失败"
fi

echo "==> 5. --from <ref> 模式拦截已提交的批量删减"
git -C "${sample}" commit -q -m "overwrite"
if TEST_DELETION_ROOT="${sample}" node "${gate}" --from "${base_sha}" >/dev/null 2>&1; then
  fail "--from 模式应拦截已提交的批量删减"
fi

echo "==> 6. ALLOW_TEST_DELETIONS=1 显式放行"
ALLOW_TEST_DELETIONS=1 TEST_DELETION_ROOT="${sample}" node "${gate}" --from "${base_sha}" >/dev/null ||
  fail "ALLOW_TEST_DELETIONS=1 应显式放行"

echo "==> 7. 跨文件拆分搬家（a 移 5 条同名用例到新建 b）通过无误报"
split_a="${sample}/src/features/demo/split-a.test.ts"
split_b="${sample}/src/features/demo/split-b.test.ts"
git -C "${sample}" checkout -q "${base_sha}" -- src/features/demo/sample.test.ts
git -C "${sample}" commit -q -m "restore sample"
write_cases "${split_a}" 1 10
git -C "${sample}" add "${split_a}"
git -C "${sample}" commit -q -m "add split-a"
split_base="$(git -C "${sample}" rev-parse HEAD)"
write_cases "${split_a}" 1 5
write_cases "${split_b}" 6 10
TEST_DELETION_ROOT="${sample}" node "${gate}" >/dev/null ||
  fail "工作区跨文件拆分搬家（未 git add）不应误报"
git -C "${sample}" add "${split_a}" "${split_b}"
git -C "${sample}" commit -q -m "split tests across files"
TEST_DELETION_ROOT="${sample}" node "${gate}" --from "${split_base}" >/dev/null ||
  fail "跨文件拆分搬家不应误报"

echo "==> 8. --from <ref> 模式下提交正文 Allow-Test-Deletions trailer 放行被点名文件"
trailer_a="${sample}/src/features/demo/trailer-a.test.ts"
trailer_b="${sample}/src/features/demo/trailer-b.test.ts"
write_cases "${trailer_a}" 1 10
write_cases "${trailer_b}" 1 10
git -C "${sample}" add "${trailer_a}" "${trailer_b}"
git -C "${sample}" commit -q -m "add trailer targets"
trailer_base="$(git -C "${sample}" rev-parse HEAD)"
write_cases "${trailer_a}" 1 2
git -C "${sample}" add "${trailer_a}"
git -C "${sample}" commit -q -m "refactor: trim trailer-a" -m "Allow-Test-Deletions: src/features/demo/trailer-a.test.ts (behavior migrated to component tests)"
trailer_out="$(TEST_DELETION_ROOT="${sample}" node "${gate}" --from "${trailer_base}" 2>&1)" ||
  fail "精确 Allow-Test-Deletions trailer 应放行 trailer-a：${trailer_out}"
if [[ "${trailer_out}" != *"已由提交 trailer 审计放行：src/features/demo/trailer-a.test.ts"* ]] ||
   [[ "${trailer_out}" != *"behavior migrated to component tests"* ]]; then
  fail "放行输出应包含审计文件与原因：${trailer_out}"
fi

echo "==> 9. 同范围未声明测试文件批量删减仍被拦截"
write_cases "${trailer_b}" 1 2
git -C "${sample}" add "${trailer_b}"
git -C "${sample}" commit -q -m "trim trailer-b without trailer"
set +e
unlisted_out="$(TEST_DELETION_ROOT="${sample}" node "${gate}" --from "${trailer_base}" 2>&1)"
unlisted_rc=$?
set -e
if (( unlisted_rc == 0 )); then
  fail "未声明文件 trailer-b 仍应失败拦截"
fi
if [[ "${unlisted_out}" != *"trailer-b.test.ts"* ]]; then
  fail "报错应点名未声明的 trailer-b.test.ts：${unlisted_out}"
fi

echo "==> 10. 通配符 * 或缺少原因的 Allow-Test-Deletions trailer 不放行"
bad_base="$(git -C "${sample}" rev-parse HEAD)"
bad_wild="${sample}/src/features/demo/bad-wild.test.ts"
bad_empty="${sample}/src/features/demo/bad-empty.test.ts"
bad_nontest="${sample}/src/features/demo/bad-nontest.test.ts"
write_cases "${bad_wild}" 1 10
write_cases "${bad_empty}" 1 10
write_cases "${bad_nontest}" 1 10
git -C "${sample}" add "${bad_wild}" "${bad_empty}" "${bad_nontest}"
git -C "${sample}" commit -q -m "add invalid trailer test fixtures"
invalid_base="$(git -C "${sample}" rev-parse HEAD)"
write_cases "${bad_wild}" 1 2
write_cases "${bad_empty}" 1 2
write_cases "${bad_nontest}" 1 2
git -C "${sample}" add "${bad_wild}" "${bad_empty}" "${bad_nontest}"
git -C "${sample}" commit -q -m "invalid trailers" \
  -m "Allow-Test-Deletions: src/features/demo/*.test.ts (wildcard)" \
  -m "Allow-Test-Deletions: src/features/demo/bad-empty.test.ts (   )" \
  -m "Allow-Test-Deletions: src/features/demo/plain.ts (not a test file)"
if TEST_DELETION_ROOT="${sample}" node "${gate}" --from "${invalid_base}" >/dev/null 2>&1; then
  fail "通配符、空原因或非测试路径 trailer 均不应放行"
fi

echo "==> 11. 后续新提交补齐 Allow-Test-Deletions trailer 可放行整段 <base>..HEAD"
printf 'note\n' >"${sample}/README.md"
git -C "${sample}" add README.md
git -C "${sample}" commit -q -m "chore: supplement test deletion trailers" \
  -m "Allow-Test-Deletions: src/features/demo/bad-wild.test.ts (deleted deprecated suite)" \
  -m "Allow-Test-Deletions: src/features/demo/bad-empty.test.ts (merged into integration spec)" \
  -m "Allow-Test-Deletions: src/features/demo/bad-nontest.test.ts (replaced by e2e contract)"
followup_out="$(TEST_DELETION_ROOT="${sample}" node "${gate}" --from "${invalid_base}" 2>&1)" ||
  fail "后续新提交补齐精确 trailer 后应放行整段 diff：${followup_out}"
if [[ "${followup_out}" != *"已由提交 trailer 审计放行：src/features/demo/bad-wild.test.ts"* ]] ||
   [[ "${followup_out}" != *"merged into integration spec"* ]]; then
  fail "后续补齐 trailer 放行日志不完整：${followup_out}"
fi

echo "PASS: test case deletions gate"
