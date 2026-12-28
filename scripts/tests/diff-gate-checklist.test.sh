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

echo "==> 9. Rust 跨多行 && / || 必须保留首段 [1/N] 与完整子条件且不重复拆行"
cat >"${sample}/src-tauri/src/multiline_rust.rs" <<'RS'
pub fn match_multiline(items: &[&str], flag: bool, last: Option<usize>) -> bool {
    let ok = flag
        && items.len() > 1;
    let guarded = items.iter().enumerate().any(|(idx, item)| {
        if let Some(prev) = last {
            if idx <= prev {
                return false;
            }
        }
        !item.is_empty()
            && items.len() >= 2
    });
    if items.len() >= 2
        && matches!(items.last(), Some(&"x"))
    {
        return ok && guarded;
    }
    false
}
RS
multi_out="$(run_check --scope rust --files src-tauri/src/multiline_rust.rs)" ||
  fail "无叠层多行 Rust 应退出 0：${multi_out}"
grep -Fq 'src-tauri/src/multiline_rust.rs:2 -> [compound-gate]' <<<"${multi_out}" ||
  fail "缺少多行 let 复合门控首行：${multi_out}"
grep -Fq '[1/2] flag' <<<"${multi_out}" || fail "多行 let 缺少首段 [1/2] flag：${multi_out}"
grep -Fq '[2/2] items.len() > 1' <<<"${multi_out}" || fail "多行 let 缺少次段 [2/2]：${multi_out}"
grep -Fq 'src-tauri/src/multiline_rust.rs:10 -> [compound-gate] !item.is_empty() && items.len() >= 2' <<<"${multi_out}" ||
  fail "前置 if let 语句块不应吞入后方多行 && 复合门控：${multi_out}"
grep -Fq 'src-tauri/src/multiline_rust.rs:13 -> [compound-gate]' <<<"${multi_out}" ||
  fail "缺少多行 if 复合门控首行：${multi_out}"
grep -Fq '[1/2] items.len() >= 2' <<<"${multi_out}" || fail "多行 if 缺少首段 [1/2]：${multi_out}"
grep -Fq '[2/2] matches!(items.last(), Some(&"x"))' <<<"${multi_out}" || fail "多行 if 缺少次段 [2/2]：${multi_out}"
compound_count="$(printf '%s\n' "${multi_out}" | grep -c '\[compound-gate\]' || true)"
[[ "${compound_count}" == "4" ]] || fail "多行复合门控应精确报告 4 条，实际 ${compound_count}：${multi_out}"

echo "==> 10. Rust 与 TS 空真冗余（is_empty || ...all / length === 0 || ...every）拦截，不同接收者不误报"
cat >"${sample}/src-tauri/src/vacuous_rust.rs" <<'RS'
pub fn is_blank_rust(line: &str) -> bool {
    if line.is_empty()
        || line.starts_with('#')
        || line.chars().all(|c| c == ' ' || c == '\t')
    {
        return true;
    }
    false
}
RS
cat >"${sample}/src-tauri/src/vacuous_rust_ok.rs" <<'RS'
pub fn diff_recv_rust(a: &str, b: &str) -> bool {
    a.is_empty() || b.chars().all(|c| c == ' ')
}
RS
set +e
vac_rust_fail_out="$(run_check --scope rust --files src-tauri/src/vacuous_rust.rs --fail-on-stacking 2>&1)"
vac_rust_fail_rc=$?
set -e
[[ "${vac_rust_fail_rc}" == "1" ]] || fail "Rust 空真冗余应触发 --fail-on-stacking 退出 1：${vac_rust_fail_out}"
grep -Fq '[stacked-gate]' <<<"${vac_rust_fail_out}" || fail "Rust 空真冗余缺少 [stacked-gate]：${vac_rust_fail_out}"
run_check --scope rust --files src-tauri/src/vacuous_rust_ok.rs --fail-on-stacking >/dev/null ||
  fail "不同接收者的 is_empty || chars().all 不应误报"

cat >"${sample}/src/demo/vacuous_ts.ts" <<'TS'
export function isBlankTs(items: string[]): boolean {
  return items.length === 0 || items.every((x) => x.trim() === "");
}
TS
cat >"${sample}/src/demo/vacuous_ts_ok.ts" <<'TS'
export function diffRecvTs(a: string[], b: string[]): boolean {
  return a.length === 0 || b.every((x) => x === "");
}
TS
set +e
vac_ts_fail_out="$(run_check --scope frontend --files src/demo/vacuous_ts.ts --fail-on-stacking 2>&1)"
vac_ts_fail_rc=$?
set -e
[[ "${vac_ts_fail_rc}" == "1" ]] || fail "TS 空真冗余应触发 --fail-on-stacking 退出 1：${vac_ts_fail_out}"
grep -Fq '[stacked-gate]' <<<"${vac_ts_fail_out}" || fail "TS 空真冗余缺少 [stacked-gate]：${vac_ts_fail_out}"
run_check --scope frontend --files src/demo/vacuous_ts_ok.ts --fail-on-stacking >/dev/null ||
  fail "TS 不同接收者 length === 0 || every 不应误报"

echo "==> 11. TS >= 3 操作数的多级 ?? 回退链输出 fallback-chain（仅报一次），2 操作数 ?? 不噪音"
cat >"${sample}/src/demo/fallback_chain.ts" <<'TS'
export function pickDetail(cmd?: string, label?: string): string {
  const simple = cmd ?? "fallback";
  const threeLevel = cmd ?? label ?? ".worktreeinclude";
  return simple + threeLevel;
}
TS
fb_ts_out="$(run_check --scope frontend --files src/demo/fallback_chain.ts --fail-on-stacking)" ||
  fail "TS 多级 ?? 回退链仅列清单，不应使 --fail-on-stacking 失败：${fb_ts_out}"
