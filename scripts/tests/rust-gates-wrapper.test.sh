#!/usr/bin/env bash
# 契约测试：Rust 门禁只有一个入口，并且 PR 工作流调用它。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
wrapper="${repo_root}/scripts/check-rust-gates.sh"
workflow="${repo_root}/.github/workflows/release.yml"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

help_text="$(bash "${wrapper}" --help)"
[[ "${help_text}" == *"--static-only"* ]] || fail "--help 缺少 --static-only"
expected=(
  check-rustfmt.sh
  check-rust-file-size.sh
  check-rust-user-strings.sh
  check-rust-warning-allows.sh
  check-rust-command-failure-tests.sh
  check-rust-event-emit.sh
  check-rust-command-reasons.sh
  check-rust-reason-locales.sh
  check-rust-command-dto.sh
  check-rust-session-lease-bypass.sh
  check-rust-db-query-guards.sh
  check-rust-prod-safety.sh
  check-rust-test-env-lock.sh
  check-diff-gate-checklist.mjs
  check-rust-compile.sh
  check-migration-schema.sh
  check-rust-dto-parity.sh
  check-doc-links.mjs
  "工作区 .redwhisk 残留检查"
)

cursor=0
for script in "${expected[@]}"; do
  [[ "${help_text}" == *"${script}"* ]] || fail "--help 缺少 ${script}"
  position="$(printf '%s\n' "${help_text}" | awk -v name="${script}" 'index($0, name) { print NR; exit }')"
  [[ -n "${position}" ]] || fail "找不到 ${script} 的位置"
  if (( position <= cursor )); then
    fail "${script} 的顺序早于前一项"
  fi
  cursor="${position}"
done

echo "==> 未知参数失败"
if bash "${wrapper}" --nope >/dev/null 2>&1; then
  fail "未知参数应失败"
fi

echo "==> 空 --from 失败"
if bash "${wrapper}" --from >/dev/null 2>&1; then
  fail "缺少 ref 的 --from 应失败"
fi

echo "==> PR 工作流调用单一入口"
if ! grep -Fq 'bash scripts/check-rust-gates.sh --from' "${workflow}"; then
  fail "release.yml 未调用 check-rust-gates.sh --from"
fi

echo "==> src-tauri/ 删除或重命名时联动触发 check-doc-links.mjs"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT
sample="${tmp_dir}/repo"
calls_file="${tmp_dir}/calls.txt"
mkdir -p "${sample}/scripts" "${sample}/src-tauri/src"
cp "${wrapper}" "${sample}/scripts/check-rust-gates.sh"
cp "${repo_root}/scripts/gate-runtime.sh" "${sample}/scripts/gate-runtime.sh"
chmod +x "${sample}/scripts/check-rust-gates.sh" "${sample}/scripts/gate-runtime.sh"

for sh_script in \
  check-rustfmt.sh \
  check-rust-file-size.sh \
  check-rust-compile.sh \
  check-rust-user-strings.sh \
  check-rust-warning-allows.sh \
  check-rust-command-failure-tests.sh \
  check-rust-event-emit.sh \
  check-rust-command-reasons.sh \
  check-rust-reason-locales.sh \
  check-rust-command-dto.sh \
  check-rust-session-lease-bypass.sh \
  check-rust-db-query-guards.sh \
  check-rust-prod-safety.sh \
  check-rust-test-env-lock.sh \
  check-migration-schema.sh \
  check-rust-dto-parity.sh; do
  cat >"${sample}/scripts/${sh_script}" <<SH
#!/usr/bin/env bash
printf '%s %s\n' "${sh_script}" "\$*" >>"\${RUST_GATES_CALLS}"
SH
  chmod +x "${sample}/scripts/${sh_script}"
done

cat >"${sample}/scripts/check-diff-gate-checklist.mjs" <<'JS'
import fs from "node:fs";
fs.appendFileSync(
  process.env.RUST_GATES_CALLS,
  "check-diff-gate-checklist.mjs " + process.argv.slice(2).join(" ") + "\n",
);
JS
cat >"${sample}/scripts/check-doc-links.mjs" <<'JS'
import fs from "node:fs";
fs.appendFileSync(
  process.env.RUST_GATES_CALLS,
  "check-doc-links.mjs " + process.argv.slice(2).join(" ") + "\n",
);
JS

