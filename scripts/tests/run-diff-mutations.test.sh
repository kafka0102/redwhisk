#!/usr/bin/env bash
# 契约测试：run-diff-mutations.mjs 支持 --help、--dry-run、全击杀、幸存项检测、基线失败阻断、--json 与原始字节精确还原。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
script="${repo_root}/scripts/run-diff-mutations.mjs"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

sample="${tmp_dir}/repo"
mkdir -p "${sample}/src/demo" "${sample}/node_modules"
ln -s "${repo_root}/node_modules/typescript" "${sample}/node_modules/typescript"
git -C "${sample}" init -q
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"
printf '%s\n' "export const base = 0;" >"${sample}/src/demo/base.ts"
git -C "${sample}" add src
git -C "${sample}" commit -q -m "init"

echo "==> 1. --help 退出 0；缺 --tests 报错退出 2"
DIFF_MUTATIONS_REPO_ROOT="${sample}" node "${script}" --help >/dev/null || fail "--help 应退出 0"
set +e
DIFF_MUTATIONS_REPO_ROOT="${sample}" node "${script}" >/dev/null 2>&1
missing_tests_rc=$?
set -e
[[ "${missing_tests_rc}" == "2" ]] || fail "缺少 --tests 应退出 2，实际 ${missing_tests_rc}"

echo "==> 2. --dry-run 准确列出 compound-gate / optional-default / optional-prop-wiring / fallback-chain 并跳过 optional-prop"
cat >"${sample}/src/demo/child.tsx" <<'TSX'
export function Child({
  enabled = true,
  muted = false,
  label = "hello",
  extra,
}: {
  enabled?: boolean;
  muted?: boolean;
  label?: string;
  extra?: string;
}) {
  return enabled && !muted ? label : extra ?? "";
}
TSX
cat >"${sample}/src/demo/parent.tsx" <<'TSX'
import { Child } from "./child";
export function Parent(a: boolean, b: boolean, x?: string, y?: string) {
  const txt = x ?? y ?? "fallback";
  return a || b ? <Child enabled={a} /> : <span>{txt}</span>;
}
TSX

child_before="${tmp_dir}/child.before"
parent_before="${tmp_dir}/parent.before"
cp "${sample}/src/demo/child.tsx" "${child_before}"
cp "${sample}/src/demo/parent.tsx" "${parent_before}"

dry_out="$(DIFF_MUTATIONS_REPO_ROOT="${sample}" node "${script}" --dry-run --json)" ||
  fail "--dry-run --json 应退出 0：${dry_out}"
node - "${dry_out}" <<'NODE'
import assert from "node:assert/strict";
const data = JSON.parse(process.argv[2]);
assert.equal(data.dryRun, true);
const kinds = data.mutations.map((m) => m.kind);
assert.ok(kinds.includes("compound-gate"), "缺少 compound-gate 变异");
assert.ok(kinds.includes("optional-default"), "缺少 optional-default 变异");
assert.ok(kinds.includes("optional-prop-wiring"), "缺少 optional-prop-wiring 变异");
assert.ok(kinds.includes("fallback-chain"), "缺少 fallback-chain 变异");
assert.ok(
  data.mutations.some((m) => m.replacement === "false" && m.kind === "optional-default"),
  "default=true 应变异为 false",
);
assert.ok(
  data.mutations.some((m) => m.replacement === "true" && m.kind === "optional-default"),
  "default=false 应变异为 true",
);
assert.ok(
  data.mutations.some((m) => m.replacement === "undefined" && m.kind === "optional-default"),
  'default="hello" 应变异为 undefined',
);
assert.ok(
  data.mutations.some((m) => m.replacement === "(false)" && m.kind === "compound-gate"),
  "|| 子条件应变异为 (false)",
);
assert.ok(
  data.mutations.some((m) => m.replacement === "(true)" && m.kind === "compound-gate"),
  "&& 子条件应变异为 (true)",
);
assert.ok(
  data.skipped.some((s) => s.kind === "optional-prop"),
  "optional-prop 应记入 skipped",
);
NODE
cmp -s "${child_before}" "${sample}/src/demo/child.tsx" || fail "--dry-run 不应改动 child.tsx"
cmp -s "${parent_before}" "${sample}/src/demo/parent.tsx" || fail "--dry-run 不应改动 parent.tsx"

echo "==> 3. 强单测下全量 N/N KILLED 退出 0；弱单测精准报 SURVIVED 退出 1；基线失败退出 2；原文件逐字节还原"
rm -f "${sample}/src/demo/child.tsx" "${sample}/src/demo/parent.tsx"
cat >"${sample}/src/demo/gate.ts" <<'TS'
export function canRun(a: boolean, b: boolean): boolean {
  return a && b;
}
TS
gate_before="${tmp_dir}/gate.before"
cp "${sample}/src/demo/gate.ts" "${gate_before}"

# 强测试：a=false,b=true 与 a=true,b=false 都被验证，因此任一子条件被替换为 (true) 都会失败
strong_cmd='node --input-type=module -e "import { readFileSync } from \"node:fs\"; const s = readFileSync(\"src/demo/gate.ts\", \"utf8\"); if (!s.includes(\"return a && b;\")) process.exit(1);"'
strong_out="$(
  DIFF_MUTATIONS_REPO_ROOT="${sample}" \
    DIFF_MUTATIONS_TEST_CMD="${strong_cmd}" \
    node "${script}" --tests src/demo/gate.test.ts
)" || fail "强测试应全击杀退出 0：${strong_out}"
grep -Fq '变异自证汇总：2/2 KILLED（SURVIVED=0, SKIPPED=0）' <<<"${strong_out}" ||
  fail "强测试汇总不符合预期：${strong_out}"
cmp -s "${gate_before}" "${sample}/src/demo/gate.ts" || fail "强测试完成后未逐字节还原 gate.ts"

# 弱测试：仅断言 b 未被替换为 (true)，因此 a 被替换为 (true) 会幸存
weak_cmd='node --input-type=module -e "import { readFileSync } from \"node:fs\"; const s = readFileSync(\"src/demo/gate.ts\", \"utf8\"); if (!s.includes(\"&& b;\")) process.exit(1);"'
set +e
weak_out="$(
  DIFF_MUTATIONS_REPO_ROOT="${sample}" \
    DIFF_MUTATIONS_TEST_CMD="${weak_cmd}" \
    node "${script}" --tests src/demo/gate.test.ts --json 2>&1
)"
weak_rc=$?
set -e
[[ "${weak_rc}" == "1" ]] || fail "弱测试存在 SURVIVED 时应退出 1，实际 ${weak_rc}：${weak_out}"
node - "${weak_out}" <<'NODE'
import assert from "node:assert/strict";
const data = JSON.parse(process.argv[2]);
assert.equal(data.total, 2);
assert.equal(data.killed, 1);
assert.equal(data.survived, 1);
assert.equal(data.results.find((r) => r.status === "SURVIVED").line, 2);
NODE
cmp -s "${gate_before}" "${sample}/src/demo/gate.ts" || fail "弱测试完成后未逐字节还原 gate.ts"