grep -Fq 'src/demo/fallback_chain.ts:3 -> [fallback-chain]' <<<"${fb_ts_out}" ||
  fail "TS 3 级 ?? 应在第 3 行报 fallback-chain：${fb_ts_out}"
grep -Fq '[1/3] cmd' <<<"${fb_ts_out}" || fail "缺少 [1/3] cmd：${fb_ts_out}"
grep -Fq '[2/3] label' <<<"${fb_ts_out}" || fail "缺少 [2/3] label：${fb_ts_out}"
grep -Fq '[3/3] ".worktreeinclude"' <<<"${fb_ts_out}" || fail '缺少 [3/3] ".worktreeinclude"：'"${fb_ts_out}"
if grep -Fq 'src/demo/fallback_chain.ts:2 -> [fallback-chain]' <<<"${fb_ts_out}"; then
  fail "普通 2 操作数 ?? 不应产生 fallback-chain 噪音：${fb_ts_out}"
fi
fb_ts_count="$(printf '%s\n' "${fb_ts_out}" | grep -c '\[fallback-chain\]' || true)"
[[ "${fb_ts_count}" == "1" ]] || fail "TS 3 级 ?? 应仅在顶层报告 1 条，实际 ${fb_ts_count}：${fb_ts_out}"

rm -f "${sample}/src-tauri/src/multiline_rust.rs" "${sample}/src-tauri/src/vacuous_rust.rs" "${sample}/src-tauri/src/vacuous_rust_ok.rs" "${sample}/src/demo/vacuous_ts.ts" "${sample}/src/demo/vacuous_ts_ok.ts" "${sample}/src/demo/fallback_chain.ts"

echo "==> 11. index.html 内联 <script> 复合门控与叠层拦截（跳过外链 <script src=...>）"
cat >"${sample}/index.html" <<'HTML'
<!doctype html>
<html>
  <head>
    <script>
      (function () {
        var params = new URLSearchParams(window.location.search);
        if (
          params.get("surface") === "session-monitor" &&
          (params.get("ownerWindowLabel") || "").trim().length > 0
        ) {
          document.documentElement.classList.add("session-monitor-window");
        }
      })();
    </script>
  </head>
  <body>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
HTML
html_out="$(run_check --scope frontend)" || fail "index.html 无叠层复合门控应退出 0：${html_out}"
grep -Fq 'index.html:8 -> [compound-gate]' <<<"${html_out}" ||
  fail "index.html 缺少准确行号 [compound-gate]：${html_out}"
grep -Fq '[1/2] params.get("surface") === "session-monitor"' <<<"${html_out}" ||
  fail "index.html 缺少 [1/2] 子条件：${html_out}"
grep -Fq '[2/2] (params.get("ownerWindowLabel") || "").trim().length > 0' <<<"${html_out}" ||
  fail "index.html 缺少 [2/2] 子条件：${html_out}"
if grep -Fq '/src/main.tsx' <<<"${html_out}"; then
  fail "外链 <script src=...> 不应进入清单：${html_out}"
fi

cat >"${sample}/index.html" <<'HTML'
<!doctype html>
<html>
  <head>
    <script>
      function boot(ok) {
        if (ok) {
          if (ok) {
            return 1;
          }
        }
        return 0;
      }
    </script>
  </head>
  <body></body>
</html>
HTML
set +e
html_stack_out="$(run_check --scope frontend --files index.html --fail-on-stacking 2>&1)"
html_stack_rc=$?
set -e
[[ "${html_stack_rc}" == "1" ]] || fail "index.html 内联脚本叠层门控应触发 --fail-on-stacking 退出 1：${html_stack_out}"
grep -Fq 'index.html:7 -> [stacked-gate]' <<<"${html_stack_out}" ||
  fail "index.html 叠层门控缺少准确行号 [stacked-gate]：${html_stack_out}"
rm -f "${sample}/index.html"

echo "==> 12. optional-prop 与 redundant-size-guard 检出及不误报/不阻断验证"
cat >"${sample}/src/demo/options-and-guard.ts" <<'TS'
export interface DemoOptions {
  hiddenSessionIds?: ReadonlySet<number>;
}

export interface RawPayload {
  ignoredOptional?: string;
}

export type CallbackAlias = (
  cbArg?: number,
) => void;

export function buildView(
  list: number[],
  options: { strictMode?: boolean },
  fallbackLabel?: string,
  hiddenIds?: ReadonlySet<number>,
) {
  const filtered =
    hiddenIds && hiddenIds.size > 0
      ? list.filter((item) => !hiddenIds.has(item))
      : list;
  const firstOnly =
    list && list.length > 0 ? list[0] : null;
  const mapped =
    list && list.length > 0
      ? list.map((item) => item + 1)
      : list;
  void options;
  void fallbackLabel;
  return { filtered, firstOnly, mapped };
}
TS
opt_guard_out="$(run_check --scope frontend --files src/demo/options-and-guard.ts --fail-on-stacking 2>&1)" ||
  fail "optional-prop 与 redundant-size-guard 不应被 --fail-on-stacking 阻断：${opt_guard_out}"
grep -Fq 'src/demo/options-and-guard.ts:2 -> [optional-prop] hiddenSessionIds?: ReadonlySet<number>;' <<<"${opt_guard_out}" ||
  fail "缺少 DemoOptions 可选属性检出：${opt_guard_out}"
