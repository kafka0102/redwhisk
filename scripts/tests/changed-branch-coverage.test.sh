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

echo "==> 显式 --files/--tests 支持逗号分隔且不存在路径报错退出 1"
set +e
missing_file_out="$(CBC_ROOT="${tmp_dir}" bash "${script}" --files src/does-not-exist.ts 2>&1)"
missing_file_rc=$?
set -e
[[ "${missing_file_rc}" == "1" ]] || fail "--files 不存在路径应退出 1，实际 ${missing_file_rc}：${missing_file_out}"
grep -Fq '不存在' <<<"${missing_file_out}" || fail "缺少不存在路径错误提示：${missing_file_out}"

set +e
non_prod_out="$(CBC_ROOT="${tmp_dir}" bash "${script}" --files src/features/caller/cross-helper.test.ts 2>&1)"
non_prod_rc=$?
set -e
[[ "${non_prod_rc}" == "1" ]] || fail "--files 仅含非生产文件应退出 1，实际 ${non_prod_rc}：${non_prod_out}"

set +e
missing_test_out="$(
  CBC_ROOT="${tmp_dir}" bash "${script}" --files src/shared/demo/cross-helper.ts --tests src/missing.test.ts 2>&1
)"
missing_test_rc=$?
set -e
[[ "${missing_test_rc}" == "1" ]] || fail "--tests 不存在路径应退出 1，实际 ${missing_test_rc}：${missing_test_out}"

csv_out="$(
  PATH="${tmp_dir}/bin:${PATH}" CBC_ROOT="${tmp_dir}" \
    bash "${script}" --files src/shared/demo/cross-helper.ts,src/orphan/no-test-here.ts --tests src/features/caller/cross-helper.test.ts 2>&1
)" || fail "逗号分隔 --files 应正常执行，实际失败：${csv_out}"
grep -Fq 'src/features/caller/cross-helper.test.ts' <<<"${csv_out}" ||
  fail "逗号分隔未传给 vitest：${csv_out}"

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

echo "==> 真实 Vitest 契约：新增未覆盖分支阻断、ALLOW_UNCOVERED_BRANCHES 放行、补齐通过与存量旧行豁免"
vitest_repo="${tmp_dir}/vitest-repo"
mkdir -p "${vitest_repo}/src/demo" "${vitest_repo}/node_modules" "${vitest_repo}/bin"
ln -s "${repo_root}/node_modules/vitest" "${vitest_repo}/node_modules/vitest"
ln -s "${repo_root}/node_modules/@vitest" "${vitest_repo}/node_modules/@vitest"
ln -s "${repo_root}/node_modules/vite" "${vitest_repo}/node_modules/vite"
cat >"${vitest_repo}/bin/pnpm" <<SH
#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" == "exec" ]]; then
  cmd="\$2"
  shift 2
  exec "${repo_root}/node_modules/.bin/\${cmd}" "\$@"
fi
echo "unexpected pnpm subcommand: \$*" >&2
exit 2
SH
chmod +x "${vitest_repo}/bin/pnpm"
cat >"${vitest_repo}/package.json" <<'JSON'
{
  "name": "tmp-cbc-test",
  "private": true,
  "type": "module"
}
JSON
cat >"${vitest_repo}/vitest.config.ts" <<'TS'
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
  },
});
TS
cat >"${vitest_repo}/src/demo/legacy.ts" <<'TS'
export function legacyFn(flag: boolean): string {
  if (flag) {
    return "yes";
  }
  return "no";
}
TS
cat >"${vitest_repo}/src/demo/legacy.test.ts" <<'TS'
import { describe, expect, it } from "vitest";
import { legacyFn } from "./legacy";

describe("legacyFn", () => {
  it("covers true branch only", () => {
    expect(legacyFn(true)).toBe("yes");
  });
});
TS
git -C "${vitest_repo}" init -q
git -C "${vitest_repo}" config user.email "test@example.com"
git -C "${vitest_repo}" config user.name "Test"
git -C "${vitest_repo}" add package.json vitest.config.ts src/demo/legacy.ts src/demo/legacy.test.ts
git -C "${vitest_repo}" commit -q -m "base with uncovered legacy branch"

cat >"${vitest_repo}/src/demo/calc.ts" <<'TS'
export function pickMode(flag: boolean, fallback?: string): string {
  if (flag) {
    return "primary";
  }
  return fallback || "default";
}
TS
cat >"${vitest_repo}/src/demo/calc.test.ts" <<'TS'
import { describe, expect, it } from "vitest";
import { pickMode } from "./calc";

describe("pickMode", () => {
  it("covers primary branch only", () => {
    expect(pickMode(true)).toBe("primary");
  });
});
TS

