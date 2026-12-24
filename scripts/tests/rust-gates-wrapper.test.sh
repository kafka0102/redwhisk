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
[[ "${help_text}" != *"重型"* && "${help_text}" != *"target/ 锁"* ]] ||
  fail "--help 不应再声称需要重型锁或 target/ 锁"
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
  check-rust-test-sleep.sh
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
  check-rust-test-sleep.sh \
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

echo "==> rust 域重型门禁锁满槽时 --static-only 与普通模式均不阻塞且立即执行 compile"
rust_lock_ready="${tmp_dir}/rust-lock.ready"
rust_lock_stop="${tmp_dir}/rust-lock.stop"
REDWHISK_GATE_MAX_CONCURRENCY=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "rust-lock-holder" "rust"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${repo_root}/scripts/gate-runtime.sh" "${sample}" "${rust_lock_ready}" "${rust_lock_stop}" &
rust_holder_pid=$!

for _ in $(seq 1 200); do
  [[ -f "${rust_lock_ready}" ]] && break
  sleep 0.05
done
if [[ ! -f "${rust_lock_ready}" ]]; then
  : >"${rust_lock_stop}" 2>/dev/null || true
  wait "${rust_holder_pid}" 2>/dev/null || true
  fail "Rust 锁持锁进程未就绪"
fi

REDWHISK_GATE_MAX_CONCURRENCY=1 RUST_GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-rust-gates.sh" --static-only >/dev/null || {
  : >"${rust_lock_stop}" 2>/dev/null || true
  wait "${rust_holder_pid}" 2>/dev/null || true
  fail "持锁期间 Rust --static-only 不应阻塞"
}

: >"${calls_file}"
if ! REDWHISK_GATE_MAX_CONCURRENCY=1 REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 RUST_GATES_CALLS="${calls_file}" \
  bash "${sample}/scripts/check-rust-gates.sh" >/dev/null 2>&1; then
  : >"${rust_lock_stop}" 2>/dev/null || true
  wait "${rust_holder_pid}" 2>/dev/null || true
  fail "重型锁满槽时 Rust 普通模式不应阻塞等待"
fi
: >"${rust_lock_stop}"
wait "${rust_holder_pid}"
grep -Fq -- 'check-rust-compile.sh' "${calls_file}" ||
  fail "重型锁满槽时 Rust 普通模式仍应执行 check-rust-compile.sh"

echo "==> 第 1–14 项静态门禁真正并行执行且保持 1–14 确定性输出顺序"
barrier_dir="${tmp_dir}/parallel-barrier"
mkdir -p "${barrier_dir}"

cat >"${sample}/scripts/check-rustfmt.sh" <<'SH'
#!/usr/bin/env bash
printf '%s %s\n' "check-rustfmt.sh" "$*" >>"${RUST_GATES_CALLS}"
: >"${RGT_BARRIER_DIR}/step1.started"
for _ in $(seq 1 40); do
  [[ -f "${RGT_BARRIER_DIR}/step14.started" ]] && break
  sleep 0.05
done
if [[ ! -f "${RGT_BARRIER_DIR}/step14.started" ]]; then
  echo "BARRIER_TIMEOUT:step1"
  exit 1
fi
echo "ORDERED_OUT:step1"
SH

cat >"${sample}/scripts/check-rust-file-size.sh" <<'SH'
#!/usr/bin/env bash
printf '%s %s\n' "check-rust-file-size.sh" "$*" >>"${RUST_GATES_CALLS}"
for _ in $(seq 1 40); do
  [[ -f "${RGT_BARRIER_DIR}/step14.done" ]] && break
  sleep 0.05
done
if [[ ! -f "${RGT_BARRIER_DIR}/step14.done" ]]; then
  echo "BARRIER_TIMEOUT:step2"
  exit 1
fi
echo "ORDERED_OUT:step2"
SH
chmod +x "${sample}/scripts/check-rustfmt.sh" "${sample}/scripts/check-rust-file-size.sh"

cat >"${sample}/scripts/check-diff-gate-checklist.mjs" <<'JS'
import fs from "node:fs";
import path from "node:path";

