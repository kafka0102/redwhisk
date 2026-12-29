#!/usr/bin/env bash
# 契约测试：check-frontend-gates.sh 支持 --static-only/--changed-tests-only/--skip-browser/--from、参数冲突检测、改动分支覆盖率集成及 lint+typecheck 同轮合并汇报。
set -euo pipefail
unset REDWHISK_GATE_LOCK_FILE REDWHISK_GATE_LOCK_SCOPE

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source_script="${repo_root}/scripts/check-frontend-gates.sh"
tmp_dir="$(mktemp -d)"
extra_bg_pids=()
cleanup_fe_test() {
  local p
  for p in "${extra_bg_pids[@]+"${extra_bg_pids[@]}"}"; do
    kill -9 "${p}" 2>/dev/null || true
  done
  rm -rf "${tmp_dir}"
}
trap cleanup_fe_test EXIT

sample="${tmp_dir}/repo"
bin_dir="${tmp_dir}/bin"
calls_file="${tmp_dir}/calls.txt"
mkdir -p "${sample}/scripts" "${bin_dir}"

cp "${source_script}" "${sample}/scripts/check-frontend-gates.sh"
cp "${repo_root}/scripts/gate-runtime.sh" "${sample}/scripts/gate-runtime.sh"
chmod +x "${sample}/scripts/check-frontend-gates.sh" "${sample}/scripts/gate-runtime.sh"

# 桩化子门禁脚本
cat >"${sample}/scripts/check-frontend-file-size.sh" <<'SH'
#!/usr/bin/env bash
printf 'check-frontend-file-size %s\n' "$*" >>"${GATES_CALLS}"
SH
chmod +x "${sample}/scripts/check-frontend-file-size.sh"

cat >"${sample}/scripts/check-changed-branch-coverage.sh" <<'SH'
#!/usr/bin/env bash
printf 'check-changed-branch-coverage %s\n' "$*" >>"${GATES_CALLS}"
if [[ "${FAKE_COVERAGE_FAIL:-0}" == "1" ]]; then
  exit 1
fi
SH
chmod +x "${sample}/scripts/check-changed-branch-coverage.sh"

for mjs in check-test-case-deletions.mjs check-css-reduced-motion.mjs check-css-tokens.mjs check-css-shrink-chain.mjs check-frontend-suppressions.mjs check-unused-i18n-keys.mjs check-unused-exports.mjs check-diff-gate-checklist.mjs check-browser-test-contract.mjs check-eslint-exemptions.mjs check-doc-links.mjs check-frontend-feature-boundaries.mjs; do
  cat >"${sample}/scripts/${mjs}" <<JS
import fs from "node:fs";
fs.appendFileSync(process.env.GATES_CALLS, "${mjs} " + process.argv.slice(2).join(" ") + "\\n");
JS
done

# 桩化 pnpm（统一支持 JSON 报告输出、早退/假绿模拟与 ENTRY_CACHE 记录）
cat >"${bin_dir}/pnpm" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf 'pnpm %s\n' "$*" >>"${GATES_CALLS}"
if [[ "${1:-}" == "test" ]]; then
  printf 'ENTRY_CACHE=%s\n' "${REDWHISK_ENTRY_BUDGET_SUMMARY_FILE:-}" >>"${GATES_CALLS}"
  if [[ -n "${GATES_META_CAPTURE:-}" && -n "${REDWHISK_GATE_LOCK_FILE:-}" && -f "${REDWHISK_GATE_LOCK_FILE}.meta" ]]; then
    cp "${REDWHISK_GATE_LOCK_FILE}.meta" "${GATES_META_CAPTURE}"
  fi
fi
if [[ "${1:-}" == "lint" && "${FAKE_LINT_FAIL:-0}" == "1" ]]; then
  exit 1
fi
if [[ "${1:-}" == "exec" && "${2:-}" == "eslint" && "${FAKE_LINT_FAIL:-0}" == "1" ]]; then
  exit 1
fi
if [[ "${1:-}" == "typecheck" && "${FAKE_TYPECHECK_FAIL:-0}" == "1" ]]; then
  exit 2
fi
if [[ "${1:-}" == "exec" && "${2:-}" == "vitest" && "${3:-}" == "run" && "${FAKE_CHANGED_VITEST_FAIL:-0}" == "1" ]]; then
  exit 1
fi
if [[ "${1:-}" == "exec" && "${2:-}" == "vitest" && "${3:-}" == "related" && "${FAKE_RELATED_VITEST_FAIL:-0}" == "1" ]]; then
  exit 1
fi
if [[ "${1:-}" == "test:browser" && "${FAKE_BROWSER_FAIL:-0}" == "1" ]]; then
  exit 1
fi

is_vitest_unit=0
if [[ "${1:-}" == "test" ]]; then
  is_vitest_unit=1
elif [[ "${1:-}" == "exec" && "${2:-}" == "vitest" && ( "${3:-}" == "run" || "${3:-}" == "related" ) ]]; then
  is_vitest_unit=1
fi

if (( is_vitest_unit )); then
  report_file=""
  prev=""
  for arg in "$@"; do
    if [[ "${prev}" == "--outputFile" ]]; then
      report_file="${arg}"
      prev=""
      continue
    fi
    case "${arg}" in
      --outputFile=*)
        report_file="${arg#--outputFile=}"
        ;;
      --outputFile)
        prev="--outputFile"
        ;;
    esac
  done

  if [[ "${1:-}" == "test" && "${FAKE_VITEST_SILENT_ABORT:-0}" == "1" ]]; then
    printf '··xxx\n'
    exit 0
  fi
  if [[ "${1:-}" == "exec" && "${2:-}" == "vitest" && "${3:-}" == "run" && "${FAKE_VITEST_INCREMENTAL_SILENT_ABORT:-0}" == "1" ]]; then
    printf '··xxx\n'
    exit 0
  fi

  if [[ -n "${report_file}" ]]; then
    mkdir -p "$(dirname "${report_file}")"
    if [[ "${FAKE_VITEST_JSON_FAILED:-0}" == "1" ]]; then
      cat >"${report_file}" <<'JSON'
{"success":false,"numTotalTestSuites":1,"numPassedTestSuites":0,"numFailedTestSuites":1,"numTotalTests":3,"numPassedTests":0,"numFailedTests":3,"testResults":[{"name":"fake.test.ts","status":"failed"}]}
JSON
      exit 0
    fi
    unit_count=1
    if [[ "${1:-}" == "test" && "${FAKE_VITEST_SHORT_FILES:-0}" != "1" && -n "${GATES_SAMPLE_ROOT:-}" && -d "${GATES_SAMPLE_ROOT}/src" ]]; then
      found="$(find "${GATES_SAMPLE_ROOT}/src" -type f \( -name '*.test.ts' -o -name '*.test.tsx' -o -name '*.spec.ts' -o -name '*.spec.tsx' \) ! -name '*.browser.test.*' ! -name '*.browser.spec.*' 2>/dev/null | wc -l | tr -d '[:space:]')"
      if [[ "${found}" =~ ^[1-9][0-9]*$ ]]; then
        unit_count="${found}"
      fi
    fi
    node - "${report_file}" "${unit_count}" <<'NODE'
import fs from "node:fs";
const [outPath, countRaw] = process.argv.slice(2);
const count = Number.parseInt(countRaw, 10) || 1;
const testResults = Array.from({ length: count }, (_, idx) => ({
  name: `fake-${idx + 1}.test.ts`,
  status: "passed",
}));
fs.writeFileSync(
  outPath,
  JSON.stringify({
    success: true,
    numTotalTestSuites: count,
    numPassedTestSuites: count,
    numFailedTestSuites: 0,
    numTotalTests: count,
    numPassedTests: count,
    numFailedTests: 0,
    testResults,
  }),
);
NODE
  fi
fi
SH
chmod +x "${bin_dir}/pnpm"
export GATES_SAMPLE_ROOT="${sample}"

git -C "${sample}" init -q
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"
printf '%s\n' "init" >"${sample}/README.md"
git -C "${sample}" add README.md scripts
git -C "${sample}" commit -q -m "init"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

echo "==> --static-only 跑第 1–4d 项并跳过 pnpm test / browser / build"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --static-only 2>&1
)" || fail "--static-only 应通过: ${output}"
grep -Fq -- 'pnpm format' "${calls_file}" || fail "缺少 pnpm format"
grep -Fq -- 'pnpm lint' "${calls_file}" || fail "缺少 pnpm lint"
grep -Fq -- 'pnpm typecheck' "${calls_file}" || fail "缺少 pnpm typecheck"
grep -Fq -- 'check-frontend-file-size' "${calls_file}" || fail "缺少 file-size 检查"
grep -Fq -- 'check-css-shrink-chain.mjs' "${calls_file}" || fail "缺少 check-css-shrink-chain.mjs 检查"
grep -Fq -- 'check-frontend-suppressions.mjs' "${calls_file}" || fail "缺少 suppressions 检查"
grep -Fq -- 'check-unused-i18n-keys.mjs' "${calls_file}" || fail "缺少 unused-i18n-keys 检查"
grep -Fq -- 'check-unused-exports.mjs' "${calls_file}" || fail "缺少 unused-exports 检查"
grep -Fqx -- 'check-diff-gate-checklist.mjs --scope frontend --fail-on-stacking' "${calls_file}" ||
  fail "缺少 check-diff-gate-checklist.mjs --scope frontend --fail-on-stacking"
grep -Fqx -- 'check-browser-test-contract.mjs ' "${calls_file}" || grep -Fqx -- 'check-browser-test-contract.mjs' "${calls_file}" ||
  fail "缺少 check-browser-test-contract.mjs"
grep -Fqx -- 'check-eslint-exemptions.mjs ' "${calls_file}" || grep -Fqx -- 'check-eslint-exemptions.mjs' "${calls_file}" ||
  fail "缺少 check-eslint-exemptions.mjs"
if grep -Fq -- 'pnpm test' "${calls_file}"; then
  fail "--static-only 不应执行 pnpm test"
fi
if grep -Fq -- 'check-changed-branch-coverage' "${calls_file}"; then
  fail "--static-only 不应执行 check-changed-branch-coverage"
fi
if grep -Fq -- 'pnpm build' "${calls_file}"; then
  fail "--static-only 不应执行 pnpm build"
fi

echo "==> 默认模式先前置执行 check-changed-branch-coverage --allow-unmatched，再调用 pnpm test"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" 2>&1
)" || fail "默认模式应通过：${output}"
grep -Fq -- 'pnpm test' "${calls_file}" || fail "默认模式应执行 pnpm test"
grep -Fq -- 'check-changed-branch-coverage --allow-unmatched' "${calls_file}" ||
  fail "默认模式应调用 check-changed-branch-coverage --allow-unmatched"
cov_line="$(grep -Fn -m1 -- 'check-changed-branch-coverage --allow-unmatched' "${calls_file}" | cut -d: -f1)"
test_line="$(grep -Fn -m1 -- 'pnpm test' "${calls_file}" | cut -d: -f1)"
(( cov_line < test_line )) ||
  fail "分支覆盖率校验应前置在 pnpm test 之前（cov_line=${cov_line}, test_line=${test_line}）"

echo "==> 前置分支覆盖率校验失败时立即退出，不执行耗时的全量 pnpm test"
: >"${calls_file}"
if output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" FAKE_COVERAGE_FAIL=1 \
    bash "${sample}/scripts/check-frontend-gates.sh" 2>&1
)"; then
  fail "分支覆盖率校验失败时应退出非 0"
fi
grep -Fq -- 'check-changed-branch-coverage --allow-unmatched' "${calls_file}" ||
  fail "失败用例应已执行 check-changed-branch-coverage"
if grep -Fq -- 'pnpm test' "${calls_file}"; then
  fail "前置覆盖率校验失败后不应继续执行全量 pnpm test"
fi

echo "==> --from HEAD 模式将 --from 透传给覆盖率自检"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --from HEAD 2>&1
)" || fail "--from HEAD 模式应通过：${output}"
grep -Fq -- 'check-changed-branch-coverage --allow-unmatched --from HEAD' "${calls_file}" ||
  fail "--from HEAD 应透传 --from HEAD 给 check-changed-branch-coverage"

echo "==> pnpm lint 失败时仍应执行 pnpm typecheck 后统一退出"
: >"${calls_file}"
if output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" FAKE_LINT_FAIL=1 \
    bash "${sample}/scripts/check-frontend-gates.sh" --static-only 2>&1
)"; then
  fail "lint 失败时整体应退出非 0"
fi
grep -Fq -- 'pnpm lint' "${calls_file}" || fail "应执行 pnpm lint"
grep -Fq -- 'pnpm typecheck' "${calls_file}" || fail "lint 失败后仍应执行 pnpm typecheck"
[[ "${output}" == *"lint_rc=1, typecheck_rc=0"* ]] || fail "缺少合并错误码摘要: ${output}"

echo "==> --static-only 与 --with-build / --with-browser / --skip-browser / --changed-tests-only 以及 --with-browser 与 --skip-browser 冲突应退出 2"
set +e
bash "${sample}/scripts/check-frontend-gates.sh" --static-only --with-build >/dev/null 2>&1
rc_build=$?
bash "${sample}/scripts/check-frontend-gates.sh" --static-only --with-browser >/dev/null 2>&1
rc_browser=$?
bash "${sample}/scripts/check-frontend-gates.sh" --static-only --skip-browser >/dev/null 2>&1
rc_static_skip=$?
bash "${sample}/scripts/check-frontend-gates.sh" --static-only --changed-tests-only >/dev/null 2>&1
rc_changed_tests=$?
bash "${sample}/scripts/check-frontend-gates.sh" --static-only --related-only >/dev/null 2>&1
rc_static_related=$?
bash "${sample}/scripts/check-frontend-gates.sh" --changed-tests-only --related-only >/dev/null 2>&1
rc_changed_related=$?
bash "${sample}/scripts/check-frontend-gates.sh" --print-stamp --related-only >/dev/null 2>&1
rc_print_related=$?
bash "${sample}/scripts/check-frontend-gates.sh" --with-browser --skip-browser >/dev/null 2>&1
rc_with_skip=$?
set -e
[[ "${rc_build}" == "2" ]] || fail "--static-only --with-build 应退出 2，实际为 ${rc_build}"
[[ "${rc_browser}" == "2" ]] || fail "--static-only --with-browser 应退出 2，实际为 ${rc_browser}"
[[ "${rc_static_skip}" == "2" ]] || fail "--static-only --skip-browser 应退出 2，实际为 ${rc_static_skip}"
[[ "${rc_changed_tests}" == "2" ]] || fail "--static-only --changed-tests-only 应退出 2，实际为 ${rc_changed_tests}"
[[ "${rc_static_related}" == "2" ]] || fail "--static-only --related-only 应退出 2，实际为 ${rc_static_related}"
[[ "${rc_changed_related}" == "2" ]] || fail "--changed-tests-only --related-only 应退出 2，实际为 ${rc_changed_related}"
[[ "${rc_print_related}" == "2" ]] || fail "--print-stamp --related-only 应退出 2，实际为 ${rc_print_related}"
[[ "${rc_with_skip}" == "2" ]] || fail "--with-browser --skip-browser 应退出 2，实际为 ${rc_with_skip}"

