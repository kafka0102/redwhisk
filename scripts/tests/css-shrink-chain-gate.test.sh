#!/usr/bin/env bash
# 契约测试：改动或新增的 src/**/*.css 规则同时含可伸展 flex 与 overflow/ellipsis/flex/grid 时须声明 min-width: 0（增量棘轮）。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
checker="${repo_root}/scripts/check-css-shrink-chain.mjs"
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
cat >"${tmp_dir}/src/app/legacy.css" <<'CSS'
.legacy-bad {
  display: flex;
  flex: 1 1 auto;
}
.legacy-ok {
  color: inherit;
}
CSS
git -C "${tmp_dir}" add .
git -C "${tmp_dir}" -c commit.gpgsign=false commit -q -m "init"
base_sha="$(git -C "${tmp_dir}" rev-parse HEAD)"

echo "==> 1. 增量棘轮：修改文件无关规则时，不误报历史 .legacy-bad"
cat >"${tmp_dir}/src/app/legacy.css" <<'CSS'
.legacy-bad {
  display: flex;
  flex: 1 1 auto;
}
.legacy-ok {
  color: red;
}
CSS
CSS_GATE_REPO_ROOT="${tmp_dir}" node "${checker}" >/dev/null ||
  fail "未触及历史违规规则时不应误报"

echo "==> 2. 合规规则（含 min-width: 0 与纯固定尺寸 flex-shrink）放行"
cat >"${tmp_dir}/src/app/good.css" <<'CSS'
.row-main {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
}
.row-ellipsis {
  flex-grow: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.row-fixed {
  display: flex;
  flex: 0 0 auto;
}
CSS
CSS_GATE_REPO_ROOT="${tmp_dir}" node "${checker}" >/dev/null ||
  fail "声明 min-width: 0 与 flex: 0 0 auto 的规则应放行"

echo "==> 3. 违规规则（flex:1 + display:flex / overflow:hidden / text-overflow:ellipsis 缺 min-width:0）必须拦截"
cat >"${tmp_dir}/src/app/bad.css" <<'CSS'
@media (min-width: 720px) {
  .missing-col {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
  }
}
.missing-trunc {
  flex-grow: 1;
  overflow-x: hidden;
  text-overflow: ellipsis;
}
CSS
if out_bad="$(CSS_GATE_REPO_ROOT="${tmp_dir}" node "${checker}" 2>&1)"; then
  fail "缺少 min-width: 0 应退出非 0：${out_bad}"
fi
[[ "${out_bad}" == *".missing-col"* && "${out_bad}" == *".missing-trunc"* ]] ||
  fail "错误信息应指出两个违规选择器：${out_bad}"

echo "==> 4. --cached 与 --from 模式精确校验"
git -C "${tmp_dir}" add src/app/bad.css
if out_cached="$(CSS_GATE_REPO_ROOT="${tmp_dir}" node "${checker}" --cached 2>&1)"; then
  fail "--cached 违规规则应失败：${out_cached}"
fi
[[ "${out_cached}" == *".missing-col"* ]] || fail "--cached 输出缺少选择器：${out_cached}"

git -C "${tmp_dir}" -c commit.gpgsign=false commit -q -m "add bad css"
if out_from="$(CSS_GATE_REPO_ROOT="${tmp_dir}" node "${checker}" --from "${base_sha}" 2>&1)"; then
  fail "--from 违规规则应失败：${out_from}"
fi
[[ "${out_from}" == *".missing-trunc"* ]] || fail "--from 输出缺少选择器：${out_from}"

echo "==> 5. allow-no-min-width-zero 豁免注释放行"
cat >"${tmp_dir}/src/app/bad.css" <<'CSS'
/* allow-no-min-width-zero: outer scroll wrapper */
.missing-col {
  display: flex;
  flex: 1 1 auto;
}
.missing-trunc {
  /* allow-no-min-width-zero: intentional width floor */
  flex-grow: 1;
  overflow-x: hidden;
}
CSS
CSS_GATE_REPO_ROOT="${tmp_dir}" node "${checker}" >/dev/null ||
  fail "带 allow-no-min-width-zero 豁免注释的规则应放行"

echo "==> 6. 无 flex:1 的纵向/换行 flex 容器缺 min-width:0 须拦截，inline-flex 与固定尺寸放行"
cat >"${tmp_dir}/src/app/container.css" <<'CSS'
.col-card {
  display: flex;
  flex-direction: column;
}
.wrap-row {
  display: flex;
  flex-wrap: wrap;
}
.badge-inline {
  display: inline-flex;
  flex-wrap: wrap;
}
.fixed-col {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
}
CSS
if out_container="$(CSS_GATE_REPO_ROOT="${tmp_dir}" node "${checker}" 2>&1)"; then
  fail "纵向/换行 flex 容器缺 min-width: 0 应退出非 0：${out_container}"
fi
[[ "${out_container}" == *".col-card"* && "${out_container}" == *".wrap-row"* ]] ||
  fail "错误信息应指出 .col-card 与 .wrap-row：${out_container}"
if [[ "${out_container}" == *".badge-inline"* || "${out_container}" == *".fixed-col"* ]]; then
  fail "inline-flex 与 flex-shrink: 0 不应误报：${out_container}"
fi
rm -f "${tmp_dir}/src/app/container.css"

echo "PASS: CSS flex 收缩链门禁契约测试全部通过"