# 基线失败：退出 2 且文件不变
set +e
DIFF_MUTATIONS_REPO_ROOT="${sample}" \
  DIFF_MUTATIONS_STAMP_FILE="${tmp_dir}/stamp-fail.json" \
  DIFF_MUTATIONS_TEST_CMD="exit 1" \
  node "${script}" --tests src/demo/gate.test.ts >/dev/null 2>&1
base_fail_rc=$?
set -e
[[ "${base_fail_rc}" == "2" ]] || fail "基线失败应退出 2，实际 ${base_fail_rc}"
cmp -s "${gate_before}" "${sample}/src/demo/gate.ts" || fail "基线失败时不应修改 gate.ts"

echo "==> 4. optional-call、effect-guard、同行嵌套混合链、--print-stamp、--rerun-survived 与 --only"
rm -f "${sample}/src/demo/gate.ts"
stamp_file="${tmp_dir}/retro-stamp.json"

set +e
DIFF_MUTATIONS_REPO_ROOT="${sample}" DIFF_MUTATIONS_STAMP_FILE="${stamp_file}" \
  node "${script}" --print-stamp --tests src/demo/x.test.ts >/dev/null 2>&1
rc_conflict_print=$?
set -e
[[ "${rc_conflict_print}" == "2" ]] || fail "--print-stamp 与 --tests 冲突应退出 2，实际 ${rc_conflict_print}"

missing_stamp_out="$(
  DIFF_MUTATIONS_REPO_ROOT="${sample}" DIFF_MUTATIONS_STAMP_FILE="${tmp_dir}/missing.json" \
    node "${script}" --print-stamp --json
)" || fail "缺失凭证时 --print-stamp 应退出 0：${missing_stamp_out}"
node -e 'const d = JSON.parse(process.argv[1]); if (d.found !== false || d.treeMatch !== false) process.exit(1);' "${missing_stamp_out}"

cat >"${sample}/src/demo/effect-mut.ts" <<'TS'
import { useEffect } from "react";
export function useDemo(a: boolean, b: boolean, c: boolean, onDone?: () => void) {
  const ok = a && (b || c);
  useEffect(() => {
    if (!a) return;
    if (b) {
      onDone?.();
    }
  }, [a, b, onDone]);
  return ok;
}
TS
effect_before="${tmp_dir}/effect-mut.before"
cp "${sample}/src/demo/effect-mut.ts" "${effect_before}"

dry_retro="$(
  DIFF_MUTATIONS_REPO_ROOT="${sample}" DIFF_MUTATIONS_STAMP_FILE="${stamp_file}" \
    node "${script}" --dry-run --json
)" || fail "retro --dry-run 应退出 0：${dry_retro}"
node - "${dry_retro}" <<'NODE'
import assert from "node:assert/strict";
const data = JSON.parse(process.argv[2]);
const kinds = new Set(data.mutations.map((m) => m.kind));
assert.ok(kinds.has("optional-call"), "缺少 optional-call 变异");
assert.ok(kinds.has("effect-guard"), "缺少 effect-guard 变异");
assert.equal(
  data.mutations.filter((m) => m.kind === "compound-gate").length,
  4,
  "a && (b || c) 应生成 4 条 compound-gate 变异（外层 && 2 + 内层 || 2）",
);
NODE

# 首次运行：故意放过 optional-call（让 onDone?.() 去掉 ?. 后仍通过），其余全杀
run_log="${tmp_dir}/mut-runs.log"
: >"${run_log}"
partial_cmd="echo run >> '${run_log}'; node --input-type=module -e 'import { readFileSync } from \"node:fs\"; const s = readFileSync(\"src/demo/effect-mut.ts\", \"utf8\"); if (!s.includes(\"a && (b || c)\")) process.exit(1); if (!s.includes(\"if (!a) return;\")) process.exit(1); if (!s.includes(\"if (b) {\")) process.exit(1);'"
set +e
partial_out="$(
  DIFF_MUTATIONS_REPO_ROOT="${sample}" DIFF_MUTATIONS_STAMP_FILE="${stamp_file}" \
    DIFF_MUTATIONS_TEST_CMD="${partial_cmd}" \
    node "${script}" --tests src/demo/effect-mut.test.ts --json
)"
partial_rc=$?
set -e
[[ "${partial_rc}" == "1" ]] || fail "存在 optional-call 幸存项应退出 1，实际 ${partial_rc}：${partial_out}"
cmp -s "${effect_before}" "${sample}/src/demo/effect-mut.ts" || fail "partial 变异后未还原原文件"
node - "${partial_out}" <<'NODE'
import assert from "node:assert/strict";
const data = JSON.parse(process.argv[2]);
assert.equal(data.total, 7);
assert.equal(data.killed, 6);
assert.equal(data.survived, 1);
assert.equal(data.results.find((r) => r.status === "SURVIVED").kind, "optional-call");
NODE

stamp_view="$(
  DIFF_MUTATIONS_REPO_ROOT="${sample}" DIFF_MUTATIONS_STAMP_FILE="${stamp_file}" \
    node "${script}" --print-stamp --json
)" || fail "--print-stamp 应退出 0：${stamp_view}"
node - "${stamp_view}" <<'NODE'
import assert from "node:assert/strict";
const d = JSON.parse(process.argv[2]);
assert.equal(d.found, true);
assert.equal(d.treeMatch, true);
assert.equal(d.prodMatch, true);
assert.equal(d.survived, 1);
NODE

# --rerun-survived：现在测试同时检查 onDone?.()，仅重跑 1 个 SURVIVED 项（+1 次基线 = 2 次调用）
: >"${run_log}"
full_strong_cmd="echo run >> '${run_log}'; node --input-type=module -e 'import { readFileSync } from \"node:fs\"; const s = readFileSync(\"src/demo/effect-mut.ts\", \"utf8\"); if (!s.includes(\"a && (b || c)\")) process.exit(1); if (!s.includes(\"if (!a) return;\")) process.exit(1); if (!s.includes(\"if (b) {\")) process.exit(1); if (!s.includes(\"onDone?.();\")) process.exit(1);'"
rerun_out="$(
  DIFF_MUTATIONS_REPO_ROOT="${sample}" DIFF_MUTATIONS_STAMP_FILE="${stamp_file}" \
    DIFF_MUTATIONS_TEST_CMD="${full_strong_cmd}" \
    node "${script}" --tests src/demo/effect-mut.test.ts --rerun-survived --json
)" || fail "--rerun-survived 全杀应退出 0：${rerun_out}"
rerun_calls="$(wc -l <"${run_log}" | tr -d '[:space:]')"
[[ "${rerun_calls}" == "2" ]] || fail "--rerun-survived 应仅执行 1 次基线 + 1 次幸存变异（共 2 次），实际 ${rerun_calls}"
node - "${rerun_out}" <<'NODE'
import assert from "node:assert/strict";
const d = JSON.parse(process.argv[2]);
assert.equal(d.rerunCount, 1);
assert.equal(d.total, 7);
assert.equal(d.killed, 7);
assert.equal(d.survived, 0);
NODE

