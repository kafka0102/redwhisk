#!/usr/bin/env bash
# 契约测试：check-rust-prod-safety.sh 拦截生产实例化测试替身与文本固定字节偏移切片，豁免 #[cfg(test)]、*_tests.rs 与安全 .as_bytes().get(..)。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
checker="${repo_root}/scripts/check-rust-prod-safety.sh"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

sample="${tmp_dir}/repo"
mkdir -p "${sample}/src-tauri/src/features/demo"
git -C "${sample}" init -q
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"

cat >"${sample}/src-tauri/src/features/demo/service.rs" <<'RS'
pub fn ok(trimmed: &str) -> bool {
    trimmed.as_bytes().get(..8).is_some_and(|p| p.eq_ignore_ascii_case(b"MULTICA_"))
}
RS
git -C "${sample}" add src-tauri
git -C "${sample}" commit -q -m "init"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

echo "==> 1. 安全 .as_bytes().get(..) 与 #[cfg(test)] / *_tests.rs 放行"
cat >"${sample}/src-tauri/src/features/demo/service.rs" <<'RS'
pub fn ok(trimmed: &str) -> bool {
    trimmed.as_bytes().get(..8).is_some_and(|p| p.eq_ignore_ascii_case(b"MULTICA_"))
}

#[cfg(test)]
mod tests {
    #[test]
    fn test_only() {
        let _s = InMemorySecretStore::new();
        let trimmed = "hello world";
        let _x = &trimmed[.."hello".len()];
    }
}
RS
cat >"${sample}/src-tauri/src/features/demo/service_tests.rs" <<'RS'
pub fn make_store() {
    let _s = InMemorySecretStore::new();
}
RS
RPS_ROOT="${sample}" bash "${checker}" >/dev/null ||
  fail "安全切片与测试块/测试文件应放行"

echo "==> 2. 生产实例化 InMemorySecretStore::new 失败"
cat >"${sample}/src-tauri/src/features/demo/bad_double.rs" <<'RS'
pub fn prod_bad() {
    let _s = InMemorySecretStore::new();
}
RS
if out="$(RPS_ROOT="${sample}" bash "${checker}" 2>&1)"; then
  fail "生产代码调用 InMemorySecretStore::new 应失败：${out}"
fi
[[ "${out}" == *"bad_double.rs"* && "${out}" == *"InMemorySecretStore::new"* ]] ||
  fail "报错缺少文件或符号信息：${out}"
rm -f "${sample}/src-tauri/src/features/demo/bad_double.rs"

echo "==> 3. 生产代码对文本固定字节切片失败（含 --cached 与 --from）"
cat >"${sample}/src-tauri/src/features/demo/bad_slice.rs" <<'RS'
pub fn unsafe_slice(trimmed: &str) -> &str {
    &trimmed[.."MULTICA_".len()]
}
RS
if out="$(RPS_ROOT="${sample}" bash "${checker}" 2>&1)"; then
  fail "生产代码固定字节切片应失败：${out}"
fi
[[ "${out}" == *"bad_slice.rs"* && "${out}" == *".as_bytes().get(..)"* ]] ||
  fail "报错缺少切片修复建议：${out}"

git -C "${sample}" add src-tauri
if out="$(RPS_ROOT="${sample}" bash "${checker}" --cached 2>&1)"; then
  fail "--cached 模式应拦截固定字节切片：${out}"
fi
git -C "${sample}" commit -q -m "bad slice"
if out="$(RPS_ROOT="${sample}" bash "${checker}" --from HEAD~1 2>&1)"; then
  fail "--from 模式应拦截固定字节切片：${out}"
fi

echo "==> 4. 拦截新增同步 #[tauri::command] pub fn，放行 pub async fn / allow-sync-tauri-command / #[cfg(test)]"
cat >"${sample}/src-tauri/src/features/demo/sync_cmd.rs" <<'RS'
#[tauri::command]
pub async fn ok_async_cmd() -> Result<(), String> {
    Ok(())
}