git -C "${sample}" init -q
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"
printf 'pub fn lib() {}\n' >"${sample}/src-tauri/src/lib.rs"
printf 'pub fn old() {}\n' >"${sample}/src-tauri/src/old.rs"
git -C "${sample}" add src-tauri scripts
git -C "${sample}" commit -q -m "init"

printf 'pub fn lib() { /* modified */ }\n' >"${sample}/src-tauri/src/lib.rs"
: >"${calls_file}"
RUST_GATES_CALLS="${calls_file}" bash "${sample}/scripts/check-rust-gates.sh" >/dev/null ||
  fail "仅修改 src-tauri/src/lib.rs 应通过"
line_of_call() {
  local target="$1"
  awk -v name="${target}" 'index($0, name) == 1 { print NR; exit }' "${calls_file}"
}
user_strings_line="$(line_of_call "check-rust-user-strings.sh")"
command_dto_line="$(line_of_call "check-rust-command-dto.sh")"
checklist_line="$(line_of_call "check-diff-gate-checklist.mjs")"
compile_line="$(line_of_call "check-rust-compile.sh")"
[[ -n "${user_strings_line}" && -n "${command_dto_line}" && -n "${checklist_line}" && -n "${compile_line}" ]] ||
  fail "缺少实际执行顺序记录：$(cat "${calls_file}")"
if (( user_strings_line >= compile_line || command_dto_line >= compile_line || checklist_line >= compile_line )); then
  fail "静态门禁未在 check-rust-compile.sh 之前执行：$(cat "${calls_file}")"
fi
grep -Fxq -- 'check-diff-gate-checklist.mjs --scope rust --fail-on-stacking' "${calls_file}" ||
  fail "未调用 check-diff-gate-checklist.mjs --scope rust --fail-on-stacking：$(cat "${calls_file}")"
if grep -Fq -- 'check-doc-links.mjs' "${calls_file}"; then
  fail "无删除或重命名且无文档改动时不应调用 check-doc-links.mjs"
fi

echo "==> 改动 docs/**/*.md 时联动触发 check-doc-links.mjs"
mkdir -p "${sample}/docs/architecture-design"
printf '# contract\n' >"${sample}/docs/architecture-design/tauri-contract.md"
: >"${calls_file}"
RUST_GATES_CALLS="${calls_file}" bash "${sample}/scripts/check-rust-gates.sh" --static-only >/dev/null ||
  fail "新增或改动 docs/*.md 应通过"
grep -Fxq -- 'check-doc-links.mjs ' "${calls_file}" ||
  fail "改动 docs/*.md 时应调用 check-doc-links.mjs：$(cat "${calls_file}")"
rm -rf "${sample}/docs"

rm -f "${sample}/src-tauri/src/old.rs"
: >"${calls_file}"
RUST_GATES_CALLS="${calls_file}" bash "${sample}/scripts/check-rust-gates.sh" >/dev/null ||
  fail "工作区删除 src-tauri/src/old.rs 应通过"
grep -Fxq -- 'check-doc-links.mjs ' "${calls_file}" ||
  fail "工作区删除 Rust 文件时应调用 check-doc-links.mjs（不带 --from）：$(cat "${calls_file}")"

git -C "${sample}" add -A
git -C "${sample}" commit -q -m "remove old.rs"
: >"${calls_file}"
RUST_GATES_CALLS="${calls_file}" bash "${sample}/scripts/check-rust-gates.sh" --from HEAD~1 >/dev/null ||
  fail "--from HEAD~1 检查 Rust 删除应通过"
grep -Fxq -- 'check-doc-links.mjs --from HEAD~1' "${calls_file}" ||
  fail "--from HEAD~1 删除 Rust 文件时应透传 --from HEAD~1 给 check-doc-links.mjs：$(cat "${calls_file}")"

mkdir -p "${sample}/src-tauri/.redwhisk"
if out_leak="$(RUST_GATES_CALLS="${calls_file}" bash "${sample}/scripts/check-rust-gates.sh" 2>&1)"; then
  fail "遗留 src-tauri/.redwhisk 时 check-rust-gates.sh 应失败：${out_leak}"
fi
[[ "${out_leak}" == *".redwhisk"* ]] || fail "缺少 .redwhisk 残留提示：${out_leak}"
rm -rf "${sample}/src-tauri/.redwhisk"

