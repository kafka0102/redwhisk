#!/usr/bin/env bash
# 契约测试：check-rust-event-emit.sh 校验新增 app.emit 必须位于 emit_* 函数内，
# 且新增已知事件 emit_* 调用必须在 docs/architecture-design/tauri-contract.md Event 注册表生产者列登记。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
checker="${repo_root}/scripts/check-rust-event-emit.sh"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

sample="${tmp_dir}/repo"
mkdir -p "${sample}/src-tauri/src/features/issue" "${sample}/docs/architecture-design"
git -C "${sample}" init -q
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"

cat >"${sample}/docs/architecture-design/tauri-contract.md" <<'MD'
# Contract

## Event 注册表

| 事件 | 载荷 | 生产者 | 消费者与语义 |
| ---- | ---- | ------ | ------------ |
| `issue-detail-changed` | `{ issueId: number }` | `features/issue/outbox_worker.rs`（`emit_issue_detail_changed`） | 详情刷新 |
| `issue-sync-changed` | `{ projectId: number }` | `features/issue/{commands,link_commands}.rs` | 看板刷新 |

## 注册约定
MD

cat >"${sample}/src-tauri/src/features/issue/outbox_worker.rs" <<'RS'
pub const ISSUE_DETAIL_CHANGED_EVENT: &str = "issue-detail-changed";

pub fn emit_issue_detail_changed(app: &tauri::AppHandle, issue_id: i64) {
    let _ = app.emit(ISSUE_DETAIL_CHANGED_EVENT, issue_id);
}

pub fn other_fn() {}
RS

cat >"${sample}/src-tauri/src/features/issue/commands.rs" <<'RS'
pub const ISSUE_SYNC_CHANGED_EVENT: &str = "issue-sync-changed";

pub fn emit_issue_sync_changed(app: &tauri::AppHandle, project_id: i64) {
    let _ = app.emit(ISSUE_SYNC_CHANGED_EVENT, project_id);
}
RS

cat >"${sample}/src-tauri/src/features/issue/link_commands.rs" <<'RS'
pub fn sync_ok() {}
RS

git -C "${sample}" add .
git -C "${sample}" commit -q -m "init"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

echo "==> 1. 非 emit_* 函数直接 app.emit 失败，emit_* 内通过"
cat >"${sample}/src-tauri/src/features/issue/direct_bad.rs" <<'RS'
pub fn run(app: &tauri::AppHandle) {
    let _ = app.emit("custom-event", 1);
}
RS
if out="$(RUS_ROOT="${sample}" bash "${checker}" 2>&1)"; then
  fail "非 emit_* 函数直接调用 app.emit 应失败：${out}"
fi
[[ "${out}" == *"direct_bad.rs"* && "${out}" == *"emit_*"* ]] ||
  fail "直接 emit 报错缺少位置或说明：${out}"
rm -f "${sample}/src-tauri/src/features/issue/direct_bad.rs"

cat >"${sample}/src-tauri/src/features/issue/direct_ok.rs" <<'RS'
pub fn emit_custom(app: &tauri::AppHandle) {
    let _ = app.emit("custom-event", 1);
}
RS
RUS_ROOT="${sample}" bash "${checker}" >/dev/null ||
  fail "emit_* 函数内调用 app.emit 应放行"
rm -f "${sample}/src-tauri/src/features/issue/direct_ok.rs"

echo "==> 2. 未登记文件新增调用 emit_issue_detail_changed 在工作区 / --cached / --from 下均失败"
cat >"${sample}/src-tauri/src/features/issue/unavailable_recovery.rs" <<'RS'
pub fn recover(app: &tauri::AppHandle, issue_id: i64) {
    super::outbox_worker::emit_issue_detail_changed(app, issue_id);
}
RS
if out="$(RUS_ROOT="${sample}" bash "${checker}" 2>&1)"; then
  fail "未登记生产者调用 emit_issue_detail_changed 应失败：${out}"
fi
[[ "${out}" == *"issue-detail-changed"* && "${out}" == *"features/issue/unavailable_recovery.rs"* ]] ||
  fail "报错缺少事件名或文件路径：${out}"

git -C "${sample}" add src-tauri/src/features/issue/unavailable_recovery.rs
if out="$(RUS_ROOT="${sample}" bash "${checker}" --cached 2>&1)"; then
  fail "--cached 应拦截未登记生产者：${out}"
fi
git -C "${sample}" commit -q -m "unregistered producer"
if out="$(RUS_ROOT="${sample}" bash "${checker}" --from HEAD~1 2>&1)"; then
  fail "--from 应拦截未登记生产者：${out}"
fi

echo "==> 3. 以完整路径与花括号路径登记后通过，且 #[cfg(test)] 与 *_tests.rs 放行"
cat >"${sample}/docs/architecture-design/tauri-contract.md" <<'MD'
# Contract

## Event 注册表

| 事件 | 载荷 | 生产者 | 消费者与语义 |
| ---- | ---- | ------ | ------------ |
| `issue-detail-changed` | `{ issueId: number }` | `features/issue/outbox_worker.rs`（`emit_issue_detail_changed`）、`features/issue/unavailable_recovery.rs` | 详情刷新 |
| `issue-sync-changed` | `{ projectId: number }` | `features/issue/{commands,link_commands}.rs` | 看板刷新 |

## 注册约定
MD
cat >>"${sample}/src-tauri/src/features/issue/link_commands.rs" <<'RS'
pub fn link_emit(app: &tauri::AppHandle, project_id: i64) {
    super::commands::emit_issue_sync_changed(app, project_id);
}
RS
cat >"${sample}/src-tauri/src/features/issue/unreg_in_test.rs" <<'RS'
#[cfg(test)]
mod tests {
    #[test]
    fn ok(app: &tauri::AppHandle) {
        super::outbox_worker::emit_issue_detail_changed(app, 1);
    }
}
RS
cat >"${sample}/src-tauri/src/features/issue/unreg_tests.rs" <<'RS'
pub fn ok(app: &tauri::AppHandle) {
    super::outbox_worker::emit_issue_detail_changed(app, 1);
}
RS

RUS_ROOT="${sample}" bash "${checker}" >/dev/null ||
  fail "登记完整路径、花括号路径及测试文件调用应放行"
git -C "${sample}" add .
git -C "${sample}" commit -q -m "registered producers"
RUS_ROOT="${sample}" bash "${checker}" --from HEAD~2 >/dev/null ||
  fail "--from HEAD~2 在生产者登记后应通过"

echo "==> 4. 工作区存在未跟踪 src-tauri/src/.../*.rs 时仅暂存其他文件跑 --cached 不报 fatal:"
cat >"${sample}/src-tauri/src/features/issue/untracked_noise.rs" <<'RS'
pub fn noise(app: &tauri::AppHandle) {
    let _ = app.emit("untracked-only", 1);
}
RS
printf 'note\n' >"${sample}/README.md"
git -C "${sample}" add README.md
set +e
cached_out="$(RUS_ROOT="${sample}" bash "${checker}" --cached 2>&1)"
cached_rc=$?
set -e
[[ "${cached_rc}" == "0" ]] || fail "--cached 应忽略未跟踪 src-tauri/src/**/*.rs（rc=${cached_rc}）：${cached_out}"
if [[ "${cached_out}" == *"fatal:"* ]]; then
  fail "--cached 不应输出 git fatal 错误：${cached_out}"
fi
git -C "${sample}" reset -q -- README.md
rm -f "${sample}/README.md" "${sample}/src-tauri/src/features/issue/untracked_noise.rs"

echo "PASS: Rust event emit 与契约生产者校验测试全部通过"