grep -Fq 'src/demo/options-and-guard.ts:15 -> [optional-prop] strictMode?: boolean' <<<"${opt_guard_out}" ||
  fail "缺少内联对象参数可选属性检出：${opt_guard_out}"
grep -Fq 'src/demo/options-and-guard.ts:16 -> [optional-prop] fallbackLabel?: string' <<<"${opt_guard_out}" ||
  fail "缺少无默认值可选参数检出：${opt_guard_out}"
grep -Fq 'src/demo/options-and-guard.ts:20 -> [redundant-size-guard]' <<<"${opt_guard_out}" ||
  fail "缺少 size > 0 .filter redundant-size-guard 预警：${opt_guard_out}"
grep -Fq 'src/demo/options-and-guard.ts:26 -> [redundant-size-guard]' <<<"${opt_guard_out}" ||
  fail "缺少 length > 0 .map redundant-size-guard 预警：${opt_guard_out}"
if grep -Fq 'ignoredOptional' <<<"${opt_guard_out}"; then
  fail "普通非 Props/Options DTO 接口可选字段不应误报：${opt_guard_out}"
fi
if grep -Fq 'cbArg' <<<"${opt_guard_out}"; then
  fail "回调函数类型参数可选签名不应误报：${opt_guard_out}"
fi
if grep -Fq 'src/demo/options-and-guard.ts:24 -> [redundant-size-guard]' <<<"${opt_guard_out}"; then
  fail "非 filter/map/forEach 的 length > 0 守卫不应误报：${opt_guard_out}"
fi
rm -f "${sample}/src/demo/options-and-guard.ts"

echo "==> 13. TS 早退后顺序重复门控拦截（|| 早退与单句早退）及重赋值/函数调用/未改动行防误报"
cat >"${sample}/src/demo/early_exit_repeat.ts" <<'TS'
export function dupAfterEarlyReturn(x: string | undefined, y: boolean): number {
  if (x === undefined) {
    return 0;
  }
  if (x === undefined || !y) {
    return 1;
  }
  return 2;
}

export function dupFromOrEarlyReturn(a: boolean, b: boolean): number {
  if (a || b) return 0;
  if (b) return 1;
  return 2;
}
TS
set +e
early_fail_out="$(run_check --scope frontend --files src/demo/early_exit_repeat.ts --fail-on-stacking 2>&1)"
early_fail_rc=$?
set -e
[[ "${early_fail_rc}" == "1" ]] || fail "TS 早退后顺序重复条件应触发 --fail-on-stacking 退出 1：${early_fail_out}"
early_stack_count="$(printf '%s\n' "${early_fail_out}" | grep -c '\[stacked-gate\]' || true)"
[[ "${early_stack_count}" == "2" ]] || fail "TS 早退重复条件应命中 2 条 stacked-gate，实际 ${early_stack_count}：${early_fail_out}"
grep -Fq 'src/demo/early_exit_repeat.ts:5 -> [stacked-gate]' <<<"${early_fail_out}" ||
  fail "缺少第 5 行早退重复条件告警：${early_fail_out}"
grep -Fq 'src/demo/early_exit_repeat.ts:13 -> [stacked-gate]' <<<"${early_fail_out}" ||
  fail "缺少第 13 行 || 早退子条件重复告警：${early_fail_out}"

cat >"${sample}/src/demo/early_exit_safe.ts" <<'TS'
export function reassignedAndCalls(
  initX: string | undefined,
  next: () => string | undefined,
  hasMore: () => boolean,
): number {
  let x = initX;
  if (x === undefined) return 0;
  x = next();
  if (x === undefined) return 1;
  if (hasMore()) return 2;
  if (hasMore()) return 3;
  return 4;
}
TS
run_check --scope frontend --files src/demo/early_exit_safe.ts --fail-on-stacking >/dev/null ||
  fail "重赋值与含函数调用早退不应误报"
rm -f "${sample}/src/demo/early_exit_repeat.ts" "${sample}/src/demo/early_exit_safe.ts"

cat >"${sample}/src/demo/early_exit_untouched.ts" <<'TS'
export function legacyRepeat(x: string | undefined): number {
  if (x === undefined) return 0;
  if (x === undefined) return 1;
  return 2;
}
TS
git -C "${sample}" add src/demo/early_exit_untouched.ts
git -C "${sample}" commit -q -m "add untouched legacy early exit"
cat >"${sample}/src/demo/early_exit_untouched.ts" <<'TS'
export function legacyRepeat(x: string | undefined): number {
  if (x === undefined) return 0;
  if (x === undefined) return 1;
  const untouchedEdit = 42;
  return untouchedEdit;
}
TS
untouched_early_out="$(run_check --scope frontend --fail-on-stacking)" ||
  fail "未触及的历史早退重复行不应误报退出非 0：${untouched_early_out}"
if grep -Fq 'early_exit_untouched.ts:3' <<<"${untouched_early_out}"; then
  fail "未触及的历史早退重复行不应进入 stacked-gate：${untouched_early_out}"
fi
git -C "${sample}" checkout -- src/demo/early_exit_untouched.ts

