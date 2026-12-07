#!/usr/bin/env bash
# 契约测试：check-unused-exports.mjs 拦截新增未使用值导出，放行各类引用/类型导出/测试引用/白名单目录，支持 --cached 与 --from。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
script="${repo_root}/scripts/check-unused-exports.mjs"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

sample="${tmp_dir}/repo"
mkdir -p "${sample}/src/features/demo" "${sample}/src/components/ui"
git -C "${sample}" init -q
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"

cat >"${sample}/src/features/demo/legacy.ts" <<'TS'
export const legacyUnused = () => "legacy";
export const legacyBase = () => "base";
TS
cat >"${sample}/src/features/demo/helper.ts" <<'TS'
export const existingHelper = () => 1;
TS
cat >"${sample}/src/features/demo/consumer.ts" <<'TS'
import { existingHelper } from "./helper";
export const runConsumer = () => existingHelper();
TS

git -C "${sample}" add src
git -C "${sample}" commit -q -m "init"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

run_gate() {
  UNUSED_EXPORTS_GATE_REPO_ROOT="${sample}" node "${script}" "$@" 2>&1
}

echo "==> 1. 基线遗留死导出在仅改其它逻辑时不应误报"
cat >"${sample}/src/features/demo/legacy.ts" <<'TS'
export const legacyUnused = () => "legacy-updated";
export const legacyBase = () => "base";
TS
out="$(run_gate)" || fail "基线已存在导出的修改不应误报：${out}"

echo "==> 2. 新增未引用值导出应失败"
cat >"${sample}/src/features/demo/helper.ts" <<'TS'
export const existingHelper = () => 1;
export function deadExport() { return 42; }
TS
if out="$(run_gate)"; then
  fail "新增未引用值导出应失败，实际通过：${out}"
fi
[[ "${out}" == *"src/features/demo/helper.ts: deadExport"* ]] || fail "缺少精确死导出报错：${out}"

echo "==> 3. 新增 interface/type/export type 与 src/components/ui/*、index.ts 均放行"
cat >"${sample}/src/features/demo/helper.ts" <<'TS'
export const existingHelper = () => 1;
export interface UnusedTypeOnly { id: string }
export type UnusedAliasOnly = string;
type InternalType = number;
export type { InternalType };
TS
cat >"${sample}/src/components/ui/widget.tsx" <<'TS'
export function WidgetExtra() { return null; }
TS
cat >"${sample}/src/features/demo/index.ts" <<'TS'
export const barrelExtra = 1;
TS
out="$(run_gate)" || fail "类型导出、components/ui 与 index.ts 应放行，实际失败：${out}"

echo "==> 4. 通过相对导入、@/ 别名导入、as 重命名或仅被测试文件引用时应通过"
cat >"${sample}/src/features/demo/helper.ts" <<'TS'
export const existingHelper = () => 1;
export const relUsed = () => 2;
export const aliasUsed = () => 3;
export const renamedUsed = () => 4;
export const testOnlyUsed = () => 5;
TS
cat >"${sample}/src/features/demo/consumer.ts" <<'TS'
import { existingHelper, relUsed, renamedUsed as localRenamed } from "./helper";
import { aliasUsed } from "@/features/demo/helper";
export const runConsumer = () =>
  existingHelper() + relUsed() + localRenamed() + aliasUsed();
TS
cat >"${sample}/src/features/demo/helper.test.ts" <<'TS'
import { testOnlyUsed } from "./helper";
export const check = () => testOnlyUsed();
TS
out="$(run_gate)" || fail "各类有效引用应通过，实际失败：${out}"

echo "==> 5. --cached 模式仅检查暂存区状态"
cat >"${sample}/src/features/demo/helper.ts" <<'TS'
export const existingHelper = () => 1;
export const stagedDead = () => 99;
TS
git -C "${sample}" add src/features/demo/helper.ts src/features/demo/consumer.ts src/features/demo/helper.test.ts
# 工作区补引用但未暂存时，--cached 仍应拦截 stagedDead
cat >"${sample}/src/features/demo/consumer.ts" <<'TS'
import { existingHelper, stagedDead } from "./helper";
export const runConsumer = () => existingHelper() + stagedDead();
TS
if out="$(run_gate --cached)"; then
  fail "--cached 下未暂存的引用不应放行 stagedDead：${out}"
fi
[[ "${out}" == *"stagedDead"* ]] || fail "--cached 输出缺少 stagedDead：${out}"

git -C "${sample}" add src/features/demo/consumer.ts
out="$(run_gate --cached)" || fail "--cached 在引用暂存后应通过：${out}"

echo "==> 6. --from HEAD~1 口径正确检测已提交 diff"
git -C "${sample}" commit -q -m "commit with stagedDead used"
cat >"${sample}/src/features/demo/committed-dead.ts" <<'TS'
export const committedUnusedFn = () => 1;
TS
git -C "${sample}" add src/features/demo/committed-dead.ts
git -C "${sample}" commit -q -m "commit unused export"
if out="$(run_gate --from HEAD~1)"; then
  fail "--from HEAD~1 应检出 committedUnusedFn，实际通过：${out}"
fi
[[ "${out}" == *"committedUnusedFn"* ]] || fail "--from 输出缺少 committedUnusedFn：${out}"

cat >"${sample}/src/features/demo/use-committed.ts" <<'TS'
import { committedUnusedFn } from "./committed-dead";
export const keepAlive = () => committedUnusedFn();
TS
git -C "${sample}" add src/features/demo/use-committed.ts
git -C "${sample}" commit -q -m "consume committed export"
# 清理 use-committed 自身的 keepAlive，改为非导出消费测试
cat >"${sample}/src/features/demo/use-committed.ts" <<'TS'
import { committedUnusedFn } from "./committed-dead";
void committedUnusedFn();
TS
git -C "${sample}" add src/features/demo/use-committed.ts
git -C "${sample}" commit -q --amend -m "consume committed export"
out="$(run_gate --from HEAD~2)" || fail "--from HEAD~2 在消费后应通过：${out}"
[[ "${out}" != *"fatal:"* ]] || fail "--from 存在新增文件时不应输出 git fatal stderr：${out}"

echo "PASS: check-unused-exports 契约测试全部通过"