set +e
uncovered_out="$(
  PATH="${vitest_repo}/bin:${PATH}" CBC_ROOT="${vitest_repo}" \
    bash "${script}" 2>&1
)"
uncovered_rc=$?
set -e
[[ "${uncovered_rc}" == "1" ]] ||
  fail "新增含未覆盖分支应退出 1，实际为 ${uncovered_rc}：${uncovered_out}"
grep -Fq 'src/demo/calc.ts:' <<<"${uncovered_out}" ||
  fail "阻断输出缺少精确文件路径与行号：${uncovered_out}"
grep -Fq 'bash scripts/check-changed-branch-coverage.sh --files src/demo/calc.ts --tests src/demo/calc.test.ts' <<<"${uncovered_out}" ||
  fail "阻断输出缺少单文件窄口径快检示例：${uncovered_out}"

allow_uncov_out="$(
  PATH="${vitest_repo}/bin:${PATH}" ALLOW_UNCOVERED_BRANCHES=1 CBC_ROOT="${vitest_repo}" \
    bash "${script}" 2>&1
)" || fail "ALLOW_UNCOVERED_BRANCHES=1 应放行退出 0，实际失败：${allow_uncov_out}"
grep -Fq 'ALLOW_UNCOVERED_BRANCHES=1' <<<"${allow_uncov_out}" ||
  fail "放行输出缺少 ALLOW_UNCOVERED_BRANCHES 提示：${allow_uncov_out}"

set +e
files_uncovered_out="$(
  PATH="${vitest_repo}/bin:${PATH}" CBC_ROOT="${vitest_repo}" \
    bash "${script}" --files src/demo/calc.ts --tests src/demo/calc.test.ts 2>&1
)"
files_uncovered_rc=$?
set -e
[[ "${files_uncovered_rc}" == "1" ]] ||
  fail "--files 模式遇未跟踪文件未覆盖分支应退出 1，实际为 ${files_uncovered_rc}：${files_uncovered_out}"
grep -Fq 'src/demo/calc.ts:' <<<"${files_uncovered_out}" ||
  fail "--files 模式阻断输出缺少精确文件路径与行号：${files_uncovered_out}"

files_allow_out="$(
  PATH="${vitest_repo}/bin:${PATH}" ALLOW_UNCOVERED_BRANCHES=1 CBC_ROOT="${vitest_repo}" \
    bash "${script}" --files src/demo/calc.ts --tests src/demo/calc.test.ts 2>&1
)" || fail "--files 模式 ALLOW_UNCOVERED_BRANCHES=1 应放行退出 0，实际失败：${files_allow_out}"

cat >"${vitest_repo}/src/demo/calc.test.ts" <<'TS'
import { describe, expect, it } from "vitest";
import { pickMode } from "./calc";

describe("pickMode", () => {
  it("covers all branches", () => {
    expect(pickMode(true)).toBe("primary");
    expect(pickMode(false, "custom")).toBe("custom");
    expect(pickMode(false)).toBe("default");
  });
});
TS

pass_out="$(
  PATH="${vitest_repo}/bin:${PATH}" CBC_ROOT="${vitest_repo}" \
    bash "${script}" 2>&1
)" || fail "补齐全部新增分支后应通过退出 0，实际失败：${pass_out}"
grep -Fq '0 条未覆盖分支' <<<"${pass_out}" ||
  fail "补齐测试后输出缺少 0 条未覆盖分支确认：${pass_out}"
grep -Fq 'V8 0 未覆盖分支不验证' <<<"${pass_out}" ||
  fail "通过输出缺少 V8 隔离反例核对提示：${pass_out}"

files_pass_out="$(
  PATH="${vitest_repo}/bin:${PATH}" CBC_ROOT="${vitest_repo}" \
    bash "${script}" --files src/demo/calc.ts --tests src/demo/calc.test.ts 2>&1
)" || fail "补齐全部新增分支后 --files 应通过退出 0，实际失败：${files_pass_out}"
grep -Fq '0 条未覆盖分支' <<<"${files_pass_out}" ||
  fail "补齐测试后 --files 输出缺少 0 条未覆盖分支确认：${files_pass_out}"

git -C "${vitest_repo}" add src/demo/calc.ts src/demo/calc.test.ts
git -C "${vitest_repo}" commit -q -m "add calc"

cat >>"${vitest_repo}/src/demo/legacy.ts" <<'TS'

export function addedSwitch(n: number): number {
  return n > 0 ? 1 : 0;
}
TS
cat >"${vitest_repo}/src/demo/legacy.test.ts" <<'TS'
import { describe, expect, it } from "vitest";
import { addedSwitch, legacyFn } from "./legacy";

