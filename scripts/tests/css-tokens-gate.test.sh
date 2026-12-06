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

echo "全部 css-tokens 门禁测试通过"