echo "==> 14. 检出同 diff 新增可选 prop 的 JSX 调用点透传（optional-prop-wiring）并防误报"
cat >"${sample}/src/demo/child-panel.tsx" <<'TSX'
interface ChildPanelProps {
  availableLabels?: string[];
  className?: string;
}
export function ChildPanel({ availableLabels = [], showTip = false }: ChildPanelProps & { showTip?: boolean }) {
  return <div data-count={availableLabels.length} data-tip={showTip} />;
}
TSX
cat >"${sample}/src/demo/parent-panel.tsx" <<'TSX'
import { ChildPanel } from "./child-panel";
export function ParentPanel() {
  const labels = ["perf"];
  const legacyOnly = true;
  return (
    <div className="wrap">
      <ChildPanel availableLabels={labels} showTip={true} className="x" legacyProp={legacyOnly} />
    </div>
  );
}
TSX
wiring_out="$(run_check --scope frontend --fail-on-stacking)" ||
  fail "optional-prop-wiring 为非阻断预警不应使 --fail-on-stacking 退出非 0：${wiring_out}"
grep -Fq 'src/demo/parent-panel.tsx:7 -> [optional-prop-wiring] <ChildPanel availableLabels={...}>' <<<"${wiring_out}" ||
  fail "缺少 availableLabels 的 optional-prop-wiring 检出：${wiring_out}"
grep -Fq 'src/demo/parent-panel.tsx:7 -> [optional-prop-wiring] <ChildPanel showTip={...}>' <<<"${wiring_out}" ||
  fail "缺少 showTip 的 optional-prop-wiring 检出：${wiring_out}"
if grep -Fq 'className=' <<<"${wiring_out}" || grep -Fq 'legacyProp=' <<<"${wiring_out}"; then
  fail "通用 DOM 属性与未声明新增可选 prop 不应误报为 optional-prop-wiring：${wiring_out}"
fi
rm -f "${sample}/src/demo/child-panel.tsx" "${sample}/src/demo/parent-panel.tsx"

echo "==> 15. 检出 React 19 仅守卫 setState 的 !isMountedRef.current（untestable-unmount-setstate）并防误报"
cat >"${sample}/src/demo/unmount_setstate.ts" <<'TS'
export function pollEffect(
  isMountedRef: { current: boolean },
  isStale: boolean,
  setCwd: (next: string) => void,
  onDone: (next: string) => void,
  lastRef: { current: string },
) {
  if (!isMountedRef.current || isStale) {
    return;
  }
  setCwd("/tmp");
}

export function pollSafeCallback(
  isMountedRef: { current: boolean },
  setCwd: (next: string) => void,
  onDone: (next: string) => void,
) {
  if (!isMountedRef.current) {
    return;
  }
  setCwd("/tmp");
  onDone("/tmp");
}

export function pollSafeRefWrite(
  isMountedRef: { current: boolean },
  setCwd: (next: string) => void,
  lastRef: { current: string },
) {
  if (!isMountedRef.current) {
    return;
  }
  lastRef.current = "/tmp";
  setCwd("/tmp");
}
TS
unmount_out="$(run_check --scope frontend --files src/demo/unmount_setstate.ts --fail-on-stacking)" ||
  fail "untestable-unmount-setstate 为非阻断预警不应使 --fail-on-stacking 退出非 0：${unmount_out}"
unmount_count="$(printf '%s\n' "${unmount_out}" | grep -c '\[untestable-unmount-setstate\]' || true)"
[[ "${unmount_count}" == "1" ]] ||
  fail "仅纯 setState 尾块应命中 1 次 untestable-unmount-setstate，实际 ${unmount_count}：${unmount_out}"
grep -Fq 'src/demo/unmount_setstate.ts:8 -> [untestable-unmount-setstate]' <<<"${unmount_out}" ||
  fail "缺少第 8 行 untestable-unmount-setstate 预警：${unmount_out}"
rm -f "${sample}/src/demo/unmount_setstate.ts"

echo "==> 16. 检出跨调用透传重复可选默认值（duplicate-prop-default）并在单一真源/不同名/无默认值时不误报"
cat >"${sample}/src/demo/use-draft-hook.ts" <<'TS'
export function useDraft({ isVisible = true }: { isVisible?: boolean }) {
  return isVisible;
}
TS
cat >"${sample}/src/demo/draft-view.tsx" <<'TSX'
import { useDraft } from "./use-draft-hook";

export function DraftView({ isVisible = true }: { isVisible?: boolean }) {
  return useDraft({ isVisible });
}
TSX
set +e
dup_hook_out="$(run_check --scope frontend --fail-on-stacking 2>&1)"
dup_hook_rc=$?
set -e
[[ "${dup_hook_rc}" == "1" ]] || fail "对象参数透传重复默认值应使 --fail-on-stacking 退出 1，实际 ${dup_hook_rc}：${dup_hook_out}"
grep -Fq 'src/demo/draft-view.tsx:3 -> [duplicate-prop-default]' <<<"${dup_hook_out}" ||
  fail "缺少 DraftView -> useDraft 的 duplicate-prop-default 检出：${dup_hook_out}"

cat >"${sample}/src/demo/inner-panel.tsx" <<'TSX'
export function InnerPanel({ isVisible = true }: { isVisible?: boolean }) {
  return isVisible ? <div /> : null;
}
TSX
cat >"${sample}/src/demo/outer-panel.tsx" <<'TSX'
import { InnerPanel } from "./inner-panel";

export function OuterPanel({ isVisible = true }: { isVisible?: boolean }) {
  return <InnerPanel isVisible={isVisible} />;
}
TSX
set +e
dup_jsx_out="$(run_check --scope frontend --files src/demo/inner-panel.tsx src/demo/outer-panel.tsx --fail-on-stacking 2>&1)"
dup_jsx_rc=$?
set -e
[[ "${dup_jsx_rc}" == "1" ]] || fail "JSX 属性透传重复默认值应使 --fail-on-stacking 退出 1，实际 ${dup_jsx_rc}：${dup_jsx_out}"
grep -Fq 'src/demo/outer-panel.tsx:3 -> [duplicate-prop-default]' <<<"${dup_jsx_out}" ||
  fail "缺少 OuterPanel -> InnerPanel 的 duplicate-prop-default 检出：${dup_jsx_out}"