echo "==> 普通前端改动只跑 pnpm test 与分支覆盖率自检，不自动跑 test:browser 与 build"
mkdir -p "${sample}/src/assets/images"
printf '%s\n' "export const x = 1;" >"${sample}/src/demo.ts"
git -C "${sample}" add src/demo.ts
git -C "${sample}" commit -q -m "add demo ts"
printf '%s\n' "export const x = 2;" >"${sample}/src/demo.ts"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" 2>&1
)" || fail "普通改动门禁应通过: ${output}"
grep -Fq -- 'pnpm test --reporter=dot' "${calls_file}" || fail "普通改动缺少 pnpm test"
grep -Fq -- 'check-changed-branch-coverage --allow-unmatched' "${calls_file}" || fail "普通改动缺少分支覆盖率自检"
if grep -Fq -- 'pnpm test:browser' "${calls_file}"; then
  fail "普通改动不应自动触发 pnpm test:browser"
fi
if grep -Fq -- 'pnpm build' "${calls_file}"; then
  fail "普通改动不应自动触发 pnpm build"
fi

echo "==> --from <ref> 应透传至 check-changed-branch-coverage"
git -C "${sample}" add src/demo.ts
git -C "${sample}" commit -q -m "update demo ts"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --from HEAD~1 2>&1
)" || fail "--from HEAD~1 门禁应通过: ${output}"
grep -Fq -- 'check-changed-branch-coverage --allow-unmatched --from HEAD~1' "${calls_file}" || fail "--from HEAD~1 未透传至分支覆盖率脚本"

echo "==> 改动 src/assets/** 时自动追加 pnpm build"
printf '%s\n' "png" >"${sample}/src/assets/images/demo.png"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" 2>&1
)" || fail "资源改动门禁应通过: ${output}"
grep -Fq -- 'pnpm build' "${calls_file}" || fail "改动 src/assets/ 应自动追加 pnpm build"
rm -f "${sample}/src/assets/images/demo.png"

echo "==> 仅改动 *.browser.test.tsx 时自动增量运行变更文件；传入 --skip-browser 时跳过 test:browser"
printf '%s\n' "it('x', () => {});" >"${sample}/src/demo.browser.test.tsx"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" 2>&1
)" || fail "浏览器测试改动门禁应通过: ${output}"
grep -Fqx -- 'pnpm test:browser --reporter=dot src/demo.browser.test.tsx' "${calls_file}" ||
  fail "仅改动 *.browser.test.tsx 应自动增量运行变更测试：$(cat "${calls_file}")"

: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --skip-browser 2>&1
)" || fail "--skip-browser 门禁应通过: ${output}"
grep -Fq -- 'pnpm test --reporter=dot' "${calls_file}" || fail "--skip-browser 仍应执行 pnpm test"
if grep -Fq -- 'pnpm test:browser' "${calls_file}"; then
  fail "--skip-browser 不应执行 pnpm test:browser"
fi

echo "==> 命中自动触发文件时传入 --static-only 仍跳过 test / test:browser / build"
printf '%s\n' "png" >"${sample}/src/assets/images/demo.png"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --static-only 2>&1
)" || fail "--static-only 应通过: ${output}"
if grep -Eq '^pnpm (test|build)' "${calls_file}"; then
  fail "--static-only 不应执行 test / test:browser / build"
fi
rm -f "${sample}/src/assets/images/demo.png" "${sample}/src/demo.browser.test.tsx"
printf '%s\n' "export const x = 3;" >"${sample}/src/demo.ts"

echo "==> 仅改动 src/demo.ts 时走增量 prettier 与增量 eslint + feature boundary，不触发全仓 format/lint"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --static-only 2>&1
)" || fail "增量静态门禁应通过: ${output}"
grep -Fq -- 'pnpm exec prettier --write --log-level warn src/demo.ts' "${calls_file}" || fail "缺少增量 prettier"
grep -Fq -- 'pnpm exec eslint src/demo.ts' "${calls_file}" || fail "缺少增量 eslint"
grep -Fq -- 'check-frontend-feature-boundaries.mjs' "${calls_file}" || fail "缺少跨 feature 边界检查"
if grep -Fq -- 'pnpm format' "${calls_file}" || grep -Fq -- 'pnpm lint' "${calls_file}"; then
  fail "普通 src 改动不应触发全仓 pnpm format / pnpm lint"
fi

echo "==> 增量 eslint 失败时仍应执行 pnpm typecheck 并输出合并退出码"
: >"${calls_file}"
if output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" FAKE_LINT_FAIL=1 \
    bash "${sample}/scripts/check-frontend-gates.sh" --static-only 2>&1
)"; then
  fail "增量 eslint 失败时整体应退出非 0"
fi
grep -Fq -- 'pnpm exec eslint src/demo.ts' "${calls_file}" || fail "应执行增量 eslint"
grep -Fq -- 'pnpm typecheck' "${calls_file}" || fail "增量 eslint 失败后仍应执行 pnpm typecheck"
[[ "${output}" == *"lint_rc=1, typecheck_rc=0"* ]] || fail "缺少合并错误码摘要: ${output}"

echo "==> 删除已跟踪 src/deleted.ts 时不把不存在路径传给 prettier/eslint"
printf '%s\n' "export const d = 1;" >"${sample}/src/deleted.ts"
git -C "${sample}" add src/deleted.ts
git -C "${sample}" commit -q -m "add deleted ts"
rm -f "${sample}/src/deleted.ts"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --static-only 2>&1
)" || fail "存在已删除文件时门禁应通过: ${output}"
if grep -Fq -- 'src/deleted.ts' "${calls_file}"; then
  fail "不应将已删除文件路径传给 prettier/eslint"
fi
git -C "${sample}" checkout -- src/deleted.ts

echo "==> 改动 eslint.config.js 与 prettier.config.mjs 时回落全仓 pnpm format 与 pnpm lint"
printf '%s\n' "export default {};" >"${sample}/eslint.config.js"
printf '%s\n' "export default {};" >"${sample}/prettier.config.mjs"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --static-only 2>&1
)" || fail "工具链配置改动回落全仓门禁应通过: ${output}"
grep -Fq -- 'pnpm format' "${calls_file}" || fail "改动 prettier.config.mjs 应回落全仓 pnpm format"
grep -Fq -- 'pnpm lint' "${calls_file}" || fail "改动 eslint.config.js 应回落全仓 pnpm lint"

echo "==> --static-only 仅改文档或纯 DTO 快照时不打印源码变更提醒；改动其它 src/ 文件时打印"
git -C "${sample}" checkout -- src/demo.ts
rm -f "${sample}/eslint.config.js" "${sample}/prettier.config.mjs" "${sample}/src/assets/images/demo.png" "${sample}/src/demo.browser.test.tsx"
mkdir -p "${sample}/src/shared/commands/__parity__"
printf 'docs change\n' >"${sample}/README.md"
printf '{}\n' >"${sample}/src/shared/commands/__parity__/rust-dto-signatures.json"
non_src_out="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --static-only 2>&1
)" || fail "仅改文档与纯快照 --static-only 应通过: ${non_src_out}"
if [[ "${non_src_out}" == *"检测到前端源码/文案/测试变更"* ]]; then
  fail "仅改文档与纯 DTO 快照时不应打印源码变更提醒: ${non_src_out}"
fi

printf '%s\n' "export const x = 4;" >"${sample}/src/demo.ts"
src_out="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --static-only 2>&1
)" || fail "改动 src/ 时 --static-only 应通过: ${src_out}"
if [[ "${src_out}" != *"检测到前端源码/文案/测试变更"* ]]; then
  fail "改动 src/ 时 --static-only 应打印全量门禁补跑提醒: ${src_out}"
fi

echo "==> --changed-tests-only：纯单元测试改动仅跑变更测试且保留覆盖率检查"
git -C "${sample}" checkout -- README.md src/demo.ts
rm -rf "${sample}/src/shared/commands/__parity__"
mkdir -p "${sample}/src/test"
printf '%s\n' "it('base', () => {});" >"${sample}/src/demo.test.ts"
printf '%s\n' "export const h = 1;" >"${sample}/src/test/helper.ts"
git -C "${sample}" add src/demo.test.ts src/test/helper.ts
git -C "${sample}" commit -q -m "add demo unit test and test helper"

printf '%s\n' "it('pure test edit', () => {});" >"${sample}/src/demo.test.ts"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --changed-tests-only 2>&1
)" || fail "纯单元测试 --changed-tests-only 应通过: ${output}"
grep -Eq '^pnpm exec vitest run --reporter=dot --reporter=json --outputFile=[^ ]+ src/demo\.test\.ts$' "${calls_file}" ||
  fail "纯单元测试改动应只跑变更测试文件: $(cat "${calls_file}")"
if grep -Eq '^pnpm test --reporter=dot' "${calls_file}"; then
  fail "纯单元测试 --changed-tests-only 不应跑全量 pnpm test"
fi
grep -Fq -- 'check-changed-branch-coverage --allow-unmatched' "${calls_file}" ||
  fail "--changed-tests-only 仍应调用 check-changed-branch-coverage"

echo "==> --changed-tests-only：生产代码变更且无全量指纹时自动回落全量并写入指纹"
rm -f "${sample}/.git/redwhisk-full-frontend-test-stamp"
printf '%s\n' "export const x = 5;" >"${sample}/src/demo.ts"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --changed-tests-only 2>&1
)" || fail "无指纹回落全量应通过: ${output}"
grep -Eq '^pnpm test --reporter=dot --reporter=json --outputFile=[^ ]+$' "${calls_file}" ||
  fail "无全量指纹时应回落 pnpm test"
[[ -f "${sample}/.git/redwhisk-full-frontend-test-stamp" ]] ||
  fail "回落全量通过后应写入非单元测试指纹"

echo "==> --changed-tests-only：非单元测试指纹命中时（仅改测试）走增量单测"
printf '%s\n' "it('pure test rework after full', () => {});" >"${sample}/src/demo.test.ts"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --changed-tests-only 2>&1
)" || fail "指纹命中走增量单测应通过: ${output}"
grep -Eq '^pnpm exec vitest run --reporter=dot --reporter=json --outputFile=[^ ]+ src/demo\.test\.ts$' "${calls_file}" ||
  fail "指纹命中时应只跑变更测试文件: $(cat "${calls_file}")"
if grep -Eq '^pnpm test --reporter=dot' "${calls_file}"; then
  fail "非单元测试指纹命中时不应重跑全量 pnpm test"
fi
grep -Fq -- 'check-changed-branch-coverage --allow-unmatched' "${calls_file}" ||
  fail "指纹命中时仍应执行 check-changed-branch-coverage"

echo "==> --changed-tests-only：生产文件内容变化导致指纹失效时回落全量"
printf '%s\n' "export const x = 6;" >"${sample}/src/demo.ts"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --changed-tests-only 2>&1
)" || fail "生产代码变更指纹失效回落应通过: ${output}"
grep -Eq '^pnpm test --reporter=dot --reporter=json --outputFile=[^ ]+$' "${calls_file}" ||
  fail "生产代码内容变更时应使指纹失效并回落 pnpm test"

echo "==> --changed-tests-only：共享测试夹具 src/test/ 变更使指纹失效并回落全量"
printf '%s\n' "export const h = 2;" >"${sample}/src/test/helper.ts"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --changed-tests-only 2>&1
)" || fail "共享夹具变更回落应通过: ${output}"
grep -Eq '^pnpm test --reporter=dot --reporter=json --outputFile=[^ ]+$' "${calls_file}" ||
  fail "src/test/ 夹具变更时不得误认纯单元测试，必须回落 pnpm test"

echo "==> --changed-tests-only：纯 *.browser.test.tsx 改动跳过全量 pnpm test 并仅跑增量/全量浏览器测试；生产+浏览器改动按指纹决策"
git -C "${sample}" checkout -- src/demo.ts src/demo.test.ts src/test/helper.ts
rm -f "${sample}/.git/redwhisk-full-frontend-test-stamp" "${sample}/.git/redwhisk-frontend-gate-stamp.json"
printf '%s\n' "it('browser only', () => {});" >"${sample}/src/demo.browser.test.tsx"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --changed-tests-only 2>&1
)" || fail "纯浏览器测试改动传 --changed-tests-only 应通过: ${output}"
if grep -Fq -- 'pnpm test --reporter=dot' "${calls_file}"; then
  fail "纯 *.browser.test.tsx 改动传 --changed-tests-only 时不应跑全量 pnpm test：$(cat "${calls_file}")"
fi
grep -Fqx -- 'pnpm test:browser --reporter=dot src/demo.browser.test.tsx' "${calls_file}" ||
  fail "纯 *.browser.test.tsx 改动应增量触发 pnpm test:browser：$(cat "${calls_file}")"

: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --changed-tests-only --with-browser 2>&1
)" || fail "纯浏览器测试改动传 --changed-tests-only --with-browser 应通过: ${output}"
if grep -Fq -- 'pnpm test --reporter=dot' "${calls_file}"; then
  fail "纯 *.browser.test.tsx 改动传 --changed-tests-only --with-browser 时不应跑全量 pnpm test：$(cat "${calls_file}")"
fi
grep -Fqx -- 'pnpm test:browser --reporter=dot' "${calls_file}" ||
  fail "传 --with-browser 时应运行全量 pnpm test:browser：$(cat "${calls_file}")"

printf '%s\n' "export const x = 8;" >"${sample}/src/demo.ts"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --changed-tests-only 2>&1
)" || fail "生产 + 浏览器测试改动且无指纹时回落全量应通过: ${output}"
grep -Eq '^pnpm test --reporter=dot --reporter=json --outputFile=[^ ]+$' "${calls_file}" ||
  fail "含生产改动且无指纹时 --changed-tests-only 应回落全量 pnpm test"

printf '%s\n' "it('browser only v2', () => {});" >"${sample}/src/demo.browser.test.tsx"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --changed-tests-only 2>&1
)" || fail "生产指纹命中后仅改浏览器测试应跳过全量单测: ${output}"
if grep -Fq -- 'pnpm test --reporter=dot' "${calls_file}"; then
  fail "生产指纹命中且仅新改浏览器测试时不应再跑全量 pnpm test：$(cat "${calls_file}")"
