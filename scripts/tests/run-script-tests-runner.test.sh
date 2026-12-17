#!/usr/bin/env bash
# 契约测试：run-script-tests.sh --changed 精确联动下游测试、独立锁隔离并发与失败日志回显。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
runner="${repo_root}/scripts/run-script-tests.sh"

tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

sample="${tmp_dir}/repo"
mkdir -p "${sample}/scripts/tests"
cp "${runner}" "${sample}/scripts/run-script-tests.sh"
chmod +x "${sample}/scripts/run-script-tests.sh"

for t in \
  heavy-gate-lock \
  frontend-gates-wrapper \
  rust-gates-wrapper \
  cargo-filter \
  changed-branch-coverage \
  rust-compile-gate \
  shell-scripts-gate \
  run-script-tests-runner; do
  cat >"${sample}/scripts/tests/${t}.test.sh" <<SH
#!/usr/bin/env bash
set -euo pipefail
printf 'RUN:%s LOCK=%s\n' "${t}" "\${REDWHISK_GATE_LOCK_FILE:-UNSET}" >>"\${RST_TEST_CALLS}"
echo "OUT:${t}"
SH
  chmod +x "${sample}/scripts/tests/${t}.test.sh"
done

touch \
  "${sample}/scripts/gate-runtime.sh" \
  "${sample}/scripts/check-rust-gates.sh" \
  "${sample}/scripts/check-rust-compile.sh" \
  "${sample}/scripts/run-cargo-filter.sh" \
  "${sample}/scripts/check-shell-scripts.sh"

printf '# readme\n' >"${sample}/README.md"

git -C "${sample}" init -q -b main
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"
git -C "${sample}" add .
git -C "${sample}" -c commit.gpgsign=false commit -q -m "init"

echo "==> 非脚本改动时 --changed 跳过"
printf 'updated\n' >>"${sample}/README.md"
skip_out="$(RST_REPO_ROOT="${sample}" bash "${sample}/scripts/run-script-tests.sh" --changed 2>&1)" ||
  fail "无脚本改动时 --changed 应退出 0：${skip_out}"
[[ "${skip_out}" == *"跳过"* ]] || fail "跳过输出缺少说明：${skip_out}"
git -C "${sample}" checkout -q -- README.md

echo "==> 修改 gate-runtime.sh 时 --changed --dry-run 精确联动 6 份下游测试"
printf '# edit\n' >>"${sample}/scripts/gate-runtime.sh"
dry_out="$(RST_REPO_ROOT="${sample}" bash "${sample}/scripts/run-script-tests.sh" --changed --dry-run 2>&1)" ||
  fail "--dry-run 应退出 0：${dry_out}"
for expected in \
  heavy-gate-lock.test.sh \
  frontend-gates-wrapper.test.sh \
  rust-gates-wrapper.test.sh \
  cargo-filter.test.sh \
  changed-branch-coverage.test.sh \
  rust-compile-gate.test.sh; do
  grep -Fq "${expected}" <<<"${dry_out}" ||
    fail "改动 gate-runtime.sh 未联动 ${expected}：${dry_out}"
done
if grep -Fq "shell-scripts-gate.test.sh" <<<"${dry_out}"; then
  fail "仅改 gate-runtime.sh 不应误触发无关测试：${dry_out}"
fi
git -C "${sample}" checkout -q -- scripts/gate-runtime.sh

echo "==> 独立 REDWHISK_GATE_LOCK_FILE 隔离 + --jobs 2 并行执行"
calls_file="${tmp_dir}/calls.txt"
barrier_dir="${tmp_dir}/barrier"
mkdir -p "${barrier_dir}"

cat >"${sample}/scripts/tests/heavy-gate-lock.test.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf 'RUN:heavy-gate-lock LOCK=%s\n' "${REDWHISK_GATE_LOCK_FILE:-UNSET}" >>"${RST_TEST_CALLS}"
: >"${RST_BARRIER_DIR}/a.started"
for _ in $(seq 1 40); do
  [[ -f "${RST_BARRIER_DIR}/b.started" ]] && break
  sleep 0.05
done
[[ -f "${RST_BARRIER_DIR}/b.started" ]] || { echo "BARRIER_FAIL_A"; exit 1; }
SH
cat >"${sample}/scripts/tests/rust-gates-wrapper.test.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf 'RUN:rust-gates-wrapper LOCK=%s\n' "${REDWHISK_GATE_LOCK_FILE:-UNSET}" >>"${RST_TEST_CALLS}"
: >"${RST_BARRIER_DIR}/b.started"
for _ in $(seq 1 40); do
  [[ -f "${RST_BARRIER_DIR}/a.started" ]] && break
  sleep 0.05
done
[[ -f "${RST_BARRIER_DIR}/a.started" ]] || { echo "BARRIER_FAIL_B"; exit 1; }
SH
chmod +x "${sample}/scripts/tests/heavy-gate-lock.test.sh" "${sample}/scripts/tests/rust-gates-wrapper.test.sh"

: >"${calls_file}"
RST_REPO_ROOT="${sample}" RST_TEST_CALLS="${calls_file}" RST_BARRIER_DIR="${barrier_dir}" \
  bash "${sample}/scripts/run-script-tests.sh" --changed --jobs 2 >/dev/null ||
  fail "并发执行修改测试应通过（相互屏障确认真并发）：$(cat "${calls_file}")"

lock_a="$(grep 'RUN:heavy-gate-lock' "${calls_file}" | sed 's/.*LOCK=//')"
lock_b="$(grep 'RUN:rust-gates-wrapper' "${calls_file}" | sed 's/.*LOCK=//')"
[[ -n "${lock_a}" && "${lock_a}" != "UNSET" && -n "${lock_b}" && "${lock_b}" != "UNSET" && "${lock_a}" != "${lock_b}" ]] ||
  fail "并发测试未分配各自独立的 REDWHISK_GATE_LOCK_FILE：lock_a=${lock_a}, lock_b=${lock_b}"

echo "==> 任一测试失败时打印失败日志并退出非 0"
cat >"${sample}/scripts/tests/rust-gates-wrapper.test.sh" <<'SH'
#!/usr/bin/env bash
echo "EXPLODED_DETAIL_LINE" >&2
exit 1
SH
chmod +x "${sample}/scripts/tests/rust-gates-wrapper.test.sh"
if fail_out="$(RST_REPO_ROOT="${sample}" RST_TEST_CALLS="${calls_file}" bash "${sample}/scripts/run-script-tests.sh" --changed --jobs 2 2>&1)"; then
  fail "存在失败测试时应返回非 0：${fail_out}"
fi
[[ "${fail_out}" == *"EXPLODED_DETAIL_LINE"* ]] ||
  fail "失败汇总应输出失败测试日志原文：${fail_out}"

echo "PASS: 并行脚本测试器契约测试全部通过"