mkdir -p "${sample}/.redwhisk"
if out_leak_root="$(RUST_GATES_CALLS="${calls_file}" bash "${sample}/scripts/check-rust-gates.sh" 2>&1)"; then
  fail "遗留根目录 .redwhisk 时 check-rust-gates.sh 应失败：${out_leak_root}"
fi
[[ "${out_leak_root}" == *".redwhisk"* ]] || fail "缺少 .redwhisk 残留提示：${out_leak_root}"
rm -rf "${sample}/.redwhisk"

echo "==> --static-only 跳过 cargo 编译/迁移/DTO 且支持 --from 联动"
: >"${calls_file}"
static_out="$(
  RUST_GATES_CALLS="${calls_file}" bash "${sample}/scripts/check-rust-gates.sh" --static-only --from HEAD~1
)" || fail "--static-only --from HEAD~1 应通过"
[[ "${static_out}" == *"Rust 静态门禁通过"* ]] ||
  fail "--static-only 应输出 Rust 静态门禁通过：${static_out}"
grep -Fxq -- 'check-rustfmt.sh --from HEAD~1' "${calls_file}" ||
  fail "--static-only --from HEAD~1 应透传给静态子脚本：$(cat "${calls_file}")"
grep -Fxq -- 'check-diff-gate-checklist.mjs --scope rust --fail-on-stacking --from HEAD~1' "${calls_file}" ||
  fail "--static-only --from HEAD~1 应透传给 check-diff-gate-checklist.mjs：$(cat "${calls_file}")"
grep -Fxq -- 'check-doc-links.mjs --from HEAD~1' "${calls_file}" ||
  fail "--static-only --from HEAD~1 在删除 Rust 文件时仍应触发 check-doc-links.mjs：$(cat "${calls_file}")"
for skipped in check-rust-compile.sh check-migration-schema.sh check-rust-dto-parity.sh; do
  if grep -Fq -- "${skipped}" "${calls_file}"; then
    fail "--static-only 不应调用 ${skipped}：$(cat "${calls_file}")"
  fi
done

echo "==> 静态段多项失败时聚合上报并跳过 cargo 校验"
cat >"${sample}/scripts/check-rust-user-strings.sh" <<'SH'
#!/usr/bin/env bash
printf '%s %s\n' "check-rust-user-strings.sh" "$*" >>"${RUST_GATES_CALLS}"
exit 1
SH
cat >"${sample}/scripts/check-rust-command-reasons.sh" <<'SH'
#!/usr/bin/env bash
printf '%s %s\n' "check-rust-command-reasons.sh" "$*" >>"${RUST_GATES_CALLS}"
exit 1
SH
chmod +x "${sample}/scripts/check-rust-user-strings.sh" "${sample}/scripts/check-rust-command-reasons.sh"
: >"${calls_file}"
if agg_out="$(RUST_GATES_CALLS="${calls_file}" bash "${sample}/scripts/check-rust-gates.sh" 2>&1)"; then
  fail "静态段失败时 check-rust-gates.sh 应返回非零退出码：${agg_out}"
fi
[[ "${agg_out}" == *"check-rust-user-strings.sh"* && "${agg_out}" == *"check-rust-command-reasons.sh"* ]] ||
  fail "聚合输出应同时列出两项失败脚本：${agg_out}"
grep -Fq -- 'check-rust-db-query-guards.sh' "${calls_file}" ||
  fail "第 3/7 项失败后仍应继续执行到第 11 项静态检查：$(cat "${calls_file}")"
if grep -Fq -- 'check-rust-compile.sh' "${calls_file}"; then
  fail "静态段失败时不应继续调用 check-rust-compile.sh：$(cat "${calls_file}")"
fi

