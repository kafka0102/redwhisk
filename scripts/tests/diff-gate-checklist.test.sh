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

echo "==> 0. --help 输出模式说明且明确脏工作区应省略 --from/--base"
help_out="$(run_check --help)" || fail "--help 应退出 0：${help_out}"
grep -Fq '省略 --from/--base' <<<"${help_out}" || fail "--help 应注明脏工作区省略 --from/--base：${help_out}"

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
grep -Fq '提示：以上共' <<<"${out}" || fail "缺少结尾提示行：${out}"
grep -Fq 'src/demo/widget.tsx:2 -> [compound-gate] isReady && (hasItems || showBadge)' <<<"${out}" || fail "缺少 compound-gate 检出：${out}"
grep -Fq '[1/2] isReady' <<<"${out}" || fail "compound-gate 缺少首项子条件拆分：${out}"
grep -Fq '[2/2] hasItems || showBadge' <<<"${out}" || fail "compound-gate 缺少次项子条件拆分：${out}"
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

echo "==> 4. 提交后支持 --from <ref> 与 --base <ref> 复查"
git -C "${sample}" add src
git -C "${sample}" commit -q -m "feat: add widget and stacked"
from_out="$(run_check --from HEAD~1)" || fail "--from 模式应通过：${from_out}"
grep -Fq 'src/demo/widget.tsx' <<<"${from_out}" || fail "--from 输出缺少 widget.tsx：${from_out}"
base_out="$(run_check --base HEAD~1)" || fail "--base 别名应通过：${base_out}"
grep -Fq 'src/demo/widget.tsx' <<<"${base_out}" || fail "--base 输出缺少 widget.tsx：${base_out}"
base_eq_out="$(run_check --base=HEAD~1)" || fail "--base= 别名应通过：${base_eq_out}"
grep -Fq 'src/demo/widget.tsx' <<<"${base_eq_out}" || fail "--base= 输出缺少 widget.tsx：${base_eq_out}"

echo "==> 5. Rust：忽略未改动行、#[cfg(test)] 块、*_tests.rs 与零参闭包 ||"
mkdir -p "${sample}/src-tauri/src/features/demo"
cat >"${sample}/src-tauri/src/features/demo/legacy.rs" <<'RS'
pub fn untouched(a: bool, b: bool, val: Option<i32>) -> i32 {
    if a && b {
        if a {
            return val.unwrap_or(1);
        }
    }
    0
}
RS
git -C "${sample}" add src-tauri
git -C "${sample}" commit -q -m "feat: add legacy rust"

cat >"${sample}/src-tauri/src/features/demo/legacy.rs" <<'RS'
// modified comment only
pub fn untouched(a: bool, b: bool, val: Option<i32>) -> i32 {
    if a && b {
        if a {
            return val.unwrap_or(1);
        }
    }
    0
}
RS
cat >"${sample}/src-tauri/src/features/demo/service_tests.rs" <<'RS'
pub fn helper_in_test(a: bool, b: bool, x: Option<i32>) -> i32 {
    if a && b {
        if a {
            return x.unwrap_or(0);
        }
    }
    0
}
RS
cat >"${sample}/src-tauri/src/features/demo/service.rs" <<'RS'
pub fn safe_fallback(val: Option<i32>) -> i32 {
    std::thread::spawn(move || 1).join().unwrap_or(val.unwrap_or_else(|| 42))
}

#[cfg(test)]
mod tests {
    #[test]
    fn ignored_test_block(a: bool, b: bool) {
        if a && b {
            if a {
                assert!(true);
            }
        }
    }
}
RS
out="$(run_check --scope rust)" || fail "未命中叠层时 --scope rust 应退出 0：${out}"
grep -Fq 'src-tauri/src/features/demo/service.rs:2 -> [fallback-chain] std::thread::spawn(move || 1).join().unwrap_or(val.unwrap_or_else(|| 42))' <<<"${out}" ||
  fail "缺少 Rust fallback-chain 检出：${out}"
if grep -Fq '[compound-gate]' <<<"${out}"; then
  fail "零参闭包 || 不应误报为 compound-gate，也不应扫描 #[cfg(test)]/未改动/测试文件：${out}"
fi
if grep -Eq 'legacy\.rs|service_tests\.rs|ignored_test_block' <<<"${out}"; then
  fail "不应扫描未改动行、*_tests.rs 或 #[cfg(test)] 块：${out}"
fi

echo "==> 6. Rust：检出 compound-gate、fallback-chain、stacked-gate 且 --scope 隔离生效"
cat >"${sample}/src-tauri/src/features/demo/gates.rs" <<'RS'
pub fn eval_gate(is_ready: bool, has_item: bool, is_open: bool, ref_str: &&str) -> bool {
    if is_ready && (has_item || is_open) && !ref_str.is_empty() {
        if is_ready {
            return true;
        }
    }
    false
}
RS
out="$(run_check --scope rust)" || fail "未加 --fail-on-stacking 时应退出 0：${out}"
grep -Fq 'src-tauri/src/features/demo/gates.rs:2 -> [compound-gate]' <<<"${out}" ||
  fail "缺少 Rust compound-gate 检出：${out}"