# 反例 1：外层移除默认值，仅保留被调方单一真源
cat >"${sample}/src/demo/draft-view.tsx" <<'TSX'
import { useDraft } from "./use-draft-hook";

export function DraftView({ isVisible }: { isVisible?: boolean }) {
  return useDraft({ isVisible });
}
TSX
single_source_out="$(run_check --scope frontend --files src/demo/use-draft-hook.ts src/demo/draft-view.tsx --fail-on-stacking)" ||
  fail "仅被调方持有唯一默认值时不应触发 duplicate-prop-default：${single_source_out}"
if grep -Fq '[duplicate-prop-default]' <<<"${single_source_out}"; then
  fail "单一默认值真源不应误报 duplicate-prop-default：${single_source_out}"
fi

# 反例 2：不同 prop 名 / 内层无默认值
cat >"${sample}/src/demo/diff-inner.tsx" <<'TSX'
export function DiffInner({ showHeader = true, plainFlag }: { showHeader?: boolean; plainFlag?: boolean }) {
  return showHeader && plainFlag ? <div /> : null;
}
TSX
cat >"${sample}/src/demo/diff-outer.tsx" <<'TSX'
import { DiffInner } from "./diff-inner";

export function DiffOuter({ isVisible = true, plainFlag = false }: { isVisible?: boolean; plainFlag?: boolean }) {
  return <DiffInner showHeader={isVisible} plainFlag={plainFlag} />;
}
TSX
diff_name_out="$(run_check --scope frontend --files src/demo/diff-inner.tsx src/demo/diff-outer.tsx --fail-on-stacking)" ||
  fail "不同 prop 名或内层无默认值时不应触发 duplicate-prop-default：${diff_name_out}"
if grep -Fq '[duplicate-prop-default]' <<<"${diff_name_out}"; then
  fail "不同 prop 名或内层无默认值不应误报 duplicate-prop-default：${diff_name_out}"
fi
rm -f "${sample}/src/demo/use-draft-hook.ts" "${sample}/src/demo/draft-view.tsx" "${sample}/src/demo/inner-panel.tsx" "${sample}/src/demo/outer-panel.tsx" "${sample}/src/demo/diff-inner.tsx" "${sample}/src/demo/diff-outer.tsx"

echo "==> --json 输出结构、精确 AST 位置切片与 --fail-on-stacking 退出码"
empty_json="$(run_check --scope frontend --json)" || fail "无改动时 --json 应退出 0：${empty_json}"
node -e '
  const data = JSON.parse(process.argv[1]);
  if (data.totalFindings !== 0 || !Array.isArray(data.files) || data.files.length !== 0) {
    console.error("unexpected empty json:", data);
    process.exit(1);
  }
' "${empty_json}"

cat >"${sample}/src/demo/json-child.tsx" <<'TSX'
export function JsonChild({ showIcon = true }: { showIcon?: boolean }) {
  return showIcon ? <span /> : null;
}
TSX
cat >"${sample}/src/demo/json-parent.tsx" <<'TSX'
import { JsonChild } from "./json-child";
export function JsonParent(a: boolean, b: boolean, x?: string, y?: string) {
  const label = x ?? y ?? "fallback";
  return a && b ? <JsonChild showIcon={a} /> : <span>{label}</span>;
}
TSX
json_out="$(run_check --scope frontend --json)" || fail "--json 模式应退出 0：${json_out}"
node - "${sample}" "${json_out}" <<'NODE'
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const [sampleRoot, rawJson] = process.argv.slice(2);
const data = JSON.parse(rawJson);
assert.ok(data.totalFindings >= 4);
const byKind = new Map();
for (const file of data.files) {
  const text = fs.readFileSync(path.join(sampleRoot, file.relPath), "utf8");
  for (const item of file.findings) {
    if (!byKind.has(item.kind)) byKind.set(item.kind, { item, text });
  }
}

const optDef = byKind.get("optional-default");
assert.ok(optDef?.item.meta);
assert.equal(
  optDef.text.slice(optDef.item.meta.initializerStart, optDef.item.meta.initializerEnd),
  "true",
);

const comp = byKind.get("compound-gate");
assert.ok(comp?.item.meta);
assert.equal(comp.item.meta.operator, "&&");
assert.equal(comp.item.meta.clauses.length, 2);
assert.equal(comp.text.slice(comp.item.meta.clauses[0].start, comp.item.meta.clauses[0].end), "a");
assert.equal(comp.text.slice(comp.item.meta.clauses[1].start, comp.item.meta.clauses[1].end), "b");

const fb = byKind.get("fallback-chain");
assert.ok(fb?.item.meta);
assert.equal(fb.item.meta.operator, "??");
assert.equal(fb.item.meta.clauses.length, 3);
assert.equal(fb.text.slice(fb.item.meta.clauses[2].start, fb.item.meta.clauses[2].end), '"fallback"');

const wiring = byKind.get("optional-prop-wiring");
assert.ok(wiring?.item.meta);
assert.equal(wiring.text.slice(wiring.item.meta.start, wiring.item.meta.end), "showIcon={a}");
NODE

