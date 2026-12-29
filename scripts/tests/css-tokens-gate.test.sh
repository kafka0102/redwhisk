#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "${script_dir}/../.." && pwd)"
checker="${repo_root}/scripts/check-css-tokens.mjs"

tmp="$(mktemp -d)"
trap 'rm -rf "${tmp}"' EXIT

setup_repo() {
  local dir="$1"
  mkdir -p "${dir}/src/shared/styles"
  cat > "${dir}/src/shared/styles/tokens.css" <<'CSS'
:root {
  --color-surface: #ffffff;
  --color-surface-muted: #f1f2f4;
  --radius-control: 3px;
  --shadow-focus: 0 0 0 2px #4d84ff;
  --font-mono: monospace;
}
CSS
  cat > "${dir}/src/shared/styles/legacy.css" <<'CSS'
.legacy {
  background: var(--color-legacy-undef);
}
CSS
  git -C "${dir}" init -q
  git -C "${dir}" config user.email "test@example.com"
  git -C "${dir}" config user.name "Test"
  git -C "${dir}" add .
  git -C "${dir}" commit -q -m "init"
}

echo "测试 1：已定义 token 与带回退值 var() 通过"
repo1="${tmp}/repo1"
setup_repo "${repo1}"
cat > "${repo1}/src/shared/styles/good.css" <<'CSS'
.good {
  --color-local-only: #eee;
  background: var(--color-surface-muted);
  color: var(--color-local-only);
  border-radius: var(--radius-control);
  box-shadow: var(--shadow-focus);
  font-family: var(--font-mono);
  outline-color: var(--color-optional-fallback, #000);
}
CSS
CSS_TOKEN_GATE_REPO_ROOT="${repo1}" node "${checker}" >/dev/null

echo "测试 2：新增未定义 --color-surface-subtle 阻断（worktree 模式）"
repo2="${tmp}/repo2"
setup_repo "${repo2}"
cat > "${repo2}/src/shared/styles/bad.css" <<'CSS'
.bad {
  background: var(--color-surface-subtle);
}
CSS
if CSS_TOKEN_GATE_REPO_ROOT="${repo2}" node "${checker}" >/dev/null 2>&1; then
  echo "失败：应拦截未定义 --color-surface-subtle" >&2
  exit 1
fi

echo "测试 3：仅修改存量文件其他行时不误报存量未定义变量"
repo3="${tmp}/repo3"
setup_repo "${repo3}"
cat >> "${repo3}/src/shared/styles/legacy.css" <<'CSS'
.new-rule {
  background: var(--color-surface);
}
CSS
CSS_TOKEN_GATE_REPO_ROOT="${repo3}" node "${checker}" >/dev/null

echo "测试 4：--cached 与 --from 模式均正确拦截新增未定义 token"
repo4="${tmp}/repo4"
setup_repo "${repo4}"
base_sha="$(git -C "${repo4}" rev-parse HEAD)"
cat > "${repo4}/src/shared/styles/staged.css" <<'CSS'
.staged {
  background: var(--color-surface-subtle);
}
CSS
git -C "${repo4}" add src/shared/styles/staged.css
if CSS_TOKEN_GATE_REPO_ROOT="${repo4}" node "${checker}" --cached >/dev/null 2>&1; then
  echo "失败：--cached 应拦截未定义 token" >&2
  exit 1
fi
git -C "${repo4}" commit -q -m "add bad css"
if CSS_TOKEN_GATE_REPO_ROOT="${repo4}" node "${checker}" --from "${base_sha}" >/dev/null 2>&1; then
  echo "失败：--from 应拦截未定义 token" >&2
  exit 1
fi

echo "测试 5：拦截 CSS 与 TS 模板中恒无效的 :root ... html 选择器，放行有效选择器与测试断言"
repo5="${tmp}/repo5"
setup_repo "${repo5}"
cat > "${repo5}/src/shared/styles/root-ok.css" <<'CSS'
:where(:root[data-theme="dark"]),
:where(:root[data-theme="dark"] body) {
  background: var(--color-surface);
}
CSS
cat > "${repo5}/src/shared/styles/root-ok.test.ts" <<'TS'
export const expectedBadSelector = ":where(:root[data-theme=\"dark\"] html)";
TS
CSS_TOKEN_GATE_REPO_ROOT="${repo5}" node "${checker}" >/dev/null

cat > "${repo5}/src/shared/styles/root-bad.css" <<'CSS'
:root[data-theme="dark"] html {
  background: var(--color-surface);
}
CSS
if CSS_TOKEN_GATE_REPO_ROOT="${repo5}" node "${checker}" >/dev/null 2>&1; then
  echo "失败：应拦截 CSS 中的 :root[data-theme=\"dark\"] html" >&2
  exit 1
fi
rm -f "${repo5}/src/shared/styles/root-bad.css"

cat > "${repo5}/src/shared/styles/root-bad.ts" <<'TS'
export const css = `:where(:root[data-theme="dark"] html) { background: #1f2022; }`;
TS
if CSS_TOKEN_GATE_REPO_ROOT="${repo5}" node "${checker}" >/dev/null 2>&1; then
  echo "失败：应拦截 TS 模板中的 :where(:root[data-theme=\"dark\"] html)" >&2
  exit 1
fi

echo "测试 6：Markdown / md-preview 主容器须声明 min-width: 0 且含 <容器类> pre 滚动规则（含 worktree / --cached / --from）"
repo6="${tmp}/repo6"
setup_repo "${repo6}"
cat > "${repo6}/src/shared/styles/md-ok.css" <<'CSS'
.demo-markdown {
  padding: 8px;
  min-width: 0;
}
.demo-markdown pre {
  overflow-x: auto;
}
.panel-md-preview {
  min-width: 0;
}
.panel-md-preview pre {
  overflow-x: scroll;
}
.alt-md-preview {
  min-width: 0;
}
.alt-md-preview > pre {
  overflow: auto;
}
CSS
CSS_TOKEN_GATE_REPO_ROOT="${repo6}" node "${checker}" >/dev/null
git -C "${repo6}" add src/shared/styles/md-ok.css
git -C "${repo6}" commit -q -m "add valid markdown styles"

# 仅触及后代或修饰类规则时不误报
cat >> "${repo6}/src/shared/styles/md-ok.css" <<'CSS'
.legacy-markdown p {
  margin: 0;
}
.legacy-markdown:hover {
  opacity: 0.9;
}
.legacy-markdown-body {
  padding: 4px;
}
CSS
CSS_TOKEN_GATE_REPO_ROOT="${repo6}" node "${checker}" >/dev/null
git -C "${repo6}" add src/shared/styles/md-ok.css
git -C "${repo6}" commit -q -m "add descendant and modifier rules"

# 反例 6a：缺少 min-width: 0（worktree）
cat > "${repo6}/src/shared/styles/md-no-minwidth.css" <<'CSS'
.no-minwidth-markdown {
  padding: 8px;
}
.no-minwidth-markdown pre {
  overflow-x: auto;
}
CSS
if CSS_TOKEN_GATE_REPO_ROOT="${repo6}" node "${checker}" >/dev/null 2>&1; then
  echo "失败：应拦截缺少 min-width: 0 的 markdown 主容器" >&2
  exit 1
fi
rm -f "${repo6}/src/shared/styles/md-no-minwidth.css"

# 反例 6b：缺少 <容器类> pre 滚动声明（--cached 与 --from）
md_base_sha="$(git -C "${repo6}" rev-parse HEAD)"
cat > "${repo6}/src/shared/styles/md-no-pre.css" <<'CSS'
.no-pre-md-preview {
  min-width: 0;
}
.no-pre-md-preview pre {
  max-width: 100%;
}
CSS
git -C "${repo6}" add src/shared/styles/md-no-pre.css
if CSS_TOKEN_GATE_REPO_ROOT="${repo6}" node "${checker}" --cached >/dev/null 2>&1; then
  echo "失败：--cached 应拦截缺少 pre 横向滚动规则的 md-preview 主容器" >&2
  exit 1
fi
git -C "${repo6}" commit -q -m "add md-no-pre"
if CSS_TOKEN_GATE_REPO_ROOT="${repo6}" node "${checker}" --from "${md_base_sha}" >/dev/null 2>&1; then
  echo "失败：--from 应拦截缺少 pre 横向滚动规则的 md-preview 主容器" >&2
  exit 1
fi

echo "测试 7：修改既有主容器规则（删除 min-width: 0 或编辑其中属性）时同步触发检查"
repo7="${tmp}/repo7"
setup_repo "${repo7}"
cat > "${repo7}/src/shared/styles/existing-md.css" <<'CSS'
.existing-markdown {
  padding: 8px;
  min-width: 0;
}
.existing-markdown pre {
  overflow-x: auto;
}
CSS
git -C "${repo7}" add src/shared/styles/existing-md.css
git -C "${repo7}" commit -q -m "add existing markdown"

cat > "${repo7}/src/shared/styles/existing-md.css" <<'CSS'
.existing-markdown {
  padding: 12px;
}
.existing-markdown pre {
  overflow-x: auto;
}
CSS
if CSS_TOKEN_GATE_REPO_ROOT="${repo7}" node "${checker}" >/dev/null 2>&1; then
  echo "失败：触及并删掉既有 markdown 容器 min-width: 0 时应阻断" >&2
  exit 1
fi

echo "测试 8：拦截 src/app/app.css 中未包入 @layer base 的裸元素 font/font-size 重置（含 worktree / --cached / --from）"
repo8="${tmp}/repo8"
setup_repo "${repo8}"
mkdir -p "${repo8}/src/app"
cat > "${repo8}/src/app/app.css" <<'CSS'
@layer base {
  button {
    font: inherit;
    letter-spacing: 0;
  }
}
input,
textarea {
  text-transform: none;
}
html {
  font-size: 14px;
}
body {
  font-size: 14px;
}
button:focus-visible {
  font-size: 12px;
}
CSS
CSS_TOKEN_GATE_REPO_ROOT="${repo8}" node "${checker}" >/dev/null
git -C "${repo8}" add src/app/app.css
git -C "${repo8}" commit -q -m "add valid app.css"

# 未分层 button { font: inherit; } -> worktree 阻断
cat >> "${repo8}/src/app/app.css" <<'CSS'
button {
  font: inherit;
}
CSS
if CSS_TOKEN_GATE_REPO_ROOT="${repo8}" node "${checker}" >/dev/null 2>&1; then
  echo "失败：应拦截 src/app/app.css 中未分层的 button { font: inherit; }" >&2
  exit 1
fi
git -C "${repo8}" checkout -- src/app/app.css

# 未分层 input { font-size: 14px; } -> --cached 与 --from 阻断
app_base_sha="$(git -C "${repo8}" rev-parse HEAD)"
cat >> "${repo8}/src/app/app.css" <<'CSS'
input {
  font-size: 14px;
}
CSS
git -C "${repo8}" add src/app/app.css
if CSS_TOKEN_GATE_REPO_ROOT="${repo8}" node "${checker}" --cached >/dev/null 2>&1; then
  echo "失败：--cached 应拦截 src/app/app.css 中未分层的 input { font-size: 14px; }" >&2
  exit 1
fi
git -C "${repo8}" commit -q -m "add unlayered input font-size"
if CSS_TOKEN_GATE_REPO_ROOT="${repo8}" node "${checker}" --from "${app_base_sha}" >/dev/null 2>&1; then
  echo "失败：--from 应拦截 src/app/app.css 中未分层的 input { font-size: 14px; }" >&2
  exit 1
fi

echo "全部 css-tokens 门禁测试通过"