echo "==> 支持 --base 别名并在末尾汇总待锁门控摘要"
cat >"${sample}/scripts/check-rust-user-strings.sh" <<'SH'
#!/usr/bin/env bash
printf '%s %s\n' "check-rust-user-strings.sh" "$*" >>"${RUST_GATES_CALLS}"
SH
cat >"${sample}/scripts/check-rust-command-reasons.sh" <<'SH'
#!/usr/bin/env bash
printf '%s %s\n' "check-rust-command-reasons.sh" "$*" >>"${RUST_GATES_CALLS}"
SH
chmod +x "${sample}/scripts/check-rust-user-strings.sh" "${sample}/scripts/check-rust-command-reasons.sh"
cat >"${sample}/scripts/check-diff-gate-checklist.mjs" <<'JS'
import fs from "node:fs";
fs.appendFileSync(
  process.env.RUST_GATES_CALLS,
  "check-diff-gate-checklist.mjs " + process.argv.slice(2).join(" ") + "\n",
);
console.log("  - src-tauri/src/lib.rs:10 -> [compound-gate] a && b");
JS
: >"${calls_file}"
base_out="$(
  RUST_GATES_CALLS="${calls_file}" bash "${sample}/scripts/check-rust-gates.sh" --static-only --base HEAD~1
)" || fail "--base HEAD~1 应通过：${base_out}"
grep -Fxq -- 'check-rustfmt.sh --from HEAD~1' "${calls_file}" ||
  fail "--base HEAD~1 应按 --from 透传：$(cat "${calls_file}")"
[[ "${base_out}" == *"待锁门控摘要（共 1 项"* ]] ||
  fail "末尾缺少待锁门控摘要：${base_out}"
[[ "${base_out}" == *"src-tauri/src/lib.rs:10 -> [compound-gate] a && b"* ]] ||
  fail "摘要缺少具体条目：${base_out}"

echo "==> 持 rust 重型锁时 --static-only 不阻塞，持 frontend 锁时不阻塞 Rust 门禁，释放 rust 锁后执行 compile"
rust_lock_ready="${tmp_dir}/rust-lock.ready"
rust_lock_stop="${tmp_dir}/rust-lock.stop"
/usr/bin/env bash -c '
  set -euo pipefail
  source "$1"
  acquire_heavy_gate_lock "$2" "rust-lock-holder" "rust"
  : >"$3"
  for _ in $(seq 1 100); do
    [[ -f "$4" ]] && break
    sleep 0.05
  done
  release_heavy_gate_lock
' _ "${repo_root}/scripts/gate-runtime.sh" "${sample}" "${rust_lock_ready}" "${rust_lock_stop}" &
rust_holder_pid=$!

for _ in $(seq 1 50); do
  [[ -f "${rust_lock_ready}" ]] && break
  sleep 0.05
done
[[ -f "${rust_lock_ready}" ]] || fail "Rust 锁持锁进程未就绪"

fe_other_ready="${tmp_dir}/rust-fe-other.ready"
fe_other_stop="${tmp_dir}/rust-fe-other.stop"
/usr/bin/env bash -c '
  set -euo pipefail
  source "$1"
  acquire_heavy_gate_lock "$2" "fe-lock-holder" "frontend"
  : >"$3"
  for _ in $(seq 1 100); do
    [[ -f "$4" ]] && break
    sleep 0.05
  done
  release_heavy_gate_lock
' _ "${repo_root}/scripts/gate-runtime.sh" "${sample}" "${fe_other_ready}" "${fe_other_stop}" &
fe_other_pid=$!

for _ in $(seq 1 50); do
  [[ -f "${fe_other_ready}" ]] && break
  sleep 0.05
done
[[ -f "${fe_other_ready}" ]] || fail "Frontend 并发持锁进程未就绪"

RUST_GATES_CALLS="${calls_file}" bash "${sample}/scripts/check-rust-gates.sh" --static-only >/dev/null ||
  fail "持锁期间 Rust --static-only 不应阻塞"

set +e
REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 RUST_GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-rust-gates.sh" >/dev/null 2>&1
rust_locked_rc=$?
set -e
: >"${rust_lock_stop}"
wait "${rust_holder_pid}"
[[ "${rust_locked_rc}" == "124" ]] ||
  fail "持同域 rust 锁期间 Rust 普通模式应进入等待锁（预期超时 124，实际 ${rust_locked_rc}）"

: >"${calls_file}"
REDWHISK_GATE_LOCK_TIMEOUT_SECS=1 RUST_GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-rust-gates.sh" >/dev/null ||
  fail "仅持 frontend 锁、释放 rust 锁后 Rust 普通模式应立即通过"
grep -Fq -- 'check-rust-compile.sh' "${calls_file}" ||
  fail "释放 rust 锁后即使 frontend 仍持锁也应执行 check-rust-compile.sh"
: >"${fe_other_stop}"
wait "${fe_other_pid}"

echo "PASS: Rust 门禁入口覆盖 18 项（静态段聚合报错）且支持 --static-only / --base 与待锁摘要，PR 工作流调用它"
