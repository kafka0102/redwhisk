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
DIFF_MUTATIONS_REPO_ROOT="${sample}" DIFF_MUTATIONS_STAMP_FILE="${stamp_file}" \
  node "${script}" --tests src/demo/x.test.ts --rerun-survived --only src/demo/a.ts >/dev/null 2>&1
rc_conflict_only=$?
set -e
[[ "${rc_conflict_print}" == "2" ]] || fail "--print-stamp 与 --tests 冲突应退出 2，实际 ${rc_conflict_print}"
[[ "${rc_conflict_only}" == "2" ]] || fail "--rerun-survived 与 --only 冲突应退出 2，实际 ${rc_conflict_only}"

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

echo "PASS: run-diff-mutations.mjs 契约测试全部通过"