cat >"${sample}/src/demo/json-stacked.ts" <<'TS'
export function jsonStacked(a: boolean, b: boolean): boolean {
  if (a && b) {
    if (a) return true;
  }
  return false;
}
TS
set +e
json_stack_stdout="$(DIFF_GATE_CHECKLIST_REPO_ROOT="${sample}" node "${script}" --scope frontend --json --fail-on-stacking 2>/dev/null)"
json_stack_rc=$?
set -e
[[ "${json_stack_rc}" == "1" ]] || fail "--json --fail-on-stacking 存在叠层时应退出 1，实际 ${json_stack_rc}"
node -e '
  const data = JSON.parse(process.argv[1]);
  if (data.stackedCount < 1) {
    console.error("expected stackedCount >= 1:", data);
    process.exit(1);
  }
' "${json_stack_stdout}"
rm -f "${sample}/src/demo/json-child.tsx" "${sample}/src/demo/json-parent.tsx" "${sample}/src/demo/json-stacked.ts"

echo "==> 同行嵌套混合逻辑链（&&/||）、optional-call 与 effect-guard 检出及噪声排除"
cat >"${sample}/src/demo/retro-blindspots.tsx" <<'TSX'
import { useEffect, useLayoutEffect } from "react";

export function useRetroDemo(
  a: boolean,
  b: boolean,
  c: boolean,
  isActive: boolean,
  latest: { isActive: boolean },
  x: string | null,
  node: { scrollTop: number } | null,
  el: { scrollIntoView?: () => void; focus: () => void } | null,
  deps: { onDone?: () => void },
) {
  const mixedAnd = a && (b || c);
  const mixedOr = a || (b && c);
  deps.onDone?.();
  el?.scrollIntoView?.();

  useLayoutEffect(() => {
    if (!node) return;
    node.scrollTop = 0;
    if (x === null) return;
    if (!isActive) return;
    if (isActive) {
      deps.onDone?.();
    }
    return () => {
      if (latest.isActive) {
        deps.onDone?.();
      }
    };
  }, [deps, isActive, latest, node, x]);

  useEffect(() => {
    if (el) {
      el.focus();
    }
  }, [el]);

  function plainHelper(flag: boolean) {
    if (flag) {
      deps.onDone?.();
    }
  }
  return { mixedAnd, mixedOr, plainHelper };
}
TSX

retro_json="$(run_check --scope frontend --json)" || fail "retro 盲区用例 --json 应退出 0：${retro_json}"
node - "${sample}" "${retro_json}" <<'NODE'
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const [sampleRoot, rawJson] = process.argv.slice(2);
const data = JSON.parse(rawJson);
const file = data.files.find((f) => f.relPath === "src/demo/retro-blindspots.tsx");
assert.ok(file, "缺少 retro-blindspots.tsx 结果");
const text = fs.readFileSync(path.join(sampleRoot, file.relPath), "utf8");

const compoundLines = file.findings.filter((f) => f.kind === "compound-gate");
assert.ok(
  compoundLines.some((f) => f.line === 14 && f.meta?.operator === "&&"),
  "缺少第 14 行外层 &&",
);
assert.ok(
  compoundLines.some((f) => f.line === 14 && f.meta?.operator === "||"),
  "第 14 行同行内层 || 不得被去重吞掉",
);
assert.ok(
  compoundLines.some((f) => f.line === 15 && f.meta?.operator === "||"),
  "缺少第 15 行外层 ||",
);
assert.ok(
  compoundLines.some((f) => f.line === 15 && f.meta?.operator === "&&"),
  "第 15 行同行内层 && 不得被去重吞掉",
);

const optCalls = file.findings.filter((f) => f.kind === "optional-call");
assert.ok(
  optCalls.some((f) => f.snippet.includes("deps.onDone?.()")),
  "缺少 deps.onDone?.() optional-call 检出",
);
assert.ok(
  !optCalls.some((f) => f.snippet.includes("scrollIntoView")),
  "DOM 特性探测 scrollIntoView?.() 不应报 optional-call",
);
for (const oc of optCalls) {
  assert.equal(text.slice(oc.meta.questionDotStart, oc.meta.questionDotEnd), "?.");
}

const effectGuards = file.findings.filter((f) => f.kind === "effect-guard");
const egLines = effectGuards.map((f) => f.line);
assert.deepEqual(
  egLines,
  [23, 24, 28],
  `effect-guard 应精确命中 !isActive(23)、isActive(24)、latest.isActive(28)，实际: ${JSON.stringify(effectGuards)}`,
);
assert.equal(effectGuards[0].meta.replacement, "(false)");
assert.equal(effectGuards[1].meta.replacement, "(true)");
assert.equal(effectGuards[2].meta.replacement, "(true)");
assert.equal(text.slice(effectGuards[0].meta.start, effectGuards[0].meta.end), "!isActive");
NODE
rm -f "${sample}/src/demo/retro-blindspots.tsx"

echo "==> 20. 包裹型 mountedRef setState 预警、Rust is_empty||!Path::new 冗余拦截与 *_fixtures.rs 排除"
cat >"${sample}/src/demo/wrapped_mounted.ts" <<'TS'
import { useState } from "react";
export function useDemo(mountedRef: { current: boolean }, epochRef: { current: number }) {
  const [value, setValue] = useState(0);
  const run = (reqEpoch: number) => {
    if (mountedRef.current && epochRef.current === reqEpoch) {
      setValue(1);
    }
    if (mountedRef.current) {
      doSideEffect();
    }
  };
  return { value, run };
}
function doSideEffect() {}
TS
wrapped_out="$(run_check --scope frontend --files src/demo/wrapped_mounted.ts --fail-on-stacking)" ||
  fail "包裹型 mountedRef 仅作非阻断预警不应使 --fail-on-stacking 退出非 0：${wrapped_out}"