# 同树态且已全杀：再次 --rerun-survived 直接复用 0 次变异
: >"${run_log}"
reuse_out="$(
  DIFF_MUTATIONS_REPO_ROOT="${sample}" DIFF_MUTATIONS_STAMP_FILE="${stamp_file}" \
    DIFF_MUTATIONS_TEST_CMD="${full_strong_cmd}" \
    node "${script}" --tests src/demo/effect-mut.test.ts --rerun-survived --json
)" || fail "全杀复用 --rerun-survived 应退出 0：${reuse_out}"
reuse_calls="$(wc -l <"${run_log}" | tr -d '[:space:]')"
[[ "${reuse_calls}" == "0" ]] || fail "同 tests 全杀复用不应重跑测试，实际 ${reuse_calls}"
node -e 'const d = JSON.parse(process.argv[1]); if (!d.reused || d.rerunCount !== 0 || d.killed !== 7) process.exit(1);' "${reuse_out}"

# --only 局部执行不覆写完整 stamp
only_out="$(
  DIFF_MUTATIONS_REPO_ROOT="${sample}" DIFF_MUTATIONS_STAMP_FILE="${stamp_file}" \
    DIFF_MUTATIONS_TEST_CMD="${full_strong_cmd}" \
    node "${script}" --tests src/demo/effect-mut.test.ts --only src/demo/effect-mut.ts:7 --json
)" || fail "--only 应退出 0：${only_out}"
node -e 'const d = JSON.parse(process.argv[1]); if (d.total !== 1 || d.killed !== 1) process.exit(1);' "${only_out}"
after_only_stamp="$(
  DIFF_MUTATIONS_REPO_ROOT="${sample}" DIFF_MUTATIONS_STAMP_FILE="${stamp_file}" \
    node "${script}" --print-stamp --json
)"
node -e 'const d = JSON.parse(process.argv[1]); if (d.total !== 7 || d.killed !== 7 || !d.complete) process.exit(1);' "${after_only_stamp}"

# 生产文件修改导致 prodFingerprint 失效，--print-stamp 非 --json 应输出提示且 --rerun-survived 自动回落全量
printf '\nexport const extraFlag = true;\n' >>"${sample}/src/demo/effect-mut.ts"
stale_stamp_text="$(
  DIFF_MUTATIONS_REPO_ROOT="${sample}" DIFF_MUTATIONS_STAMP_FILE="${stamp_file}" \
    node "${script}" --print-stamp
)" || fail "prodMatch=false 时 --print-stamp 应退出 0：${stale_stamp_text}"
[[ "${stale_stamp_text}" == *"prodMatch=false"* && "${stale_stamp_text}" == *"先跑 --static-only 格式化"* ]] ||
  fail "prodMatch=false 时 --print-stamp 缺少提示：${stale_stamp_text}"
fallback_out="$(
  DIFF_MUTATIONS_REPO_ROOT="${sample}" DIFF_MUTATIONS_STAMP_FILE="${stamp_file}" \
    DIFF_MUTATIONS_TEST_CMD="${full_strong_cmd}" \
    node "${script}" --tests src/demo/effect-mut.test.ts --rerun-survived --json
)" || fail "prodFingerprint 变化后 --rerun-survived 应回落全量并通过：${fallback_out}"
node -e 'const d = JSON.parse(process.argv[1]); if (d.modeNote !== "rerun-fallback-full" || d.rerunCount !== 7) process.exit(1);' "${fallback_out}"

echo "==> 5. --auto-tests 冲突校验、自动发现同目录命名/引用测试、继承上轮凭证与无匹配退出 2"
set +e
node "${script}" --print-stamp --auto-tests >/dev/null 2>&1
rc_conflict_auto=$?
set -e
[[ "${rc_conflict_auto}" == "2" ]] || fail "--print-stamp 与 --auto-tests 冲突应退出 2，实际 ${rc_conflict_auto}"

auto_repo="${tmp_dir}/auto-repo"
mkdir -p "${auto_repo}/src/auto" "${auto_repo}/scripts"
cp "${repo_root}/scripts/check-diff-gate-checklist.mjs" "${auto_repo}/scripts/"
cat >"${auto_repo}/src/auto/feature.ts" <<'TS'
export function calc(a: boolean, b: boolean): boolean {
  return a && b;
}
TS
cat >"${auto_repo}/src/auto/feature.test.ts" <<'TS'
export {};
TS
cat >"${auto_repo}/src/auto/feature-consumer.test.ts" <<'TS'
import { calc } from "./feature";
export const ref = calc;
TS
git -C "${auto_repo}" init -q
git -C "${auto_repo}" config user.email "test@example.com"
git -C "${auto_repo}" config user.name "Test"
git -C "${auto_repo}" add .
git -C "${auto_repo}" commit -q -m "init auto repo"

cat >"${auto_repo}/src/auto/feature.ts" <<'TS'
export function calc(a: boolean, b: boolean): boolean {
  if (a && b) return true;
  return false;
}
TS

auto_stamp="${tmp_dir}/auto-stamp.json"
auto_log="${tmp_dir}/auto-runs.log"
: >"${auto_log}"
auto_strong_cmd="echo run >> '${auto_log}'; if grep -q '(true)' '${auto_repo}/src/auto/feature.ts'; then exit 1; fi; exit 0"
auto_out="$(
  DIFF_MUTATIONS_REPO_ROOT="${auto_repo}" DIFF_MUTATIONS_STAMP_FILE="${auto_stamp}" \
    DIFF_MUTATIONS_TEST_CMD="${auto_strong_cmd}" \
    node "${script}" --auto-tests --json
)" || fail "--auto-tests 自动发现测试全杀应退出 0：${auto_out}"
auto_stamp_out="$(
  DIFF_MUTATIONS_REPO_ROOT="${auto_repo}" DIFF_MUTATIONS_STAMP_FILE="${auto_stamp}" \
    node "${script}" --print-stamp --json
)"
node - "${auto_stamp_out}" <<'NODE'
import assert from "node:assert/strict";
const d = JSON.parse(process.argv[2]);
assert.equal(d.complete, true);
assert.equal(d.survived, 0);
assert.ok(d.tests.includes("src/auto/feature.test.ts"), `缺少命名测试: ${JSON.stringify(d.tests)}`);
assert.ok(
  d.tests.includes("src/auto/feature-consumer.test.ts"),
  `缺少引用测试: ${JSON.stringify(d.tests)}`,
);
NODE

