#!/usr/bin/env bash
# 契约测试：check-diff-gate-checklist.mjs 识别新增可选默认值、复合 &&/|| 门控与同作用域叠层重复门控，忽略未改动行与测试文件。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
script="${repo_root}/scripts/check-diff-gate-checklist.mjs"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

sample="${tmp_dir}/repo"
mkdir -p "${sample}/src/demo" "${sample}/node_modules"
ln -s "${repo_root}/node_modules/typescript" "${sample}/node_modules/typescript"
git -C "${sample}" init -q
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"

cat >"${sample}/src/demo/panel.ts" <<'TS'
export function legacyPanel(legacyFlag = false, a = false, b = false): boolean {
  if (a && b) {
    if (a) {
      return true;
    }
  }
  return legacyFlag;
}
TS

git -C "${sample}" add src
git -C "${sample}" commit -q -m "init"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

run_check() {
  DIFF_GATE_CHECKLIST_REPO_ROOT="${sample}" node "${script}" "$@" 2>&1
}

echo "==> 1. 仅改已有注释或无新默认值/复合门控时安静通过"
cat >"${sample}/src/demo/panel.ts" <<'TS'
// comment updated
export function legacyPanel(legacyFlag = false, a = false, b = false): boolean {
  if (a && b) {
    if (a) {
      return true;
    }
  }
  return legacyFlag;
}
TS
out="$(run_check)" || fail "未改目标语法行时不应失败：${out}"
[[ -z "${out}" ]] || fail "未命中清单时应安静无输出，实际：${out}"

echo "==> 2. 检出新增可选 prop 默认值、复合 &&/|| 门控链，忽略测试文件"
cat >"${sample}/src/demo/widget.tsx" <<'TSX'
export function Widget({ showBadge = true, isReady = false, hasItems = false }: { showBadge?: boolean; isReady?: boolean; hasItems?: boolean }) {
  return isReady && (hasItems || showBadge);
}
TSX
cat >"${sample}/src/demo/widget.test.tsx" <<'TSX'
export function fixture(x = 1, a = false, b = false) {
  return a && b && x > 0;
}
TSX
out="$(run_check)" || fail "默认清单模式应退出 0，实际：${out}"
grep -Fq 'src/demo/widget.tsx:1 -> [optional-default] showBadge = true' <<<"${out}" || fail "缺少 optional-default 检出：${out}"
grep -Fq 'src/demo/widget.tsx:2 -> [compound-gate] isReady && (hasItems || showBadge)' <<<"${out}" || fail "缺少 compound-gate 检出：${out}"
if grep -Fq 'widget.test.tsx' <<<"${out}"; then
  fail "不应扫描测试文件：${out}"
fi

echo "==> 3. 检出同函数嵌套叠层重复门控且 --fail-on-stacking 退出非 0"
cat >"${sample}/src/demo/stacked.ts" <<'TS'
export function checkStacked(isActive: boolean, isReady: boolean): boolean {
  if (isActive && isReady) {
    if (isActive) {
      return true;
    }
  }
  return false;
}
TS
out="$(run_check)" || fail "未传 --fail-on-stacking 时应仅告警退出 0：${out}"
grep -Fq '[stacked-gate]' <<<"${out}" || fail "缺少 stacked-gate 告警：${out}"

set +e
fail_out="$(run_check --fail-on-stacking)"
fail_rc=$?
set -e
[[ "${fail_rc}" == "1" ]] || fail "--fail-on-stacking 存在叠层时应退出 1，实际为 ${fail_rc}：${fail_out}"
grep -Fq 'stacked-gate' <<<"${fail_out}" || fail "缺少 stacked-gate 错误说明：${fail_out}"

echo "==> 4. 提交后支持 --from <ref> 复查"
git -C "${sample}" add src
git -C "${sample}" commit -q -m "feat: add widget and stacked"
from_out="$(run_check --from HEAD~1)" || fail "--from 模式应通过：${from_out}"
grep -Fq 'src/demo/widget.tsx' <<<"${from_out}" || fail "--from 输出缺少 widget.tsx：${from_out}"

echo "PASS: diff 静态核对清单脚本符合预期"
