#!/usr/bin/env bash
# 契约测试：check-browser-test-contract.mjs 前置校验 *.browser.test.tsx 夹具与超时常量契约。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
script="${repo_root}/scripts/check-browser-test-contract.mjs"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

sample="${tmp_dir}/repo"
mkdir -p "${sample}/src/demo"
git -C "${sample}" init -q
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"
printf '# init\n' >"${sample}/README.md"
git -C "${sample}" add README.md
git -C "${sample}" commit -q -m "init"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

run_check() {
  BROWSER_TEST_CONTRACT_REPO_ROOT="${sample}" node "${script}" "$@" 2>&1
}

echo "==> 1. 无 *.browser.test.tsx 改动时安静退出 0"
out="$(run_check)" || fail "无目标文件时应退出 0：${out}"
[[ -z "${out}" ]] || fail "无目标文件时应静默，实际：${out}"

echo "==> 2. 合规 *.browser.test.tsx 通过 worktree / --cached / --all"
cat >"${sample}/src/demo/ok.browser.test.tsx" <<'TSX'
import { CHROME_MEASUREMENT_TEST_TIMEOUT_MS, runChromeReactMeasurement } from "../test/chrome-react-harness";
it("ok", () => {
  void runChromeReactMeasurement;
}, CHROME_MEASUREMENT_TEST_TIMEOUT_MS);
TSX
out="$(run_check)" || fail "合规文件应通过：${out}"
grep -Fq '浏览器测试静态契约通过（1 个文件）' <<<"${out}" || fail "缺少通过提示：${out}"

git -C "${sample}" add src/demo/ok.browser.test.tsx
out_cached="$(run_check --cached)" || fail "--cached 合规文件应通过：${out_cached}"
git -C "${sample}" commit -q -m "add ok browser test"
out_from="$(run_check --from HEAD~1)" || fail "--from 合规文件应通过：${out_from}"
out_all="$(run_check --all)" || fail "--all 合规文件应通过：${out_all}"

echo "==> 3. 拦截硬编码 20_000、spawnSync、自定义 chromeBinary 及缺少超时常量/harness"
cat >"${sample}/src/demo/bad.browser.test.tsx" <<'TSX'
import { spawnSync } from "node:child_process";
function chromeBinary() { return ""; }
it("bad", () => {
  void spawnSync;
  void chromeBinary;
}, 20_000);
TSX
set +e
bad_out="$(run_check)"
bad_rc=$?
set -e
[[ "${bad_rc}" == "1" ]] || fail "违规文件应退出 1，实际为 ${bad_rc}：${bad_out}"
grep -Fq 'runChromeMeasurement' <<<"${bad_out}" || fail "缺少 harness 提示：${bad_out}"
grep -Fq 'CHROME_MEASUREMENT_TEST_TIMEOUT_MS' <<<"${bad_out}" || fail "缺少常量提示：${bad_out}"
grep -Fq '20_000' <<<"${bad_out}" || fail "缺少 20_000 提示：${bad_out}"
grep -Fq 'spawnSync' <<<"${bad_out}" || fail "缺少 spawnSync 提示：${bad_out}"
grep -Fq 'chromeBinary' <<<"${bad_out}" || fail "缺少 chromeBinary 提示：${bad_out}"

echo "PASS: 浏览器测试静态契约脚本符合预期"