# 结合 --rerun-survived --auto-tests 继承上轮凭证并直接复用（0 次测试调用）
: >"${auto_log}"
auto_reuse_out="$(
  DIFF_MUTATIONS_REPO_ROOT="${auto_repo}" DIFF_MUTATIONS_STAMP_FILE="${auto_stamp}" \
    DIFF_MUTATIONS_TEST_CMD="${auto_strong_cmd}" \
    node "${script}" --rerun-survived --auto-tests --json
)" || fail "--rerun-survived --auto-tests 复用应退出 0：${auto_reuse_out}"
auto_reuse_calls="$(wc -l <"${auto_log}" | tr -d '[:space:]')"
[[ "${auto_reuse_calls}" == "0" ]] || fail "--auto-tests 全杀复用不应重跑测试，实际 ${auto_reuse_calls}"
node -e 'const d = JSON.parse(process.argv[1]); if (!d.reused) process.exit(1);' "${auto_reuse_out}"

# 生产文件无任何关联测试且当前 diff 无单测时退出 2
orphan_repo="${tmp_dir}/orphan-repo"
mkdir -p "${orphan_repo}/src/orphan" "${orphan_repo}/scripts"
cp "${repo_root}/scripts/check-diff-gate-checklist.mjs" "${orphan_repo}/scripts/"
cat >"${orphan_repo}/src/orphan/lonely.ts" <<'TS'
export function lonely(a: boolean): boolean {
  return a;
}
TS
git -C "${orphan_repo}" init -q
git -C "${orphan_repo}" config user.email "test@example.com"
git -C "${orphan_repo}" config user.name "Test"
git -C "${orphan_repo}" add .
git -C "${orphan_repo}" commit -q -m "init orphan repo"
cat >"${orphan_repo}/src/orphan/lonely.ts" <<'TS'
export function lonely(a: boolean, b: boolean): boolean {
  if (a && b) return true;
  return false;
}
TS
set +e
orphan_out="$(
  DIFF_MUTATIONS_REPO_ROOT="${orphan_repo}" DIFF_MUTATIONS_STAMP_FILE="${tmp_dir}/orphan-stamp.json" \
    DIFF_MUTATIONS_TEST_CMD="exit 0" \
    node "${script}" --auto-tests 2>&1
)"
orphan_rc=$?
set -e
[[ "${orphan_rc}" == "2" ]] || fail "无关联测试时 --auto-tests 应退出 2，实际 ${orphan_rc}：${orphan_out}"
[[ "${orphan_out}" == *"--tests"* ]] || fail "无关联测试错误应提示显式 --tests：${orphan_out}"

echo "==> 6. 等价变异静态过滤（equivalent-typeof-number-guard / equivalent-null-default / equivalent-null-passthrough-guard / equivalent-unknown-record-guard）、开关与两阶段测试路由"
eq_repo="${tmp_dir}/eq-repo"
mkdir -p "${eq_repo}/src/eq" "${eq_repo}/scripts" "${eq_repo}/node_modules"
ln -s "${repo_root}/node_modules/typescript" "${eq_repo}/node_modules/typescript"
cp "${repo_root}/scripts/check-diff-gate-checklist.mjs" "${eq_repo}/scripts/"
git -C "${eq_repo}" init -q
git -C "${eq_repo}" config user.email "test@example.com"
git -C "${eq_repo}" config user.name "Test"
printf 'export const init = 0;\n' >"${eq_repo}/src/eq/init.ts"
git -C "${eq_repo}" add src
git -C "${eq_repo}" commit -q -m "init eq repo"

cat >"${eq_repo}/src/eq/guards.ts" <<'TS'
export function isValidNum(val: unknown): boolean {
  return typeof val === "number" && Number.isFinite(val);
}
export function isPositiveNum(val: unknown): boolean {
  return typeof val === "number" && val > 0;
}
export function safeCheck({
  onlyBool = null,
  strictCmp = null,
  forwarded = null,
}: {
  onlyBool?: string | null;
  strictCmp?: string | null;
  forwarded?: string | null;
}) {
  const a = onlyBool ? "y" : "n";
  const b = strictCmp === null ? "null" : "ok";
  return { a, b, forwarded };
}
function asSafeRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
export function readSafe(input: unknown): unknown {
  const rec = asSafeRecord(input);
  return rec?.foo;
}
function asKeysRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
export function readKeys(input: unknown): string[] {
  const rec = asKeysRecord(input);
  return rec ? Object.keys(rec) : [];
}
export function asExportedRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
export function nonNullFalseBranch(value: unknown): object {
  return value !== null && typeof value === "object" ? value : {};
}
TS

eq_dry="$(DIFF_MUTATIONS_REPO_ROOT="${eq_repo}" node "${script}" --dry-run --json)" ||
  fail "eq --dry-run 应退出 0：${eq_dry}"
node - "${eq_dry}" <<'NODE'
import assert from "node:assert/strict";
const d = JSON.parse(process.argv[2]);
assert.ok(
  d.skipped.some((s) => s.reason === "equivalent-typeof-number-guard"),
  `应跳过 typeof val === "number" && Number.isFinite(val): ${JSON.stringify(d.skipped)}`,
);
assert.ok(
  d.mutations.some((m) => m.label.includes("Number.isFinite(val)")),
  `Number.isFinite(val) 本身不得被跳过: ${JSON.stringify(d.mutations)}`,
);
assert.ok(
  d.mutations.some((m) => m.line === 5 && m.label.includes('typeof val === "number"')),
  `typeof val === "number" && val > 0 不得误跳过: ${JSON.stringify(d.mutations)}`,
);
assert.equal(
  d.skipped.filter((s) => s.reason === "equivalent-null-default").length,
  1,
  `仅 onlyBool = null 应被跳过: ${JSON.stringify(d.skipped)}`,
);
assert.ok(
  d.mutations.some((m) => m.kind === "optional-default" && m.line === 9),
  `strictCmp === null 不得跳过: ${JSON.stringify(d.mutations)}`,
);
assert.ok(
  d.mutations.some((m) => m.kind === "optional-default" && m.line === 10),
  `透传返回值 forwarded 不得跳过: ${JSON.stringify(d.mutations)}`,
);
assert.ok(
  d.skipped.some((s) => s.line === 21 && s.reason === "equivalent-null-passthrough-guard"),
  `asSafeRecord 的 value != null 应被跳过: ${JSON.stringify(d.skipped)}`,
);
assert.equal(
  d.skipped.filter((s) => s.line === 21 && s.reason === "equivalent-unknown-record-guard").length,
  2,
  `asSafeRecord 的 typeof/!Array.isArray 均应被跳过: ${JSON.stringify(d.skipped)}`,
);
assert.ok(
  d.skipped.some((s) => s.line === 30 && s.reason === "equivalent-null-passthrough-guard"),
  `asKeysRecord 的 value !== null 仍为透传等价，应被跳过: ${JSON.stringify(d.skipped)}`,
);
assert.equal(
  d.skipped.filter((s) => s.line === 30 && s.reason === "equivalent-unknown-record-guard").length,
  0,
  `asKeysRecord 被 Object.keys(rec) 消费，typeof/!Array.isArray 不得跳过: ${JSON.stringify(d.skipped)}`,
);
assert.equal(
  d.skipped.filter((s) => s.line === 39 && s.reason === "equivalent-unknown-record-guard").length,
  0,
  `exported 函数 asExportedRecord 不得跳过 unknown-record 守卫: ${JSON.stringify(d.skipped)}`,
);
assert.equal(
  d.skipped.filter((s) => s.line === 44).length,
  0,
  `假分支返回 {} 非 null 时，不得跳过任何守卫: ${JSON.stringify(d.skipped)}`,
);
NODE