describe("legacy + addedSwitch partial", () => {
  it("covers true legacy branch and positive addedSwitch only", () => {
    expect(legacyFn(true)).toBe("yes");
    expect(addedSwitch(1)).toBe(1);
  });
});
TS

set +e
legacy_files_fail_out="$(
  PATH="${vitest_repo}/bin:${PATH}" CBC_ROOT="${vitest_repo}" \
    bash "${script}" --files src/demo/legacy.ts --tests src/demo/legacy.test.ts 2>&1
)"
legacy_files_fail_rc=$?
set -e
[[ "${legacy_files_fail_rc}" == "1" ]] ||
  fail "--files 在既有文件新增行有未覆盖分支时应退出 1，实际为 ${legacy_files_fail_rc}：${legacy_files_fail_out}"
grep -Fq 'src/demo/legacy.ts:9' <<<"${legacy_files_fail_out}" ||
  fail "--files 应精确报告新增未覆盖行 src/demo/legacy.ts:9：${legacy_files_fail_out}"
if grep -Fq 'src/demo/legacy.ts:3' <<<"${legacy_files_fail_out}"; then
  fail "--files 不应误报存量旧未覆盖行 src/demo/legacy.ts:3：${legacy_files_fail_out}"
fi

cat >"${vitest_repo}/src/demo/legacy.test.ts" <<'TS'
import { describe, expect, it } from "vitest";
import { addedSwitch, legacyFn } from "./legacy";

describe("legacy + addedSwitch", () => {
  it("covers true legacy branch and both new branches", () => {
    expect(legacyFn(true)).toBe("yes");
    expect(addedSwitch(1)).toBe(1);
    expect(addedSwitch(0)).toBe(0);
  });
});
TS

ran_tests_file="${tmp_dir}/cbc-ran-tests.txt"
legacy_ok_out="$(
  PATH="${vitest_repo}/bin:${PATH}" CBC_ROOT="${vitest_repo}" CBC_RAN_TESTS_FILE="${ran_tests_file}" \
    bash "${script}" 2>&1
)" || fail "存量未覆盖旧行不应误杀本次新增行全覆盖的改动：${legacy_ok_out}"
grep -Fq '0 条未覆盖分支' <<<"${legacy_ok_out}" ||
  fail "存量旧行豁免校验输出缺少 0 条未覆盖分支：${legacy_ok_out}"
grep -Fxq -- 'src/demo/legacy.test.ts' "${ran_tests_file}" ||
  fail "传入 CBC_RAN_TESTS_FILE 且通过时应记录已运行测试路径：$(cat "${ran_tests_file}")"

git -C "${vitest_repo}" add src/demo/legacy.ts src/demo/legacy.test.ts
git -C "${vitest_repo}" commit -q -m "commit legacy changes"

from_files_a="$(
  PATH="${vitest_repo}/bin:${PATH}" CBC_ROOT="${vitest_repo}" \
    bash "${script}" --from HEAD~1 --files src/demo/legacy.ts --tests src/demo/legacy.test.ts 2>&1
)" || fail "--from HEAD~1 --files 组合应通过：${from_files_a}"
grep -Fq '0 条未覆盖分支' <<<"${from_files_a}" ||
  fail "--from --files 组合缺少 0 条未覆盖分支输出：${from_files_a}"

from_files_b="$(
  PATH="${vitest_repo}/bin:${PATH}" CBC_ROOT="${vitest_repo}" \
    bash "${script}" --files src/demo/legacy.ts --from HEAD~1 --tests src/demo/legacy.test.ts 2>&1
)" || fail "--files --from HEAD~1 组合（任意顺序）应通过：${from_files_b}"
grep -Fq '0 条未覆盖分支' <<<"${from_files_b}" ||
  fail "--files --from 组合缺少 0 条未覆盖分支输出：${from_files_b}"
skipped_ran_file="${tmp_dir}/cbc-skipped-tests.txt"
PATH="${vitest_repo}/bin:${PATH}" CBC_ROOT="${vitest_repo}" CBC_RAN_TESTS_FILE="${skipped_ran_file}" \
  bash "${script}" >/dev/null || fail "无生产改动时跳过覆盖率校验应退出 0"
if [[ -e "${skipped_ran_file}" ]]; then
  fail "未运行 Vitest 跳过时不应写入 CBC_RAN_TESTS_FILE"
fi

if [[ -e "${repo_root}/coverage" || -e "${vitest_repo}/coverage" ]]; then
  fail "临时 coverage 报告目录不得落盘到仓库 coverage/"
fi

echo "PASS: 改动文件分支覆盖率自检脚本符合预期"
