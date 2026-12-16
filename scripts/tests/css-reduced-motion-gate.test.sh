#!/usr/bin/env bash
# 契约测试：改动或新增的 src/**/*.css 含 @keyframes 时必须声明 prefers-reduced-motion 降级。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
checker="${repo_root}/scripts/check-css-reduced-motion.mjs"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

git -C "${tmp_dir}" init -q
git -C "${tmp_dir}" config user.email "test@example.com"
git -C "${tmp_dir}" config user.name "Test"
mkdir -p "${tmp_dir}/src/app"
printf '.base { color: #111; }\n' >"${tmp_dir}/src/app/base.css"
git -C "${tmp_dir}" add .
git -C "${tmp_dir}" commit -q -m "init"
base_sha="$(git -C "${tmp_dir}" rev-parse HEAD)"

echo "==> 无 @keyframes 的改动 CSS 通过"
printf '.ok { display: flex; }\n' >"${tmp_dir}/src/app/ok.css"
CSS_GATE_REPO_ROOT="${tmp_dir}" node "${checker}" >/dev/null ||
  fail "无 @keyframes 的 CSS 应通过"

echo "==> 含 @keyframes 但缺少 prefers-reduced-motion 时失败"
cat >"${tmp_dir}/src/app/bad.css" <<'CSS'
@keyframes spin {
  to { transform: rotate(360deg); }
}
CSS
if output="$(CSS_GATE_REPO_ROOT="${tmp_dir}" node "${checker}" 2>&1)"; then
  fail "缺少 prefers-reduced-motion 应失败：${output}"
fi
[[ "${output}" == *"src/app/bad.css"* ]] ||
  fail "错误输出应点名违规文件：${output}"

echo "==> --cached 模式校验暂存区内容"
git -C "${tmp_dir}" add src/app/bad.css
if output="$(CSS_GATE_REPO_ROOT="${tmp_dir}" node "${checker}" --cached 2>&1)"; then
  fail "--cached 缺少降级时应失败：${output}"
fi

echo "==> 补齐 prefers-reduced-motion 后通过（含 --cached 与 --from）"
cat >>"${tmp_dir}/src/app/bad.css" <<'CSS'
@media (prefers-reduced-motion: reduce) {
  .spinner { animation: none; }
}
CSS
git -C "${tmp_dir}" add src/app/bad.css src/app/ok.css
CSS_GATE_REPO_ROOT="${tmp_dir}" node "${checker}" --cached >/dev/null ||
  fail "补齐 prefers-reduced-motion 后 --cached 应通过"

git -C "${tmp_dir}" commit -q -m "add css"
CSS_GATE_REPO_ROOT="${tmp_dir}" node "${checker}" --from "${base_sha}" >/dev/null ||
  fail "--from 模式应通过"

echo "==> 新增非纯色 transition 未加入 prefers-reduced-motion 降级列表时失败"
cat >"${tmp_dir}/src/app/bad.css" <<'CSS'
@keyframes spin {
  to { transform: rotate(360deg); }
}
.new-bar { transition: width 0.25s ease; }
@media (prefers-reduced-motion: reduce) {
  .spinner { animation: none; }
}
CSS
if output="$(CSS_GATE_REPO_ROOT="${tmp_dir}" node "${checker}" 2>&1)"; then
  fail "新增 .new-bar 非纯色 transition 未加入 prefers-reduced-motion 应失败：${output}"
fi
[[ "${output}" == *".new-bar"* ]] || fail "错误信息应指出 .new-bar：${output}"

echo "==> 将 .new-bar 加入 prefers-reduced-motion 后通过"
cat >"${tmp_dir}/src/app/bad.css" <<'CSS'
@keyframes spin {
  to { transform: rotate(360deg); }
}
.new-bar { transition: width 0.25s ease; }
@media (prefers-reduced-motion: reduce) {
  .spinner,
  .new-bar { animation: none; transition: none; }
}
CSS
CSS_GATE_REPO_ROOT="${tmp_dir}" node "${checker}" >/dev/null ||
  fail "将 .new-bar 加入 prefers-reduced-motion 后应通过"

echo "==> 新增仅纯色 transition 放行不误报"
cat >"${tmp_dir}/src/app/color-only.css" <<'CSS'
.btn { transition: color 0.15s ease, background-color 0.15s ease; }
CSS
CSS_GATE_REPO_ROOT="${tmp_dir}" node "${checker}" >/dev/null ||
  fail "纯色 transition 应放行"

echo "PASS: CSS 动效降级门禁契约测试全部通过"