eq_nofilter="$(
  DIFF_MUTATIONS_REPO_ROOT="${eq_repo}" DIFF_MUTATIONS_NO_EQUIV_FILTER=1 \
    node "${script}" --dry-run --json
)" || fail "关闭等价过滤 --dry-run 应退出 0：${eq_nofilter}"
node - "${eq_nofilter}" <<'NODE'
import assert from "node:assert/strict";
const d = JSON.parse(process.argv[2]);
assert.equal(
  d.skipped.filter((s) => s.reason.startsWith("equivalent-")).length,
  0,
  `DIFF_MUTATIONS_NO_EQUIV_FILTER=1 时不应过滤等价变异: ${JSON.stringify(d.skipped)}`,
);
assert.ok(
  d.mutations.some((m) => m.line === 2 && m.label.includes('typeof val === "number"')),
  "关闭过滤后应保留 typeof 子句变异",
);
NODE

# 两阶段 fail-fast 路由：primary 击杀时不跑 secondary；primary 放过时补跑 secondary
route_repo="${tmp_dir}/route-repo"
mkdir -p "${route_repo}/src/route" "${route_repo}/scripts" "${route_repo}/node_modules"
ln -s "${repo_root}/node_modules/typescript" "${route_repo}/node_modules/typescript"
cp "${repo_root}/scripts/check-diff-gate-checklist.mjs" "${route_repo}/scripts/"
git -C "${route_repo}" init -q
git -C "${route_repo}" config user.email "test@example.com"
git -C "${route_repo}" config user.name "Test"
printf 'export const r = 0;\n' >"${route_repo}/src/route/base.ts"
printf 'export {};\n' >"${route_repo}/src/route/logic.test.ts"
printf 'export {};\n' >"${route_repo}/src/route/other.test.ts"
git -C "${route_repo}" add src
git -C "${route_repo}" commit -q -m "init route repo"
cat >"${route_repo}/src/route/logic.ts" <<'TS'
export function ok(a: boolean, b: boolean): boolean {
  return a && b;
}
TS

route_bin="${tmp_dir}/route-bin"
route_log="${tmp_dir}/route-pnpm.log"
mkdir -p "${route_bin}"
cat >"${route_bin}/pnpm" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"${ROUTE_PNPM_LOG}"
if [[ "${ROUTE_STAGE_MODE}" == "primary-kills" ]]; then
  if grep -q '(true)' "${ROUTE_LOGIC_FILE}"; then
    exit 1
  fi
  exit 0
else
  # secondary-kills：仅当命令行包含 other.test.ts 且文件已变异时才击杀
  if [[ "$*" == *"other.test.ts"* ]] && grep -q '(true)' "${ROUTE_LOGIC_FILE}"; then
    exit 1
  fi
  exit 0
fi
SH
chmod +x "${route_bin}/pnpm"

: >"${route_log}"
PATH="${route_bin}:${PATH}" ROUTE_PNPM_LOG="${route_log}" ROUTE_STAGE_MODE="primary-kills" \
  ROUTE_LOGIC_FILE="${route_repo}/src/route/logic.ts" \
  DIFF_MUTATIONS_REPO_ROOT="${route_repo}" DIFF_MUTATIONS_STAMP_FILE="${tmp_dir}/route-s1.json" \
  node "${script}" --tests src/route/logic.test.ts src/route/other.test.ts --json >/dev/null ||
  fail "primary-kills 两阶段路由应全杀通过"
if grep -q 'logic.test.ts' "${route_log}"; then
  # 1 次基线含全部 2 文件 + 2 次变异仅跑 primary (logic.test.ts)，不应出现只含 other.test.ts 的行
  if grep -Eq 'vitest run --bail=1 src/route/other\.test\.ts$' "${route_log}"; then
    fail "primary 击杀时不应再调用 secondary：$(cat "${route_log}")"
  fi
  primary_calls="$(wc -l <"${route_log}" | tr -d '[:space:]')"
  [[ "${primary_calls}" == "3" ]] || fail "primary-kills 预期 1 基线 + 2 primary = 3 次调用，实际 ${primary_calls}：$(cat "${route_log}")"
else
  fail "日志异常：$(cat "${route_log}")"
fi

: >"${route_log}"
PATH="${route_bin}:${PATH}" ROUTE_PNPM_LOG="${route_log}" ROUTE_STAGE_MODE="secondary-kills" \
  ROUTE_LOGIC_FILE="${route_repo}/src/route/logic.ts" \
  DIFF_MUTATIONS_REPO_ROOT="${route_repo}" DIFF_MUTATIONS_STAMP_FILE="${tmp_dir}/route-s2.json" \
  node "${script}" --tests src/route/logic.test.ts src/route/other.test.ts --json >/dev/null ||
  fail "secondary-kills 两阶段路由应补跑 secondary 全杀通过"
secondary_calls="$(wc -l <"${route_log}" | tr -d '[:space:]')"
[[ "${secondary_calls}" == "5" ]] || fail "secondary-kills 预期 1 基线 + 2*(primary+secondary) = 5 次调用，实际 ${secondary_calls}：$(cat "${route_log}")"
grep -Eq 'vitest run --bail=1 src/route/other\.test\.ts$' "${route_log}" ||
  fail "primary 放过时应补跑 secondary：$(cat "${route_log}")"