grep -Fq '[1/3] is_ready' <<<"${out}" || fail "Rust compound-gate 缺少子条件 [1/3]：${out}"
grep -Fq '[2/3] (has_item || is_open)' <<<"${out}" || fail "Rust compound-gate 缺少子条件 [2/3]：${out}"
grep -Fq '[3/3] !ref_str.is_empty()' <<<"${out}" || fail "Rust compound-gate 缺少子条件 [3/3]：${out}"
grep -Fq 'src-tauri/src/features/demo/gates.rs:3 -> [stacked-gate]' <<<"${out}" ||
  fail "缺少 Rust stacked-gate 检出：${out}"

front_only="$(run_check --scope frontend)" || fail "--scope frontend 应忽略 Rust 文件：${front_only}"
if grep -Fq 'src-tauri/' <<<"${front_only}"; then
  fail "--scope frontend 不应输出 Rust 文件：${front_only}"
fi

set +e
rust_fail_out="$(run_check --scope rust --fail-on-stacking)"
rust_fail_rc=$?
set -e
[[ "${rust_fail_rc}" == "1" ]] || fail "Rust 存在 stacked-gate 时 --fail-on-stacking 应退出 1，实际 ${rust_fail_rc}：${rust_fail_out}"

echo "==> 7. Rust：忽略锁中毒恢复 into_inner()，不掩盖同行或非锁 fallback-chain"
cat >"${sample}/src-tauri/src/lock_poison.rs" <<'EOF'
use std::sync::{Mutex, PoisonError, RwLock};

pub fn recover_locks(m: &Mutex<Option<i32>>, rw: &RwLock<Vec<i32>>) -> i32 {
    let g1 = m.lock().unwrap_or_else(|err| err.into_inner());
    let g2 = rw
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut g3 = rw
        .write()
        .unwrap_or_else(PoisonError::into_inner);
    let _len = g2.len() + g3.len();
    g3.push(1);
    let real_fallback = g1.unwrap_or(0);
    let inline_chain = m.lock().unwrap_or_else(|e| e.into_inner()).unwrap_or(9);
    let non_lock = Some(1).ok_or(()).unwrap_or_else(|_| 0);
    real_fallback + inline_chain + non_lock
}
EOF

lock_out="$(run_check --scope rust --files src-tauri/src/lock_poison.rs)"
if printf '%s\n' "${lock_out}" | grep -Eq 'src-tauri/src/lock_poison\.rs:(4|7|10)\b'; then
  fail "单行/换行 lock poisoning 恢复不应报 fallback-chain：${lock_out}"
fi
printf '%s\n' "${lock_out}" | grep -Fq 'src-tauri/src/lock_poison.rs:13 -> [fallback-chain]' ||
  fail "普通 g1.unwrap_or(0) 仍应报 fallback-chain：${lock_out}"
printf '%s\n' "${lock_out}" | grep -Fq 'src-tauri/src/lock_poison.rs:14 -> [fallback-chain]' ||
  fail "同类恢复同行拼接 .unwrap_or(9) 时仍应报 fallback-chain：${lock_out}"
printf '%s\n' "${lock_out}" | grep -Fq 'src-tauri/src/lock_poison.rs:15 -> [fallback-chain]' ||
  fail "非锁 .ok_or().unwrap_or_else 仍应报 fallback-chain：${lock_out}"

echo "==> 8. 工作区存在未提交改动时误传 --base HEAD / --from HEAD 明确报错退出 2（防静默假绿），干净工作区正常退出 0"
set +e
dirty_from_out="$(run_check --base HEAD)"
dirty_from_rc=$?
set -e
[[ "${dirty_from_rc}" == "2" ]] || fail "未提交工作区误传 --base HEAD 应退出 2，实际 ${dirty_from_rc}：${dirty_from_out}"
grep -Fq '未提交/未跟踪改动' <<<"${dirty_from_out}" || fail "报错信息缺少未提交改动提示：${dirty_from_out}"

git -C "${sample}" checkout -q -- src-tauri/
rm -f "${sample}/src-tauri/src/features/demo/gates.rs" "${sample}/src-tauri/src/features/demo/service.rs" "${sample}/src-tauri/src/features/demo/service_tests.rs" "${sample}/src-tauri/src/lock_poison.rs"
clean_from_out="$(run_check --base HEAD)" || fail "干净工作区传 --base HEAD 应正常退出 0：${clean_from_out}"
[[ -z "${clean_from_out}" ]] || fail "干净工作区无改动时应安静无输出，实际：${clean_from_out}"

echo "PASS: diff 静态核对清单脚本符合预期"