fs.appendFileSync(
  process.env.RUST_GATES_CALLS,
  "check-diff-gate-checklist.mjs " + process.argv.slice(2).join(" ") + "\n",
);
const barrierDir = process.env.RGT_BARRIER_DIR;
fs.writeFileSync(path.join(barrierDir, "step14.started"), "");
const deadline = Date.now() + 2000;
while (!fs.existsSync(path.join(barrierDir, "step1.started")) && Date.now() < deadline) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
}
if (!fs.existsSync(path.join(barrierDir, "step1.started"))) {
  console.error("BARRIER_TIMEOUT:step14");
  process.exit(1);
}
console.log("ORDERED_OUT:step14");
fs.writeFileSync(path.join(barrierDir, "step14.done"), "");
JS

: >"${calls_file}"
parallel_out="$(
  RGT_BARRIER_DIR="${barrier_dir}" RUST_GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-rust-gates.sh" --static-only 2>&1
)" || fail "并行同步屏障测试应通过，实际失败：${parallel_out}"

line_in_out() {
  local needle="$1"
  printf '%s\n' "${parallel_out}" | awk -v target="${needle}" 'index($0, target) { print NR; exit }'
}
out1_line="$(line_in_out "ORDERED_OUT:step1")"
out2_line="$(line_in_out "ORDERED_OUT:step2")"
out14_line="$(line_in_out "ORDERED_OUT:step14")"
[[ -n "${out1_line}" && -n "${out2_line}" && -n "${out14_line}" ]] ||
  fail "并行输出缺少有序标识：${parallel_out}"
if (( out1_line >= out2_line || out2_line >= out14_line )); then
  fail "第 14 项先完成后仍应按 1->2->14 顺序输出（实际行号 ${out1_line}, ${out2_line}, ${out14_line}）：${parallel_out}"
fi

echo "==> 并发反序失败时仍按 1–14 顺序聚合报错并跳过 compile"
fail_barrier_dir="${tmp_dir}/fail-barrier"
mkdir -p "${fail_barrier_dir}"

cat >"${sample}/scripts/check-rustfmt.sh" <<'SH'
#!/usr/bin/env bash
printf '%s %s\n' "check-rustfmt.sh" "$*" >>"${RUST_GATES_CALLS}"
SH
cat >"${sample}/scripts/check-rust-file-size.sh" <<'SH'
#!/usr/bin/env bash
printf '%s %s\n' "check-rust-file-size.sh" "$*" >>"${RUST_GATES_CALLS}"
for _ in $(seq 1 40); do
  [[ -f "${RGT_FAIL_DIR}/step10.done" ]] && break
  sleep 0.05
done
echo "FAIL_OUT:step2"
exit 1
SH
cat >"${sample}/scripts/check-rust-session-lease-bypass.sh" <<'SH'
#!/usr/bin/env bash
printf '%s %s\n' "check-rust-session-lease-bypass.sh" "$*" >>"${RUST_GATES_CALLS}"
echo "FAIL_OUT:step10"
: >"${RGT_FAIL_DIR}/step10.done"
exit 1
SH
chmod +x "${sample}/scripts/check-rustfmt.sh" "${sample}/scripts/check-rust-file-size.sh" "${sample}/scripts/check-rust-session-lease-bypass.sh"
cat >"${sample}/scripts/check-diff-gate-checklist.mjs" <<'JS'
import fs from "node:fs";
fs.appendFileSync(
  process.env.RUST_GATES_CALLS,
  "check-diff-gate-checklist.mjs " + process.argv.slice(2).join(" ") + "\n",
);
JS

: >"${calls_file}"
if parallel_fail_out="$(
  RGT_FAIL_DIR="${fail_barrier_dir}" RUST_GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-rust-gates.sh" 2>&1
)"; then
  fail "并发失败聚合测试应返回非零：${parallel_fail_out}"
fi
[[ "${parallel_fail_out}" == *"Rust 静态门禁失败（共 2 项）：check-rust-file-size.sh check-rust-session-lease-bypass.sh"* ]] ||
  fail "并发反序失败时仍应按 2->10 顺序聚合失败项：${parallel_fail_out}"
fail2_line="$(printf '%s\n' "${parallel_fail_out}" | awk 'index($0, "FAIL_OUT:step2") { print NR; exit }')"
fail10_line="$(printf '%s\n' "${parallel_fail_out}" | awk 'index($0, "FAIL_OUT:step10") { print NR; exit }')"
[[ -n "${fail2_line}" && -n "${fail10_line}" && "${fail2_line}" -lt "${fail10_line}" ]] ||
  fail "并发反序失败时输出顺序仍应先 2 后 10：${parallel_fail_out}"