wrapped_count="$(printf '%s\n' "${wrapped_out}" | grep -c '\[untestable-unmount-setstate\]' || true)"
[[ "${wrapped_count}" == "1" ]] ||
  fail "仅纯 setState 包裹块应命中 1 次 untestable-unmount-setstate，实际 ${wrapped_count}：${wrapped_out}"
grep -Fq 'src/demo/wrapped_mounted.ts:5 -> [untestable-unmount-setstate]' <<<"${wrapped_out}" ||
  fail "缺少第 5 行包裹型 mountedRef 预警：${wrapped_out}"

cat >"${sample}/src-tauri/src/redundant_path.rs" <<'RS'
use std::path::Path;
pub fn bad_dir(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || !Path::new(trimmed).is_dir() {
        return false;
    }
    true
}
pub fn ok_other(raw: &str, other: &str) -> bool {
    raw.is_empty() || !Path::new(other).is_dir()
}
RS
set +e
path_out="$(run_check --scope rust --files src-tauri/src/redundant_path.rs --fail-on-stacking 2>&1)"
path_rc=$?
set -e
[[ "${path_rc}" == "1" ]] || fail "Rust is_empty || !Path::new(x).is_dir() 应触发 --fail-on-stacking 退出 1：${path_out}"
grep -Fq 'src-tauri/src/redundant_path.rs:4 -> [stacked-gate]' <<<"${path_out}" ||
  fail "缺少第 4 行等价冗余 [stacked-gate]：${path_out}"
if grep -Fq 'src-tauri/src/redundant_path.rs:10 -> [stacked-gate]' <<<"${path_out}"; then
  fail "不同变量 raw 与 other 不应误报 [stacked-gate]：${path_out}"
fi

cat >"${sample}/src-tauri/src/demo_fixtures.rs" <<'RS'
pub fn make(flag: Option<bool>) -> bool {
    flag.unwrap_or(false)
}
RS
fixture_out="$(run_check --scope rust --files src-tauri/src/demo_fixtures.rs)" ||
  fail "扫描 *_fixtures.rs 应退出 0：${fixture_out}"
if grep -Fq 'demo_fixtures.rs' <<<"${fixture_out}"; then
  fail "*_fixtures.rs 应被排除不进入生产门控清单：${fixture_out}"
fi
rm -f "${sample}/src/demo/wrapped_mounted.ts" "${sample}/src-tauri/src/redundant_path.rs" "${sample}/src-tauri/src/demo_fixtures.rs"

echo "==> 21. Rust 不可达标准库防御转换过滤（duration_since UNIX_EPOCH / <int>::try_from）与 --scope rust --json 精确变异元数据"
cat >"${sample}/src-tauri/src/std_fallbacks.rs" <<'RS'
// 中文注释验证多字节字符不影响偏移切片
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub fn safe_std(v: u128, n: u64, flag: Option<bool>, count: Option<u32>, opt_s: Option<String>, other: Option<u32>) -> (u128, i64, usize, bool, u32, String, u128) {
    let ts1 = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    let ts2 = SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or(Duration::ZERO).as_millis();
    let ts3 = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let ts4 = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_else(|_| Duration::ZERO).as_millis();
    let a = i64::try_from(v).unwrap_or(i64::MAX);
    let b = usize::try_from(n).unwrap_or(0);
    let c = flag.unwrap_or(false);
    let d = count.unwrap_or(0);
    let e = opt_s.unwrap_or_default();
    let mixed = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() + u128::from(other.unwrap_or(1));
    (ts1 + ts2 + ts3 + ts4, a, b, c, d, e, mixed)
}
RS
std_fb_out="$(run_check --scope rust --files src-tauri/src/std_fallbacks.rs)" ||
  fail "Rust 标准库不可达防御转换过滤测试应退出 0：${std_fb_out}"
for filtered_line in 5 6 7 8 9 10 11 12 13; do
  if grep -Fq "src-tauri/src/std_fallbacks.rs:${filtered_line} -> [fallback-chain]" <<<"${std_fb_out}"; then
    fail "第 ${filtered_line} 行不可达标准库防御转换不应报 fallback-chain：${std_fb_out}"
  fi
done
for kept_line in 14 15 16 17; do
  grep -Fq "src-tauri/src/std_fallbacks.rs:${kept_line} -> [fallback-chain]" <<<"${std_fb_out}" ||
    fail "第 ${kept_line} 行正常业务 unwrap_or 应继续报 fallback-chain：${std_fb_out}"
done

cat >"${sample}/src-tauri/src/rust_mut_meta.rs" <<'RS'
// 顶部中文注释用于校验 UTF-16 切片偏移精确性
pub fn check_all(name: &str, ok: bool, ready: bool, a: bool, b: bool, c: bool, opt_a: Option<bool>, opt_b: Option<bool>, opt_n: Option<i32>, maybe: Option<i32>) -> bool {
    let g1 = name == "foo" && ok;
    let g2 = a || ready;
    let g3 = a || b && c;
    let f1 = opt_a.unwrap_or(false) || opt_b.unwrap_or(true);
    let _f2 = opt_a.unwrap_or(false) && opt_b.unwrap_or(false);
    let _n = opt_n.unwrap_or(0);
    if let Some(x) = maybe && x > 0 {
        return true;
    }
    let _mac = matches!(opt_n, Some(v) if v > 0 && ok);
    let _commented = name.trim()
        /* 注释隔离 */
        .is_empty()
        && b;
    g1 && g2 && g3 && f1
}
RS
rust_mut_json="$(run_check --scope rust --files src-tauri/src/rust_mut_meta.rs --json)" ||
  fail "--scope rust --json 应退出 0：${rust_mut_json}"
