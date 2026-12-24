#!/usr/bin/env bash
# 契约测试：check-rust-test-sleep.sh 拦截 Rust 测试中新增的一次性 thread::sleep 盲等，放行轮询退避与非空 allow-test-sleep 注释。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
checker="${repo_root}/scripts/check-rust-test-sleep.sh"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

sample="${tmp_dir}/repo"
mkdir -p "${sample}/src-tauri/src/features/demo"
git -C "${sample}" init -q
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"

cat >"${sample}/src-tauri/src/features/demo/service.rs" <<'RS'
pub fn ok() {}
RS
git -C "${sample}" add src-tauri
git -C "${sample}" commit -q -m "init"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

echo "==> 1. 生产代码 sleep、轮询退避循环与带非空理由 allow-test-sleep 放行"
cat >"${sample}/src-tauri/src/features/demo/service.rs" <<'RS'
use std::thread;
use std::time::Duration;

pub fn prod_wait() {
    thread::sleep(Duration::from_millis(10));
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    fn ready() -> bool {
        true
    }

    #[test]
    fn allowed_patterns() {
        while !ready() {
            std::thread::sleep(Duration::from_millis(5));
        }
        for _ in 0..5 {
            if ready() {
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        loop {
            if ready() {
                return;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        std::thread::sleep(Duration::from_millis(5)); // allow-test-sleep: 等待外部时钟跨秒
        // allow-test-sleep: 验证真实 debouncer 窗口
        std::thread::sleep(Duration::from_millis(5));
    }
}
RS
RTS_ROOT="${sample}" bash "${checker}" >/dev/null ||
  fail "生产代码 sleep、轮询循环与非空 allow-test-sleep 应放行"

echo "==> 2. *_tests.rs 裸 std::thread::sleep 在 working / --cached / --from 均拦截并含 RestoreTestHooks 指引"
cat >"${sample}/src-tauri/src/features/demo/bad_tests.rs" <<'RS'
use std::time::Duration;

#[test]
fn bare_sleep_race() {
    std::thread::sleep(Duration::from_millis(200));
}
RS
if out="$(RTS_ROOT="${sample}" bash "${checker}" 2>&1)"; then
  fail "working 模式下裸 sleep 应失败：${out}"
fi
[[ "${out}" == *"bad_tests.rs:5"* && "${out}" == *"RestoreTestHooks"* ]] ||
  fail "报错缺少文件行号或 RestoreTestHooks 指引：${out}"

git -C "${sample}" add src-tauri
if out="$(RTS_ROOT="${sample}" bash "${checker}" --cached 2>&1)"; then
  fail "--cached 模式下裸 sleep 应失败：${out}"
fi
git -C "${sample}" commit -q -m "bad sleep test"
if out="$(RTS_ROOT="${sample}" bash "${checker}" --from HEAD~1 2>&1)"; then
  fail "--from 模式下裸 sleep 应失败：${out}"
fi

echo "==> 3. 空理由 allow-test-sleep 注释应拦截"
cat >"${sample}/src-tauri/src/features/demo/empty_reason_tests.rs" <<'RS'
use std::time::Duration;

#[test]
fn empty_allow_reason() {
    // allow-test-sleep:
    std::thread::sleep(Duration::from_millis(50));
}
RS
if out="$(RTS_ROOT="${sample}" bash "${checker}" 2>&1)"; then
  fail "空理由 allow-test-sleep 应失败：${out}"
fi
[[ "${out}" == *"empty_reason_tests.rs:6"* ]] || fail "报错缺少 empty_reason_tests.rs:6：${out}"
rm -f "${sample}/src-tauri/src/features/demo/empty_reason_tests.rs"

echo "==> 4. 普通 .rs 的 #[cfg(test)] 内裸 sleep 拦截"
cat >"${sample}/src-tauri/src/features/demo/cfg_bad.rs" <<'RS'
pub fn prod() {}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    #[test]
    fn bad_cfg_sleep() {
        std::thread::sleep(Duration::from_millis(100));
    }
}
RS
if out="$(RTS_ROOT="${sample}" bash "${checker}" 2>&1)"; then
  fail "#[cfg(test)] 裸 sleep 应失败：${out}"
fi
[[ "${out}" == *"cfg_bad.rs:9"* ]] || fail "报错缺少 cfg_bad.rs:9：${out}"
rm -f "${sample}/src-tauri/src/features/demo/cfg_bad.rs"

echo "==> 5. 无 break/return 的 for 循环 sleep 与 *_test_support.rs 裸 sleep 均拦截"
cat >"${sample}/src-tauri/src/features/demo/loop_bad_tests.rs" <<'RS'
use std::time::Duration;

#[test]
fn blind_for_loop() {
    for _ in 0..3 {
        std::thread::sleep(Duration::from_millis(100));
    }
}
RS
if out="$(RTS_ROOT="${sample}" bash "${checker}" 2>&1)"; then
  fail "无 break/return 的 for 循环 sleep 应失败：${out}"
fi
[[ "${out}" == *"loop_bad_tests.rs:6"* ]] || fail "报错缺少 loop_bad_tests.rs:6：${out}"
rm -f "${sample}/src-tauri/src/features/demo/loop_bad_tests.rs"

cat >"${sample}/src-tauri/src/features/demo/demo_test_support.rs" <<'RS'
use std::time::Duration;

pub fn blind_wait() {
    std::thread::sleep(Duration::from_millis(100));
}
RS
if out="$(RTS_ROOT="${sample}" bash "${checker}" 2>&1)"; then
  fail "*_test_support.rs 裸 sleep 应失败：${out}"
fi
[[ "${out}" == *"demo_test_support.rs:4"* ]] || fail "报错缺少 demo_test_support.rs:4：${out}"
rm -f "${sample}/src-tauri/src/features/demo/demo_test_support.rs"

echo "==> 6. while true 且无 break/return 的 sleep 拦截"
cat >"${sample}/src-tauri/src/features/demo/while_true_tests.rs" <<'RS'
use std::time::Duration;

#[test]
fn blind_while_true() {
    while true {
        std::thread::sleep(Duration::from_millis(50));
    }
}
RS
if out="$(RTS_ROOT="${sample}" bash "${checker}" 2>&1)"; then
  fail "while true 无 break/return 的 sleep 应失败：${out}"
fi
[[ "${out}" == *"while_true_tests.rs:6"* ]] || fail "报错缺少 while_true_tests.rs:6：${out}"

echo "PASS: Rust 测试盲等门禁测试全部通过"