#[tauri::command]
// allow-sync-tauri-command: pure in-memory getter
pub fn ok_allowed_sync_cmd() -> u32 {
    1
}

#[cfg(test)]
mod tests {
    #[tauri::command]
    pub fn test_sync_cmd() -> u32 {
        1
    }
}
RS
RPS_ROOT="${sample}" bash "${checker}" >/dev/null ||
  fail "pub async fn、allow-sync-tauri-command 与 #[cfg(test)] 应放行"

cat >>"${sample}/src-tauri/src/features/demo/sync_cmd.rs" <<'RS'

#[tauri::command]
pub fn bad_sync_cmd() -> Result<(), String> {
    Ok(())
}
RS
if out="$(RPS_ROOT="${sample}" bash "${checker}" 2>&1)"; then
  fail "新增同步 #[tauri::command] pub fn 应失败：${out}"
fi
[[ "${out}" == *"bad_sync_cmd"* && "${out}" == *"spawn_blocking"* ]] ||
  fail "同步 command 报错缺少函数名或建议：${out}"

git -C "${sample}" add src-tauri
if out="$(RPS_ROOT="${sample}" bash "${checker}" --cached 2>&1)"; then
  fail "--cached 模式应拦截新增同步 command：${out}"
fi
git -C "${sample}" commit -q -m "bad sync cmd"
if out="$(RPS_ROOT="${sample}" bash "${checker}" --from HEAD~1 2>&1)"; then
  fail "--from 模式应拦截新增同步 command：${out}"
fi

echo "==> 5. 拦截白名单外生产代码实例化 KeyringSecretStore::default / ::new，放行 app_state.rs / secret_store.rs / 测试代码"
cat >"${sample}/src-tauri/src/app_state.rs" <<'RS'
pub fn ok_state() {
    let _s = KeyringSecretStore::default();
}
RS
cat >"${sample}/src-tauri/src/secret_store.rs" <<'RS'
pub fn ok_store() {
    let _s = KeyringSecretStore::new();
}
RS
cat >"${sample}/src-tauri/src/features/demo/keyring_in_test.rs" <<'RS'
#[cfg(test)]
mod tests {
    #[test]
    fn ok_in_cfg_test() {
        let _s = KeyringSecretStore::default();
    }
}
RS
cat >"${sample}/src-tauri/src/features/demo/keyring_tests.rs" <<'RS'
pub fn ok_in_tests_file() {
    let _s = KeyringSecretStore::new();
}
RS
RPS_ROOT="${sample}" bash "${checker}" >/dev/null ||
  fail "app_state.rs / secret_store.rs / #[cfg(test)] / *_tests.rs 中的 KeyringSecretStore 应放行"

cat >"${sample}/src-tauri/src/features/demo/bad_keyring.rs" <<'RS'
pub fn bad_default() {
    let _s = KeyringSecretStore::default();
}

pub fn bad_new() {
    let _s = KeyringSecretStore::new();
}
RS
if out="$(RPS_ROOT="${sample}" bash "${checker}" 2>&1)"; then
  fail "生产业务代码调用 KeyringSecretStore::default/new 应失败：${out}"
fi
[[ "${out}" == *"bad_keyring.rs"* && "${out}" == *"KeyringSecretStore::default"* && "${out}" == *"KeyringSecretStore::new"* ]] ||
  fail "KeyringSecretStore 报错缺少文件或符号信息：${out}"

git -C "${sample}" add src-tauri
if out="$(RPS_ROOT="${sample}" bash "${checker}" --cached 2>&1)"; then
  fail "--cached 模式应拦截 KeyringSecretStore：${out}"
fi
git -C "${sample}" commit -q -m "bad keyring"
if out="$(RPS_ROOT="${sample}" bash "${checker}" --from HEAD~1 2>&1)"; then
  fail "--from 模式应拦截 KeyringSecretStore：${out}"
fi

echo "PASS: Rust 生产安全守卫测试全部通过"