fi
grep -Fqx -- 'pnpm test:browser --reporter=dot src/demo.browser.test.tsx' "${calls_file}" ||
  fail "应增量运行 src/demo.browser.test.tsx：$(cat "${calls_file}")"
git -C "${sample}" checkout -- src/demo.ts

echo "==> 改动 Markdown 文档且传入 --from HEAD~1 时，透传 --from HEAD~1 给 check-doc-links.mjs"
rm -f "${sample}/src/demo.browser.test.tsx"

echo "==> 仅改动 src/shared/styles/*.css 或 src/app/app.css 时自动触发 pnpm test:browser；传 --skip-browser 时跳过"
mkdir -p "${sample}/src/shared/styles" "${sample}/src/app"
printf 'body { color: #111; }\n' >"${sample}/src/shared/styles/message-stream.css"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" 2>&1
)" || fail "共享样式改动门禁应通过: ${output}"
grep -Fqx -- 'pnpm test:browser --reporter=dot' "${calls_file}" ||
  fail "改动 src/shared/styles/*.css 应自动追加 pnpm test:browser：$(cat "${calls_file}")"

: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --skip-browser 2>&1
)" || fail "传 --skip-browser 跳过样式触发应通过: ${output}"
if grep -Fq -- 'pnpm test:browser' "${calls_file}"; then
  fail "传 --skip-browser 时不应执行 pnpm test:browser"
fi

rm -f "${sample}/src/shared/styles/message-stream.css"
printf 'body { margin: 0; }\n' >"${sample}/src/app/app.css"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" 2>&1
)" || fail "app.css 改动门禁应通过: ${output}"
grep -Fqx -- 'pnpm test:browser --reporter=dot' "${calls_file}" ||
  fail "改动 src/app/app.css 应自动追加 pnpm test:browser：$(cat "${calls_file}")"
rm -f "${sample}/src/app/app.css"

mkdir -p "${sample}/docs"
printf '# Base\n' >"${sample}/docs/note.md"
git -C "${sample}" add docs/note.md
git -C "${sample}" commit -q -m "add note doc"
printf '# Updated\n' >>"${sample}/docs/note.md"
git -C "${sample}" add docs/note.md
git -C "${sample}" commit -q -m "update note doc"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --static-only --from HEAD~1 2>&1
)" || fail "文档 --from HEAD~1 静态门禁应通过: ${output}"
grep -Fqx -- 'check-doc-links.mjs --from HEAD~1' "${calls_file}" ||
  fail "改动文档且传 --from HEAD~1 时应透传给 check-doc-links.mjs：$(cat "${calls_file}")"
grep -Fqx -- 'check-diff-gate-checklist.mjs --scope frontend --fail-on-stacking --from HEAD~1' "${calls_file}" ||
  fail "--from HEAD~1 应透传给 check-diff-gate-checklist.mjs：$(cat "${calls_file}")"
grep -Fqx -- 'check-eslint-exemptions.mjs --from HEAD~1' "${calls_file}" ||
  fail "--from HEAD~1 应透传给 check-eslint-exemptions.mjs：$(cat "${calls_file}")"

echo "==> 默认模式下存在变更单元测试时先快检，失败时不触发全量 pnpm test"
printf '%s\n' "it('fast fail target', () => {});" >"${sample}/src/demo.test.ts"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" 2>&1
)" || fail "默认模式前置增量快检应通过: ${output}"
fast_line="$(grep -nE '^pnpm exec vitest run --reporter=dot --reporter=json --outputFile=[^ ]+ src/demo\.test\.ts$' "${calls_file}" | cut -d: -f1)"
full_line="$(grep -nE '^pnpm test --reporter=dot --reporter=json --outputFile=[^ ]+$' "${calls_file}" | cut -d: -f1)"
[[ -n "${fast_line}" && -n "${full_line}" && "${fast_line}" -lt "${full_line}" ]] ||
  fail "默认模式应先跑增量 vitest 再跑全量 pnpm test：$(cat "${calls_file}")"

: >"${calls_file}"
if PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" FAKE_CHANGED_VITEST_FAIL=1 \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null 2>&1; then
  fail "前置增量 vitest 失败时应立即退出非 0"
fi
if grep -Fq -- 'pnpm test --reporter=dot' "${calls_file}"; then
  fail "前置增量 vitest 失败后不应再跑全量 pnpm test：$(cat "${calls_file}")"
fi
git -C "${sample}" checkout -- src/demo.test.ts

echo "==> --help 输出包含核心子门禁脚本路径与测试删减放行参数"
help_output="$(bash "${sample}/scripts/check-frontend-gates.sh" --help)"
for expected_token in \
  'scripts/check-test-case-deletions.mjs' \
  'scripts/check-unused-i18n-keys.mjs' \
  'scripts/check-unused-exports.mjs' \
  'scripts/check-diff-gate-checklist.mjs' \
  'scripts/check-eslint-exemptions.mjs' \
  'src/shared/styles/*.css' \
  'src/app/app.css' \
  'ALLOW_TEST_DELETIONS=1' \
  'Allow-Test-Deletions:' \
  '多槽并发信号量' \
  'REDWHISK_GATE_MAX_CONCURRENCY' \
  'REDWHISK_CARGO_BUILD_JOBS'; do
  [[ "${help_output}" == *"${expected_token}"* ]] ||
    fail "--help 缺少 ${expected_token}：${help_output}"
done

echo "==> 支持 --base 别名并在末尾汇总待锁门控摘要"
cat >"${sample}/scripts/check-diff-gate-checklist.mjs" <<'JS'
import fs from "node:fs";
fs.appendFileSync(process.env.GATES_CALLS, "check-diff-gate-checklist.mjs " + process.argv.slice(2).join(" ") + "\n");
console.log("  - src/demo.ts:1 -> [optional-default] flag = false");
JS
: >"${calls_file}"
base_out="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --static-only --base HEAD~1 2>&1
)" || fail "--base HEAD~1 应通过: ${base_out}"
grep -Fqx -- 'check-diff-gate-checklist.mjs --scope frontend --fail-on-stacking --from HEAD~1' "${calls_file}" ||
  fail "--base HEAD~1 应按 --from 透传：$(cat "${calls_file}")"
[[ "${base_out}" == *"待锁门控摘要（共 1 项"* ]] ||
  fail "末尾缺少前端待锁门控摘要：${base_out}"
[[ "${base_out}" == *"src/demo.ts:1 -> [optional-default] flag = false"* ]] ||
  fail "前端摘要缺少具体条目：${base_out}"

echo "==> pnpm typecheck 默认透传增量缓存参数并支持 REDWHISK_TYPECHECK_NO_INCREMENTAL=1 关闭"
sample_real="$(cd "${sample}" && pwd -P)"
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" --static-only >/dev/null ||
  fail "增量 typecheck 静态门禁应通过"
grep -Fq -- "pnpm typecheck --incremental --tsBuildInfoFile ${sample_real}/.git/redwhisk-tsc-typecheck.tsbuildinfo" "${calls_file}" ||
  fail "默认应启用 .git 内 tsc 增量缓存：$(cat "${calls_file}")"

: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" REDWHISK_TYPECHECK_NO_INCREMENTAL=1 \
  bash "${sample}/scripts/check-frontend-gates.sh" --static-only >/dev/null ||
  fail "关闭增量 typecheck 应通过"
grep -Fqx -- 'pnpm typecheck' "${calls_file}" ||
  fail "REDWHISK_TYPECHECK_NO_INCREMENTAL=1 时应退回裸 pnpm typecheck：$(cat "${calls_file}")"

echo "==> 第 5a 项覆盖率测试记录通过的单测文件时，第 5 前置快检跳过重复执行，未覆盖项仍快检"
printf '%s\n' "export const x = 7;" >"${sample}/src/demo.ts"
printf '%s\n' "it('a', () => {});" >"${sample}/src/demo.test.ts"
printf '%s\n' "it('b', () => {});" >"${sample}/src/other.test.ts"
cat >"${sample}/scripts/check-changed-branch-coverage.sh" <<'SH'
#!/usr/bin/env bash
printf 'check-changed-branch-coverage %s\n' "$*" >>"${GATES_CALLS}"
if [[ "${FAKE_COVERAGE_FAIL:-0}" == "1" ]]; then
  exit 1
fi
if [[ -n "${CBC_RAN_TESTS_FILE:-}" ]]; then
  printf '%s\n' "src/demo.test.ts" >"${CBC_RAN_TESTS_FILE}"
fi
SH
chmod +x "${sample}/scripts/check-changed-branch-coverage.sh"

: >"${calls_file}"
dedup_out="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" 2>&1
)" || fail "部分去重前置快检应通过：${dedup_out}"
if grep '^pnpm exec vitest run' "${calls_file}" | grep -Fq -- 'src/demo.test.ts'; then
  fail "第 5a 项已运行的 src/demo.test.ts 不应在第 5 前置快检重复执行：$(cat "${calls_file}")"
fi
grep -Eq '^pnpm exec vitest run --reporter=dot --reporter=json --outputFile=[^ ]+ src/other\.test\.ts$' "${calls_file}" ||
  fail "第 5a 项未涵盖的 src/other.test.ts 仍应执行前置快检：$(cat "${calls_file}")"

rm -f "${sample}/src/other.test.ts"
: >"${calls_file}"
skip_fast_out="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" 2>&1
)" || fail "全部覆盖时跳过前置快检应通过：${skip_fast_out}"
if grep -Fq -- 'pnpm exec vitest run' "${calls_file}"; then
  fail "全部变更单测已由第 5a 项覆盖时不应重复启动 vitest 快检：$(cat "${calls_file}")"
fi
[[ "${skip_fast_out}" == *"已在第 5a 项覆盖率校验中通过，跳过重复运行"* ]] ||
  fail "跳过第 5 前置快检时缺少提示日志：${skip_fast_out}"

echo "==> MAX_CONCURRENCY=1 持 frontend 重型锁时 --static-only 不阻塞，持 rust 重型锁时不阻塞 frontend，同域等待锁释放"
fe_lock_ready="${tmp_dir}/fe-lock.ready"
fe_lock_stop="${tmp_dir}/fe-lock.stop"
REDWHISK_GATE_MAX_CONCURRENCY=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "test-holder" "frontend"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${sample}/scripts/gate-runtime.sh" "${sample}" "${fe_lock_ready}" "${fe_lock_stop}" &
fe_holder_pid=$!
extra_bg_pids+=("${fe_holder_pid}")

for _ in $(seq 1 200); do
  [[ -f "${fe_lock_ready}" ]] && break
  sleep 0.05
done
[[ -f "${fe_lock_ready}" ]] || fail "前端锁持锁进程未就绪"

rust_other_ready="${tmp_dir}/fe-rust-other.ready"
rust_other_stop="${tmp_dir}/fe-rust-other.stop"
REDWHISK_GATE_MAX_CONCURRENCY=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "rust-holder" "rust"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${sample}/scripts/gate-runtime.sh" "${sample}" "${rust_other_ready}" "${rust_other_stop}" &
rust_other_pid=$!
extra_bg_pids+=("${rust_other_pid}")

for _ in $(seq 1 200); do
  [[ -f "${rust_other_ready}" ]] && break
  sleep 0.05
done
[[ -f "${rust_other_ready}" ]] || fail "Rust 并发持锁进程未就绪"

PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" REDWHISK_GATE_MAX_CONCURRENCY=1 \
  bash "${sample}/scripts/check-frontend-gates.sh" --static-only >/dev/null ||
  fail "持重型锁期间 --static-only 不应阻塞并应通过"

: >"${calls_file}"
set +e
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" FAKE_COVERAGE_FAIL=1 REDWHISK_GATE_MAX_CONCURRENCY=1 REDWHISK_GATE_LOCK_TIMEOUT_SECS=2 \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null 2>&1
fast_cov_fail_rc=$?
set -e
[[ "${fast_cov_fail_rc}" == "1" ]] ||
  fail "持重型锁期间第 5a 项覆盖率失败应立即退出 1（不得等待锁超时 124），实际为 ${fast_cov_fail_rc}"
grep -Fq -- 'check-changed-branch-coverage --allow-unmatched' "${calls_file}" ||
  fail "持锁期快失败场景应已运行 check-changed-branch-coverage"
if grep -Fq -- 'pnpm test' "${calls_file}"; then
  fail "持锁期第 5a 项失败后不应运行 pnpm test"
fi

set +e
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" REDWHISK_GATE_MAX_CONCURRENCY=1 REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 REDWHISK_GATE_LOCK_ON_TIMEOUT=fail \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null 2>&1
locked_rc=$?
set -e
: >"${fe_lock_stop}"
wait "${fe_holder_pid}"
[[ "${locked_rc}" == "124" ]] ||
  fail "MAX_CONCURRENCY=1 持同域 frontend 重型锁时完整前端门禁应进入等待锁（预期超时 124，实际 ${locked_rc}）"

: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" REDWHISK_GATE_MAX_CONCURRENCY=1 REDWHISK_GATE_LOCK_TIMEOUT_SECS=2 \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null ||
  fail "仅持有 rust 重型锁、释放 frontend 锁后，前端门禁不应被阻塞"
grep -Eq '^pnpm test --reporter=dot --reporter=json --outputFile=[^ ]+$' "${calls_file}" ||
  fail "释放 frontend 锁后即使 rust 仍持锁也应执行全量 pnpm test"
: >"${rust_other_stop}"
wait "${rust_other_pid}"

echo "==> MAX_CONCURRENCY=2 占 1 槽时不阻塞并发通过，占满 2 槽时阻塞超时 124（--static-only 与第 5a 项失败均不阻塞）"
fe_ms1_ready="${tmp_dir}/fe-ms1.ready"
fe_ms1_stop="${tmp_dir}/fe-ms1.stop"
fe_ms2_ready="${tmp_dir}/fe-ms2.ready"
fe_ms2_stop="${tmp_dir}/fe-ms2.stop"

REDWHISK_GATE_MAX_CONCURRENCY=2 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "ms-holder-1" "frontend"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${sample}/scripts/gate-runtime.sh" "${sample}" "${fe_ms1_ready}" "${fe_ms1_stop}" &
fe_ms1_pid=$!
extra_bg_pids+=("${fe_ms1_pid}")

for _ in $(seq 1 100); do
  [[ -f "${fe_ms1_ready}" ]] && break
  sleep 0.05
done
[[ -f "${fe_ms1_ready}" ]] || fail "多槽前端测试持锁进程 1 未就绪"

: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" REDWHISK_GATE_MAX_CONCURRENCY=2 REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.4 \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null ||
  fail "MAX_CONCURRENCY=2 仅占 1 槽时完整前端门禁应并发通过不阻塞"
