#!/usr/bin/env bash
# 契约测试：check-eslint-exemptions.mjs 拦截已清零违规或已删除文件的 ratchet/* 豁免，放行永久豁免与未改动文件。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
script="${repo_root}/scripts/check-eslint-exemptions.mjs"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

sample="${tmp_dir}/repo"
mkdir -p "${sample}/src/demo"
git -C "${sample}" init -q
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"

cat >"${sample}/eslint.config.js" <<'JS'
export default [
  {
    files: ["src/**/*.ts"],
    rules: {
      "no-console": "error",
      "no-debugger": "error",
    },
  },
  {
    name: "ratchet/no-console",
    files: ["src/demo/legacy.ts"],
    rules: {
      "no-console": "off",
    },
  },
  {
    // 无 ratchet/ 前缀：永久架构豁免
    files: ["src/demo/permanent.ts"],
    rules: {
      "no-debugger": "off",
    },
  },
];
JS

cat >"${sample}/src/demo/legacy.ts" <<'TS'
console.log("legacy");
export const a = 1;
TS

cat >"${sample}/src/demo/permanent.ts" <<'TS'
export const b = 2;
TS

cat >"${sample}/src/demo/unrelated.ts" <<'TS'
export const c = 3;
TS

git -C "${sample}" add eslint.config.js src
git -C "${sample}" commit -q -m "init"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

run_check() {
  ESLINT_EXEMPTIONS_REPO_ROOT="${sample}" node "${script}" "$@" 2>&1
}

echo "==> 1. --help 输出模式说明且退出 0"
help_out="$(run_check --help)" || fail "--help 应退出 0：${help_out}"
grep -Fq -- "--all" <<<"${help_out}" || fail "--help 缺少 --all 说明：${help_out}"

echo "==> 2. 豁免文件仍触发规则时 --all 与默认模式均通过，且不误报永久豁免"
out="$(run_check --all)" || fail "豁免文件仍违规且永久豁免不带 ratchet/ 时应通过：${out}"
[[ -z "${out}" ]] || fail "通过时应安静无输出，实际：${out}"

echo "==> 3. 仅改动无关文件时不触发未改动豁免文件失败"
cat >"${sample}/src/demo/unrelated.ts" <<'TS'
export const c = 30;
TS
out="$(run_check)" || fail "仅改无关文件不应报错：${out}"
git -C "${sample}" checkout -- src/demo/unrelated.ts

echo "==> 4. 豁免文件清零违规但未移出 eslint.config.js 时，工作区 / --cached / --from 均退出 1"
cat >"${sample}/src/demo/legacy.ts" <<'TS'
export const a = 1;
TS

set +e
wt_out="$(run_check)"
wt_rc=$?
set -e
[[ "${wt_rc}" == "1" ]] || fail "工作区清零未移出豁免应退出 1，实际 ${wt_rc}：${wt_out}"
grep -Fq 'src/demo/legacy.ts' <<<"${wt_out}" || fail "报错应包含过期文件路径：${wt_out}"
grep -Fq 'ratchet/no-console' <<<"${wt_out}" || fail "报错应包含规则条目名：${wt_out}"

git -C "${sample}" add src/demo/legacy.ts
set +e
cached_out="$(run_check --cached)"
cached_rc=$?
set -e
[[ "${cached_rc}" == "1" ]] || fail "--cached 清零未移出豁免应退出 1，实际 ${cached_rc}：${cached_out}"

git -C "${sample}" commit -q -m "clean legacy without updating eslint.config.js"
set +e
from_out="$(run_check --from HEAD~1)"
from_rc=$?
set -e
[[ "${from_rc}" == "1" ]] || fail "--from HEAD~1 清零未移出豁免应退出 1，实际 ${from_rc}：${from_out}"

echo "==> 5. 从 eslint.config.js 移除过期豁免后 --all 与 --cached 恢复通过"
cat >"${sample}/eslint.config.js" <<'JS'
export default [
  {
    files: ["src/**/*.ts"],
    rules: {
      "no-console": "error",
      "no-debugger": "error",
    },
  },
  {
    files: ["src/demo/permanent.ts"],
    rules: {
      "no-debugger": "off",
    },
  },
];
JS
out="$(run_check --all)" || fail "移除过期豁免后 --all 应通过：${out}"
git -C "${sample}" add eslint.config.js
out="$(run_check --cached)" || fail "暂存 eslint.config.js 移除后 --cached 应通过：${out}"
git -C "${sample}" commit -q -m "remove stale ratchet"

echo "==> 6. 豁免条目指向已删除文件时退出 1"
cat >"${sample}/eslint.config.js" <<'JS'
export default [
  {
    files: ["src/**/*.ts"],
    rules: {
      "no-console": "error",
    },
  },
  {
    name: "ratchet/no-console",
    files: ["src/demo/deleted.ts"],
    rules: {
      "no-console": "off",
    },
  },
];
JS
set +e
missing_out="$(run_check)"
missing_rc=$?
set -e
[[ "${missing_rc}" == "1" ]] || fail "已删除文件滞留豁免列表时应退出 1，实际 ${missing_rc}：${missing_out}"
grep -Fq 'src/demo/deleted.ts' <<<"${missing_out}" || fail "应报出缺失文件名：${missing_out}"

echo "PASS: ESLint 棘轮豁免回收门禁脚本符合预期"
