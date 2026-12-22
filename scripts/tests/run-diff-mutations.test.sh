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
  DIFF_MUTATIONS_TEST_CMD="exit 1" \
  node "${script}" --tests src/demo/gate.test.ts >/dev/null 2>&1
base_fail_rc=$?
set -e
[[ "${base_fail_rc}" == "2" ]] || fail "基线失败应退出 2，实际 ${base_fail_rc}"
cmp -s "${gate_before}" "${sample}/src/demo/gate.ts" || fail "基线失败时不应修改 gate.ts"

echo "PASS: run-diff-mutations.mjs 契约测试全部通过"