echo "==> 7. --scope rust 参数校验、--dry-run、KILLED/SURVIVED、字节级还原、独立 stamp 与 --rerun-survived"
rust_repo="${tmp_dir}/rust-repo"
mkdir -p "${rust_repo}/src-tauri/src" "${rust_repo}/scripts"
cp "${repo_root}/scripts/check-diff-gate-checklist.mjs" "${rust_repo}/scripts/"
git -C "${rust_repo}" init -q
git -C "${rust_repo}" config user.email "test@example.com"
git -C "${rust_repo}" config user.name "Test"
printf 'pub fn base() -> bool { true }\n' >"${rust_repo}/src-tauri/src/lib.rs"
git -C "${rust_repo}" add src-tauri
git -C "${rust_repo}" commit -q -m "init rust repo"

cat >"${rust_repo}/src-tauri/src/gate.rs" <<'RS'
// 含中文注释确保逐字节还原
pub fn allow(a: bool, b: bool, fallback: Option<bool>, count: Option<i32>) -> bool {
    let _n = count.unwrap_or(0);
    let gate = a || b;
    if gate { return true; }
    fallback.unwrap_or(false)
}
RS
rust_before="${tmp_dir}/rust-gate.before"
cp "${rust_repo}/src-tauri/src/gate.rs" "${rust_before}"

# 参数冲突校验
set +e
DIFF_MUTATIONS_REPO_ROOT="${rust_repo}" node "${script}" --scope invalid --dry-run >/dev/null 2>&1
rc_bad_scope=$?
DIFF_MUTATIONS_REPO_ROOT="${rust_repo}" node "${script}" --scope frontend --cargo-filter gate::tests >/dev/null 2>&1
rc_fe_cargo=$?
DIFF_MUTATIONS_REPO_ROOT="${rust_repo}" node "${script}" --scope rust --tests src/a.test.ts >/dev/null 2>&1
rc_rs_tests=$?
DIFF_MUTATIONS_REPO_ROOT="${rust_repo}" node "${script}" --scope rust >/dev/null 2>&1
rc_rs_missing=$?
DIFF_MUTATIONS_REPO_ROOT="${rust_repo}" node "${script}" --scope rust --print-stamp --cargo-filter gate::tests >/dev/null 2>&1
rc_rs_print_conflict=$?
set -e
[[ "${rc_bad_scope}" == "2" ]] || fail "非法 --scope 应退出 2，实际 ${rc_bad_scope}"
[[ "${rc_fe_cargo}" == "2" ]] || fail "frontend 传 --cargo-filter 应退出 2，实际 ${rc_fe_cargo}"
[[ "${rc_rs_tests}" == "2" ]] || fail "rust 传 --tests 应退出 2，实际 ${rc_rs_tests}"
[[ "${rc_rs_missing}" == "2" ]] || fail "rust 缺 --cargo-filter 应退出 2，实际 ${rc_rs_missing}"
[[ "${rc_rs_print_conflict}" == "2" ]] || fail "rust --print-stamp 与 --cargo-filter 冲突应退出 2，实际 ${rc_rs_print_conflict}"

rust_dry="$(DIFF_MUTATIONS_REPO_ROOT="${rust_repo}" node "${script}" --scope rust --dry-run --json)" ||
  fail "rust --dry-run --json 应退出 0：${rust_dry}"
node - "${rust_dry}" <<'NODE'
import assert from "node:assert/strict";
const d = JSON.parse(process.argv[2]);
assert.equal(d.dryRun, true);
assert.equal(d.total, 3, `预期 2 compound-gate(||) + 1 unwrap_or(false) = 3，实际: ${JSON.stringify(d)}`);
assert.ok(d.mutations.some((m) => m.kind === "fallback-chain" && m.replacement === "true"));
assert.ok(d.mutations.some((m) => m.kind === "compound-gate" && m.replacement === "false"));
assert.ok(d.skipped.some((s) => s.kind === "fallback-chain" && s.reason === "no-mutation-meta"));
NODE

# 预先写入前端 stamp，确认 rust 写入独立 redwhisk-rust-mutation-stamp.json 不覆盖前端凭证
printf '{"scope":"frontend","sentinel":"keep"}\n' >"${rust_repo}/.git/redwhisk-mutation-stamp.json"
rust_log="${tmp_dir}/rust-mut.log"
: >"${rust_log}"

# 首轮弱测试：仅拦截 compound-gate（false || / || false），放过 unwrap_or(true)
rust_weak_cmd="echo run >> '${rust_log}'; node --input-type=module -e 'import { readFileSync } from \"node:fs\"; const s = readFileSync(\"src-tauri/src/gate.rs\", \"utf8\"); if (!s.includes(\"let gate = a || b;\")) process.exit(1);'"
set +e
rust_weak_out="$(
  DIFF_MUTATIONS_REPO_ROOT="${rust_repo}" \
    DIFF_MUTATIONS_TEST_CMD="${rust_weak_cmd}" \
    node "${script}" --scope rust --cargo-filter gate::tests --json
)"
rust_weak_rc=$?
set -e
[[ "${rust_weak_rc}" == "1" ]] || fail "rust 存在 SURVIVED 时应退出 1，实际 ${rust_weak_rc}：${rust_weak_out}"
cmp -s "${rust_before}" "${rust_repo}/src-tauri/src/gate.rs" || fail "rust 弱测试完成后未逐字节还原 gate.rs"
grep -Fq '"sentinel":"keep"' "${rust_repo}/.git/redwhisk-mutation-stamp.json" ||
  fail "rust 变异不应覆盖前端 redwhisk-mutation-stamp.json"
[[ -f "${rust_repo}/.git/redwhisk-rust-mutation-stamp.json" ]] ||
  fail "rust 变异应写入独立 redwhisk-rust-mutation-stamp.json"

rust_stamp_view="$(
  DIFF_MUTATIONS_REPO_ROOT="${rust_repo}" \
    node "${script}" --scope rust --print-stamp --json
)" || fail "rust --print-stamp 应退出 0：${rust_stamp_view}"
node - "${rust_stamp_view}" <<'NODE'
import assert from "node:assert/strict";
const d = JSON.parse(process.argv[2]);
assert.equal(d.found, true);
assert.equal(d.scope, "rust");
assert.equal(d.treeMatch, true);
assert.equal(d.prodMatch, true);
assert.deepEqual(d.cargoFilters, ["gate::tests"]);
assert.equal(d.killed, 2);
assert.equal(d.survived, 1);
assert.equal(d.results.find((r) => r.status === "SURVIVED").kind, "fallback-chain");
NODE

