#!/usr/bin/env bash
# 契约测试：check-rust-test-env-lock.sh 拦截未持 pty_test_lock() 的测试环境变量修改，放行持锁与 test_support。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
checker="${repo_root}/scripts/check-rust-test-env-lock.sh"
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

echo "==> 1. 持 pty_test_lock()、非测试代码与 *_test_support.rs 放行"
cat >"${sample}/src-tauri/src/features/demo/ok_tests.rs" <<'RS'
use crate::agent::test_support::pty_test_lock;

#[test]
fn env_with_lock() {
    let _guard = pty_test_lock();
    std::env::set_var("HOME", "/tmp/fake");
}
RS
cat >"${sample}/src-tauri/src/features/demo/demo_test_support.rs" <<'RS'
pub fn set_home_helper(v: &str) {
    std::env::set_var("HOME", v);
}
RS
cat >"${sample}/src-tauri/src/features/demo/service.rs" <<'RS'
pub fn prod_env() {
    std::env::set_var("NO_COLOR", "1");
}

#[cfg(test)]
mod tests {
    use crate::agent::test_support::pty_test_lock;

    #[test]
    fn cfg_test_with_lock() {
        let _lock = pty_test_lock();
        std::env::remove_var("HOME");
    }
}
RS
RTEL_ROOT="${sample}" bash "${checker}" >/dev/null ||
  fail "持 pty_test_lock() 的测试与 support/生产代码应放行"

echo "==> 2. *_tests.rs 未持 pty_test_lock() 修改环境变量失败（含 working / --cached / --from）"
cat >"${sample}/src-tauri/src/features/demo/bad_tests.rs" <<'RS'
use std::sync::Mutex;

static LOCAL_LOCK: Mutex<()> = Mutex::new(());

#[test]
fn env_with_local_lock_only() {
    let _g = LOCAL_LOCK.lock().unwrap();
    std::env::set_var("HOME", "/tmp/bad");
}
RS
if out="$(RTEL_ROOT="${sample}" bash "${checker}" 2>&1)"; then
  fail "未持 pty_test_lock() 的 *_tests.rs 应失败：${out}"
fi
[[ "${out}" == *"bad_tests.rs"* && "${out}" == *"pty_test_lock()"* ]] ||
  fail "报错缺少文件或 pty_test_lock 指引：${out}"

git -C "${sample}" add src-tauri
if out="$(RTEL_ROOT="${sample}" bash "${checker}" --cached 2>&1)"; then
  fail "--cached 模式应拦截未持锁环境修改：${out}"
fi
git -C "${sample}" commit -q -m "bad env test"
if out="$(RTEL_ROOT="${sample}" bash "${checker}" --from HEAD~1 2>&1)"; then
  fail "--from 模式应拦截未持锁环境修改：${out}"
fi

echo "==> 3. 普通 .rs 内 #[cfg(test)] 未持 pty_test_lock() 修改环境变量失败"
cat >"${sample}/src-tauri/src/features/demo/cfg_bad.rs" <<'RS'
pub fn prod() {}

#[cfg(test)]
mod tests {
    #[test]
    fn bad_cfg_test() {
        std::env::remove_var("HOME");
    }
}
RS
if out="$(RTEL_ROOT="${sample}" bash "${checker}" 2>&1)"; then
  fail "#[cfg(test)] 未持 pty_test_lock() 应失败：${out}"
fi
[[ "${out}" == *"cfg_bad.rs"* ]] || fail "报错缺少 cfg_bad.rs：${out}"

echo "PASS: Rust 测试环境锁门禁测试全部通过"