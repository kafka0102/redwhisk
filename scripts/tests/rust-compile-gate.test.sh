#!/usr/bin/env bash
# 契约测试：Rust 编译门禁只执行两条 cargo check、注入自适应 CARGO_BUILD_JOBS，且不被重型门禁锁阻塞。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
gate="${repo_root}/scripts/check-rust-compile.sh"
gate_runtime="${repo_root}/scripts/gate-runtime.sh"
tmp_dir="$(mktemp -d)"
holder_pid=""

cleanup() {
  if [[ -n "${holder_pid}" ]]; then
    : >"${tmp_dir}/lock.stop" 2>/dev/null || true
    wait "${holder_pid}" 2>/dev/null || true
  fi
  rm -rf "${tmp_dir}"
}
trap cleanup EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

sample="${tmp_dir}/repo"
bin_dir="${tmp_dir}/bin"
calls_file="${tmp_dir}/cargo-calls.txt"
jobs_file="${tmp_dir}/cargo-jobs.txt"
mkdir -p "${sample}/src-tauri" "${bin_dir}"

cat >"${bin_dir}/cargo" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"${CARGO_CALLS}"
printf '%s\n' "${CARGO_BUILD_JOBS:-unset}" >>"${CARGO_JOBS_LOG}"
SH
chmod +x "${bin_dir}/cargo"

expected_calls="${tmp_dir}/expected-calls.txt"
printf '%s\n' \
  'check --offline --lib --bins' \
  'check --offline --all-targets' \
  >"${expected_calls}"

echo "==> 本地默认执行精确 2 条 cargo check 并注入自适应 CARGO_BUILD_JOBS"
: >"${calls_file}"
: >"${jobs_file}"
env -u CARGO_BUILD_JOBS -u REDWHISK_CARGO_BUILD_JOBS -u GITHUB_ACTIONS \
  PATH="${bin_dir}:${PATH}" \
  REDWHISK_GATE_CPU_COUNT=10 \
  CARGO_CALLS="${calls_file}" \
  CARGO_JOBS_LOG="${jobs_file}" \
  RRC_ROOT="${sample}" \
  bash "${gate}" >/dev/null

diff -u "${expected_calls}" "${calls_file}" ||
  fail "Rust 编译门禁调用口径不符合预期"

expected_jobs="${tmp_dir}/expected-jobs.txt"
printf '%s\n' '4' '4' >"${expected_jobs}"
diff -u "${expected_jobs}" "${jobs_file}" ||
  fail "本地应注入自适应 CARGO_BUILD_JOBS=4（10 核）"

echo "==> GITHUB_ACTIONS=true 时不覆盖 CARGO_BUILD_JOBS"
: >"${calls_file}"
: >"${jobs_file}"
env -u CARGO_BUILD_JOBS -u REDWHISK_CARGO_BUILD_JOBS \
  PATH="${bin_dir}:${PATH}" \
  GITHUB_ACTIONS=true \
  REDWHISK_GATE_CPU_COUNT=10 \
  CARGO_CALLS="${calls_file}" \
  CARGO_JOBS_LOG="${jobs_file}" \
  RRC_ROOT="${sample}" \
  bash "${gate}" >/dev/null

printf '%s\n' 'unset' 'unset' >"${expected_jobs}"
diff -u "${expected_jobs}" "${jobs_file}" ||
  fail "GITHUB_ACTIONS=true 时不应注入 CARGO_BUILD_JOBS"

echo "==> 显式 CARGO_BUILD_JOBS 不被覆盖"
: >"${calls_file}"
: >"${jobs_file}"
env -u REDWHISK_CARGO_BUILD_JOBS -u GITHUB_ACTIONS \
  PATH="${bin_dir}:${PATH}" \
  CARGO_BUILD_JOBS=7 \
  REDWHISK_GATE_CPU_COUNT=10 \
  CARGO_CALLS="${calls_file}" \
  CARGO_JOBS_LOG="${jobs_file}" \
  RRC_ROOT="${sample}" \
  bash "${gate}" >/dev/null

printf '%s\n' '7' '7' >"${expected_jobs}"
diff -u "${expected_jobs}" "${jobs_file}" ||
  fail "显式 CARGO_BUILD_JOBS=7 不应被覆盖"

echo "==> 重型门禁锁满槽时不阻塞直接通过"
lock_file="${tmp_dir}/heavy.lock"
lock_ready="${tmp_dir}/lock.ready"
lock_stop="${tmp_dir}/lock.stop"
REDWHISK_GATE_MAX_CONCURRENCY=1 REDWHISK_GATE_LOCK_FILE="${lock_file}" \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "compile-lock-holder"
    : >"$3"
    for _ in $(seq 1 100); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${gate_runtime}" "${sample}" "${lock_ready}" "${lock_stop}" &
holder_pid=$!

for _ in $(seq 1 50); do
  [[ -f "${lock_ready}" ]] && break
  sleep 0.05
done
[[ -f "${lock_ready}" ]] || fail "重型门禁锁持锁进程未就绪"

: >"${calls_file}"
: >"${jobs_file}"
env -u CARGO_BUILD_JOBS -u REDWHISK_CARGO_BUILD_JOBS -u GITHUB_ACTIONS \
  PATH="${bin_dir}:${PATH}" \
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
  REDWHISK_GATE_LOCK_FILE="${lock_file}" \
  REDWHISK_GATE_CPU_COUNT=10 \
  CARGO_CALLS="${calls_file}" \
  CARGO_JOBS_LOG="${jobs_file}" \
  RRC_ROOT="${sample}" \
  bash "${gate}" >/dev/null ||
  fail "重型门禁锁满槽时 check-rust-compile.sh 不应阻塞"

: >"${lock_stop}"
wait "${holder_pid}"
holder_pid=""

diff -u "${expected_calls}" "${calls_file}" ||
  fail "重型门禁锁满槽时仍应精确执行 2 条 cargo check"

echo "PASS: Rust 编译门禁只执行 2 条 cargo check、自适应 CARGO_BUILD_JOBS 且不被重型锁阻塞"