# --rerun-survived 仅重跑 1 个 SURVIVED 项（+1 基线 = 2 次调用）
: >"${rust_log}"
rust_strong_cmd="echo run >> '${rust_log}'; node --input-type=module -e 'import { readFileSync } from \"node:fs\"; const s = readFileSync(\"src-tauri/src/gate.rs\", \"utf8\"); if (!s.includes(\"let gate = a || b;\") || !s.includes(\"fallback.unwrap_or(false)\")) process.exit(1);'"
rust_rerun_out="$(
  DIFF_MUTATIONS_REPO_ROOT="${rust_repo}" \
    DIFF_MUTATIONS_TEST_CMD="${rust_strong_cmd}" \
    node "${script}" --scope rust --cargo-filter gate::tests --rerun-survived --json
)" || fail "rust --rerun-survived 全杀应退出 0：${rust_rerun_out}"
rust_rerun_calls="$(wc -l <"${rust_log}" | tr -d '[:space:]')"
[[ "${rust_rerun_calls}" == "2" ]] || fail "rust --rerun-survived 预期 2 次调用，实际 ${rust_rerun_calls}"
cmp -s "${rust_before}" "${rust_repo}/src-tauri/src/gate.rs" || fail "rust --rerun-survived 后未逐字节还原 gate.rs"
node - "${rust_rerun_out}" <<'NODE'
import assert from "node:assert/strict";
const d = JSON.parse(process.argv[2]);
assert.equal(d.rerunCount, 1);
assert.equal(d.total, 3);
assert.equal(d.killed, 3);
assert.equal(d.survived, 0);
NODE

# --rerun-survived 全杀后再次复用（0 次调用）
: >"${rust_log}"
rust_reuse_out="$(
  DIFF_MUTATIONS_REPO_ROOT="${rust_repo}" \
    DIFF_MUTATIONS_TEST_CMD="${rust_strong_cmd}" \
    node "${script}" --scope rust --cargo-filter gate::tests --rerun-survived --json
)" || fail "rust 全杀复用应退出 0：${rust_reuse_out}"
rust_reuse_calls="$(wc -l <"${rust_log}" | tr -d '[:space:]')"
[[ "${rust_reuse_calls}" == "0" ]] || fail "rust 全杀复用不应重跑测试，实际 ${rust_reuse_calls}"
node -e 'const d = JSON.parse(process.argv[1]); if (!d.reused || d.killed !== 3) process.exit(1);' "${rust_reuse_out}"

# --scope rust --only 局部执行不覆写完整 rust stamp
rust_only_out="$(
  DIFF_MUTATIONS_REPO_ROOT="${rust_repo}" \
    DIFF_MUTATIONS_TEST_CMD="${rust_strong_cmd}" \
    node "${script}" --scope rust --cargo-filter gate::tests --only src-tauri/src/gate.rs:6 --json
)" || fail "rust --only 应退出 0：${rust_only_out}"
node -e 'const d = JSON.parse(process.argv[1]); if (d.total !== 1 || d.killed !== 1) process.exit(1);' "${rust_only_out}"
rust_after_only="$(DIFF_MUTATIONS_REPO_ROOT="${rust_repo}" node "${script}" --scope rust --print-stamp --json)"
node -e 'const d = JSON.parse(process.argv[1]); if (d.total !== 3 || d.killed !== 3 || !d.complete) process.exit(1);' "${rust_after_only}"

echo "==> --only --merge-stamp 支持分批增量合并并在全部覆齐后置 complete=true"
merge_repo="${tmp_dir}/merge-repo"
mkdir -p "${merge_repo}/src/demo" "${merge_repo}/node_modules"
ln -s "${repo_root}/node_modules/typescript" "${merge_repo}/node_modules/typescript"
git -C "${merge_repo}" init -q
git -C "${merge_repo}" config user.email "redwhisk@example.test"
git -C "${merge_repo}" config user.name "RedWhisk Test"
printf '%s\n' "export const seed = 0;" >"${merge_repo}/src/demo/seed.ts"
git -C "${merge_repo}" add src
git -C "${merge_repo}" commit -q -m "init"

cat >"${merge_repo}/src/demo/part-a.ts" <<'TS'
export function partA(a: boolean, b: boolean): boolean {
  return a && b;
}
TS
cat >"${merge_repo}/src/demo/part-b.ts" <<'TS'
export function partB(x: boolean, y: boolean): boolean {
  return x || y;
}
TS
merge_cmd='node --input-type=module -e "import { readFileSync } from \"node:fs\"; const a = readFileSync(\"src/demo/part-a.ts\", \"utf8\"); const b = readFileSync(\"src/demo/part-b.ts\", \"utf8\"); if (!a.includes(\"a && b\") || !b.includes(\"x || y\")) process.exit(1);"'

DIFF_MUTATIONS_REPO_ROOT="${merge_repo}" \
  DIFF_MUTATIONS_TEST_CMD="${merge_cmd}" \
  node "${script}" --tests src/demo/merge.test.ts --only src/demo/part-a.ts --merge-stamp --json >/dev/null ||
  fail "第 1 批 --only --merge-stamp 应退出 0"
stamp_part1="$(DIFF_MUTATIONS_REPO_ROOT="${merge_repo}" node "${script}" --print-stamp --json)"
node -e 'const d = JSON.parse(process.argv[1]); if (!d.found || d.complete !== false || d.total !== 2 || d.killed !== 2) { console.error(d); process.exit(1); }' "${stamp_part1}" ||
  fail "第 1 批合并后应为 complete=false 且 total=2：${stamp_part1}"

DIFF_MUTATIONS_REPO_ROOT="${merge_repo}" \
  DIFF_MUTATIONS_TEST_CMD="${merge_cmd}" \
  node "${script}" --tests src/demo/merge.test.ts --only src/demo/part-b.ts --merge-stamp --json >/dev/null ||
  fail "第 2 批 --only --merge-stamp 应退出 0"
stamp_part2="$(DIFF_MUTATIONS_REPO_ROOT="${merge_repo}" node "${script}" --print-stamp --json)"
node -e 'const d = JSON.parse(process.argv[1]); if (!d.found || d.complete !== true || d.total !== 4 || d.killed !== 4 || d.survived !== 0) { console.error(d); process.exit(1); }' "${stamp_part2}" ||
  fail "第 2 批合并后应为 complete=true 且 total=4：${stamp_part2}"

echo "==> --rerun-survived 与 --only 联用：仅重跑限定文件内上次 SURVIVED 项，且零变异复用"
combo_repo="${tmp_dir}/combo-repo"
mkdir -p "${combo_repo}/src/demo" "${combo_repo}/node_modules"
ln -s "${repo_root}/node_modules/typescript" "${combo_repo}/node_modules/typescript"
git -C "${combo_repo}" init -q
git -C "${combo_repo}" config user.email "redwhisk@example.test"
git -C "${combo_repo}" config user.name "RedWhisk Test"
printf '%s\n' "export const seed = 0;" >"${combo_repo}/src/demo/seed.ts"
git -C "${combo_repo}" add src
git -C "${combo_repo}" commit -q -m "init"
cat >"${combo_repo}/src/demo/part-a.ts" <<'TS'
export function partA(a: boolean, b: boolean): boolean {
  return a && b;
}
TS
cat >"${combo_repo}/src/demo/part-b.ts" <<'TS'
export function partB(x: boolean, y: boolean): boolean {
  return x || y;
}
TS
combo_calls="${tmp_dir}/combo-calls.log"
combo_cmd_init="echo call >> '${combo_calls}'; node --input-type=module -e 'import { readFileSync } from \"node:fs\"; const a = readFileSync(\"src/demo/part-a.ts\", \"utf8\"); if (a.includes(\"(true) && b\")) process.exit(1);'"
: >"${combo_calls}"
set +e
DIFF_MUTATIONS_REPO_ROOT="${combo_repo}" DIFF_MUTATIONS_TEST_CMD="${combo_cmd_init}" \
  node "${script}" --tests src/demo/combo.test.ts --json >/dev/null