grep -Eq '^pnpm test --reporter=dot --reporter=json --outputFile=[^ ]+$' "${calls_file}" ||
  fail "占 1 槽并发通过时应执行全量 pnpm test"

REDWHISK_GATE_MAX_CONCURRENCY=2 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "ms-holder-2" "frontend"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${sample}/scripts/gate-runtime.sh" "${sample}" "${fe_ms2_ready}" "${fe_ms2_stop}" &
fe_ms2_pid=$!
extra_bg_pids+=("${fe_ms2_pid}")

for _ in $(seq 1 100); do
  [[ -f "${fe_ms2_ready}" ]] && break
  sleep 0.05
done
[[ -f "${fe_ms2_ready}" ]] || fail "多槽前端测试持锁进程 2 未就绪"

PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" REDWHISK_GATE_MAX_CONCURRENCY=2 \
  bash "${sample}/scripts/check-frontend-gates.sh" --static-only >/dev/null ||
  fail "MAX_CONCURRENCY=2 占满 2 槽期间 --static-only 不应阻塞"

: >"${calls_file}"
set +e
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" FAKE_COVERAGE_FAIL=1 REDWHISK_GATE_MAX_CONCURRENCY=2 REDWHISK_GATE_LOCK_TIMEOUT_SECS=2 \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null 2>&1
ms_cov_fail_rc=$?
set -e
[[ "${ms_cov_fail_rc}" == "1" ]] ||
  fail "占满 2 槽期间第 5a 项覆盖率失败应立即退出 1，实际 ${ms_cov_fail_rc}"
if grep -Fq -- 'pnpm test' "${calls_file}"; then
  fail "占满 2 槽期间第 5a 项失败后不应运行 pnpm test"
fi

set +e
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" REDWHISK_GATE_MAX_CONCURRENCY=2 REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.35 REDWHISK_GATE_LOCK_ON_TIMEOUT=fail \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null 2>&1
ms_locked_rc=$?
set -e
[[ "${ms_locked_rc}" == "124" ]] ||
  fail "MAX_CONCURRENCY=2 占满 2 槽时完整前端门禁应超时 124，实际 ${ms_locked_rc}"

: >"${fe_ms2_stop}"
wait "${fe_ms2_pid}"

: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" REDWHISK_GATE_MAX_CONCURRENCY=2 REDWHISK_GATE_LOCK_TIMEOUT_SECS=1 \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null ||
  fail "释放第 2 槽后（仅剩 1 槽占用）完整前端门禁应并发通过"
grep -Eq '^pnpm test --reporter=dot --reporter=json --outputFile=[^ ]+$' "${calls_file}" ||
  fail "释放第 2 槽后应执行全量 pnpm test"

: >"${fe_ms1_stop}"
wait "${fe_ms1_pid}"

echo "==> 仅改 *.browser.test.tsx 且传入 --with-browser 时跑全量 pnpm test:browser；改 harness/config 触发全量；删除浏览器测试不传不存在路径"
git -C "${sample}" checkout -q -- src/
rm -f "${sample}/src/demo.browser.test.tsx"
printf '%s\n' "it('browser target', () => {});" >"${sample}/src/demo.browser.test.tsx"
git -C "${sample}" add src/demo.browser.test.tsx
git -C "${sample}" -c commit.gpgsign=false commit -q -m "add browser test"

printf '%s\n' "it('browser target updated', () => {});" >"${sample}/src/demo.browser.test.tsx"
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" --with-browser >/dev/null ||
  fail "--with-browser 全量门禁应通过"
grep -Fqx -- 'pnpm test:browser --reporter=dot' "${calls_file}" ||
  fail "传入 --with-browser 时即使仅改单个浏览器测试也应跑全量 pnpm test:browser：$(cat "${calls_file}")"

git -C "${sample}" checkout -q -- src/demo.browser.test.tsx
mkdir -p "${sample}/src/test"
printf '%s\n' "export const harness = 1;" >"${sample}/src/test/chrome-react-harness.ts"
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null ||
  fail "改动 chrome-react-harness.ts 应通过"
grep -Fqx -- 'pnpm test:browser --reporter=dot' "${calls_file}" ||
  fail "改动 src/test/chrome-react-harness.ts 应自动触发全量 pnpm test:browser：$(cat "${calls_file}")"
rm -f "${sample}/src/test/chrome-react-harness.ts"

printf '%s\n' "export default {};" >"${sample}/vitest.browser.config.ts"
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null ||
  fail "改动 vitest.browser.config.ts 应通过"
grep -Fqx -- 'pnpm test:browser --reporter=dot' "${calls_file}" ||
  fail "改动 vitest.browser.config.ts 应自动触发全量 pnpm test:browser：$(cat "${calls_file}")"
rm -f "${sample}/vitest.browser.config.ts"

rm -f "${sample}/src/demo.browser.test.tsx"
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null ||
  fail "仅删除 *.browser.test.tsx 时门禁应通过"
if grep -Fq -- 'pnpm test:browser' "${calls_file}"; then
  fail "删除 *.browser.test.tsx 且无样式/基础设施变更时不应传不存在路径给 pnpm test:browser：$(cat "${calls_file}")"
fi

echo "==> 改动 single-window 样式或 session-monitor-surface.css 均自动触发全量 pnpm test:browser"
mkdir -p "${sample}/src/app/single-window" "${sample}/src/features/agents/session-notifications"
printf '%s\n' ".sw-workbench { color: inherit; }" >"${sample}/src/app/single-window/single-window-workbench-styles.css"
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null ||
  fail "改动 single-window-workbench-styles.css 应通过"
grep -Fqx -- 'pnpm test:browser --reporter=dot' "${calls_file}" ||
  fail "改动 single-window-workbench-styles.css 应自动触发全量 pnpm test:browser：$(cat "${calls_file}")"
rm -f "${sample}/src/app/single-window/single-window-workbench-styles.css"

printf '%s\n' ".session-monitor-surface { background: transparent; }" >"${sample}/src/features/agents/session-notifications/session-monitor-surface.css"
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null ||
  fail "改动 session-monitor-surface.css 应通过"
grep -Fqx -- 'pnpm test:browser --reporter=dot' "${calls_file}" ||
  fail "改动 session-monitor-surface.css 应自动触发全量 pnpm test:browser：$(cat "${calls_file}")"
rm -f "${sample}/src/features/agents/session-notifications/session-monitor-surface.css"

echo "==> 传递引用中新增 lazy( 的生产组件触发受影响浏览器测试，未增 lazy( 的间接依赖不误触发"
mkdir -p "${sample}/src/features/demo"
cat >"${sample}/src/features/demo/panel.tsx" <<'TSX'
export function Panel() { return null; }
TSX
cat >"${sample}/src/features/demo/view.tsx" <<'TSX'
import { Panel } from "./panel";
export function View() { return <Panel />; }
TSX
cat >"${sample}/src/features/demo/drag.browser.test.tsx" <<'TSX'
import { View } from "./view";
export const x = View;
TSX
git -C "${sample}" add src/features/demo
git -C "${sample}" -c commit.gpgsign=false commit -q -m "add browser dep graph"

# 仅改间接依赖 panel.tsx（无 lazy/Suspense）-> 也应自动增量触发 drag.browser.test.tsx
cat >"${sample}/src/features/demo/panel.tsx" <<'TSX'
export function Panel() { return "updated"; }
TSX
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null ||
  fail "修改无 lazy 的间接依赖应通过"
grep -Fqx -- 'pnpm test:browser --reporter=dot src/features/demo/drag.browser.test.tsx' "${calls_file}" ||
  fail "无 lazy/Suspense 的静态传递依赖变更应自动增量触发受影响浏览器测试：$(cat "${calls_file}")"

# 修改图外无关生产文件 -> 不应误触发 drag.browser.test.tsx
git -C "${sample}" checkout -- src/features/demo/panel.tsx
mkdir -p "${sample}/src/features/unrelated"
cat >"${sample}/src/features/unrelated/foo.ts" <<'TS'
export const foo = 1;
TS
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null ||
  fail "修改依赖图外无关生产文件应通过"
if grep -Fq -- 'pnpm test:browser' "${calls_file}"; then
  fail "依赖图外无关生产文件变更不应误触发 browser 测试：$(cat "${calls_file}")"
fi
rm -rf "${sample}/src/features/unrelated"

# 在间接依赖 panel.tsx 新增 lazy( -> 同样自动增量触发 drag.browser.test.tsx
cat >"${sample}/src/features/demo/panel.tsx" <<'TSX'
import { lazy } from "react";
const LazySub = lazy(() => import("./sub"));
export function Panel() { return LazySub; }
TSX
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null ||
  fail "新增 lazy( 的传递依赖应通过"
grep -Fqx -- 'pnpm test:browser --reporter=dot src/features/demo/drag.browser.test.tsx' "${calls_file}" ||
  fail "新增 lazy( 的传递依赖应自动增量触发受影响浏览器测试：$(cat "${calls_file}")"

# 经动态 import() 懒加载的下游静态依赖变更 -> 应自动增量触发 drag.browser.test.tsx；typeof import() 类型查询不误触发
cat >"${sample}/src/features/demo/leaf.ts" <<'TS'
export const leaf = 1;
TS
cat >"${sample}/src/features/demo/lazy-child.tsx" <<'TSX'
import { leaf } from "./leaf";
export function LazyChild() { return leaf; }
TSX
cat >"${sample}/src/features/demo/type-only-dep.ts" <<'TS'
export type OnlyType = { id: number };
TS
cat >"${sample}/src/features/demo/view.tsx" <<'TSX'
import { lazy } from "react";
import { Panel } from "./panel";
const LazyChild = lazy(() => import("./lazy-child"));
export type T = typeof import("./type-only-dep");
export function View() { return <><Panel /><LazyChild /></>; }
TSX
git -C "${sample}" add src/features/demo
git -C "${sample}" -c commit.gpgsign=false commit -q -m "add dynamic import browser dep graph"

cat >"${sample}/src/features/demo/leaf.ts" <<'TS'
export const leaf = 2;
TS
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null ||
  fail "修改动态 import() 下游依赖应通过"
grep -Fqx -- 'pnpm test:browser --reporter=dot src/features/demo/drag.browser.test.tsx' "${calls_file}" ||
  fail "动态 import() 传递依赖变更应自动增量触发受影响浏览器测试：$(cat "${calls_file}")"
git -C "${sample}" checkout -- src/features/demo/leaf.ts

cat >"${sample}/src/features/demo/type-only-dep.ts" <<'TS'
export type OnlyType = { id: number; name: string };
TS
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null ||
  fail "修改 typeof import() 类型依赖应通过"
if grep -Fq -- 'pnpm test:browser' "${calls_file}"; then
  fail "typeof import() 类型查询不应误触发 browser 测试：$(cat "${calls_file}")"
fi
git -C "${sample}" checkout -- src/features/demo/type-only-dep.ts

git -C "${sample}" rm -rf -q src/features/demo
git -C "${sample}" -c commit.gpgsign=false commit -q -m "cleanup demo"

echo "==> print_pending_gate_summary 保留 index.html 与缩进子条件 [1/2]/[2/2]；REDWHISK_ENTRY_BUDGET_SUMMARY_FILE 透传并退出清理"
cat >"${sample}/scripts/check-diff-gate-checklist.mjs" <<'JS'
import fs from "node:fs";
fs.appendFileSync(process.env.GATES_CALLS, "check-diff-gate-checklist.mjs " + process.argv.slice(2).join(" ") + "\n");
console.log("diff 静态核对清单（共 1 项）:");
console.log("  - index.html:8 -> [compound-gate] a && b");
console.log("      [1/2] a");
console.log("      [2/2] b");
JS
: >"${calls_file}"
summary_out="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" 2>&1
)" || fail "带待锁清单运行门禁应通过：${summary_out}"
[[ "${summary_out}" == *"==> 待锁门控摘要（共 1 项"* ]] || fail "缺少待锁摘要头：${summary_out}"
[[ "${summary_out}" == *"- index.html:8 -> [compound-gate] a && b"* ]] || fail "摘要缺少 index.html 条目：${summary_out}"
[[ "${summary_out}" == *"[1/2] a"* && "${summary_out}" == *"[2/2] b"* ]] || fail "摘要缺少缩进子条件行：${summary_out}"
cache_path_line="$(grep -E '^ENTRY_CACHE=' "${calls_file}" | head -n1)"
cache_path="${cache_path_line#ENTRY_CACHE=}"
[[ -n "${cache_path}" ]] || fail "pnpm test 未收到 REDWHISK_ENTRY_BUDGET_SUMMARY_FILE"
if [[ -e "$(dirname "${cache_path}")" ]]; then
  fail "脚本退出后应自动清理临时缓存目录：${cache_path}"
fi

echo "==> 默认模式改动生产文件时在全量 pnpm test 之前执行 vitest related（失败即阻断），纯测试改动不误触发"
git -C "${sample}" checkout -- src/demo.ts src/demo.test.ts
printf '%s\n' "export const x = 8;" >"${sample}/src/demo.ts"
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null ||
  fail "改动生产文件触发 vitest related 快检应通过"
related_line="$(grep -nE '^pnpm exec vitest related --run --exclude \*\*/\*\.browser\.test\.tsx --exclude \.scratch/\*\* --passWithNoTests --reporter=dot --reporter=json --outputFile=[^ ]+ src/demo\.ts$' "${calls_file}" | cut -d: -f1)"
full_after_related_line="$(grep -nE '^pnpm test --reporter=dot --reporter=json --outputFile=[^ ]+$' "${calls_file}" | cut -d: -f1)"
[[ -n "${related_line}" && -n "${full_after_related_line}" && "${related_line}" -lt "${full_after_related_line}" ]] ||
  fail "改动生产文件应在全量 pnpm test 之前执行 vitest related：$(cat "${calls_file}")"

: >"${calls_file}"
if PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" FAKE_RELATED_VITEST_FAIL=1 \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null 2>&1; then
  fail "vitest related 失败时应立即退出非 0"
fi
if grep -Fq -- 'pnpm test --reporter=dot' "${calls_file}"; then
  fail "vitest related 失败后不应继续跑全量 pnpm test：$(cat "${calls_file}")"
fi

git -C "${sample}" checkout -- src/demo.ts
printf '%s\n' "it('pure test only', () => {});" >"${sample}/src/demo.test.ts"
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null ||
  fail "纯测试改动应通过"
if grep -Fq -- 'vitest related' "${calls_file}"; then
  fail "仅改动测试文件时不应调用 vitest related：$(cat "${calls_file}")"
fi
git -C "${sample}" checkout -- src/demo.test.ts

