#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "${script_dir}/../.." && pwd)"
checker="${repo_root}/scripts/check-frontend-suppressions.mjs"

tmp="$(mktemp -d)"
trap 'rm -rf "${tmp}"' EXIT

setup_repo() {
  local dir="$1"
  mkdir -p "${dir}/src/features/demo"
  cat > "${dir}/src/features/demo/legacy.ts" <<'TS'
// eslint-disable-next-line react-refresh/only-export-components
export const legacyValue = 1;
TS
  git -C "${dir}" init -q
  git -C "${dir}" config user.email "test@example.com"
  git -C "${dir}" config user.name "Test"
  git -C "${dir}" add .
  git -C "${dir}" commit -q -m "init"
}

echo "测试 1：干净新增代码通过且不误报同文件存量 eslint-disable"
repo1="${tmp}/repo1"
setup_repo "${repo1}"
cat >> "${repo1}/src/features/demo/legacy.ts" <<'TS'
export const nextValue = 2;
TS
SUPPRESSION_GATE_REPO_ROOT="${repo1}" node "${checker}" >/dev/null

echo "测试 2：新增 eslint-disable 阻断"
repo2="${tmp}/repo2"
setup_repo "${repo2}"
cat > "${repo2}/src/features/demo/bad-eslint.tsx" <<'TSX'
// eslint-disable-next-line react-refresh/only-export-components
export const helper = () => 1;
TSX
if SUPPRESSION_GATE_REPO_ROOT="${repo2}" node "${checker}" >/dev/null 2>&1; then
  echo "失败：应拦截新增 eslint-disable" >&2
  exit 1
fi

echo "测试 3：新增 @ts-ignore / @ts-nocheck / it.skip 阻断"
repo3="${tmp}/repo3"
setup_repo "${repo3}"
cat > "${repo3}/src/features/demo/bad-ts.ts" <<'TS'
// @ts-ignore
export const x = 1;
TS
if SUPPRESSION_GATE_REPO_ROOT="${repo3}" node "${checker}" >/dev/null 2>&1; then
  echo "失败：应拦截新增 @ts-ignore" >&2
  exit 1
fi
rm "${repo3}/src/features/demo/bad-ts.ts"
cat > "${repo3}/src/features/demo/bad.test.ts" <<'TS'
import { it } from "vitest";
it.skip("skipped", () => {});
TS
if SUPPRESSION_GATE_REPO_ROOT="${repo3}" node "${checker}" >/dev/null 2>&1; then
  echo "失败：应拦截新增 it.skip" >&2
  exit 1
fi

echo "测试 4：--cached 与 --from 模式均正确拦截"
repo4="${tmp}/repo4"
setup_repo "${repo4}"
base_sha="$(git -C "${repo4}" rev-parse HEAD)"
cat > "${repo4}/src/features/demo/staged.ts" <<'TS'
// @ts-nocheck
export const y = 1;
TS
git -C "${repo4}" add src/features/demo/staged.ts
if SUPPRESSION_GATE_REPO_ROOT="${repo4}" node "${checker}" --cached >/dev/null 2>&1; then
  echo "失败：--cached 应拦截 @ts-nocheck" >&2
  exit 1
fi
git -C "${repo4}" commit -q -m "add bad ts"
if SUPPRESSION_GATE_REPO_ROOT="${repo4}" node "${checker}" --from "${base_sha}" >/dev/null 2>&1; then
  echo "失败：--from 应拦截 @ts-nocheck" >&2
  exit 1
fi

echo "测试 5：原地改写既有 eslint-disable 注释（净增 0）放行，再加一条（净增 1）阻断"
repo5="${tmp}/repo5"
setup_repo "${repo5}"
cat > "${repo5}/src/features/demo/legacy.ts" <<'TS'
// eslint-disable-next-line react-refresh/only-export-components -- 迁移说明
export const legacyValue = 1;
TS
SUPPRESSION_GATE_REPO_ROOT="${repo5}" node "${checker}" >/dev/null
cat >> "${repo5}/src/features/demo/legacy.ts" <<'TS'
// eslint-disable-next-line react-refresh/only-export-components -- 新增第二条
export const legacyValue2 = 2;
TS
if SUPPRESSION_GATE_REPO_ROOT="${repo5}" node "${checker}" >/dev/null 2>&1; then
  echo "失败：净增第二条 eslint-disable 应阻断" >&2
  exit 1
fi

echo "测试 6：eslint.config.js 具体 src 路径校验（无 TS diff 时也校验，放行通配符与存在文件）"
repo6="${tmp}/repo6"
setup_repo "${repo6}"
cat > "${repo6}/eslint.config.js" <<'JS'
export default [
  {
    files: [
      "src/components/ui/**/*.{ts,tsx}",
      "src/features/demo/legacy.ts",
    ],
  },
];
JS
git -C "${repo6}" add eslint.config.js
git -C "${repo6}" commit -q -m "add valid eslint config"
SUPPRESSION_GATE_REPO_ROOT="${repo6}" node "${checker}" >/dev/null
SUPPRESSION_GATE_REPO_ROOT="${repo6}" node "${checker}" --cached >/dev/null

echo "测试 7：eslint.config.js 含死路径或文件被删时，worktree / --cached / --from 均立即阻断"
stale_base="$(git -C "${repo6}" rev-parse HEAD)"
git -C "${repo6}" rm -q src/features/demo/legacy.ts
if SUPPRESSION_GATE_REPO_ROOT="${repo6}" node "${checker}" >/dev/null 2>&1; then
  echo "失败：worktree 删除被 eslint.config.js 引用的文件后应立即阻断" >&2
  exit 1
fi
if SUPPRESSION_GATE_REPO_ROOT="${repo6}" node "${checker}" --cached >/dev/null 2>&1; then
  echo "失败：--cached 暂存删除被 eslint.config.js 引用的文件后应立即阻断" >&2
  exit 1
fi
git -C "${repo6}" commit -q -m "delete legacy without updating eslint config"
if SUPPRESSION_GATE_REPO_ROOT="${repo6}" node "${checker}" --from "${stale_base}" >/dev/null 2>&1; then
  echo "失败：--from 模式下 HEAD eslint.config.js 含死路径应阻断" >&2
  exit 1
fi

echo "全部 frontend-suppressions 门禁测试通过"
