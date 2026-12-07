#!/usr/bin/env bash
# 契约测试：check-changed-branch-coverage.sh 参数校验、无测试映射提示及 Vitest 4 text 分支覆盖率输出。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "${repo_root}"

script="${repo_root}/scripts/check-changed-branch-coverage.sh"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

echo "==> --help 输出用法并退出 0"
help_out="$(bash "${script}" --help)"
grep -Fq 'check-changed-branch-coverage.sh' <<<"${help_out}" ||
  fail "--help 输出缺少脚本名"

echo "==> 有改动生产文件但未匹配到单测时退出 1 并提示 --tests"
mkdir -p "${tmp_dir}/src/orphan"
printf 'export const orphan = () => 1;\n' >"${tmp_dir}/src/orphan/no-test-here.ts"
set +e
no_test_out="$(CBC_ROOT="${tmp_dir}" bash "${script}" --files src/orphan/no-test-here.ts 2>&1)"
no_test_rc=$?
set -e
[[ "${no_test_rc}" == "1" ]] || fail "无关联单测应退出 1，实际为 ${no_test_rc}：${no_test_out}"
grep -Fq -- '--tests' <<<"${no_test_out}" ||
  fail "无关联单测输出应提示 --tests：${no_test_out}"

echo "==> --allow-unmatched 在孤立生产文件上输出提示并退出 0"
allow_out="$(
  CBC_ROOT="${tmp_dir}" bash "${script}" --allow-unmatched --files src/orphan/no-test-here.ts 2>&1
)" || fail "--allow-unmatched 应退出 0，实际失败：${allow_out}"
grep -Fq 'pnpm test:coverage-changed' <<<"${allow_out}" ||
  fail "--allow-unmatched 提示应包含 pnpm test:coverage-changed：${allow_out}"
grep -Fq -- '--tests' <<<"${allow_out}" ||
  fail "--allow-unmatched 输出应提示 --tests：${allow_out}"

echo "==> 跨目录单测引用回退识别"
mkdir -p "${tmp_dir}/src/shared/demo" "${tmp_dir}/src/features/caller" "${tmp_dir}/bin"
printf 'export const crossHelper = () => 1;\n' >"${tmp_dir}/src/shared/demo/cross-helper.ts"
printf 'import { crossHelper } from "../../shared/demo/cross-helper";\nvoid crossHelper;\n' \
  >"${tmp_dir}/src/features/caller/cross-helper.test.ts"
cat >"${tmp_dir}/bin/pnpm" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*"
SH
chmod +x "${tmp_dir}/bin/pnpm"
git -C "${tmp_dir}" init -q
git -C "${tmp_dir}" config user.email "test@example.com"
git -C "${tmp_dir}" config user.name "Test"
git -C "${tmp_dir}" add src/features/caller/cross-helper.test.ts
fallback_out="$(
  PATH="${tmp_dir}/bin:${PATH}" CBC_ROOT="${tmp_dir}" \
    bash "${script}" --files src/shared/demo/cross-helper.ts 2>&1
)" || fail "跨目录回退应找到关联测试并调用 vitest，实际失败：${fallback_out}"
grep -Fq 'src/features/caller/cross-helper.test.ts' <<<"${fallback_out}" ||
  fail "跨目录回退未包含引用测试文件：${fallback_out}"

echo "==> 显式指定 --files 与 --tests 输出 text 分支覆盖率表且不写 coverage/"
rm -rf "${repo_root}/coverage"
cov_out="$(
  bash "${script}" --files src/components/ui/select.tsx --tests src/components/ui/select.test.tsx 2>&1
)" || fail "--files + --tests 应退出 0，实际失败：${cov_out}"
grep -Fq 'select.tsx' <<<"${cov_out}" ||
  fail "覆盖率输出缺少 select.tsx：${cov_out}"
grep -Fq '% Branch' <<<"${cov_out}" ||
  fail "覆盖率输出缺少 % Branch 列：${cov_out}"
grep -Fq 'Uncovered Line #s' <<<"${cov_out}" ||
  fail "覆盖率输出缺少 Uncovered Line #s 列：${cov_out}"
if [[ -e "${repo_root}/coverage" ]]; then
  fail "text reporter 不应产生 coverage/ 目录"
fi

echo "PASS: 改动文件分支覆盖率自检脚本符合预期"