echo "==> 修改 main-entry-budget 引用路径时第 5 前置快检自动纳入 main-entry-budget.test.ts，未命中不误触发"
mkdir -p "${sample}/src/app" "${sample}/src/features/agents/session-workspace" "${sample}/src/features/other"
cat >"${sample}/src/app/main-entry-budget.test.ts" <<'TS'
const ref = "agents/session-workspace/session-workspace-tabs.tsx";
export { ref };
TS
printf '%s\n' "export const tabs = 1;" >"${sample}/src/features/agents/session-workspace/session-workspace-tabs.tsx"
printf '%s\n' "export const unrelated = 1;" >"${sample}/src/features/other/unrelated.ts"
git -C "${sample}" add src/app/main-entry-budget.test.ts src/features/agents/session-workspace/session-workspace-tabs.tsx src/features/other/unrelated.ts
git -C "${sample}" -c commit.gpgsign=false commit -q -m "add entry budget trigger sample"

printf '%s\n' "export const unrelated = 2;" >"${sample}/src/features/other/unrelated.ts"
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null ||
  fail "修改无关文件应正常通过"
if grep -Fq -- 'src/app/main-entry-budget.test.ts' "${calls_file}"; then
  fail "未命中 main-entry-budget 监控列表时不应误触发前置快检：$(cat "${calls_file}")"
fi

git -C "${sample}" checkout -- src/features/other/unrelated.ts
printf '%s\n' "export const tabs = 2;" >"${sample}/src/features/agents/session-workspace/session-workspace-tabs.tsx"
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null ||
  fail "修改受监控懒加载路径应通过"
grep -Eq '^pnpm exec vitest run --reporter=dot --reporter=json --outputFile=[^ ]+ src/app/main-entry-budget\.test\.ts$' "${calls_file}" ||
  fail "修改受监控路径时第 5 前置快检应自动执行 main-entry-budget.test.ts：$(cat "${calls_file}")"
budget_line="$(grep -nE '^pnpm exec vitest run --reporter=dot --reporter=json --outputFile=[^ ]+ src/app/main-entry-budget\.test\.ts$' "${calls_file}" | head -n1 | cut -d: -f1)"
full_test_line="$(grep -nE '^pnpm test --reporter=dot --reporter=json --outputFile=[^ ]+$' "${calls_file}" | head -n1 | cut -d: -f1)"
(( budget_line < full_test_line )) || fail "main-entry-budget 快检必须在全量 pnpm test 之前执行"

echo "==> --changed-tests-only 复用 CBC_RAN_TESTS_FILE 跳过第 5a 项已跑过的变更单元测试"
git -C "${sample}" checkout -- src/features/agents/session-workspace/session-workspace-tabs.tsx
printf '%s\n' "it('x', () => {});" >"${sample}/src/features/other/alpha.test.ts"
printf '%s\n' "it('y', () => {});" >"${sample}/src/features/other/beta.test.ts"

cat >"${sample}/scripts/check-changed-branch-coverage.sh" <<'SH'
#!/usr/bin/env bash
printf 'check-changed-branch-coverage %s\n' "$*" >>"${GATES_CALLS}"
if [[ -n "${CBC_RAN_TESTS_FILE:-}" ]]; then
  printf '%s\n' "src/features/other/alpha.test.ts" >"${CBC_RAN_TESTS_FILE}"
fi
SH
chmod +x "${sample}/scripts/check-changed-branch-coverage.sh"
git -C "${sample}" add -A
git -C "${sample}" -c commit.gpgsign=false commit -q -m "prepare clean sample for changed-tests-only dedup"

printf '%s\n' "it('x2', () => {});" >"${sample}/src/features/other/alpha.test.ts"
printf '%s\n' "it('y2', () => {});" >"${sample}/src/features/other/beta.test.ts"
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" --changed-tests-only >/dev/null ||
  fail "--changed-tests-only 去重部分跳过应通过"
grep -Eq '^pnpm exec vitest run --reporter=dot --reporter=json --outputFile=[^ ]+ src/features/other/beta\.test\.ts$' "${calls_file}" ||
  fail "--changed-tests-only 应仅跑未被第 5a 项覆盖的 beta.test.ts：$(cat "${calls_file}")"

git -C "${sample}" checkout -- src/features/other/beta.test.ts
: >"${calls_file}"
dedup_changed_out="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --changed-tests-only 2>&1
)" || fail "--changed-tests-only 全去重应通过：${dedup_changed_out}"
if grep -Fq -- 'pnpm exec vitest run' "${calls_file}"; then
  fail "全部变更单测已由第 5a 项覆盖时 --changed-tests-only 不应重复执行 vitest：$(cat "${calls_file}")"
fi
[[ "${dedup_changed_out}" == *"已在第 5a 项覆盖率校验中通过，跳过重复运行"* ]] ||
  fail "缺少 --changed-tests-only 全跳过提示：${dedup_changed_out}"

echo "==> --print-stamp 只读凭证输出、树态匹配/失效检测与参数冲突"
git -C "${sample}" checkout -- src/features/other/alpha.test.ts
rm -f "${sample}/.git/redwhisk-frontend-gate-stamp.json" "${sample}/.git/redwhisk-full-frontend-test-stamp"
stamp_missing_out="$(
  PATH="${bin_dir}:${PATH}" bash "${sample}/scripts/check-frontend-gates.sh" --print-stamp 2>&1
)" || fail "无凭证时 --print-stamp 也应退出 0：${stamp_missing_out}"
[[ "${stamp_missing_out}" == *"尚未生成前端门禁综合凭证"* ]] ||
  fail "无凭证提示不符合预期：${stamp_missing_out}"

: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" --with-browser >/dev/null ||
  fail "写入综合凭证前全量门禁应通过"

: >"${calls_file}"
stamp_hit_out="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" --print-stamp 2>&1
)" || fail "有凭证时 --print-stamp 应退出 0：${stamp_hit_out}"
[[ "${stamp_hit_out}" == *"treeMatch=true"* && "${stamp_hit_out}" == *"coverage=passed"* && "${stamp_hit_out}" == *"unit=full"* && "${stamp_hit_out}" == *"browser=full"* ]] ||
  fail "命中同树态凭证输出不符合预期：${stamp_hit_out}"
if [[ -s "${calls_file}" ]]; then
  fail "--print-stamp 为纯只读操作，不应调用任何 pnpm/子门禁脚本：$(cat "${calls_file}")"
fi

printf '%s\n' "export const dirty = true;" >"${sample}/src/features/other/unrelated.ts"
stamp_miss_out="$(
  PATH="${bin_dir}:${PATH}" bash "${sample}/scripts/check-frontend-gates.sh" --print-stamp 2>&1
)" || fail "树态变化后 --print-stamp 应退出 0：${stamp_miss_out}"
[[ "${stamp_miss_out}" == *"treeMatch=false"* ]] ||
  fail "修改文件后应报告 treeMatch=false：${stamp_miss_out}"
git -C "${sample}" checkout -- src/features/other/unrelated.ts

set +e
bash "${sample}/scripts/check-frontend-gates.sh" --print-stamp --static-only >/dev/null 2>&1
rc_stamp_static=$?
bash "${sample}/scripts/check-frontend-gates.sh" --print-stamp --from HEAD >/dev/null 2>&1
rc_stamp_from=$?
set -e
[[ "${rc_stamp_static}" == "2" && "${rc_stamp_from}" == "2" ]] ||
  fail "--print-stamp 与其他选项冲突应退出 2（static=${rc_stamp_static}, from=${rc_stamp_from}）"

git -C "${sample}" rm -rf -q src/app/main-entry-budget.test.ts src/features/agents src/features/other
git -C "${sample}" -c commit.gpgsign=false commit -q -m "cleanup entry budget trigger sample"

echo "==> package.json 的 format 脚本中全部非 glob 字面文件路径必须真实存在于仓库"
node - "${repo_root}" <<'NODE'
import fs from "node:fs";
import path from "node:path";

const repoRoot = process.argv[2];
const pkg = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"),
);
const formatCmd = pkg?.scripts?.format ?? "";
const tokens = formatCmd.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
const missing = [];
let checked = 0;

for (let i = 0; i < tokens.length; i += 1) {
  const raw = tokens[i];
  const token = raw.replace(/^["']|["']$/g, "");
  if (i === 0 && token === "prettier") continue;
  if (token === "--log-level" || token === "--config") {
    i += 1;
    continue;
  }
  if (token.startsWith("-")) continue;
  if (/[*?\[{]/.test(token)) continue;
  checked += 1;
  if (!fs.existsSync(path.join(repoRoot, token))) {
    missing.push(token);
  }
}

if (checked === 0) {
  console.error("FAIL: scripts.format 未解析到任何非 glob 字面路径");
  process.exit(1);
}
if (missing.length > 0) {
  console.error(
    `FAIL: package.json scripts.format 引用了不存在的路径: ${missing.join(", ")}`,
  );
  process.exit(1);
}
NODE

echo "==> Vitest JSON 报告硬校验：早退退出 0 / 报告含失败 / 全量文件数不足 / 增量无报告均须失败且不写凭证"
rm -f "${sample}/.git/redwhisk-full-frontend-test-stamp" "${sample}/.git/redwhisk-frontend-gate-stamp.json"
printf '%s\n' "it('second', () => {});" >"${sample}/src/second.test.ts"
git -C "${sample}" add src/second.test.ts
git -C "${sample}" -c commit.gpgsign=false commit -q -m "add second unit test"

set +e
silent_out="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" FAKE_VITEST_SILENT_ABORT=1 \
    bash "${sample}/scripts/check-frontend-gates.sh" 2>&1
)"
silent_rc=$?
set -e
[[ "${silent_rc}" != "0" ]] || fail "Vitest 早退退出 0 且无 JSON 报告时必须失败"
[[ "${silent_out}" == *"缺少 Vitest JSON 报告"* ]] || fail "早退报错缺少提示：${silent_out}"
[[ ! -e "${sample}/.git/redwhisk-full-frontend-test-stamp" && ! -e "${sample}/.git/redwhisk-frontend-gate-stamp.json" ]] ||
  fail "早退失败时绝不能写入门禁凭证"

set +e
failed_json_out="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" FAKE_VITEST_JSON_FAILED=1 \
    bash "${sample}/scripts/check-frontend-gates.sh" 2>&1
)"
failed_json_rc=$?
set -e
[[ "${failed_json_rc}" != "0" ]] || fail "Vitest JSON 报告含 failedTests 时必须失败"
[[ "${failed_json_out}" == *"Vitest JSON 报告校验失败"* ]] || fail "失败报告缺少提示：${failed_json_out}"
[[ ! -e "${sample}/.git/redwhisk-full-frontend-test-stamp" && ! -e "${sample}/.git/redwhisk-frontend-gate-stamp.json" ]] ||
  fail "JSON 含失败用例时绝不能写入门禁凭证"

set +e
short_out="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" FAKE_VITEST_SHORT_FILES=1 \
    bash "${sample}/scripts/check-frontend-gates.sh" 2>&1
)"
short_rc=$?
set -e
[[ "${short_rc}" != "0" ]] || fail "全量 JSON 报告文件数少于仓库单元测试文件数时必须失败"
[[ "${short_out}" == *"执行文件数低于仓库预期"* ]] || fail "文件数不足缺少提示：${short_out}"
[[ ! -e "${sample}/.git/redwhisk-full-frontend-test-stamp" && ! -e "${sample}/.git/redwhisk-frontend-gate-stamp.json" ]] ||
  fail "全量文件数不足时绝不能写入门禁凭证"

printf '%s\n' "it('inc edit', () => {});" >"${sample}/src/second.test.ts"
set +e
inc_silent_out="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" FAKE_VITEST_INCREMENTAL_SILENT_ABORT=1 \
    bash "${sample}/scripts/check-frontend-gates.sh" --changed-tests-only 2>&1
)"
inc_silent_rc=$?
set -e
[[ "${inc_silent_rc}" != "0" ]] || fail "--changed-tests-only 增量 vitest 早退退出 0 且无 JSON 报告时必须失败"
[[ "${inc_silent_out}" == *"缺少 Vitest JSON 报告"* ]] || fail "增量早退报错缺少提示：${inc_silent_out}"
git -C "${sample}" checkout -- src/second.test.ts
git -C "${sample}" rm -q src/second.test.ts
git -C "${sample}" -c commit.gpgsign=false commit -q -m "cleanup second unit test"

echo "==> --print-stamp：纯只读内容树指纹在原样 commit 后仍保持 treeMatch=true 与 nonTestMatch=true"
printf '%s\n' "export const committedStamp = 1;" >"${sample}/src/committed-stamp.ts"
rm -f "${sample}/.git/redwhisk-frontend-gate-stamp.json" "${sample}/.git/redwhisk-full-frontend-test-stamp"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" --with-browser >/dev/null ||
  fail "commit 前全量门禁应通过"
git -C "${sample}" add src/committed-stamp.ts
git -C "${sample}" -c commit.gpgsign=false commit -q -m "commit verified file"
stamp_after_commit="$(
  PATH="${bin_dir}:${PATH}" bash "${sample}/scripts/check-frontend-gates.sh" --print-stamp 2>&1
)" || fail "commit 后 --print-stamp 应退出 0：${stamp_after_commit}"
[[ "${stamp_after_commit}" == *"treeMatch=true"* && "${stamp_after_commit}" == *"nonTestMatch=true"* ]] ||
  fail "原样 commit 已验证改动后 --print-stamp 应保持 treeMatch=true 与 nonTestMatch=true：${stamp_after_commit}"
printf '%s\n' "export const committedStamp = 2;" >"${sample}/src/committed-stamp.ts"
stamp_after_edit="$(
  PATH="${bin_dir}:${PATH}" bash "${sample}/scripts/check-frontend-gates.sh" --print-stamp 2>&1
)" || fail "继续修改后 --print-stamp 应退出 0：${stamp_after_edit}"
[[ "${stamp_after_edit}" == *"treeMatch=false"* && "${stamp_after_edit}" == *"nonTestMatch=false"* ]] ||
  fail "文件内容变化后 --print-stamp 应返回 treeMatch=false 与 nonTestMatch=false：${stamp_after_edit}"
git -C "${sample}" checkout -- src/committed-stamp.ts
git -C "${sample}" rm -q src/committed-stamp.ts
git -C "${sample}" -c commit.gpgsign=false commit -q -m "cleanup committed stamp sample"

echo "==> 轻量 --changed-tests-only（纯单测，无浏览器/构建）跳过重型锁，全量门禁仍受锁超时 124"
printf '%s\n' "it('lock check', () => {});" >"${sample}/src/lock-check.test.ts"
git -C "${sample}" add src/lock-check.test.ts
git -C "${sample}" -c commit.gpgsign=false commit -q -m "add lock check test"
printf '%s\n' "it('lock check updated', () => {});" >"${sample}/src/lock-check.test.ts"