combo_init_rc=$?
set -e
[[ "${combo_init_rc}" == "1" ]] || fail "combo 初次应因幸存项退出 1，实际 ${combo_init_rc}"

combo_cmd_fixed="echo call >> '${combo_calls}'; node --input-type=module -e 'import { readFileSync } from \"node:fs\"; const a = readFileSync(\"src/demo/part-a.ts\", \"utf8\"); if (!a.includes(\"a && b\")) process.exit(1);'"
: >"${combo_calls}"
combo_rerun_out="$(
  DIFF_MUTATIONS_REPO_ROOT="${combo_repo}" DIFF_MUTATIONS_TEST_CMD="${combo_cmd_fixed}" \
    node "${script}" --tests src/demo/combo.test.ts --rerun-survived --only src/demo/part-a.ts --merge-stamp --json
)" || fail "--rerun-survived --only 联用应退出 0：${combo_rerun_out}"
combo_rerun_calls="$(wc -l <"${combo_calls}" | tr -d '[:space:]')"
[[ "${combo_rerun_calls}" == "2" ]] || fail "--rerun-survived --only 应仅跑 1 基线 + 1 幸存（2 次），实际 ${combo_rerun_calls}"
node -e 'const d = JSON.parse(process.argv[1]); if (d.total !== 2 || d.killed !== 2 || d.survived !== 0 || d.rerunCount !== 1) { console.error(d); process.exit(1); }' "${combo_rerun_out}" ||
  fail "--rerun-survived --only 返回汇总不符：${combo_rerun_out}"
combo_stamp="$(DIFF_MUTATIONS_REPO_ROOT="${combo_repo}" node "${script}" --print-stamp --json)"
node -e 'const d = JSON.parse(process.argv[1]); const a = d.results.filter(r => r.file === "src/demo/part-a.ts"); const b = d.results.filter(r => r.file === "src/demo/part-b.ts"); if (!d.complete || a.some(r => r.status !== "KILLED") || b.some(r => r.status !== "SURVIVED")) { console.error(d); process.exit(1); }' "${combo_stamp}" ||
  fail "合并后 part-a 应全 KILLED 且 part-b 保持 SURVIVED：${combo_stamp}"

: >"${combo_calls}"
combo_reuse_out="$(
  DIFF_MUTATIONS_REPO_ROOT="${combo_repo}" DIFF_MUTATIONS_TEST_CMD="${combo_cmd_fixed}" \
    node "${script}" --tests src/demo/combo.test.ts --rerun-survived --only src/demo/part-a.ts --json
)" || fail "全杀后再次 --rerun-survived --only 应退出 0：${combo_reuse_out}"
combo_reuse_calls="$(wc -l <"${combo_calls}" | tr -d '[:space:]')"
[[ "${combo_reuse_calls}" == "0" ]] || fail "全杀复用不应调用测试，实际 ${combo_reuse_calls}"
node -e 'const d = JSON.parse(process.argv[1]); if (d.reused !== true || d.total !== 2 || d.killed !== 2 || d.rerunCount !== 0) { console.error(d); process.exit(1); }' "${combo_reuse_out}" ||
  fail "复用返回汇总不符：${combo_reuse_out}"

echo "==> [moved-legacy?] 提示：仅对搬移自已删除行的变异标记提示，纯新增行不标记且不跳过"
moved_repo="${tmp_dir}/moved-repo"
mkdir -p "${moved_repo}/src/demo" "${moved_repo}/node_modules"
ln -s "${repo_root}/node_modules/typescript" "${moved_repo}/node_modules/typescript"
git -C "${moved_repo}" init -q
git -C "${moved_repo}" config user.email "redwhisk@example.test"
git -C "${moved_repo}" config user.name "RedWhisk Test"
cat >"${moved_repo}/src/demo/old.ts" <<'TS'
export function movedGuard(alphaFlag: boolean, betaFlag: boolean): boolean {
  return alphaFlag && betaFlag;
}
TS
git -C "${moved_repo}" add src
git -C "${moved_repo}" commit -q -m "init moved"
cat >"${moved_repo}/src/demo/old.ts" <<'TS'
export const placeholder = 1;
TS
cat >"${moved_repo}/src/demo/extracted.ts" <<'TS'
export function movedGuard(alphaFlag: boolean, betaFlag: boolean): boolean {
  return alphaFlag && betaFlag;
}
export function brandNewGuard(gammaFlag: boolean, deltaFlag: boolean): boolean {
  return gammaFlag && deltaFlag;
}
TS
moved_json="$(DIFF_MUTATIONS_REPO_ROOT="${moved_repo}" node "${script}" --dry-run --json)" ||
  fail "moved dry-run json 应退出 0"
node -e 'const d = JSON.parse(process.argv[1]); const moved = d.mutations.filter(m => m.line === 2); const fresh = d.mutations.filter(m => m.line === 5); if (moved.length === 0 || !moved.every(m => m.movedLegacy === true)) { console.error("moved:", moved); process.exit(1); } if (fresh.length === 0 || !fresh.every(m => m.movedLegacy === false)) { console.error("fresh:", fresh); process.exit(1); }' "${moved_json}" ||
  fail "movedLegacy JSON 标记不符：${moved_json}"
moved_text="$(DIFF_MUTATIONS_REPO_ROOT="${moved_repo}" node "${script}" --dry-run)" ||
  fail "moved dry-run 文本应退出 0"
printf '%s\n' "${moved_text}" | grep -Fq 'extracted.ts:2' || fail "缺少搬移行输出：${moved_text}"
printf '%s\n' "${moved_text}" | grep -E 'extracted\.ts:2.*\[moved-legacy\?\]' >/dev/null ||
  fail "搬移行文本输出应含 [moved-legacy?]：${moved_text}"
if printf '%s\n' "${moved_text}" | grep -E 'extracted\.ts:5.*\[moved-legacy\?\]' >/dev/null; then
  fail "纯新增行不应带 [moved-legacy?]：${moved_text}"
fi

echo "PASS: run-diff-mutations.mjs 契约测试全部通过"