if grep -Fq -- 'check-rust-compile.sh' "${calls_file}"; then
  fail "静态并发失败时不应调用 check-rust-compile.sh"
fi

echo "==> mktemp -d 不可写（只读沙盒）下回退无落盘串行静态门禁并保留摘要与失败聚合"
ro_bin="${tmp_dir}/ro-bin"
mkdir -p "${ro_bin}"
cat >"${ro_bin}/mktemp" <<'SH'
#!/usr/bin/env bash
echo "mktemp: mkdtemp failed: Operation not permitted" >&2
exit 1
SH
chmod +x "${ro_bin}/mktemp"

: >"${calls_file}"
cat >"${sample}/scripts/check-rust-file-size.sh" <<'SH'
#!/usr/bin/env bash
printf '%s %s\n' "check-rust-file-size.sh" "$*" >>"${RUST_GATES_CALLS}"
SH
cat >"${sample}/scripts/check-rust-session-lease-bypass.sh" <<'SH'
#!/usr/bin/env bash
printf '%s %s\n' "check-rust-session-lease-bypass.sh" "$*" >>"${RUST_GATES_CALLS}"
SH
chmod +x "${sample}/scripts/check-rust-file-size.sh" "${sample}/scripts/check-rust-session-lease-bypass.sh"
cat >"${sample}/scripts/check-diff-gate-checklist.mjs" <<'JS'
import fs from "node:fs";
fs.appendFileSync(
  process.env.RUST_GATES_CALLS,
  "check-diff-gate-checklist.mjs " + process.argv.slice(2).join(" ") + "\n",
);
console.log("  - src-tauri/src/lib.rs:20 -> [readonly-sandbox] fallback ok");
JS

ro_out="$(
  PATH="${ro_bin}:${PATH}" RUST_GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-rust-gates.sh" --static-only 2>&1
)" || fail "只读沙盒（mktemp -d 失败）下 --static-only 应回退串行并通过：${ro_out}"
[[ "${ro_out}" == *"待锁门控摘要（共 1 项"* ]] ||
  fail "只读沙盒模式末尾缺少待锁门控摘要：${ro_out}"
[[ "${ro_out}" == *"src-tauri/src/lib.rs:20 -> [readonly-sandbox] fallback ok"* ]] ||
  fail "只读沙盒模式缺少摘要条目：${ro_out}"
grep -Fqx -- 'check-diff-gate-checklist.mjs --scope rust --fail-on-stacking' "${calls_file}" ||
  fail "只读沙盒模式未运行 check-diff-gate-checklist.mjs：$(cat "${calls_file}")"

cat >"${sample}/scripts/check-rust-file-size.sh" <<'SH'
#!/usr/bin/env bash
printf '%s %s\n' "check-rust-file-size.sh" "$*" >>"${RUST_GATES_CALLS}"
echo "RO_FAIL:step2"
exit 1
SH
cat >"${sample}/scripts/check-rust-session-lease-bypass.sh" <<'SH'
#!/usr/bin/env bash
printf '%s %s\n' "check-rust-session-lease-bypass.sh" "$*" >>"${RUST_GATES_CALLS}"
echo "RO_FAIL:step10"
exit 1
SH
chmod +x "${sample}/scripts/check-rust-file-size.sh" "${sample}/scripts/check-rust-session-lease-bypass.sh"

: >"${calls_file}"
if ro_fail_out="$(
  PATH="${ro_bin}:${PATH}" RUST_GATES_CALLS="${calls_file}" \
    bash "${sample}/scripts/check-rust-gates.sh" 2>&1
)"; then
  fail "只读沙盒下静态检查失败应退出非零：${ro_fail_out}"
fi
[[ "${ro_fail_out}" == *"Rust 静态门禁失败（共 2 项）：check-rust-file-size.sh check-rust-session-lease-bypass.sh"* ]] ||
  fail "只读沙盒模式下多失败应按 1–14 顺序聚合报错：${ro_fail_out}"
if grep -Fq -- 'check-rust-compile.sh' "${calls_file}"; then
  fail "只读沙盒静态失败时不应调用 check-rust-compile.sh"
fi

echo "PASS: Rust 门禁入口覆盖 18 项（并发静态检查 + 确定性顺序汇总 + 只读沙盒回退）且不入重型锁，PR 工作流调用它"