lock_ready="${tmp_dir}/fe-lock-ready"
lock_stop="${tmp_dir}/fe-lock-stop"
rm -f "${lock_ready}" "${lock_stop}"
bash -c '
  source "$1"
  export REDWHISK_GATE_MAX_CONCURRENCY=1
  acquire_heavy_gate_lock "$2" "fake-holder" "frontend"
  printf "ready\n" >"$3"
  while [[ ! -f "$4" ]]; do sleep 0.05; done
  release_heavy_gate_lock
' _ "${sample}/scripts/gate-runtime.sh" "${sample}" "${lock_ready}" "${lock_stop}" &
holder_pid=$!
extra_bg_pids+=("${holder_pid}")
for _ in $(seq 1 200); do
  [[ -f "${lock_ready}" ]] && break
  sleep 0.05
done
[[ -f "${lock_ready}" ]] || fail "重型锁持有者未就绪"

light_out="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    REDWHISK_GATE_MAX_CONCURRENCY=1 REDWHISK_GATE_LOCK_TIMEOUT_SECS=1 \
    bash "${sample}/scripts/check-frontend-gates.sh" --changed-tests-only 2>&1
)" || fail "轻量 --changed-tests-only 在重型槽位占用时不应阻塞超时：${light_out}"
[[ "${light_out}" == *"跳过重型跨 worktree 门禁锁"* ]] ||
  fail "轻量 --changed-tests-only 应输出跳过重型锁提示：${light_out}"

set +e
full_locked_out="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    REDWHISK_GATE_MAX_CONCURRENCY=1 REDWHISK_GATE_LOCK_TIMEOUT_SECS=1 REDWHISK_GATE_LOCK_ON_TIMEOUT=fail \
    bash "${sample}/scripts/check-frontend-gates.sh" 2>&1
)"
full_locked_rc=$?
set -e
touch "${lock_stop}"
kill "${holder_pid}" 2>/dev/null || true
wait "${holder_pid}" 2>/dev/null || true
[[ "${full_locked_rc}" == "124" ]] ||
  fail "全量门禁在重型槽位占用时应超时返回 124，实际为 ${full_locked_rc}：${full_locked_out}"

git -C "${sample}" checkout -- src/lock-check.test.ts
git -C "${sample}" rm -q src/lock-check.test.ts
git -C "${sample}" -c commit.gpgsign=false commit -q -m "cleanup lock check test"

echo "==> 懒加锁、--changed-tests-only 浏览器凭证复用与纯类型 TS 快车道"
lazy_ready="${tmp_dir}/lazy-holder.ready"
lazy_stop="${tmp_dir}/lazy-holder.stop"
rm -f "${lazy_ready}" "${lazy_stop}"

# 先生成同态浏览器 full 凭证（含 CSS 改动），验证 --changed-tests-only 在满锁下复用 browser 凭证且不取锁
mkdir -p "${sample}/src/shared/styles"
printf '%s\n' ".lazy-reuse-probe { display: block; }" >"${sample}/src/shared/styles/lazy-reuse.css"
printf '%s\n' "it('lazy unit', () => {});" >"${sample}/src/lazy-unit.test.ts"
git -C "${sample}" add src/shared/styles/lazy-reuse.css src/lazy-unit.test.ts
git -C "${sample}" -c commit.gpgsign=false commit -q -m "add lazy reuse css and test"

printf '%s\n' ".lazy-reuse-probe { display: flex; }" >"${sample}/src/shared/styles/lazy-reuse.css"
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null ||
  fail "写入 browser=full 凭证前的全量门禁应通过"
grep -Fqx -- 'pnpm test:browser --reporter=dot' "${calls_file}" ||
  fail "改动共享样式时应执行全量 pnpm test:browser：$(cat "${calls_file}")"

# 占满 1/1 重门禁锁
REDWHISK_GATE_MAX_CONCURRENCY=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "lazy-holder" "frontend"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${sample}/scripts/gate-runtime.sh" "${sample}" "${lazy_ready}" "${lazy_stop}" &
lazy_pid=$!
extra_bg_pids+=("${lazy_pid}")
for _ in $(seq 1 100); do
  [[ -f "${lazy_ready}" ]] && break
  sleep 0.05
done
[[ -f "${lazy_ready}" ]] || fail "懒加锁持锁进程未就绪"

# 1) 非测试指纹命中且仅改单测 -> --changed-tests-only 不取锁通过，并自动复用 browser=full
printf '%s\n' "it('lazy unit updated', () => {});" >"${sample}/src/lazy-unit.test.ts"
: >"${calls_file}"
reuse_out="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" REDWHISK_GATE_MAX_CONCURRENCY=1 REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
    bash "${sample}/scripts/check-frontend-gates.sh" --changed-tests-only 2>&1
)" || fail "满锁期间指纹命中的 --changed-tests-only 不应取锁或超时：${reuse_out}"
if grep -Fq -- 'pnpm test:browser' "${calls_file}"; then
  fail "--changed-tests-only 命中同态浏览器凭证时不应重跑 pnpm test:browser：$(cat "${calls_file}")"
fi
if grep -Fq -- 'pnpm test --reporter=dot' "${calls_file}"; then
  fail "--changed-tests-only 命中同态非测试指纹时不应重跑全量 pnpm test：$(cat "${calls_file}")"
fi
[[ "${reuse_out}" == *"命中同态浏览器凭证 browser=full"* ]] ||
  fail "缺少浏览器凭证复用提示：${reuse_out}"
grep -Fq '"browser": "full"' "${sample}/.git/redwhisk-frontend-gate-stamp.json" ||
  fail "复用浏览器凭证后 stamp 应保留 browser=full：$(cat "${sample}/.git/redwhisk-frontend-gate-stamp.json")"

# 2) 纯类型 TS 改动快车道（满锁期间跳过全量单测且不取锁）
git -C "${sample}" checkout -- src/shared/styles/lazy-reuse.css src/lazy-unit.test.ts
mkdir -p "${sample}/src/shared/commands/__parity__"
printf '%s\n' "it('parity', () => {});" >"${sample}/src/shared/commands/__parity__/dto-parity.test.ts"
git -C "${sample}" add src/shared/commands/__parity__/dto-parity.test.ts
git -C "${sample}" -c commit.gpgsign=false commit -q -m "add parity test stub"

cat >"${sample}/src/pure-types.ts" <<'TS'
export interface PureSampleDto {
  id: number;
  label?: string;
}
export type PureSampleId = string;
TS
: >"${calls_file}"
ts_module_path="${repo_root}/node_modules/typescript/lib/typescript.js"
type_only_out="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    REDWHISK_TS_MODULE_PATH="${ts_module_path}" \
    REDWHISK_GATE_MAX_CONCURRENCY=1 REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
    bash "${sample}/scripts/check-frontend-gates.sh" 2>&1
)" || fail "满锁期间纯类型 TS 改动应走快车道且不取锁：${type_only_out}"
[[ "${type_only_out}" == *"纯类型 TS 改动快车道"* ]] ||
  fail "缺少纯类型快车道提示：${type_only_out}"
if grep -Eq '^pnpm test --reporter=dot' "${calls_file}"; then
  fail "纯类型快车道不应跑全量 pnpm test：$(cat "${calls_file}")"
fi
grep -Eq '^pnpm exec vitest run --reporter=dot --reporter=json --outputFile=[^ ]+ src/shared/commands/__parity__/dto-parity\.test\.ts$' "${calls_file}" ||
  fail "纯类型快车道应跑 dto-parity.test.ts：$(cat "${calls_file}")"
grep -Fq '"unit": "type-only"' "${sample}/.git/redwhisk-frontend-gate-stamp.json" ||
  fail "纯类型快车道应写入 unit=type-only：$(cat "${sample}/.git/redwhisk-frontend-gate-stamp.json")"

# 3) 运行时值变更 / const enum 必须退出快车道并尝试取锁（满锁下超时 124）
rm -f "${sample}/src/pure-types.ts"
printf '%s\n' "export const enum Kind { A = 1 }" >"${sample}/src/runtime-enum.ts"
: >"${calls_file}"
set +e
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  REDWHISK_TS_MODULE_PATH="${ts_module_path}" \
  REDWHISK_GATE_MAX_CONCURRENCY=1 REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 REDWHISK_GATE_LOCK_ON_TIMEOUT=fail \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null 2>&1
enum_locked_rc=$?
set -e
[[ "${enum_locked_rc}" == "124" ]] ||
  fail "const enum 变更不应走纯类型快车道，满锁下应退出 124，实际 ${enum_locked_rc}"

: >"${lazy_stop}"
wait "${lazy_pid}"

# 释放锁后验证 const enum 回落全量 pnpm test
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
  REDWHISK_TS_MODULE_PATH="${ts_module_path}" \
  bash "${sample}/scripts/check-frontend-gates.sh" >/dev/null ||
  fail "释放锁后 const enum 变更回落全量门禁应通过"
grep -Eq '^pnpm test --reporter=dot --reporter=json --outputFile=[^ ]+$' "${calls_file}" ||
  fail "const enum 变更应回落全量 pnpm test：$(cat "${calls_file}")"

rm -f "${sample}/src/runtime-enum.ts"
git -C "${sample}" rm -rf -q src/shared/styles src/shared/commands src/lazy-unit.test.ts
git -C "${sample}" -c commit.gpgsign=false commit -q -m "cleanup lazy reuse sample"

echo "==> vitest-runtime 输出有效 VITEST_MAX_WORKERS 与 loadavg，且持锁 .meta 记录 step=5-full-unit-test"
meta_capture="${tmp_dir}/captured-step.meta"
runtime_lock="${tmp_dir}/runtime-step.lock"
rm -f "${meta_capture}"
runtime_out="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    REDWHISK_GATE_LOCK_FILE="${runtime_lock}" \
    GATES_META_CAPTURE="${meta_capture}" \
    REDWHISK_GATE_LOAD_1M=3.5 \
    bash "${sample}/scripts/check-frontend-gates.sh" 2>&1
)" || fail "带 step 记录的全量门禁应通过：${runtime_out}"
[[ "${runtime_out}" == *"==> [vitest-runtime]"* && "${runtime_out}" == *"VITEST_MAX_WORKERS="* && "${runtime_out}" == *"loadavg=3.5 (override)"* ]] ||
  fail "输出缺少 [vitest-runtime] / VITEST_MAX_WORKERS / loadavg：${runtime_out}"
[[ -f "${meta_capture}" ]] || fail "执行 pnpm test 期间应已创建锁 .meta 文件"
grep -Fq '"step": "5-full-unit-test"' "${meta_capture}" ||
  fail "执行 pnpm test 期间锁 .meta 应记录 step=5-full-unit-test：$(cat "${meta_capture}")"

echo "==> vitest.config.ts resolveDefaultMaxWorkers 负载自适应与显式覆盖"
node --input-type=module - "${repo_root}/vitest.config.ts" <<'NODE'
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const mod = await import(pathToFileURL(process.argv[2]).href);
const { resolveDefaultMaxWorkers } = mod;
assert.equal(typeof resolveDefaultMaxWorkers, "function");

assert.equal(
  resolveDefaultMaxWorkers({
    env: { VITEST_MAX_WORKERS: "4" },
    hostParallelism: 10,
    load1m: 99,
  }),
  4,
);
assert.equal(
  resolveDefaultMaxWorkers({
    env: { REDWHISK_VITEST_MAX_WORKERS: "3" },
    hostParallelism: 10,
    load1m: 99,
  }),
  3,
);
assert.equal(
  resolveDefaultMaxWorkers({
    env: { GITHUB_ACTIONS: "true" },
    hostParallelism: 8,
    load1m: 99,
  }),
  8,
);
assert.equal(
  resolveDefaultMaxWorkers({
    env: {},
    hostParallelism: 10,
    load1m: 2,
  }),
  2,
);
assert.equal(
  resolveDefaultMaxWorkers({
    env: {},
    hostParallelism: 10,
    load1m: 15,
  }),
  1,
);
assert.equal(
  resolveDefaultMaxWorkers({
    env: { REDWHISK_GATE_LOAD_1M: "90" },
    hostParallelism: 10,
  }),
  1,
);
assert.equal(
  resolveDefaultMaxWorkers({
    env: { VITEST_MAX_WORKERS: "abc" },
    hostParallelism: 10,
    load1m: 20,
  }),
  1,
);
assert.equal(
  resolveDefaultMaxWorkers({
    env: { VITEST_MAX_WORKERS: "abc" },
    hostParallelism: 10,
    load1m: 1,
  }),
  2,
);
NODE

echo "==> --related-only：生产+测试改动走覆盖率、去重变更单测与 vitest related（unit=related 且不写全量指纹）；无 src/ 生产与单测改动回落全量"
related_repo="${tmp_dir}/related-repo"
mkdir -p "${related_repo}/src" "${related_repo}/scripts"
cp "${repo_root}/scripts/check-frontend-gates.sh" "${related_repo}/scripts/"
cat >"${related_repo}/scripts/check-frontend-file-size.sh" <<'SH'
#!/usr/bin/env bash
exit 0
SH
cat >"${related_repo}/scripts/check-test-case-deletions.mjs" <<'JS'
process.exit(0);
JS
for stub in check-frontend-feature-boundaries.mjs check-css-reduced-motion.mjs check-css-tokens.mjs check-css-shrink-chain.mjs check-frontend-suppressions.mjs check-unused-i18n-keys.mjs check-unused-exports.mjs check-diff-gate-checklist.mjs check-browser-test-contract.mjs check-eslint-exemptions.mjs check-doc-links.mjs; do
  printf 'process.exit(0);\n' >"${related_repo}/scripts/${stub}"
done
cat >"${related_repo}/scripts/check-changed-branch-coverage.sh" <<'SH'
#!/usr/bin/env bash
echo "check-changed-branch-coverage $*" >>"${GATES_CALLS}"
exit 0
SH
chmod +x "${related_repo}/scripts/"*.sh
printf '%s\n' "export const r = 1;" >"${related_repo}/src/r.ts"
printf '%s\n' "it('r', () => {});" >"${related_repo}/src/r.test.ts"
printf '%s\n' "README" >"${related_repo}/README.md"
git -C "${related_repo}" init -q
git -C "${related_repo}" config user.email "redwhisk@example.test"
git -C "${related_repo}" config user.name "RedWhisk Test"
git -C "${related_repo}" add .
git -C "${related_repo}" -c commit.gpgsign=false commit -q -m "init related repo"

