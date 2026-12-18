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
rm -f "${sample}/src/demo/bad.browser.test.tsx"

echo "==> 4. 增量棘轮：拦截新增 await sleep(...) / setTimeout Promise；豁免 waitFor helper 与 allow-browser-sleep，放行历史存量"
cat >"${sample}/src/demo/legacy.browser.test.tsx" <<'TSX'
import { CHROME_MEASUREMENT_TEST_TIMEOUT_MS, runChromeReactMeasurement } from "../test/chrome-react-harness";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(read: () => unknown) {
  for (let i = 0; i < 10; i += 1) {
    const v = read();
    if (v) return v;
    await sleep(5);
  }
  return null;
}
it("legacy", async () => {
  void runChromeReactMeasurement;
  void waitFor;
  await sleep(60);
}, CHROME_MEASUREMENT_TEST_TIMEOUT_MS);
TSX
git -C "${sample}" add src/demo/legacy.browser.test.tsx
git -C "${sample}" commit -q -m "add legacy browser test with historical sleep"

# --all 不误报存量历史 sleep
out_all_legacy="$(run_check --all)" || fail "--all 不应误报存量 sleep：${out_all_legacy}"

# 在存量文件新增普通合规行时不误报存量 sleep(60)
cat >>"${sample}/src/demo/legacy.browser.test.tsx" <<'TSX'
const noopLine = true;
void noopLine;
TSX
out_legacy_untouched="$(run_check)" || fail "未触及存量 sleep 行时不应误报：${out_legacy_untouched}"

# 新增 await sleep(30) 与 await new Promise(...setTimeout) 均拦截（worktree / --cached / --from）
cat >>"${sample}/src/demo/legacy.browser.test.tsx" <<'TSX'
async function extraCase() {
  await sleep(30);
  await new Promise((r) => setTimeout(r, 50));
}
void extraCase;
TSX
set +e
sleep_out="$(run_check)"
sleep_rc=$?
set -e
[[ "${sleep_rc}" == "1" ]] || fail "新增 await sleep(30) 应退出 1，实际 ${sleep_rc}：${sleep_out}"
grep -Fq '第 19 行禁止新增固定等待' <<<"${sleep_out}" || fail "缺少 await sleep 行号报错：${sleep_out}"
grep -Fq '第 20 行禁止新增固定等待' <<<"${sleep_out}" || fail "缺少 setTimeout Promise 行号报错：${sleep_out}"

git -C "${sample}" add src/demo/legacy.browser.test.tsx
set +e
sleep_cached_out="$(run_check --cached)"
sleep_cached_rc=$?
set -e
[[ "${sleep_cached_rc}" == "1" ]] || fail "--cached 新增固定等待应退出 1：${sleep_cached_out}"

git -C "${sample}" commit -q -m "add disallowed sleep lines"
set +e
sleep_from_out="$(run_check --from HEAD~1)"
sleep_from_rc=$?
set -e
[[ "${sleep_from_rc}" == "1" ]] || fail "--from 新增固定等待应退出 1：${sleep_from_out}"

# 新增 waitFor 轮询 helper 内部 sleep(5) 与 // allow-browser-sleep: 显式豁免放行
cat >"${sample}/src/demo/exempt-sleep.browser.test.tsx" <<'TSX'
import { CHROME_MEASUREMENT_TEST_TIMEOUT_MS, runChromeReactMeasurement } from "../test/chrome-react-harness";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(read: () => unknown) {
  for (let i = 0; i < 10; i += 1) {
    const v = read();
    if (v) return v;
    await sleep(5);
  }
  return null;
}
it("exempt", async () => {
  void runChromeReactMeasurement;
  void waitFor;
  await sleep(16); // allow-browser-sleep: frame flush
}, CHROME_MEASUREMENT_TEST_TIMEOUT_MS);
TSX
out_exempt="$(run_check)" || fail "waitFor 内部与显式豁免应通过：${out_exempt}"

echo "PASS: 浏览器测试静态契约脚本符合预期"