node - "${sample}" "${rust_mut_json}" <<'NODE'
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const [sampleRoot, rawJson] = process.argv.slice(2);
const data = JSON.parse(rawJson);
const file = data.files.find((f) => f.relPath === "src-tauri/src/rust_mut_meta.rs");
assert.ok(file, "缺少 rust_mut_meta.rs 结果");
const text = fs.readFileSync(path.join(sampleRoot, file.relPath), "utf8");
const findByLineKind = (line, kind) =>
  file.findings.find((f) => f.line === line && f.kind === kind);

const g1 = findByLineKind(3, "compound-gate");
assert.ok(g1?.mutations?.length === 2, `g1 应产出 2 条变异: ${JSON.stringify(g1)}`);
assert.equal(text.slice(g1.mutations[0].start, g1.mutations[0].end), 'name == "foo"');
assert.equal(g1.mutations[0].replacement, "true");
assert.equal(
  text.slice(0, g1.mutations[0].start) + g1.mutations[0].replacement + text.slice(g1.mutations[0].end),
  text.replace('let g1 = name == "foo" && ok;', "let g1 = true && ok;"),
);
assert.equal(text.slice(g1.mutations[1].start, g1.mutations[1].end), "ok");
assert.equal(g1.mutations[1].replacement, "true");

const g2 = findByLineKind(4, "compound-gate");
assert.ok(g2?.mutations?.length === 2, `g2 应产出 2 条变异: ${JSON.stringify(g2)}`);
assert.equal(text.slice(g2.mutations[0].start, g2.mutations[0].end), "a");
assert.equal(g2.mutations[0].replacement, "false");
assert.equal(text.slice(g2.mutations[1].start, g2.mutations[1].end), "ready");
assert.equal(g2.mutations[1].replacement, "false");

const g3 = findByLineKind(5, "compound-gate");
assert.ok(g3?.mutations?.length === 2, `混合 precedence a || b && c 应按 || 切 2 条: ${JSON.stringify(g3)}`);
assert.equal(text.slice(g3.mutations[0].start, g3.mutations[0].end), "a");
assert.equal(g3.mutations[0].replacement, "false");
assert.equal(text.slice(g3.mutations[1].start, g3.mutations[1].end), "b && c");
assert.equal(g3.mutations[1].replacement, "false");

const f1 = findByLineKind(6, "fallback-chain");
assert.ok(f1?.mutations?.length === 2, `f1 应产出 2 条 bool unwrap_or 变异: ${JSON.stringify(f1)}`);
assert.equal(text.slice(f1.mutations[0].start, f1.mutations[0].end), "false");
assert.equal(f1.mutations[0].replacement, "true");
assert.equal(text.slice(f1.mutations[1].start, f1.mutations[1].end), "true");
assert.equal(f1.mutations[1].replacement, "false");

const f2 = findByLineKind(7, "fallback-chain");
assert.ok(f2?.mutations?.length === 2, "同行两个 unwrap_or(false) 应产出 2 条");
assert.notEqual(f2.mutations[0].id, f2.mutations[1].id, "同行相同 unwrap_or(false) 的 id 必须唯一");

const fNum = findByLineKind(8, "fallback-chain");
assert.ok(fNum, "unwrap_or(0) 仍应报 fallback-chain");
assert.equal(fNum.mutations, undefined, "unwrap_or(0) 不应生成 bool 变异");

const letChain = findByLineKind(9, "compound-gate");
if (letChain) {
  assert.equal(letChain.mutations, undefined, "if let 链不应生成 compound-gate 变异");
}
const macroGuard = findByLineKind(12, "compound-gate");
if (macroGuard) {
  assert.equal(macroGuard.mutations, undefined, "matches! 宏内条件不应生成变异");
}
const commented = findByLineKind(13, "compound-gate");
if (commented) {
  assert.equal(commented.mutations, undefined, "含注释子句不应生成变异");
}
NODE
rm -f "${sample}/src-tauri/src/std_fallbacks.rs" "${sample}/src-tauri/src/rust_mut_meta.rs"

echo "==> 大规模 --json 输出经非 TTY 管道不得在 64 KiB 处截断"
node - "${sample}/src-tauri/src/big_pipe_check.rs" <<'NODE'
import fs from "node:fs";
const lines = ["pub fn big_pipe(a: bool, b: bool, c: bool) -> bool {"];
for (let i = 0; i < 260; i += 1) {
  lines.push(`    let _v${i} = (a && b && c) || (a && !b && !c); // ${"x".repeat(40)}`);
}
lines.push("    a && b");
lines.push("}");
fs.writeFileSync(process.argv[2], `${lines.join("\n")}\n`, "utf8");
NODE
DIFF_GATE_CHECKLIST_REPO_ROOT="${sample}" node "${script}" --scope rust --json | node -e '
  const raw = require("node:fs").readFileSync(0, "utf8");
  if (Buffer.byteLength(raw, "utf8") <= 100 * 1024) {
    throw new Error(`预期 JSON 输出 > 100 KiB，实际 ${Buffer.byteLength(raw, "utf8")} bytes`);
  }
  const parsed = JSON.parse(raw);
  if (!parsed || parsed.totalFindings < 200) {
    throw new Error(`JSON 解析结果异常: totalFindings=${parsed?.totalFindings}`);
  }
' || fail "大规模 --json 管道输出被截断或无法完整解析"
rm -f "${sample}/src-tauri/src/big_pipe_check.rs"

echo "PASS: diff 静态核对清单脚本符合预期"