printf '%s\n' "export const r = 2;" >"${related_repo}/src/r.ts"
printf '%s\n' "it('r2', () => {});" >"${related_repo}/src/r.test.ts"
rm -f "${related_repo}/.git/redwhisk-full-frontend-test-stamp"
: >"${calls_file}"
rel_out="$(
  cd "${related_repo}" && PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${related_repo}/scripts/check-frontend-gates.sh" --related-only 2>&1
)" || fail "--related-only 生产+测试改动应通过：${rel_out}"
grep -Fq -- 'check-changed-branch-coverage --allow-unmatched' "${calls_file}" ||
  fail "--related-only 应保留覆盖率检查：$(cat "${calls_file}")"
grep -Eq '^pnpm exec vitest run .*src/r\.test\.ts$' "${calls_file}" ||
  fail "--related-only 应运行变更测试 src/r.test.ts：$(cat "${calls_file}")"
grep -Eq '^pnpm exec vitest related --run .*src/r\.ts$' "${calls_file}" ||
  fail "--related-only 应运行 vitest related src/r.ts：$(cat "${calls_file}")"
if grep -Eq '^pnpm test --reporter=dot' "${calls_file}"; then
  fail "--related-only 不应跑全量 pnpm test：$(cat "${calls_file}")"
fi
[[ ! -f "${related_repo}/.git/redwhisk-full-frontend-test-stamp" ]] ||
  fail "--related-only 不得写入全量测试指纹"
rel_stamp="$(cd "${related_repo}" && bash "${related_repo}/scripts/check-frontend-gates.sh" --print-stamp)"
[[ "${rel_stamp}" == *"unit=related"* ]] || fail "--related-only 凭证应标 unit=related：${rel_stamp}"

# --related-only 通过后仅修改单元测试并跑 --changed-tests-only -> 不回落全量、不取重锁，且保留 unit=related
printf '%s\n' "it('r3', () => {});" >"${related_repo}/src/r.test.ts"
: >"${calls_file}"
rel_ct_out="$(
  cd "${related_repo}" && PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${related_repo}/scripts/check-frontend-gates.sh" --changed-tests-only 2>&1
)" || fail "--related-only 后纯测试 --changed-tests-only 应通过：${rel_ct_out}"
if grep -Eq '^pnpm test --reporter=dot' "${calls_file}"; then
  fail "--related-only 后纯测试 --changed-tests-only 不应回落全量 pnpm test：$(cat "${calls_file}")"
fi
grep -Eq '^pnpm exec vitest run .*src/r\.test\.ts$' "${calls_file}" ||
  fail "--related-only 后纯测试 --changed-tests-only 应仅跑变更测试 src/r.test.ts：$(cat "${calls_file}")"
rel_ct_stamp="$(cd "${related_repo}" && bash "${related_repo}/scripts/check-frontend-gates.sh" --print-stamp)"
[[ "${rel_ct_stamp}" == *"unit=related"* ]] || fail "--changed-tests-only 命中 related 凭证时应保持 unit=related：${rel_ct_stamp}"
[[ ! -f "${related_repo}/.git/redwhisk-full-frontend-test-stamp" ]] ||
  fail "--changed-tests-only 命中 related 凭证时不得写入全量测试指纹"

# --related-only 凭证后修改生产文件再跑 --changed-tests-only -> 非测试指纹变化，安全回落全量并写 unit=full
printf '%s\n' "export const r = 3;" >"${related_repo}/src/r.ts"
: >"${calls_file}"
rel_ct_fb_out="$(
  cd "${related_repo}" && PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${related_repo}/scripts/check-frontend-gates.sh" --changed-tests-only 2>&1
)" || fail "--related-only 后改生产文件 --changed-tests-only 回落全量应通过：${rel_ct_fb_out}"
grep -Eq '^pnpm test --reporter=dot' "${calls_file}" ||
  fail "--related-only 后改生产文件 --changed-tests-only 应回落全量 pnpm test：$(cat "${calls_file}")"
rel_ct_fb_stamp="$(cd "${related_repo}" && bash "${related_repo}/scripts/check-frontend-gates.sh" --print-stamp)"
[[ "${rel_ct_fb_stamp}" == *"unit=full"* ]] || fail "回落全量后凭证应更新为 unit=full：${rel_ct_fb_stamp}"

# 无 src/ 生产与测试改动（仅 README.md）→ 自动回落全量
git -C "${related_repo}" checkout -- src/r.ts src/r.test.ts
printf '%s\n' "README updated" >"${related_repo}/README.md"
: >"${calls_file}"
rel_fb_out="$(
  cd "${related_repo}" && PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${related_repo}/scripts/check-frontend-gates.sh" --related-only 2>&1
)" || fail "--related-only 无 src/ 改动回落全量应通过：${rel_fb_out}"
grep -Eq '^pnpm test --reporter=dot --reporter=json --outputFile=[^ ]+$' "${calls_file}" ||
  fail "--related-only 无 src/ 生产与单测改动时应回落全量 pnpm test：$(cat "${calls_file}")"
[[ -f "${related_repo}/.git/redwhisk-full-frontend-test-stamp" ]] ||
  fail "--related-only 回落全量后应写入全量指纹"

echo "==> --resume-browser 参数冲突、阶段凭证 browser=pending、同内容树续跑与变更回落"
help_out="$(bash "${source_script}" --help)"
[[ "${help_out}" == *"单元测试阶段不申请重门禁锁"* ]] || fail "--help 缺少更新后的 --related-only 锁说明"
[[ "${help_out}" == *"默认 300"* ]] || fail "--help 缺少默认 300 秒锁超时说明"
[[ "${help_out}" == *"proceed（默认"* ]] || fail "--help 缺少默认 proceed 超时策略说明"
[[ "${help_out}" == *"--resume-browser"* ]] || fail "--help 缺少 --resume-browser 说明"

set +e
bash "${source_script}" --resume-browser --static-only >/dev/null 2>&1
rc_res_static=$?
bash "${source_script}" --resume-browser --skip-browser >/dev/null 2>&1
rc_res_skip=$?
bash "${source_script}" --resume-browser --related-only >/dev/null 2>&1
rc_res_related=$?
bash "${source_script}" --resume-browser --changed-tests-only >/dev/null 2>&1
rc_res_changed=$?
bash "${source_script}" --resume-browser --print-stamp >/dev/null 2>&1
rc_res_print=$?
set -e
[[ "${rc_res_static}" == "2" && "${rc_res_skip}" == "2" && "${rc_res_related}" == "2" && "${rc_res_changed}" == "2" && "${rc_res_print}" == "2" ]] ||
  fail "--resume-browser 冲突选项均应退出 2（static=${rc_res_static}, skip=${rc_res_skip}, related=${rc_res_related}, changed=${rc_res_changed}, print=${rc_res_print}）"

resume_repo="${tmp_dir}/resume-repo"
mkdir -p "${resume_repo}/scripts" "${resume_repo}/src"
cp "${source_script}" "${resume_repo}/scripts/check-frontend-gates.sh"
cp "${repo_root}/scripts/gate-runtime.sh" "${resume_repo}/scripts/gate-runtime.sh"
cat >"${resume_repo}/scripts/check-frontend-file-size.sh" <<'SH'
#!/usr/bin/env bash
exit 0
SH
for stub in check-frontend-feature-boundaries.mjs check-test-case-deletions.mjs check-css-reduced-motion.mjs check-css-tokens.mjs check-css-shrink-chain.mjs check-frontend-suppressions.mjs check-unused-i18n-keys.mjs check-unused-exports.mjs check-diff-gate-checklist.mjs check-browser-test-contract.mjs check-eslint-exemptions.mjs check-doc-links.mjs; do
  printf 'process.exit(0);\n' >"${resume_repo}/scripts/${stub}"
done
cat >"${resume_repo}/scripts/check-changed-branch-coverage.sh" <<'SH'
#!/usr/bin/env bash
echo "check-changed-branch-coverage $*" >>"${GATES_CALLS}"
exit 0
SH
chmod +x "${resume_repo}/scripts/"*.sh
printf '%s\n' "export const v = 1;" >"${resume_repo}/src/app-view.ts"
printf '%s\n' "it('u', () => {});" >"${resume_repo}/src/app-view.test.ts"
printf '%s\n' "it('b', () => {});" >"${resume_repo}/src/app-view.browser.test.tsx"
git -C "${resume_repo}" init -q
git -C "${resume_repo}" config user.email "redwhisk@example.test"
git -C "${resume_repo}" config user.name "RedWhisk Test"
git -C "${resume_repo}" add .
git -C "${resume_repo}" -c commit.gpgsign=false commit -q -m "init resume repo"

printf '%s\n' "it('b2', () => {});" >"${resume_repo}/src/app-view.browser.test.tsx"
: >"${calls_file}"
set +e
res_fail_out="$(
  cd "${resume_repo}" && PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    GATES_SAMPLE_ROOT="${resume_repo}" FAKE_BROWSER_FAIL=1 \
    bash "${resume_repo}/scripts/check-frontend-gates.sh" 2>&1
)"
res_fail_rc=$?
set -e
[[ "${res_fail_rc}" != "0" ]] || fail "浏览器测试失败时门禁应退出非 0"
pending_stamp="$(cd "${resume_repo}" && bash "${resume_repo}/scripts/check-frontend-gates.sh" --print-stamp)"
[[ "${pending_stamp}" == *"treeMatch=true"* && "${pending_stamp}" == *"coverage=passed"* && "${pending_stamp}" == *"unit=full"* && "${pending_stamp}" == *"browser=pending"* ]] ||
  fail "全量单测通过后浏览器失败应留下 browser=pending 阶段凭证：${pending_stamp}"

# 同内容树执行 --resume-browser：跳过 5a/5，仅跑 5b 并升级凭证为 browser=incremental
: >"${calls_file}"
res_ok_out="$(
  cd "${resume_repo}" && PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    GATES_SAMPLE_ROOT="${resume_repo}" \
    bash "${resume_repo}/scripts/check-frontend-gates.sh" --resume-browser 2>&1
)" || fail "同内容树 --resume-browser 应通过：${res_ok_out}"
if grep -Fq -- 'check-changed-branch-coverage' "${calls_file}"; then
  fail "--resume-browser 命中凭证时应跳过覆盖率检查：$(cat "${calls_file}")"
fi
if grep -Fq -- 'pnpm test --reporter=dot' "${calls_file}"; then
  fail "--resume-browser 命中凭证时应跳过全量 pnpm test：$(cat "${calls_file}")"
fi
grep -Fqx -- 'pnpm test:browser --reporter=dot src/app-view.browser.test.tsx' "${calls_file}" ||
  fail "--resume-browser 应执行增量 pnpm test:browser：$(cat "${calls_file}")"
done_stamp="$(cd "${resume_repo}" && bash "${resume_repo}/scripts/check-frontend-gates.sh" --print-stamp)"
[[ "${done_stamp}" == *"treeMatch=true"* && "${done_stamp}" == *"coverage=passed"* && "${done_stamp}" == *"unit=full"* && "${done_stamp}" == *"browser=incremental"* ]] ||
  fail "--resume-browser 完成后应升级为 browser=incremental 凭证：${done_stamp}"

# 内容树变化后执行 --resume-browser：自动回落 5a + 全量 pnpm test + 5b
printf '%s\n' "it('b3', () => {});" >"${resume_repo}/src/app-view.browser.test.tsx"
: >"${calls_file}"
res_fb_out="$(
  cd "${resume_repo}" && PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    GATES_SAMPLE_ROOT="${resume_repo}" \
    bash "${resume_repo}/scripts/check-frontend-gates.sh" --resume-browser 2>&1
)" || fail "内容树变化后 --resume-browser 回落全量应通过：${res_fb_out}"
grep -Fq -- 'check-changed-branch-coverage --allow-unmatched' "${calls_file}" ||
  fail "内容树变化后 --resume-browser 应回落覆盖率检查：$(cat "${calls_file}")"
grep -Eq '^pnpm test --reporter=dot --reporter=json --outputFile=[^ ]+$' "${calls_file}" ||
  fail "内容树变化后 --resume-browser 应回落全量 pnpm test：$(cat "${calls_file}")"
grep -Fqx -- 'pnpm test:browser --reporter=dot src/app-view.browser.test.tsx' "${calls_file}" ||
  fail "内容树变化后 --resume-browser 仍应运行浏览器测试：$(cat "${calls_file}")"

echo "==> --print-stamp --json 对称输出、纯文档提交 domainMatch=true 与参数冲突校验"
set +e
bash "${source_script}" --json >/dev/null 2>&1
rc_json_only=$?
set -e
[[ "${rc_json_only}" == "2" ]] || fail "单独 --json 应退出 2，实际 ${rc_json_only}"

missing_json_repo="${tmp_dir}/missing-stamp-json"
mkdir -p "${missing_json_repo}/scripts" "${missing_json_repo}/src"
cp "${source_script}" "${missing_json_repo}/scripts/check-frontend-gates.sh"
cp "${repo_root}/scripts/gate-runtime.sh" "${missing_json_repo}/scripts/gate-runtime.sh"
git -C "${missing_json_repo}" init -q
git -C "${missing_json_repo}" config user.email "redwhisk@example.test"
git -C "${missing_json_repo}" config user.name "RedWhisk Test"
printf 'export const a = 1;\n' >"${missing_json_repo}/src/a.ts"
git -C "${missing_json_repo}" add .
git -C "${missing_json_repo}" -c commit.gpgsign=false commit -q -m "init missing stamp json"
missing_fe_json="$(cd "${missing_json_repo}" && bash scripts/check-frontend-gates.sh --print-stamp --json)"
node -e '
const d = JSON.parse(process.argv[1]);
if (d.found !== false || d.treeMatch !== false || d.domainMatch !== false || d.unit !== null) process.exit(1);
' "${missing_fe_json}" || fail "缺失凭证时 --print-stamp --json 字段异常：${missing_fe_json}"

doc_domain_repo="${tmp_dir}/doc-domain-repo"
mkdir -p "${doc_domain_repo}/scripts" "${doc_domain_repo}/src/shared/i18n/locales" "${doc_domain_repo}/docs"
cp "${source_script}" "${doc_domain_repo}/scripts/check-frontend-gates.sh"
cp "${repo_root}/scripts/gate-runtime.sh" "${doc_domain_repo}/scripts/gate-runtime.sh"
cat >"${doc_domain_repo}/scripts/check-frontend-file-size.sh" <<'SH'
#!/usr/bin/env bash
exit 0
SH
for stub in check-frontend-feature-boundaries.mjs check-test-case-deletions.mjs check-css-reduced-motion.mjs check-css-tokens.mjs check-css-shrink-chain.mjs check-frontend-suppressions.mjs check-unused-i18n-keys.mjs check-unused-exports.mjs check-diff-gate-checklist.mjs check-browser-test-contract.mjs check-eslint-exemptions.mjs check-doc-links.mjs; do
  printf 'process.exit(0);\n' >"${doc_domain_repo}/scripts/${stub}"
