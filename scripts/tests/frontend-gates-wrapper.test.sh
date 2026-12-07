#!/usr/bin/env bash
# 契约测试：check-frontend-gates.sh 支持 --static-only、参数冲突检测及 lint+typecheck 同轮合并汇报。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source_script="${repo_root}/scripts/check-frontend-gates.sh"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

sample="${tmp_dir}/repo"
bin_dir="${tmp_dir}/bin"
calls_file="${tmp_dir}/calls.txt"
mkdir -p "${sample}/scripts" "${bin_dir}"

cp "${source_script}" "${sample}/scripts/check-frontend-gates.sh"
chmod +x "${sample}/scripts/check-frontend-gates.sh"

# 桩化子门禁脚本
cat >"${sample}/scripts/check-frontend-file-size.sh" <<'SH'
#!/usr/bin/env bash
printf 'check-frontend-file-size %s\n' "$*" >>"${GATES_CALLS}"
SH
chmod +x "${sample}/scripts/check-frontend-file-size.sh"

for mjs in check-test-case-deletions.mjs check-css-reduced-motion.mjs check-css-tokens.mjs check-frontend-suppressions.mjs check-unused-i18n-keys.mjs check-unused-exports.mjs check-doc-links.mjs check-frontend-feature-boundaries.mjs; do
  cat >"${sample}/scripts/${mjs}" <<JS
import fs from "node:fs";
fs.appendFileSync(process.env.GATES_CALLS, "${mjs} " + process.argv.slice(2).join(" ") + "\\n");
JS
done

# 桩化 pnpm
cat >"${bin_dir}/pnpm" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf 'pnpm %s\n' "$*" >>"${GATES_CALLS}"
if [[ "${1:-}" == "lint" && "${FAKE_LINT_FAIL:-0}" == "1" ]]; then
  exit 1
fi
if [[ "${1:-}" == "exec" && "${2:-}" == "eslint" && "${FAKE_LINT_FAIL:-0}" == "1" ]]; then
  exit 1
fi
if [[ "${1:-}" == "typecheck" && "${FAKE_TYPECHECK_FAIL:-0}" == "1" ]]; then
  exit 2
fi
SH
chmod +x "${bin_dir}/pnpm"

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
grep -Fq -- 'check-frontend-suppressions.mjs' "${calls_file}" || fail "缺少 suppressions 检查"
grep -Fq -- 'check-unused-i18n-keys.mjs' "${calls_file}" || fail "缺少 unused-i18n-keys 检查"
grep -Fq -- 'check-unused-exports.mjs' "${calls_file}" || fail "缺少 unused-exports 检查"
if grep -Fq -- 'pnpm test' "${calls_file}"; then
  fail "--static-only 不应执行 pnpm test"
fi
if grep -Fq -- 'pnpm build' "${calls_file}"; then
  fail "--static-only 不应执行 pnpm build"
fi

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

echo "==> --static-only 与 --with-build / --with-browser 冲突应退出 2"
set +e
bash "${sample}/scripts/check-frontend-gates.sh" --static-only --with-build >/dev/null 2>&1
rc_build=$?
bash "${sample}/scripts/check-frontend-gates.sh" --static-only --with-browser >/dev/null 2>&1
rc_browser=$?
set -e
[[ "${rc_build}" == "2" ]] || fail "--static-only --with-build 应退出 2，实际为 ${rc_build}"
[[ "${rc_browser}" == "2" ]] || fail "--static-only --with-browser 应退出 2，实际为 ${rc_browser}"

echo "==> 普通前端改动只跑 pnpm test，不自动跑 test:browser 与 build"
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
if grep -Fq -- 'pnpm test:browser' "${calls_file}"; then
  fail "普通改动不应自动触发 pnpm test:browser"
fi
if grep -Fq -- 'pnpm build' "${calls_file}"; then
  fail "普通改动不应自动触发 pnpm build"
fi

echo "==> 改动 src/assets/** 时自动追加 pnpm build"
printf '%s\n' "png" >"${sample}/src/assets/images/demo.png"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" 2>&1
)" || fail "资源改动门禁应通过: ${output}"
grep -Fq -- 'pnpm build' "${calls_file}" || fail "改动 src/assets/ 应自动追加 pnpm build"
rm -f "${sample}/src/assets/images/demo.png"

echo "==> 改动 *.browser.test.tsx 时自动追加 pnpm test:browser"
printf '%s\n' "it('x', () => {});" >"${sample}/src/demo.browser.test.tsx"
: >"${calls_file}"
output="$(
  PATH="${bin_dir}:${PATH}" GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-frontend-gates.sh" 2>&1
)" || fail "浏览器测试改动门禁应通过: ${output}"
grep -Fq -- 'pnpm test:browser --reporter=dot' "${calls_file}" || fail "改动 *.browser.test.tsx 应自动追加 pnpm test:browser"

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

echo "PASS: 前端门禁包装器测试全部通过"