done
cat >"${doc_domain_repo}/scripts/check-changed-branch-coverage.sh" <<'SH'
#!/usr/bin/env bash
exit 0
SH
chmod +x "${doc_domain_repo}/scripts/"*.sh
printf 'export const v = 1;\n' >"${doc_domain_repo}/src/v.ts"
printf 'it("i18n", () => {});\n' >"${doc_domain_repo}/src/shared/i18n/locales.test.ts"
printf '{"a":"1"}\n' >"${doc_domain_repo}/src/shared/i18n/locales/zh.json"
printf '# doc\n' >"${doc_domain_repo}/docs/note.md"
git -C "${doc_domain_repo}" init -q
git -C "${doc_domain_repo}" config user.email "redwhisk@example.test"
git -C "${doc_domain_repo}" config user.name "RedWhisk Test"
git -C "${doc_domain_repo}" add .
git -C "${doc_domain_repo}" -c commit.gpgsign=false commit -q -m "init doc domain"

PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" GATES_SAMPLE_ROOT="${doc_domain_repo}" \
  bash -c 'cd "$1" && bash scripts/check-frontend-gates.sh' _ "${doc_domain_repo}" >/dev/null ||
  fail "doc-domain 初始全量门禁应通过"

printf '\nmore docs\n' >>"${doc_domain_repo}/docs/note.md"
git -C "${doc_domain_repo}" add docs/note.md
git -C "${doc_domain_repo}" -c commit.gpgsign=false commit -q -m "doc only change"
doc_fe_json="$(cd "${doc_domain_repo}" && bash scripts/check-frontend-gates.sh --print-stamp --json)"
node -e '
const d = JSON.parse(process.argv[1]);
if (d.found !== true || d.treeMatch !== false || d.domainMatch !== true || d.unit !== "full") process.exit(1);
' "${doc_fe_json}" || fail "纯文档提交后应 treeMatch=false 且 domainMatch=true：${doc_fe_json}"

doc_fe_text="$(cd "${doc_domain_repo}" && bash scripts/check-frontend-gates.sh --print-stamp)"
[[ "${doc_fe_text}" == *"treeMatch=false"* && "${doc_fe_text}" == *"domainMatch=true"* ]] ||
  fail "文本 --print-stamp 应同时输出 treeMatch=false domainMatch=true：${doc_fe_text}"

printf 'export const v = 2;\n' >"${doc_domain_repo}/src/v.ts"
src_changed_json="$(cd "${doc_domain_repo}" && bash scripts/check-frontend-gates.sh --print-stamp --json)"
node -e '
const d = JSON.parse(process.argv[1]);
if (d.found !== true || d.domainMatch !== false) process.exit(1);
' "${src_changed_json}" || fail "修改 src/ 后应 domainMatch=false：${src_changed_json}"
git -C "${doc_domain_repo}" checkout -- src/v.ts

echo "==> --related-only 纯 locales/*.json 改动定向跑 src/shared/i18n/ 单测（跳过全量与重锁），混改其他前端文件回落全量"
printf '{"a":"2"}\n' >"${doc_domain_repo}/src/shared/i18n/locales/zh.json"
: >"${calls_file}"
locale_lock_ready="${tmp_dir}/locale-lock.ready"
locale_lock_stop="${tmp_dir}/locale-lock.stop"
locale_lock_file="${tmp_dir}/locale-fe.lock"
REDWHISK_GATE_LOCK_FILE="${locale_lock_file}" REDWHISK_GATE_MAX_CONCURRENCY=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "locale-holder" "frontend"
    : >"$3"
    for _ in $(seq 1 2400); do [[ -f "$4" ]] && break; sleep 0.05; done
    release_heavy_gate_lock
  ' _ "${doc_domain_repo}/scripts/gate-runtime.sh" "${doc_domain_repo}" "${locale_lock_ready}" "${locale_lock_stop}" &
locale_holder_pid=$!
extra_bg_pids+=("${locale_holder_pid}")
for _ in $(seq 1 200); do
  [[ -f "${locale_lock_ready}" ]] && break
  sleep 0.05
done
[[ -f "${locale_lock_ready}" ]] || fail "locale 测试持锁进程未就绪"

locale_rel_out="$(
  cd "${doc_domain_repo}" && PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    GATES_SAMPLE_ROOT="${doc_domain_repo}" REDWHISK_GATE_LOCK_FILE="${locale_lock_file}" \
    REDWHISK_GATE_MAX_CONCURRENCY=1 REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.4 \
    bash scripts/check-frontend-gates.sh --related-only 2>&1
)" || fail "纯 locale --related-only 不应阻塞或失败：${locale_rel_out}"
: >"${locale_lock_stop}"
wait "${locale_holder_pid}"
[[ "${locale_rel_out}" == *"纯 locale JSON 改动"* ]] ||
  fail "纯 locale --related-only 缺少定向提示：${locale_rel_out}"
grep -Eq '^pnpm exec vitest run .*src/shared/i18n/locales\.test\.ts$' "${calls_file}" ||
  fail "纯 locale --related-only 应定向运行 src/shared/i18n/locales.test.ts：$(cat "${calls_file}")"
if grep -Eq '^pnpm test --reporter=dot' "${calls_file}"; then
  fail "纯 locale --related-only 不应回落全量 pnpm test：$(cat "${calls_file}")"
fi
locale_rel_stamp="$(cd "${doc_domain_repo}" && bash scripts/check-frontend-gates.sh --print-stamp --json)"
node -e '
const d = JSON.parse(process.argv[1]);
if (d.unit !== "related") process.exit(1);
' "${locale_rel_stamp}" || fail "纯 locale --related-only 应写入 unit=related：${locale_rel_stamp}"

# 混改非 locale 前端文件（如 tsconfig.json）应回落全量
printf '{}\n' >"${doc_domain_repo}/tsconfig.json"
: >"${calls_file}"
mixed_out="$(
  cd "${doc_domain_repo}" && PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    GATES_SAMPLE_ROOT="${doc_domain_repo}" \
    bash scripts/check-frontend-gates.sh --related-only 2>&1
)" || fail "混改非 locale 前端文件回落全量应通过：${mixed_out}"
grep -Eq '^pnpm test --reporter=dot --reporter=json --outputFile=[^ ]+$' "${calls_file}" ||
  fail "混改非 locale 前端文件时 --related-only 应回落全量 pnpm test：$(cat "${calls_file}")"

echo "==> vitest.config.ts resolveDefaultTestTimeout 负载自适应与显式覆盖"
node --input-type=module - "${repo_root}/vitest.config.ts" <<'NODE'
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const mod = await import(pathToFileURL(process.argv[2]).href);
const { resolveDefaultTestTimeout } = mod;
assert.equal(typeof resolveDefaultTestTimeout, "function");

assert.equal(
  resolveDefaultTestTimeout({ env: {}, hostParallelism: 10, load1m: 2 }),
  15_000,
);
assert.equal(
  resolveDefaultTestTimeout({ env: {}, hostParallelism: 10, load1m: 10 }),
  22_500,
);
assert.equal(
  resolveDefaultTestTimeout({ env: {}, hostParallelism: 10, load1m: 20 }),
  30_000,
);
assert.equal(
  resolveDefaultTestTimeout({
    env: { VITEST_TEST_TIMEOUT_MS: "45000" },
    hostParallelism: 10,
    load1m: 2,
  }),
  45_000,
);
assert.equal(
  resolveDefaultTestTimeout({
    env: { REDWHISK_VITEST_TEST_TIMEOUT_MS: "25000" },
    hostParallelism: 10,
    load1m: 30,
  }),
  25_000,
);
assert.equal(
  resolveDefaultTestTimeout({
    env: { VITEST_TEST_TIMEOUT_MS: "500" },
    hostParallelism: 10,
    load1m: 2,
  }),
  15_000,
);
assert.equal(
  resolveDefaultTestTimeout({
    env: { GITHUB_ACTIONS: "true" },
    hostParallelism: 10,
    load1m: 99,
  }),
  15_000,
);
NODE

echo "==> 变异凭证过期或有幸存项时打印高亮告警但不阻断退出码，全绿时不告警"
mut_repo="${tmp_dir}/mutation-stamp-warn-repo"
mkdir -p "${mut_repo}/scripts" "${mut_repo}/src"
cp "${source_script}" "${mut_repo}/scripts/check-frontend-gates.sh"
cp "${repo_root}/scripts/gate-runtime.sh" "${mut_repo}/scripts/gate-runtime.sh"
cat >"${mut_repo}/scripts/check-frontend-file-size.sh" <<'SH'
#!/usr/bin/env bash
exit 0
SH
cat >"${mut_repo}/scripts/check-changed-branch-coverage.sh" <<'SH'
#!/usr/bin/env bash
exit 0
SH
for stub in check-frontend-feature-boundaries.mjs check-test-case-deletions.mjs check-css-reduced-motion.mjs check-css-tokens.mjs check-css-shrink-chain.mjs check-frontend-suppressions.mjs check-unused-i18n-keys.mjs check-unused-exports.mjs check-diff-gate-checklist.mjs check-browser-test-contract.mjs check-eslint-exemptions.mjs check-doc-links.mjs; do
  printf 'process.exit(0);\n' >"${mut_repo}/scripts/${stub}"
done
cat >"${mut_repo}/scripts/run-diff-mutations.mjs" <<'JS'
import fs from "node:fs";
import path from "node:path";
const stampPath = path.join(process.cwd(), ".git", "redwhisk-mutation-stamp.json");
if (!fs.existsSync(stampPath)) {
  console.log(JSON.stringify({ found: false, prodMatch: false }));
} else {
  console.log(fs.readFileSync(stampPath, "utf8"));
}
JS
chmod +x "${mut_repo}/scripts/"*.sh
printf 'export const m = 1;\n' >"${mut_repo}/src/m.ts"
printf 'it("m", () => {});\n' >"${mut_repo}/src/m.test.ts"
git -C "${mut_repo}" init -q
git -C "${mut_repo}" config user.email "redwhisk@example.test"
git -C "${mut_repo}" config user.name "RedWhisk Test"
git -C "${mut_repo}" add .
git -C "${mut_repo}" -c commit.gpgsign=false commit -q -m "init mut repo"

# 1) prodMatch=false：默认全量与改了生产文件时的 --static-only 均告警且退出 0
printf 'export const m = 2;\n' >"${mut_repo}/src/m.ts"
cat >"${mut_repo}/.git/redwhisk-mutation-stamp.json" <<'JSON'
{"found":true,"prodMatch":false,"complete":true,"survived":0}
JSON
mut_stale_out="$(
  cd "${mut_repo}" && PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    GATES_SAMPLE_ROOT="${mut_repo}" \
    bash scripts/check-frontend-gates.sh 2>&1
)" || fail "prodMatch=false 不应阻断门禁退出码：${mut_stale_out}"
[[ "${mut_stale_out}" == *"[告警] 变异自证凭证已过期或仍有幸存项，交审前请重跑 run-diff-mutations.mjs"* ]] ||
  fail "prodMatch=false 时缺少过期告警：${mut_stale_out}"

mut_static_prod_out="$(
  cd "${mut_repo}" && PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    GATES_SAMPLE_ROOT="${mut_repo}" \
    bash scripts/check-frontend-gates.sh --static-only 2>&1
)" || fail "改了生产文件时 --static-only 遇 prodMatch=false 不应阻断退出码：${mut_static_prod_out}"
[[ "${mut_static_prod_out}" == *"[告警] 变异自证凭证已过期或仍有幸存项，交审前请重跑 run-diff-mutations.mjs"* ]] ||
  fail "改了生产文件时 --static-only 缺少过期告警：${mut_static_prod_out}"

# 2) complete=false 或 survived>0 均告警且不阻断
cat >"${mut_repo}/.git/redwhisk-mutation-stamp.json" <<'JSON'
{"found":true,"prodMatch":true,"complete":false,"survived":0}
JSON
mut_incomplete_out="$(
  cd "${mut_repo}" && PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    GATES_SAMPLE_ROOT="${mut_repo}" \
    bash scripts/check-frontend-gates.sh --static-only 2>&1
)" || fail "complete=false 不应阻断退出码：${mut_incomplete_out}"
[[ "${mut_incomplete_out}" == *"[告警] 变异自证凭证已过期或仍有幸存项，交审前请重跑 run-diff-mutations.mjs"* ]] ||
  fail "complete=false 时缺少过期告警：${mut_incomplete_out}"

cat >"${mut_repo}/.git/redwhisk-mutation-stamp.json" <<'JSON'
{"found":true,"prodMatch":true,"complete":true,"survived":1}
JSON
mut_survived_out="$(
  cd "${mut_repo}" && PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    GATES_SAMPLE_ROOT="${mut_repo}" \
    bash scripts/check-frontend-gates.sh --static-only 2>&1
)" || fail "survived=1 不应阻断退出码：${mut_survived_out}"
[[ "${mut_survived_out}" == *"[告警] 变异自证凭证已过期或仍有幸存项，交审前请重跑 run-diff-mutations.mjs"* ]] ||
  fail "survived=1 时缺少过期告警：${mut_survived_out}"

# 3) prodMatch=true && complete=true && survived=0 不打印告警
cat >"${mut_repo}/.git/redwhisk-mutation-stamp.json" <<'JSON'
{"found":true,"prodMatch":true,"complete":true,"survived":0}
JSON
mut_fresh_out="$(
  cd "${mut_repo}" && PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    GATES_SAMPLE_ROOT="${mut_repo}" \
    bash scripts/check-frontend-gates.sh 2>&1
)" || fail "变异凭证全绿时门禁应通过：${mut_fresh_out}"
if [[ "${mut_fresh_out}" == *"变异自证凭证已过期"* ]]; then
  fail "prodMatch=true && complete=true && survived=0 时不应打印告警：${mut_fresh_out}"
fi

# 4) --static-only 且未改生产前端文件时不打印过期告警
git -C "${mut_repo}" checkout -q -- src/m.ts
printf 'docs\n' >"${mut_repo}/README.md"
cat >"${mut_repo}/.git/redwhisk-mutation-stamp.json" <<'JSON'
{"found":true,"prodMatch":false,"complete":true,"survived":0}
JSON
mut_static_doc_out="$(
  cd "${mut_repo}" && PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    GATES_SAMPLE_ROOT="${mut_repo}" \
    bash scripts/check-frontend-gates.sh --static-only 2>&1
)" || fail "未改生产文件的 --static-only 应通过：${mut_static_doc_out}"
if [[ "${mut_static_doc_out}" == *"变异自证凭证已过期"* ]]; then
  fail "--static-only 且未改生产前端文件时不应打印变异凭证告警：${mut_static_doc_out}"
fi

echo "PASS: 前端门禁包装器测试全部通过"
