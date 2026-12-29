#!/usr/bin/env bash
# 契约测试：gate-runtime.sh 跨 worktree 重型门禁互斥锁、重入保护、崩溃自动释放、FD 9 不泄漏与调度降权。
set -euo pipefail
unset REDWHISK_GATE_LOCK_FILE REDWHISK_GATE_LOCK_SCOPE

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
runtime_sh="${repo_root}/scripts/gate-runtime.sh"

tmp_dir="$(mktemp -d)"
bg_sleeper_pid=""
extra_bg_pids=()
cleanup() {
  if [[ -n "${bg_sleeper_pid}" ]]; then
    kill "${bg_sleeper_pid}" 2>/dev/null || true
  fi
  local p
  for p in "${extra_bg_pids[@]+"${extra_bg_pids[@]}"}"; do
    kill -9 "${p}" 2>/dev/null || true
  done
  rm -rf "${tmp_dir}"
}
trap cleanup EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

echo "==> linked worktree 解析同一把共享重型门禁锁与各自独立 git dir"
main_repo="${tmp_dir}/main-repo"
wt_b="${tmp_dir}/wt-b"
git init -q "${main_repo}"
git -C "${main_repo}" config user.email "redwhisk@example.test"
git -C "${main_repo}" config user.name "RedWhisk Test"
printf 'init\n' >"${main_repo}/README.md"
git -C "${main_repo}" add README.md
git -C "${main_repo}" -c commit.gpgsign=false commit -q -m "init"
git -C "${main_repo}" worktree add -q -b feat-b "${wt_b}" HEAD

# shellcheck source=scripts/gate-runtime.sh
source "${runtime_sh}"

lock_main="$(gate_resolve_lock_file "${main_repo}")"
lock_wt_b="$(gate_resolve_lock_file "${wt_b}")"
[[ -n "${lock_main}" && "${lock_main}" == "${lock_wt_b}" ]] ||
  fail "主仓与 linked worktree 应解析为同一锁文件：main=${lock_main}, wt_b=${lock_wt_b}"

lock_fe_main="$(gate_resolve_lock_file "${main_repo}" "frontend")"
lock_fe_wt_b="$(gate_resolve_lock_file "${wt_b}" "frontend")"
lock_rust_wt_b="$(gate_resolve_lock_file "${wt_b}" "rust")"
[[ -n "${lock_fe_main}" && "${lock_fe_main}" == "${lock_fe_wt_b}" ]] ||
  fail "主仓与 linked worktree 同域应解析为同一锁文件：main=${lock_fe_main}, wt_b=${lock_fe_wt_b}"
[[ "${lock_fe_main}" != "${lock_rust_wt_b}" ]] ||
  fail "frontend 与 rust 域应解析为不同锁文件：fe=${lock_fe_main}, rust=${lock_rust_wt_b}"
shared_fe="$(REDWHISK_GATE_LOCK_SCOPE=shared gate_resolve_lock_file "${main_repo}" "frontend")"
shared_rust="$(REDWHISK_GATE_LOCK_SCOPE=shared gate_resolve_lock_file "${wt_b}" "rust")"
[[ "${shared_fe}" == "${shared_rust}" && "${shared_fe}" == "${lock_main}" ]] ||
  fail "REDWHISK_GATE_LOCK_SCOPE=shared 应合并为默认单锁：fe=${shared_fe}, rust=${shared_rust}, base=${lock_main}"

git_dir_main="$(gate_resolve_repo_git_dir "${main_repo}")"
git_dir_wt_b="$(gate_resolve_repo_git_dir "${wt_b}")"
[[ -n "${git_dir_main}" && -n "${git_dir_wt_b}" && "${git_dir_main}" != "${git_dir_wt_b}" ]] ||
  fail "主仓与 linked worktree 的 git dir 应各自独立：main=${git_dir_main}, wt_b=${git_dir_wt_b}"

echo "==> REDWHISK_GATE_MAX_CONCURRENCY=1 跨 worktree 并发抢锁严格串行并打印等待提示"
timeline_file="${tmp_dir}/timeline.log"
ready_flag="${tmp_dir}/holder.ready"
holder_stop="${tmp_dir}/holder.stop"
waiter_err="${tmp_dir}/waiter.err"

REDWHISK_GATE_MAX_CONCURRENCY=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "label-a"
    printf "A_START\n" >>"$3"
    : >"$4"
    for _ in $(seq 1 2400); do
      [[ -f "$5" ]] && break
      sleep 0.05
    done
    printf "A_END\n" >>"$3"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${main_repo}" "${timeline_file}" "${ready_flag}" "${holder_stop}" &
holder_pid=$!
extra_bg_pids+=("${holder_pid}")

for _ in $(seq 1 300); do
  [[ -f "${ready_flag}" ]] && break
  sleep 0.05
done
[[ -f "${ready_flag}" ]] || fail "持锁进程未按预期就绪"

REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_HEARTBEAT_SECS=0.2 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "label-b"
    printf "B_START\n" >>"$3"
    printf "B_END\n" >>"$3"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" "${timeline_file}" 2>"${waiter_err}" &
waiter_pid=$!
extra_bg_pids+=("${waiter_pid}")

for _ in $(seq 1 300); do
  if grep -Fq '==> [heavy-gate-lock] 等待 main-repo' "${waiter_err}" 2>/dev/null; then
    break
  fi
  if ! kill -0 "${waiter_pid}" 2>/dev/null; then
    break
  fi
  sleep 0.05
done
: >"${holder_stop}"

set +e
wait "${waiter_pid}"
waiter_rc=$?
set -e
[[ "${waiter_rc}" == "0" ]] || fail "等待进程抢锁失败：$(cat "${waiter_err}")"

wait "${holder_pid}"
actual_timeline="$(tr '\n' ',' <"${timeline_file}")"
[[ "${actual_timeline}" == "A_START,A_END,B_START,B_END," ]] ||
  fail "跨 worktree 抢锁未严格串行：${actual_timeline}"
grep -Fq '==> [heavy-gate-lock] 等待 main-repo' "${waiter_err}" ||
  fail "等待输出缺少持锁 worktree 提示：$(cat "${waiter_err}")"
grep -Fq 'label-a' "${waiter_err}" ||
  fail "等待输出缺少持锁 label 提示：$(cat "${waiter_err}")"
grep -Fq '==> [heavy-gate-lock] 已获取重型门禁锁' "${waiter_err}" ||
  fail "获取锁后缺少确认日志：$(cat "${waiter_err}")"

echo "==> REDWHISK_GATE_MAX_CONCURRENCY=1 重入保护：子进程不自锁死且子进程释放不提前解锁父锁"
reentrant_ready="${tmp_dir}/reentrant.ready"
reentrant_stop="${tmp_dir}/reentrant.stop"
reentrant_err="${tmp_dir}/reentrant.err"
REDWHISK_GATE_MAX_CONCURRENCY=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "parent-lock"
    REDWHISK_GATE_LOCK_TIMEOUT_SECS=1 \
      /usr/bin/env bash -c '\''
        set -euo pipefail
        source "$1"
        acquire_heavy_gate_lock "$2" "child-reentrant"
        release_heavy_gate_lock
      '\'' _ "$1" "$2"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${main_repo}" "${reentrant_ready}" "${reentrant_stop}" 2>"${reentrant_err}" &
reentrant_pid=$!
extra_bg_pids+=("${reentrant_pid}")

for _ in $(seq 1 300); do
  [[ -f "${reentrant_ready}" ]] && break
  sleep 0.05
done
[[ -f "${reentrant_ready}" ]] || fail "重入父持锁进程未就绪：$(cat "${reentrant_err}")"

set +e
REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
  REDWHISK_GATE_LOCK_ON_TIMEOUT=fail \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "outsider-during-parent"
  ' _ "${runtime_sh}" "${wt_b}" 2>/dev/null
outsider_rc=$?
set -e
[[ "${outsider_rc}" == "124" ]] ||
  fail "子进程退出后父锁仍应有效（预期超时 124，实际 ${outsider_rc}）"

: >"${reentrant_stop}"
wait "${reentrant_pid}"

[[ ! -e "${lock_main}.meta" ]] || fail "释放锁后应清理 .meta 文件"

echo "==> REDWHISK_GATE_MAX_CONCURRENCY=1 持锁进程被 kill -9 崩溃后内核自动释放锁"
crash_ready="${tmp_dir}/crash.ready"
REDWHISK_GATE_MAX_CONCURRENCY=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "will-crash"
    : >"$3"
    exec sleep 30
  ' _ "${runtime_sh}" "${main_repo}" "${crash_ready}" &
crash_pid=$!
extra_bg_pids+=("${crash_pid}")

for _ in $(seq 1 300); do
  [[ -f "${crash_ready}" ]] && break
  sleep 0.05
done
[[ -f "${crash_ready}" ]] || fail "崩溃测试持锁进程未就绪"

kill -9 "${crash_pid}" 2>/dev/null || true
wait "${crash_pid}" 2>/dev/null || true

REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=2 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "after-crash"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" || fail "持锁进程 kill -9 后应立即可重新抢到锁"

echo "==> REDWHISK_GATE_NO_LOCK=1 绕过锁，MAX_CONCURRENCY=1 超时返回 124"
bypass_ready="${tmp_dir}/bypass.ready"
bypass_stop="${tmp_dir}/bypass.stop"
REDWHISK_GATE_MAX_CONCURRENCY=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "bypass-check"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${main_repo}" "${bypass_ready}" "${bypass_stop}" &
bypass_holder_pid=$!
extra_bg_pids+=("${bypass_holder_pid}")

for _ in $(seq 1 300); do
  [[ -f "${bypass_ready}" ]] && break
  sleep 0.05
done
[[ -f "${bypass_ready}" ]] || fail "bypass 测试持锁进程未就绪"

REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_NO_LOCK=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "no-lock"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" || fail "REDWHISK_GATE_NO_LOCK=1 应立即放行"

set +e
REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.4 \
  REDWHISK_GATE_LOCK_ON_TIMEOUT=fail \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "timeout-check"
  ' _ "${runtime_sh}" "${wt_b}" 2>/dev/null
timeout_rc=$?
set -e
: >"${bypass_stop}"
wait "${bypass_holder_pid}"
[[ "${timeout_rc}" == "124" ]] || fail "持锁未放行时超时退出码应为 124，实际为 ${timeout_rc}"

echo "==> run_with_gate_priority 关闭 FD 9：逃逸后台子进程不延长锁持有"
sleeper_pid_file="${tmp_dir}/sleeper.pid"
(
  export REDWHISK_GATE_MAX_CONCURRENCY=1
  acquire_heavy_gate_lock "${main_repo}" "fd-leak-check"
  run_with_gate_priority /usr/bin/env bash -c 'sleep 10 >/dev/null 2>&1 & echo "$!" >"$1"' _ "${sleeper_pid_file}"
  release_heavy_gate_lock
)
bg_sleeper_pid="$(cat "${sleeper_pid_file}")"
extra_bg_pids+=("${bg_sleeper_pid}")
REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "after-bg-spawn"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" || fail "run_with_gate_priority 派生的后台子进程不应继续持有锁 FD 9"

echo "==> run_with_gate_priority 降权、不叠加与 REDWHISK_GATE_NICE=0 / QOS=background"
base_nice="$(ps -o nice= -p $$ | tr -d '[:space:]')"
default_nice="$(run_with_gate_priority /usr/bin/env bash -c 'ps -o nice= -p $$' | tr -d '[:space:]')"
expected_nice=$((base_nice + 10))
[[ "${default_nice}" -ge "${expected_nice}" ]] ||
  fail "默认 nice 应不低于 ${expected_nice}，实际为 ${default_nice}"

nested_nice="$(
  run_with_gate_priority /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    run_with_gate_priority /usr/bin/env bash -c "ps -o nice= -p \$\$"
  ' _ "${runtime_sh}" | tr -d '[:space:]'
)"
[[ "${nested_nice}" == "${default_nice}" ]] ||
  fail "嵌套调用 run_with_gate_priority 不应重复叠加 nice：外层=${default_nice}, 内层=${nested_nice}"

zero_nice="$(REDWHISK_GATE_NICE=0 run_with_gate_priority /usr/bin/env bash -c 'ps -o nice= -p $$' | tr -d '[:space:]')"
[[ "${zero_nice}" == "${base_nice}" ]] ||
  fail "REDWHISK_GATE_NICE=0 不应加 nice：预期 ${base_nice}，实际 ${zero_nice}"

REDWHISK_GATE_QOS=background run_with_gate_priority /usr/bin/env bash -c 'true' ||
  fail "REDWHISK_GATE_QOS=background 应正常执行退出 0"
set +e
REDWHISK_GATE_QOS=background run_with_gate_priority /usr/bin/env bash -c 'exit 7'
qos_rc=$?
set -e
[[ "${qos_rc}" == "7" ]] || fail "REDWHISK_GATE_QOS=background 应透传退出码 7，实际 ${qos_rc}"

echo "==> 分域并发：REDWHISK_GATE_MAX_CONCURRENCY=1 持 rust 锁不阻塞 frontend 锁；REDWHISK_GATE_LOCK_SCOPE=shared 时互锁"
domain_ready="${tmp_dir}/domain.ready"
domain_stop="${tmp_dir}/domain.stop"
REDWHISK_GATE_MAX_CONCURRENCY=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "rust-holder" "rust"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${main_repo}" "${domain_ready}" "${domain_stop}" &
domain_holder_pid=$!
extra_bg_pids+=("${domain_holder_pid}")

for _ in $(seq 1 200); do
  [[ -f "${domain_ready}" ]] && break
  sleep 0.05
done
[[ -f "${domain_ready}" ]] || fail "rust 分域持锁进程未就绪"

REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "frontend-concurrent" "frontend"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" || fail "持 rust 锁期间不应阻塞 frontend 分域锁"

set +e
REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
  REDWHISK_GATE_LOCK_ON_TIMEOUT=fail \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "rust-contender" "rust"
  ' _ "${runtime_sh}" "${wt_b}" 2>/dev/null
same_domain_rc=$?
set -e
: >"${domain_stop}"
wait "${domain_holder_pid}"
[[ "${same_domain_rc}" == "124" ]] || fail "同域 rust 竞争锁应等待（预期超时 124，实际 ${same_domain_rc}）"

shared_ready="${tmp_dir}/shared.ready"
shared_stop="${tmp_dir}/shared.stop"
REDWHISK_GATE_LOCK_SCOPE=shared \
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "shared-rust" "rust"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${main_repo}" "${shared_ready}" "${shared_stop}" &
shared_holder_pid=$!
extra_bg_pids+=("${shared_holder_pid}")

for _ in $(seq 1 200); do
  [[ -f "${shared_ready}" ]] && break
  sleep 0.05
done
[[ -f "${shared_ready}" ]] || fail "shared 模式持锁进程未就绪"

set +e
REDWHISK_GATE_LOCK_SCOPE=shared \
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
  REDWHISK_GATE_LOCK_ON_TIMEOUT=fail \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "shared-frontend" "frontend"
  ' _ "${runtime_sh}" "${wt_b}" 2>/dev/null
shared_rc=$?
set -e
: >"${shared_stop}"
wait "${shared_holder_pid}"
[[ "${shared_rc}" == "124" ]] || fail "REDWHISK_GATE_LOCK_SCOPE=shared 时应恢复跨域互锁（预期 124，实际 ${shared_rc}）"

echo "==> gate_resolve_cpu_count 覆盖与 sysctl -> nproc -> getconf -> 默认 4 三级回退"
cpu_override="$(REDWHISK_GATE_CPU_COUNT=12 gate_resolve_cpu_count)"
[[ "${cpu_override}" == "12" ]] || fail "REDWHISK_GATE_CPU_COUNT=12 应返回 12，实际 ${cpu_override}"

cpu_stub_dir="${tmp_dir}/cpu-stubs"
mkdir -p "${cpu_stub_dir}"
cat >"${cpu_stub_dir}/sysctl" <<'SH'
#!/bin/bash
if [[ "${1:-}" == "-n" && "${2:-}" == "hw.ncpu" ]]; then
  printf '10\n'
  exit 0
fi
exit 1
SH
cat >"${cpu_stub_dir}/nproc" <<'SH'
#!/bin/bash
printf '6\n'
SH
cat >"${cpu_stub_dir}/getconf" <<'SH'
#!/bin/bash
if [[ "${1:-}" == "_NPROCESSORS_ONLN" ]]; then
  printf '8\n'
  exit 0
fi
exit 1
SH
chmod +x "${cpu_stub_dir}/sysctl" "${cpu_stub_dir}/nproc" "${cpu_stub_dir}/getconf"

cpu_sysctl="$(
  env -u REDWHISK_GATE_CPU_COUNT PATH="${cpu_stub_dir}" \
    /bin/bash -c 'source "$1"; gate_resolve_cpu_count' _ "${runtime_sh}"
)"
[[ "${cpu_sysctl}" == "10" ]] || fail "sysctl 存在时应优先返回 10，实际 ${cpu_sysctl}"

cpu_invalid_override="$(
  REDWHISK_GATE_CPU_COUNT=abc PATH="${cpu_stub_dir}" \
    /bin/bash -c 'source "$1"; gate_resolve_cpu_count' _ "${runtime_sh}"
)"
[[ "${cpu_invalid_override}" == "10" ]] || fail "REDWHISK_GATE_CPU_COUNT=abc 非法时应回退 sysctl=10，实际 ${cpu_invalid_override}"

cat >"${cpu_stub_dir}/sysctl" <<'SH'
#!/bin/bash
exit 1
SH
cpu_nproc="$(
  env -u REDWHISK_GATE_CPU_COUNT PATH="${cpu_stub_dir}" \
    /bin/bash -c 'source "$1"; gate_resolve_cpu_count' _ "${runtime_sh}"
)"
[[ "${cpu_nproc}" == "6" ]] || fail "sysctl 失败时应回退 nproc=6，实际 ${cpu_nproc}"

cat >"${cpu_stub_dir}/nproc" <<'SH'
#!/bin/bash
printf 'invalid\n'
SH
cpu_getconf="$(
  env -u REDWHISK_GATE_CPU_COUNT PATH="${cpu_stub_dir}" \
    /bin/bash -c 'source "$1"; gate_resolve_cpu_count' _ "${runtime_sh}"
)"
[[ "${cpu_getconf}" == "8" ]] || fail "nproc 非法时应回退 getconf=8，实际 ${cpu_getconf}"

empty_cpu_dir="${tmp_dir}/empty-cpu-bin"
mkdir -p "${empty_cpu_dir}"
cpu_fallback="$(
  env -u REDWHISK_GATE_CPU_COUNT PATH="${empty_cpu_dir}" \
    /bin/bash -c 'source "$1"; gate_resolve_cpu_count' _ "${runtime_sh}"
)"
[[ "${cpu_fallback}" == "4" ]] || fail "无任何探测工具时应默认返回 4，实际 ${cpu_fallback}"

echo "==> gate_resolve_max_concurrency 显式覆盖、非法回退与自适应 min(3, max(1, ncpu / 4))"
[[ "$(REDWHISK_GATE_MAX_CONCURRENCY=1 REDWHISK_GATE_CPU_COUNT=16 gate_resolve_max_concurrency)" == "1" ]] ||
  fail "REDWHISK_GATE_MAX_CONCURRENCY=1 应返回 1"
[[ "$(REDWHISK_GATE_MAX_CONCURRENCY=4 REDWHISK_GATE_CPU_COUNT=4 gate_resolve_max_concurrency)" == "4" ]] ||
  fail "REDWHISK_GATE_MAX_CONCURRENCY=4 应返回 4"
[[ "$(REDWHISK_GATE_MAX_CONCURRENCY=0 REDWHISK_GATE_CPU_COUNT=16 gate_resolve_max_concurrency)" == "3" ]] ||
  fail "REDWHISK_GATE_MAX_CONCURRENCY=0 应忽略并按 ncpu=16 返回 3"
[[ "$(REDWHISK_GATE_MAX_CONCURRENCY=abc REDWHISK_GATE_CPU_COUNT=10 gate_resolve_max_concurrency)" == "2" ]] ||
  fail "REDWHISK_GATE_MAX_CONCURRENCY=abc 应忽略并按 ncpu=10 返回 2"

for spec in "1:1" "4:1" "7:1" "8:2" "10:2" "11:2" "12:3" "16:3" "24:3" "32:3"; do
  c_in="${spec%%:*}"
  c_exp="${spec##*:}"
  c_got="$(env -u REDWHISK_GATE_MAX_CONCURRENCY REDWHISK_GATE_CPU_COUNT="${c_in}" /bin/bash -c 'source "$1"; gate_resolve_max_concurrency' _ "${runtime_sh}")"
  [[ "${c_got}" == "${c_exp}" ]] || fail "ncpu=${c_in} 自适应并发槽位应为 ${c_exp}，实际 ${c_got}"
done

echo "==> gate_resolve_cargo_build_jobs 与 run_with_cargo_gate_priority"
[[ "$(CARGO_BUILD_JOBS=8 REDWHISK_CARGO_BUILD_JOBS=3 REDWHISK_GATE_CPU_COUNT=4 gate_resolve_cargo_build_jobs)" == "" ]] ||
  fail "已有非空 CARGO_BUILD_JOBS 时应返回空串保留原值"
for skip_val in "0" "auto" "unlimited"; do
  got_skip="$(env -u CARGO_BUILD_JOBS REDWHISK_CARGO_BUILD_JOBS="${skip_val}" REDWHISK_GATE_CPU_COUNT=8 /bin/bash -c 'source "$1"; gate_resolve_cargo_build_jobs' _ "${runtime_sh}")"
  [[ "${got_skip}" == "" ]] || fail "REDWHISK_CARGO_BUILD_JOBS=${skip_val} 应返回空串，实际 '${got_skip}'"
done
[[ "$(env -u CARGO_BUILD_JOBS REDWHISK_CARGO_BUILD_JOBS=3 GITHUB_ACTIONS=true REDWHISK_GATE_CPU_COUNT=16 /bin/bash -c 'source "$1"; gate_resolve_cargo_build_jobs' _ "${runtime_sh}")" == "3" ]] ||
  fail "REDWHISK_CARGO_BUILD_JOBS=3 应返回 3"
[[ "$(env -u CARGO_BUILD_JOBS REDWHISK_CARGO_BUILD_JOBS=abc GITHUB_ACTIONS=true REDWHISK_GATE_CPU_COUNT=16 /bin/bash -c 'source "$1"; gate_resolve_cargo_build_jobs' _ "${runtime_sh}")" == "" ]] ||
  fail "GITHUB_ACTIONS=true 且 REDWHISK_CARGO_BUILD_JOBS 非法时应返回空串"
[[ "$(env -u CARGO_BUILD_JOBS -u GITHUB_ACTIONS REDWHISK_CARGO_BUILD_JOBS=abc REDWHISK_GATE_CPU_COUNT=6 /bin/bash -c 'source "$1"; gate_resolve_cargo_build_jobs' _ "${runtime_sh}")" == "3" ]] ||
  fail "本地且 REDWHISK_CARGO_BUILD_JOBS 非法时应回退公式返回 3"
[[ "$(env -u CARGO_BUILD_JOBS -u REDWHISK_CARGO_BUILD_JOBS GITHUB_ACTIONS=true REDWHISK_GATE_CPU_COUNT=16 /bin/bash -c 'source "$1"; gate_resolve_cargo_build_jobs' _ "${runtime_sh}")" == "" ]] ||
  fail "GITHUB_ACTIONS=true 且无 REDWHISK_CARGO_BUILD_JOBS 时应返回空串"

for spec in "1:2" "2:2" "4:2" "6:3" "7:3" "8:4" "10:4" "16:4"; do
  j_in="${spec%%:*}"
  j_exp="${spec##*:}"
  j_got="$(env -u CARGO_BUILD_JOBS -u REDWHISK_CARGO_BUILD_JOBS -u GITHUB_ACTIONS REDWHISK_GATE_CPU_COUNT="${j_in}" /bin/bash -c 'source "$1"; gate_resolve_cargo_build_jobs' _ "${runtime_sh}")"
  [[ "${j_got}" == "${j_exp}" ]] || fail "ncpu=${j_in} 默认 CARGO_BUILD_JOBS 应为 ${j_exp}，实际 '${j_got}'"
done

cargo_jobs_got="$(
  env -u CARGO_BUILD_JOBS -u REDWHISK_CARGO_BUILD_JOBS -u GITHUB_ACTIONS REDWHISK_GATE_CPU_COUNT=6 \
    /bin/bash -c 'source "$1"; run_with_cargo_gate_priority /bin/bash -c '\''printf "%s\n" "${CARGO_BUILD_JOBS:-UNSET}"'\''' _ "${runtime_sh}"
)"
[[ "${cargo_jobs_got}" == "3" ]] || fail "run_with_cargo_gate_priority 应注入 CARGO_BUILD_JOBS=3，实际 '${cargo_jobs_got}'"

cargo_jobs_preserved="$(
  CARGO_BUILD_JOBS=9 REDWHISK_GATE_CPU_COUNT=6 \
    /bin/bash -c 'source "$1"; run_with_cargo_gate_priority /bin/bash -c '\''printf "%s\n" "${CARGO_BUILD_JOBS:-UNSET}"'\''' _ "${runtime_sh}"
)"
[[ "${cargo_jobs_preserved}" == "9" ]] || fail "已有 CARGO_BUILD_JOBS=9 时不应被覆盖，实际 '${cargo_jobs_preserved}'"

cargo_jobs_unlimited="$(
  env -u CARGO_BUILD_JOBS REDWHISK_CARGO_BUILD_JOBS=unlimited REDWHISK_GATE_CPU_COUNT=6 \
    /bin/bash -c 'source "$1"; run_with_cargo_gate_priority /bin/bash -c '\''printf "%s\n" "${CARGO_BUILD_JOBS:-UNSET}"'\''' _ "${runtime_sh}"
)"
[[ "${cargo_jobs_unlimited}" == "UNSET" ]] || fail "REDWHISK_CARGO_BUILD_JOBS=unlimited 不应注入 CARGO_BUILD_JOBS，实际 '${cargo_jobs_unlimited}'"

set +e
REDWHISK_GATE_CPU_COUNT=6 run_with_cargo_gate_priority /bin/bash -c 'exit 9'
cargo_exit_rc=$?
set -e
[[ "${cargo_exit_rc}" == "9" ]] || fail "run_with_cargo_gate_priority 应透传退出码 9，实际 ${cargo_exit_rc}"

echo "==> 多槽信号量（MAX_CONCURRENCY=2）：双槽并发不互等、第 3 进程阻塞打印双槽心跳并超时 124、释放后切换抢槽"
s1_ready="${tmp_dir}/s1.ready"
s1_stop="${tmp_dir}/s1.stop"
s2_ready="${tmp_dir}/s2.ready"
s2_stop="${tmp_dir}/s2.stop"
s2_err="${tmp_dir}/s2.err"
s3_wait_err="${tmp_dir}/s3-wait.err"
s3_switch_err="${tmp_dir}/s3-switch.err"

REDWHISK_GATE_MAX_CONCURRENCY=2 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "slot1-job"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${main_repo}" "${s1_ready}" "${s1_stop}" &
s1_pid=$!
extra_bg_pids+=("${s1_pid}")

for _ in $(seq 1 300); do
  [[ -f "${s1_ready}" ]] && break
  sleep 0.05
done
[[ -f "${s1_ready}" ]] || fail "槽 1 持锁进程未就绪"

REDWHISK_GATE_MAX_CONCURRENCY=2 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "slot2-job"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" "${s2_ready}" "${s2_stop}" 2>"${s2_err}" &
s2_pid=$!
extra_bg_pids+=("${s2_pid}")

for _ in $(seq 1 300); do
  [[ -f "${s2_ready}" ]] && break
  sleep 0.05
done
[[ -f "${s2_ready}" ]] || fail "双槽模式下槽 2 应立即并发进入，实际错误：$(cat "${s2_err}")"
if grep -Fq '等待' "${s2_err}"; then
  fail "有空槽时不应对槽 2 打印等待日志：$(cat "${s2_err}")"
fi
[[ -f "${lock_main}.meta" && -f "${lock_main}.slot-2.meta" ]] ||
  fail "双槽持锁时应分别存在 ${lock_main}.meta 与 ${lock_main}.slot-2.meta"

python3 - "${lock_main}.meta" "${lock_main}.slot-2.meta" <<'PY'
import json
import sys

m1 = json.load(open(sys.argv[1], encoding="utf-8"))
m2 = json.load(open(sys.argv[2], encoding="utf-8"))
assert m1["slot"] == 1 and m1["max_slots"] == 2 and m1["worktree"] == "main-repo" and m1["label"] == "slot1-job", m1
assert m2["slot"] == 2 and m2["max_slots"] == 2 and m2["worktree"] == "wt-b" and m2["label"] == "slot2-job", m2
for m in (m1, m2):
    assert isinstance(m["pid"], int) and m["pid"] > 0, m
    assert isinstance(m["started_at"], int) and m["started_at"] > 0, m
PY

set +e
REDWHISK_GATE_MAX_CONCURRENCY=2 \
  REDWHISK_GATE_LOCK_HEARTBEAT_SECS=0.1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.4 \
  REDWHISK_GATE_LOCK_ON_TIMEOUT=fail \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "third-blocked"
  ' _ "${runtime_sh}" "${main_repo}" 2>"${s3_wait_err}"
s3_timeout_rc=$?
set -e
[[ "${s3_timeout_rc}" == "124" ]] || fail "双槽全满时第 3 进程应超时 124，实际 ${s3_timeout_rc}"
grep -Fq '槽位 2/2 已满' "${s3_wait_err}" || fail "满槽心跳缺少槽位 2/2 已满提示：$(cat "${s3_wait_err}")"
grep -Fq 'slot1-job' "${s3_wait_err}" || fail "满槽心跳缺少 slot1-job：$(cat "${s3_wait_err}")"
grep -Fq 'slot2-job' "${s3_wait_err}" || fail "满槽心跳缺少 slot2-job：$(cat "${s3_wait_err}")"

REDWHISK_GATE_MAX_CONCURRENCY=2 \
  REDWHISK_GATE_LOCK_HEARTBEAT_SECS=0.1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=5 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "third-waiter"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" 2>"${s3_switch_err}" &
s3_wait_pid=$!
extra_bg_pids+=("${s3_wait_pid}")

for _ in $(seq 1 200); do
  if grep -Fq '槽位 2/2 已满' "${s3_switch_err}" 2>/dev/null; then
    break
  fi
  sleep 0.05
done
grep -Fq '槽位 2/2 已满' "${s3_switch_err}" || fail "第 3 等待进程未进入双槽等待态：$(cat "${s3_switch_err}")"

: >"${s2_stop}"
wait "${s2_pid}"
wait "${s3_wait_pid}" || fail "释放槽 2 后第 3 进程应立即切换到槽 2 并获锁：$(cat "${s3_switch_err}")"
grep -Fq '已获取重型门禁锁（槽位 2/2' "${s3_switch_err}" ||
  fail "切换槽位获锁后缺少槽位 2/2 日志：$(cat "${s3_switch_err}")"

: >"${s1_stop}"
wait "${s1_pid}"
[[ ! -e "${lock_main}.meta" && ! -e "${lock_main}.slot-2.meta" ]] ||
  fail "全部释放后应清理全部 .meta 文件"

echo "==> 多槽崩溃清理与过期 .meta 过滤（kill -9 后立即抢占且不误报已崩溃持锁者）"
c1_ready="${tmp_dir}/c1.ready"
c1_stop="${tmp_dir}/c1.stop"
c2_ready="${tmp_dir}/c2.ready"
c3_ready="${tmp_dir}/c3.ready"
c3_stop="${tmp_dir}/c3.stop"
c4_err="${tmp_dir}/c4.err"

REDWHISK_GATE_MAX_CONCURRENCY=2 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "alive-slot1"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${main_repo}" "${c1_ready}" "${c1_stop}" &
c1_pid=$!
extra_bg_pids+=("${c1_pid}")

for _ in $(seq 1 200); do
  [[ -f "${c1_ready}" ]] && break
  sleep 0.05
done

REDWHISK_GATE_MAX_CONCURRENCY=2 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "crashed-slot2"
    : >"$3"
    exec sleep 30
  ' _ "${runtime_sh}" "${wt_b}" "${c2_ready}" &
c2_pid=$!
extra_bg_pids+=("${c2_pid}")

for _ in $(seq 1 200); do
  [[ -f "${c2_ready}" ]] && break
  sleep 0.05
done
[[ -f "${c2_ready}" ]] || fail "崩溃场景槽 2 持锁进程未就绪"

kill -9 "${c2_pid}" 2>/dev/null || true
wait "${c2_pid}" 2>/dev/null || true
[[ -f "${lock_main}.slot-2.meta" ]] || fail "kill -9 后测试前提应遗留过期 .slot-2.meta"

# 遗留过期 .slot-2.meta 时若槽 2 已空闲，第 3 进程可直接抢占；抢占后第 4 进程心跳只应显示真实持锁者
REDWHISK_GATE_MAX_CONCURRENCY=2 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=2 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "live-replacement-slot2"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" "${c3_ready}" "${c3_stop}" &
c3_pid=$!
extra_bg_pids+=("${c3_pid}")

for _ in $(seq 1 200); do
  [[ -f "${c3_ready}" ]] && break
  sleep 0.05
done
[[ -f "${c3_ready}" ]] || fail "kill -9 崩溃后第 3 进程应立即抢到空槽 2"

set +e
REDWHISK_GATE_MAX_CONCURRENCY=2 \
  REDWHISK_GATE_LOCK_HEARTBEAT_SECS=0.1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.35 \
  REDWHISK_GATE_LOCK_ON_TIMEOUT=fail \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "observer-after-replacement"
  ' _ "${runtime_sh}" "${main_repo}" 2>"${c4_err}"
c4_rc=$?
set -e
[[ "${c4_rc}" == "124" ]] || fail "双槽被新持锁者占满时应超时 124，实际 ${c4_rc}"
grep -Fq 'alive-slot1' "${c4_err}" || fail "心跳缺少 alive-slot1：$(cat "${c4_err}")"
grep -Fq 'live-replacement-slot2' "${c4_err}" || fail "心跳缺少 live-replacement-slot2：$(cat "${c4_err}")"
if grep -Fq 'crashed-slot2' "${c4_err}"; then
  fail "心跳不应再出现已崩溃进程 crashed-slot2：$(cat "${c4_err}")"
fi

: >"${c3_stop}"
wait "${c3_pid}"

# 直接验证：当槽 2 处于 unlocked + 遗留过期 .slot-2.meta 时，即使槽 2 随后被原生 flock 占位或被观测跳过，过期 .meta 绝不出现在心跳中
printf '{"pid":999999,"worktree":"ghost-wt","label":"ghost-crash","slot":2,"max_slots":2,"started_at":1}\n' >"${lock_main}.slot-2.meta"
python3 - "${lock_main}.slot-2" "${tmp_dir}/raw-flock.ready" "${tmp_dir}/raw-flock.stop" <<'PY' &
import fcntl
import os
import sys
import time

fd = os.open(sys.argv[1], os.O_CREAT | os.O_RDWR, 0o666)
fcntl.flock(fd, fcntl.LOCK_EX)
with open(sys.argv[2], "w", encoding="utf-8") as fh:
    fh.write("ready\n")
while not os.path.exists(sys.argv[3]):
    time.sleep(0.05)
os.close(fd)
PY
raw_flock_pid=$!
extra_bg_pids+=("${raw_flock_pid}")
for _ in $(seq 1 200); do
  [[ -f "${tmp_dir}/raw-flock.ready" ]] && break
  sleep 0.05
done
[[ -f "${tmp_dir}/raw-flock.ready" ]] || fail "原生 flock 占位进程未就绪"

ghost_err="${tmp_dir}/ghost.err"
set +e
REDWHISK_GATE_MAX_CONCURRENCY=2 \
  REDWHISK_GATE_LOCK_HEARTBEAT_SECS=0.1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.35 \
  REDWHISK_GATE_LOCK_ON_TIMEOUT=fail \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "ghost-observer"
  ' _ "${runtime_sh}" "${main_repo}" 2>"${ghost_err}"
ghost_rc=$?
set -e
: >"${tmp_dir}/raw-flock.stop"
wait "${raw_flock_pid}"
: >"${c1_stop}"
wait "${c1_pid}"
rm -f "${lock_main}.slot-2.meta"
[[ "${ghost_rc}" == "124" ]] || fail "过期 .meta 场景下双槽占满应超时 124，实际 ${ghost_rc}"
grep -Fq 'alive-slot1' "${ghost_err}" || fail "心跳缺少真实槽 1 持锁者：$(cat "${ghost_err}")"
if grep -Fq 'ghost-crash' "${ghost_err}"; then
  fail "死 PID 遗留的过期 .meta 不应出现在心跳中：$(cat "${ghost_err}")"
fi

echo "==> 多槽重入保护与槽 2 FD 9 不泄漏（子进程重入不消耗第 2 槽且子退出不释放父槽）"
mr_ready="${tmp_dir}/mr.ready"
mr_stop="${tmp_dir}/mr.stop"
mr_child_checked="${tmp_dir}/mr.child"
REDWHISK_GATE_MAX_CONCURRENCY=2 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "parent-slot1"
    REDWHISK_GATE_LOCK_TIMEOUT_SECS=1 \
      /usr/bin/env bash -c '\''
        set -euo pipefail
        source "$1"
        acquire_heavy_gate_lock "$2" "child-reentrant"
        release_heavy_gate_lock
      '\'' _ "$1" "$3"
    : >"$4"
    : >"$5"
    for _ in $(seq 1 2400); do
      [[ -f "$6" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${main_repo}" "${wt_b}" "${mr_child_checked}" "${mr_ready}" "${mr_stop}" &
mr_pid=$!
extra_bg_pids+=("${mr_pid}")

for _ in $(seq 1 200); do
  [[ -f "${mr_ready}" ]] && break
  sleep 0.05
done
[[ -f "${mr_ready}" ]] || fail "多槽重入父进程未就绪"
[[ -f "${lock_main}.meta" ]] || fail "子进程调用 release_heavy_gate_lock 不应清理父槽 .meta"
[[ ! -e "${lock_main}.slot-2.meta" ]] || fail "父进程持槽 1 时子进程重入不应消耗槽 2"

# 独立进程（无父重入 env）在父持槽 1 时可正常并发抢到槽 2；且同时占满 1 & 2 后第 3 进程超时 124，证明父槽 1 未被子进程释放
mr_out_ready="${tmp_dir}/mr-out.ready"
mr_out_stop="${tmp_dir}/mr-out.stop"
REDWHISK_GATE_MAX_CONCURRENCY=2 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "outsider-slot2"
    # 子进程在父持槽 2 期间重入再释放，同样不应释放父槽 2
    /usr/bin/env bash -c '\''
      set -euo pipefail
      source "$1"
      acquire_heavy_gate_lock "$2" "grandchild-on-slot2"
      release_heavy_gate_lock
    '\'' _ "$1" "$2"
    # 通过 run_with_cargo_gate_priority 派生的后台 sleeper 不应泄漏槽 2 FD 9
    run_with_cargo_gate_priority /usr/bin/env bash -c '\''sleep 10 >/dev/null 2>&1 & echo "$!" >"$1"'\'' _ "$3"
    : >"$4"
    for _ in $(seq 1 2400); do
      [[ -f "$5" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" "${sleeper_pid_file}" "${mr_out_ready}" "${mr_out_stop}" &
mr_out_pid=$!
extra_bg_pids+=("${mr_out_pid}")

for _ in $(seq 1 200); do
  [[ -f "${mr_out_ready}" ]] && break
  sleep 0.05
done
[[ -f "${mr_out_ready}" ]] || fail "独立进程应可并发抢到未被子进程消耗的槽 2"
bg_sleeper_pid="$(cat "${sleeper_pid_file}")"
extra_bg_pids+=("${bg_sleeper_pid}")

set +e
REDWHISK_GATE_MAX_CONCURRENCY=2 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.35 \
  REDWHISK_GATE_LOCK_ON_TIMEOUT=fail \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "third-verify-both-held"
  ' _ "${runtime_sh}" "${main_repo}" 2>/dev/null
mr_third_rc=$?
set -e
[[ "${mr_third_rc}" == "124" ]] || fail "子进程退出后父槽 1 与槽 2 应均仍被持有（预期 124，实际 ${mr_third_rc}）"

: >"${mr_out_stop}"
wait "${mr_out_pid}"

# 槽 2 释放后，即使槽 2 曾派生后台 sleeper，新进程仍可立即抢到槽 2（证明 run_with_cargo_gate_priority 关闭 FD 9）
REDWHISK_GATE_MAX_CONCURRENCY=2 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "after-slot2-bg-spawn"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" || fail "槽 2 经 run_with_cargo_gate_priority 派生的后台子进程不应继续持有锁 FD 9"

: >"${mr_stop}"
wait "${mr_pid}"

echo "==> gate-runtime.sh --status 只读诊断视图与 CLI 参数校验"
source_out="$(
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
  ' _ "${runtime_sh}" 2>&1
)" || fail "source gate-runtime.sh 应退出 0"
[[ -z "${source_out}" ]] || fail "source gate-runtime.sh 不应输出内容，实际：${source_out}"

bash "${runtime_sh}" --help >/dev/null || fail "gate-runtime.sh --help 应退出 0"
if bad_out="$(bash "${runtime_sh}" --nope 2>&1)"; then
  fail "gate-runtime.sh 未知参数应失败：${bad_out}"
fi

status_idle="$(
  REDWHISK_GATE_CPU_COUNT=10 \
    REDWHISK_GATE_LOCK_FILE="${tmp_dir}/status.lock" \
    bash "${runtime_sh}" --status "${main_repo}" 2>&1
)" || fail "空闲态 --status 应退出 0：${status_idle}"
[[ "${status_idle}" == *"槽位上限：2"* && "${status_idle}" == *"槽位 1：空闲"* && "${status_idle}" == *"槽位 2：空闲"* ]] ||
  fail "10 核空闲态 --status 输出不符合预期：${status_idle}"
[[ "${status_idle}" == *"load average"* && "${status_idle}" == *"CARGO_BUILD_JOBS"* ]] ||
  fail "空闲态 --status 缺少负载或 CARGO_BUILD_JOBS 信息：${status_idle}"

status_idle_16="$(
  REDWHISK_GATE_CPU_COUNT=16 \
    REDWHISK_GATE_LOCK_FILE="${tmp_dir}/status.lock" \
    bash "${runtime_sh}" --status "${main_repo}" 2>&1
)" || fail "16 核空闲态 --status 应退出 0：${status_idle_16}"
[[ "${status_idle_16}" == *"槽位上限：3"* && "${status_idle_16}" == *"槽位 1：空闲"* && "${status_idle_16}" == *"槽位 2：空闲"* && "${status_idle_16}" == *"槽位 3：空闲"* ]] ||
  fail "16 核空闲态 --status 输出不符合预期：${status_idle_16}"

st_ready="${tmp_dir}/st.ready"
st_stop="${tmp_dir}/st.stop"
REDWHISK_GATE_MAX_CONCURRENCY=2 \
  REDWHISK_GATE_LOCK_FILE="${tmp_dir}/status.lock" \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "status-slot1"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" "${st_ready}" "${st_stop}" &
st_pid=$!
extra_bg_pids+=("${st_pid}")
for _ in $(seq 1 200); do
  [[ -f "${st_ready}" ]] && break
  sleep 0.05
done
[[ -f "${st_ready}" ]] || fail "status 测试持锁进程未就绪"

status_busy="$(
  REDWHISK_GATE_MAX_CONCURRENCY=2 \
    REDWHISK_GATE_LOCK_FILE="${tmp_dir}/status.lock" \
    bash "${runtime_sh}" --status "${main_repo}" 2>&1
)" || fail "占用态 --status 应退出 0：${status_busy}"
[[ "${status_busy}" == *"槽位 1：占用"* && "${status_busy}" == *"wt-b"* && "${status_busy}" == *"status-slot1"* && "${status_busy}" == *"槽位 2：空闲"* ]] ||
  fail "占用态 --status 应准确展示槽 1 占用与槽 2 空闲：${status_busy}"
: >"${st_stop}"
wait "${st_pid}"

# 写入崩溃遗留 .slot-2.meta（死 PID），--status 仍应判定槽 2 空闲
printf '{"pid": 999999, "worktree": "dead-wt", "label": "dead-job", "started_at": 1700000000}\n' \
  >"${tmp_dir}/status.lock.slot-2.meta"
status_stale="$(
  REDWHISK_GATE_MAX_CONCURRENCY=2 \
    REDWHISK_GATE_LOCK_FILE="${tmp_dir}/status.lock" \
    bash "${runtime_sh}" --status "${main_repo}" 2>&1
)" || fail "过期 .meta 下 --status 应退出 0：${status_stale}"
[[ "${status_stale}" == *"槽位 2：空闲"* && "${status_stale}" != *"dead-wt"* ]] ||
  fail "过期未持锁 .meta 不应被报告为占用：${status_stale}"
rm -f "${tmp_dir}/status.lock.slot-2.meta"

# 默认分域模式下 --status 同时展示 [frontend] 与 [rust] 各自槽位
dom_st_ready="${tmp_dir}/dom-st.ready"
dom_st_stop="${tmp_dir}/dom-st.stop"
REDWHISK_GATE_MAX_CONCURRENCY=2 \
  /usr/bin/env -u REDWHISK_GATE_LOCK_FILE -u REDWHISK_GATE_LOCK_SCOPE bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "rust-status-slot1" "rust"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" "${dom_st_ready}" "${dom_st_stop}" &
dom_st_pid=$!
extra_bg_pids+=("${dom_st_pid}")
for _ in $(seq 1 200); do
  [[ -f "${dom_st_ready}" ]] && break
  sleep 0.05
done
[[ -f "${dom_st_ready}" ]] || fail "默认分域 --status 持锁进程未就绪"

status_domains="$(
  REDWHISK_GATE_CPU_COUNT=10 \
    REDWHISK_GATE_MAX_CONCURRENCY=2 \
    /usr/bin/env -u REDWHISK_GATE_LOCK_FILE -u REDWHISK_GATE_LOCK_SCOPE \
    bash "${runtime_sh}" --status "${main_repo}" 2>&1
)" || fail "默认分域 --status 应退出 0：${status_domains}"
[[ "${status_domains}" == *"[frontend] 锁文件基准："* && "${status_domains}" == *"[rust] 锁文件基准："* ]] ||
  fail "默认分域 --status 应同时输出 [frontend] 与 [rust] 锁文件基准：${status_domains}"
[[ "${status_domains}" == *"rust-status-slot1"* && "${status_domains}" == *"wt-b"* && "${status_domains}" == *"槽位 1：空闲"* ]] ||
  fail "默认分域 --status 应展示 frontend 空闲与 rust 占用：${status_domains}"
: >"${dom_st_stop}"
wait "${dom_st_pid}"

echo "==> 未设 REDWHISK_GATE_LOCK_TIMEOUT_SECS 时默认启用 300s 有限上限提示"
timeout_lock="${tmp_dir}/timeout-mode.lock"
default_ready="${tmp_dir}/default.ready"
default_stop="${tmp_dir}/default.stop"
default_err="${tmp_dir}/default.err"
REDWHISK_GATE_LOCK_FILE="${timeout_lock}" \
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "default-limit-holder"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${main_repo}" "${default_ready}" "${default_stop}" &
default_holder_pid=$!
extra_bg_pids+=("${default_holder_pid}")

for _ in $(seq 1 300); do
  [[ -f "${default_ready}" ]] && break
  sleep 0.05
done
[[ -f "${default_ready}" ]] || fail "默认超时持锁进程未就绪"

env -u REDWHISK_GATE_LOCK_TIMEOUT_SECS \
  REDWHISK_GATE_LOCK_FILE="${timeout_lock}" \
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_HEARTBEAT_SECS=0.1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "default-limit-waiter"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" 2>"${default_err}" &
default_waiter_pid=$!
extra_bg_pids+=("${default_waiter_pid}")

for _ in $(seq 1 300); do
  if grep -Fq '上限 300s' "${default_err}" 2>/dev/null; then
    break
  fi
  if ! kill -0 "${default_waiter_pid}" 2>/dev/null; then
    break
  fi
  sleep 0.05
done
: >"${default_stop}"
wait "${default_waiter_pid}" || fail "默认 300s 超时等待者在锁释放后应通过：$(cat "${default_err}")"
wait "${default_holder_pid}"
grep -Fq '上限 300s' "${default_err}" ||
  fail "未设 REDWHISK_GATE_LOCK_TIMEOUT_SECS 时应提示 上限 300s：$(cat "${default_err}")"

echo "==> 显式 REDWHISK_GATE_LOCK_TIMEOUT_SECS=0 表示无限等待且心跳不含上限"
inf_ready="${tmp_dir}/inf.ready"
inf_stop="${tmp_dir}/inf.stop"
inf_err="${tmp_dir}/inf.err"
REDWHISK_GATE_LOCK_FILE="${timeout_lock}" \
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "inf-holder"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${main_repo}" "${inf_ready}" "${inf_stop}" &
inf_holder_pid=$!
extra_bg_pids+=("${inf_holder_pid}")

for _ in $(seq 1 300); do
  [[ -f "${inf_ready}" ]] && break
  sleep 0.05
done
[[ -f "${inf_ready}" ]] || fail "无限等待持锁进程未就绪"

REDWHISK_GATE_LOCK_FILE="${timeout_lock}" \
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0 \
  REDWHISK_GATE_LOCK_HEARTBEAT_SECS=0.1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "inf-waiter"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" 2>"${inf_err}" &
inf_waiter_pid=$!
extra_bg_pids+=("${inf_waiter_pid}")

for _ in $(seq 1 300); do
  if grep -Fq '已等待 ' "${inf_err}" 2>/dev/null; then
    break
  fi
  if ! kill -0 "${inf_waiter_pid}" 2>/dev/null; then
    break
  fi
  sleep 0.05
done
: >"${inf_stop}"
wait "${inf_waiter_pid}" || fail "REDWHISK_GATE_LOCK_TIMEOUT_SECS=0 锁释放后应通过：$(cat "${inf_err}")"
wait "${inf_holder_pid}"
inf_err_text="$(cat "${inf_err}")"
if [[ "${inf_err_text}" == *"上限"* ]]; then
  fail "REDWHISK_GATE_LOCK_TIMEOUT_SECS=0 心跳不应含 上限：${inf_err_text}"
fi

echo "==> 超时 fail 附带绕过指引，proceed 降级无锁继续且不破坏持锁方"
proceed_ready="${tmp_dir}/proceed.ready"
proceed_stop="${tmp_dir}/proceed.stop"
REDWHISK_GATE_LOCK_FILE="${timeout_lock}" \
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "proceed-holder"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${main_repo}" "${proceed_ready}" "${proceed_stop}" &
proceed_holder_pid=$!
extra_bg_pids+=("${proceed_holder_pid}")

for _ in $(seq 1 300); do
  [[ -f "${proceed_ready}" ]] && break
  sleep 0.05
done
[[ -f "${proceed_ready}" ]] || fail "proceed 测试持锁进程未就绪"

fail_err="${tmp_dir}/fail-timeout.err"
set +e
REDWHISK_GATE_LOCK_FILE="${timeout_lock}" \
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
  REDWHISK_GATE_LOCK_ON_TIMEOUT=fail \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "fail-waiter"
  ' _ "${runtime_sh}" "${wt_b}" 2>"${fail_err}"
fail_timeout_rc=$?
set -e
[[ "${fail_timeout_rc}" == "124" ]] || fail "显式 fail 超时应退出 124，实际 ${fail_timeout_rc}"
fail_err_text="$(cat "${fail_err}")"
[[ "${fail_err_text}" == *"main-repo"* && "${fail_err_text}" == *"proceed-holder"* && "${fail_err_text}" == *"REDWHISK_GATE_NO_LOCK=1"* ]] ||
  fail "显式 fail 超时提示应含持锁方信息与 REDWHISK_GATE_NO_LOCK=1 绕过指引：${fail_err_text}"

proceed_err="${tmp_dir}/proceed-timeout.err"
env -u REDWHISK_GATE_LOCK_ON_TIMEOUT \
  REDWHISK_GATE_LOCK_FILE="${timeout_lock}" \
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "proceed-waiter"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" 2>"${proceed_err}" ||
  fail "默认 REDWHISK_GATE_LOCK_ON_TIMEOUT=proceed 超时后应降级放行退出 0：$(cat "${proceed_err}")"
proceed_err_text="$(cat "${proceed_err}")"
[[ "${proceed_err_text}" == *"REDWHISK_GATE_LOCK_ON_TIMEOUT=proceed"* ]] ||
  fail "proceed 降级输出缺少策略标识：${proceed_err_text}"
[[ -f "${timeout_lock}.meta" ]] || fail "proceed 降级调用 release 后不应删除原持锁方的 .meta"
proceed_meta_text="$(cat "${timeout_lock}.meta")"
[[ "${proceed_meta_text}" == *"main-repo"* && "${proceed_meta_text}" == *"proceed-holder"* ]] ||
  fail "proceed 降级不应覆盖或破坏持锁方 .meta：${proceed_meta_text}"

set +e
REDWHISK_GATE_LOCK_FILE="${timeout_lock}" \
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
  REDWHISK_GATE_LOCK_ON_TIMEOUT=fail \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "third-fail-waiter"
  ' _ "${runtime_sh}" "${wt_b}" 2>/dev/null
third_rc=$?
set -e
[[ "${third_rc}" == "124" ]] ||
  fail "proceed 降级释放后原持锁方仍应独占锁（第三个 fail waiter 预期 124，实际 ${third_rc}）"

invalid_err="${tmp_dir}/invalid-mode.err"
set +e
REDWHISK_GATE_LOCK_FILE="${timeout_lock}" \
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
  REDWHISK_GATE_LOCK_ON_TIMEOUT=invalid \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "invalid-waiter"
  ' _ "${runtime_sh}" "${wt_b}" 2>"${invalid_err}"
invalid_rc=$?
set -e
: >"${proceed_stop}"
wait "${proceed_holder_pid}"
[[ "${invalid_rc}" == "124" ]] ||
  fail "非法 REDWHISK_GATE_LOCK_ON_TIMEOUT 应安全回落为 fail（124），实际 ${invalid_rc}"
grep -Fq 'fail' "${invalid_err}" ||
  fail "非法 REDWHISK_GATE_LOCK_ON_TIMEOUT 应打印回落 fail 告警：$(cat "${invalid_err}")"

echo "==> gate_resolve_vitest_max_workers 高负载/多域并发自适应降档与显式覆盖保留"
[[ "$(VITEST_MAX_WORKERS=3 REDWHISK_GATE_LOAD_1M=99 REDWHISK_GATE_CPU_COUNT=10 gate_resolve_vitest_max_workers "${main_repo}")" == "" ]] ||
  fail "已有 VITEST_MAX_WORKERS 时应返回空串保留原值"
[[ "$(REDWHISK_VITEST_MAX_WORKERS=3 REDWHISK_GATE_LOAD_1M=99 REDWHISK_GATE_CPU_COUNT=10 gate_resolve_vitest_max_workers "${main_repo}")" == "" ]] ||
  fail "已有 REDWHISK_VITEST_MAX_WORKERS 时应返回空串保留原值"
[[ "$(GITHUB_ACTIONS=true REDWHISK_GATE_LOAD_1M=99 REDWHISK_GATE_CPU_COUNT=10 gate_resolve_vitest_max_workers "${main_repo}")" == "" ]] ||
  fail "GITHUB_ACTIONS=true 时不应额外限流"

idle_workers="$(
  env -u VITEST_MAX_WORKERS -u REDWHISK_VITEST_MAX_WORKERS -u GITHUB_ACTIONS \
    REDWHISK_GATE_CPU_COUNT=10 REDWHISK_GATE_LOAD_1M=2.0 REDWHISK_GATE_ACTIVE_SLOTS=1 \
    /bin/bash -c 'source "$1"; gate_resolve_vitest_max_workers "$2"' _ "${runtime_sh}" "${main_repo}"
)"
[[ "${idle_workers}" == "" ]] ||
  fail "低负载单槽时不应额外限制 Vitest worker，实际 '${idle_workers}'"

high_load_workers="$(
  env -u VITEST_MAX_WORKERS -u REDWHISK_VITEST_MAX_WORKERS -u GITHUB_ACTIONS \
    REDWHISK_GATE_CPU_COUNT=10 REDWHISK_GATE_LOAD_1M=11.0 REDWHISK_GATE_ACTIVE_SLOTS=0 \
    /bin/bash -c 'source "$1"; gate_resolve_vitest_max_workers "$2"' _ "${runtime_sh}" "${main_repo}"
)"
[[ "${high_load_workers}" == "2" ]] ||
  fail "10 核 load=11.0 应降档 VITEST_MAX_WORKERS=2，实际 '${high_load_workers}'"

extreme_load_workers="$(
  env -u VITEST_MAX_WORKERS -u REDWHISK_VITEST_MAX_WORKERS -u GITHUB_ACTIONS \
    REDWHISK_GATE_CPU_COUNT=10 REDWHISK_GATE_LOAD_1M=21.0 REDWHISK_GATE_ACTIVE_SLOTS=0 \
    /bin/bash -c 'source "$1"; gate_resolve_vitest_max_workers "$2"' _ "${runtime_sh}" "${main_repo}"
)"
[[ "${extreme_load_workers}" == "1" ]] ||
  fail "10 核极端 load=21.0 应降档 VITEST_MAX_WORKERS=1，实际 '${extreme_load_workers}'"

small_cpu_high_workers="$(
  env -u VITEST_MAX_WORKERS -u REDWHISK_VITEST_MAX_WORKERS -u GITHUB_ACTIONS \
    REDWHISK_GATE_CPU_COUNT=4 REDWHISK_GATE_LOAD_1M=5.0 REDWHISK_GATE_ACTIVE_SLOTS=0 \
    /bin/bash -c 'source "$1"; gate_resolve_vitest_max_workers "$2"' _ "${runtime_sh}" "${main_repo}"
)"
[[ "${small_cpu_high_workers}" == "1" ]] ||
  fail "4 核高负载应降档 VITEST_MAX_WORKERS=1，实际 '${small_cpu_high_workers}'"

# 真实探测 frontend + rust 双域同时各占 1 槽 -> active_slots=2 -> 自动限流为 2
vfe_ready="${tmp_dir}/vfe.ready"
vrust_ready="${tmp_dir}/vrust.ready"
vhold_stop="${tmp_dir}/vhold.stop"
REDWHISK_GATE_CPU_COUNT=10 \
  /bin/bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "fe-hold" "frontend"
    : >"$3"
    for _ in $(seq 1 2400); do [[ -f "$4" ]] && break; sleep 0.05; done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${main_repo}" "${vfe_ready}" "${vhold_stop}" &
vfe_pid=$!
extra_bg_pids+=("${vfe_pid}")

REDWHISK_GATE_CPU_COUNT=10 \
  /bin/bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "rust-hold" "rust"
    : >"$3"
    for _ in $(seq 1 2400); do [[ -f "$4" ]] && break; sleep 0.05; done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" "${vrust_ready}" "${vhold_stop}" &
vrust_pid=$!
extra_bg_pids+=("${vrust_pid}")

for _ in $(seq 1 300); do
  [[ -f "${vfe_ready}" && -f "${vrust_ready}" ]] && break
  sleep 0.05
done
[[ -f "${vfe_ready}" && -f "${vrust_ready}" ]] || fail "双域并发持锁辅助进程未就绪"

multi_slot_workers="$(
  env -u VITEST_MAX_WORKERS -u REDWHISK_VITEST_MAX_WORKERS -u GITHUB_ACTIONS -u REDWHISK_GATE_ACTIVE_SLOTS \
    REDWHISK_GATE_CPU_COUNT=10 REDWHISK_GATE_LOAD_1M=1.0 \
    /bin/bash -c 'source "$1"; run_with_vitest_gate_priority "$2" /bin/bash -c '\''printf "%s\n" "${VITEST_MAX_WORKERS:-UNSET}"'\''' _ "${runtime_sh}" "${main_repo}"
)"
preserved_workers="$(
  VITEST_MAX_WORKERS=3 REDWHISK_GATE_CPU_COUNT=10 REDWHISK_GATE_LOAD_1M=25.0 \
    /bin/bash -c 'source "$1"; run_with_vitest_gate_priority "$2" /bin/bash -c '\''printf "%s\n" "${VITEST_MAX_WORKERS:-UNSET}"'\''' _ "${runtime_sh}" "${main_repo}"
)"
: >"${vhold_stop}"
wait "${vfe_pid}" "${vrust_pid}"

[[ "${multi_slot_workers}" == "2" ]] ||
  fail "检测到跨工作区多域并发>=2槽时应注入 VITEST_MAX_WORKERS=2，实际 '${multi_slot_workers}'"
[[ "${preserved_workers}" == "3" ]] ||
  fail "已有 VITEST_MAX_WORKERS=3 时 run_with_vitest_gate_priority 不应覆盖，实际 '${preserved_workers}'"

echo "==> gate_resolve_cargo_test_threads 显式覆盖、CI、负载与双域活跃槽位自适应降档"
[[ "$(REDWHISK_CARGO_TEST_THREADS=6 REDWHISK_GATE_LOAD_1M=99 REDWHISK_GATE_CPU_COUNT=10 gate_resolve_cargo_test_threads "${main_repo}")" == "6" ]] ||
  fail "REDWHISK_CARGO_TEST_THREADS=6 应直接返回 6"
[[ "$(env -u REDWHISK_CARGO_TEST_THREADS GITHUB_ACTIONS=true REDWHISK_GATE_LOAD_1M=99 REDWHISK_GATE_CPU_COUNT=10 /bin/bash -c 'source "$1"; gate_resolve_cargo_test_threads "$2"' _ "${runtime_sh}" "${main_repo}")" == "4" ]] ||
  fail "GITHUB_ACTIONS=true 时应返回 4"
[[ "$(env -u REDWHISK_CARGO_TEST_THREADS -u GITHUB_ACTIONS REDWHISK_GATE_CPU_COUNT=10 REDWHISK_GATE_LOAD_1M=2.0 REDWHISK_GATE_ACTIVE_SLOTS=1 /bin/bash -c 'source "$1"; gate_resolve_cargo_test_threads "$2"' _ "${runtime_sh}" "${main_repo}")" == "4" ]] ||
  fail "10 核低负载单域应返回 4"
[[ "$(env -u REDWHISK_CARGO_TEST_THREADS -u GITHUB_ACTIONS REDWHISK_GATE_CPU_COUNT=10 REDWHISK_GATE_LOAD_1M=11.0 REDWHISK_GATE_ACTIVE_SLOTS=0 /bin/bash -c 'source "$1"; gate_resolve_cargo_test_threads "$2"' _ "${runtime_sh}" "${main_repo}")" == "2" ]] ||
  fail "10 核高负载应降档返回 2"
[[ "$(env -u REDWHISK_CARGO_TEST_THREADS -u GITHUB_ACTIONS REDWHISK_GATE_CPU_COUNT=10 REDWHISK_GATE_LOAD_1M=21.0 REDWHISK_GATE_ACTIVE_SLOTS=0 /bin/bash -c 'source "$1"; gate_resolve_cargo_test_threads "$2"' _ "${runtime_sh}" "${main_repo}")" == "1" ]] ||
  fail "10 核极端负载应降档返回 1"
[[ "$(env -u REDWHISK_CARGO_TEST_THREADS -u GITHUB_ACTIONS REDWHISK_GATE_CPU_COUNT=4 REDWHISK_GATE_LOAD_1M=1.0 REDWHISK_GATE_ACTIVE_SLOTS=0 /bin/bash -c 'source "$1"; gate_resolve_cargo_test_threads "$2"' _ "${runtime_sh}" "${main_repo}")" == "2" ]] ||
  fail "4 核低负载应返回 2"
[[ "$(env -u REDWHISK_CARGO_TEST_THREADS -u GITHUB_ACTIONS REDWHISK_GATE_CPU_COUNT=4 REDWHISK_GATE_LOAD_1M=5.0 REDWHISK_GATE_ACTIVE_SLOTS=0 /bin/bash -c 'source "$1"; gate_resolve_cargo_test_threads "$2"' _ "${runtime_sh}" "${main_repo}")" == "1" ]] ||
  fail "4 核高负载应降档返回 1"

cfe_ready="${tmp_dir}/cfe.ready"
crust_ready="${tmp_dir}/crust.ready"
chold_stop="${tmp_dir}/chold.stop"
REDWHISK_GATE_CPU_COUNT=10 \
  /bin/bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "cfe-hold" "frontend"
    : >"$3"
    for _ in $(seq 1 2400); do [[ -f "$4" ]] && break; sleep 0.05; done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${main_repo}" "${cfe_ready}" "${chold_stop}" &
cfe_pid=$!
extra_bg_pids+=("${cfe_pid}")

REDWHISK_GATE_CPU_COUNT=10 \
  /bin/bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "crust-hold" "rust"
    : >"$3"
    for _ in $(seq 1 2400); do [[ -f "$4" ]] && break; sleep 0.05; done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" "${crust_ready}" "${chold_stop}" &
crust_pid=$!
extra_bg_pids+=("${crust_pid}")

for _ in $(seq 1 300); do
  [[ -f "${cfe_ready}" && -f "${crust_ready}" ]] && break
  sleep 0.05
done
[[ -f "${cfe_ready}" && -f "${crust_ready}" ]] || fail "cargo 线程数双域并发测试辅助进程未就绪"

cargo_multi_slot_threads="$(
  env -u REDWHISK_CARGO_TEST_THREADS -u GITHUB_ACTIONS -u REDWHISK_GATE_ACTIVE_SLOTS \
    REDWHISK_GATE_CPU_COUNT=10 REDWHISK_GATE_LOAD_1M=1.0 \
    /bin/bash -c 'source "$1"; gate_resolve_cargo_test_threads "$2"' _ "${runtime_sh}" "${main_repo}"
)"
: >"${chold_stop}"
wait "${cfe_pid}" "${crust_pid}"
[[ "${cargo_multi_slot_threads}" == "2" ]] ||
  fail "检测到跨工作区双域并发时应降档 CARGO_TEST_THREADS=2，实际 '${cargo_multi_slot_threads}'"

echo "==> gate_update_lock_step 写入步骤元数据，--status 与排队心跳展示 step/ps，高负载提示 VITEST_MAX_WORKERS=1"
step_lock="${tmp_dir}/step-status.lock"
step_ready="${tmp_dir}/step.ready"
step_stop="${tmp_dir}/step.stop"
step_waiter_err="${tmp_dir}/step-waiter.err"
REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_FILE="${step_lock}" \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "step-holder"
    gate_update_lock_step "5-full-unit-test"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${main_repo}" "${step_ready}" "${step_stop}" &
step_pid=$!
extra_bg_pids+=("${step_pid}")
for _ in $(seq 1 200); do
  [[ -f "${step_ready}" ]] && break
  sleep 0.05
done
[[ -f "${step_ready}" ]] || fail "step 测试持锁进程未就绪"

# 未持锁 / REDWHISK_GATE_NO_LOCK=1 时调用 gate_update_lock_step 必须为安全 no-op，不覆写持锁方 .meta
step_meta_before="$(cat "${step_lock}.meta")"
REDWHISK_GATE_NO_LOCK=1 \
  REDWHISK_GATE_LOCK_FILE="${step_lock}" \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "no-lock-caller"
    gate_update_lock_step "should-not-write"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}"
step_meta_after="$(cat "${step_lock}.meta")"
[[ "${step_meta_before}" == "${step_meta_after}" ]] ||
  fail "未持锁或 REDWHISK_GATE_NO_LOCK=1 时不应修改原持锁方 .meta：before=${step_meta_before}, after=${step_meta_after}"

status_step_high="$(
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
    REDWHISK_GATE_CPU_COUNT=8 \
    REDWHISK_GATE_LOAD_1M=12.5 \
    REDWHISK_GATE_LOCK_FILE="${step_lock}" \
    bash "${runtime_sh}" --status "${main_repo}" 2>&1
)" || fail "高负载 --status 应退出 0：${status_step_high}"
[[ "${status_step_high}" == *"step=5-full-unit-test"* && "${status_step_high}" == *"ps="* ]] ||
  fail "--status 应展示 step=5-full-unit-test 与 ps= 进程摘要：${status_step_high}"
[[ "${status_step_high}" == *"VITEST_MAX_WORKERS=1"* ]] ||
  fail "1m load 12.5 >= 1.5*8 时 --status 应打印 VITEST_MAX_WORKERS=1 提示：${status_step_high}"

status_step_low="$(
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
    REDWHISK_GATE_CPU_COUNT=8 \
    REDWHISK_GATE_LOAD_1M=2.0 \
    REDWHISK_GATE_LOCK_FILE="${step_lock}" \
    bash "${runtime_sh}" --status "${main_repo}" 2>&1
)" || fail "低负载 --status 应退出 0：${status_step_low}"
if [[ "${status_step_low}" == *"VITEST_MAX_WORKERS=1"* ]]; then
  fail "低负载时 --status 不应打印高负载 VITEST_MAX_WORKERS=1 提示：${status_step_low}"
fi

set +e
REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_FILE="${step_lock}" \
  REDWHISK_GATE_LOCK_HEARTBEAT_SECS=0.1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
  REDWHISK_GATE_LOCK_ON_TIMEOUT=fail \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "step-waiter"
  ' _ "${runtime_sh}" "${wt_b}" 2>"${step_waiter_err}"
step_waiter_rc=$?
set -e
: >"${step_stop}"
wait "${step_pid}"
[[ "${step_waiter_rc}" == "124" ]] || fail "step 等待者应超时 124，实际 ${step_waiter_rc}"
grep -Fq 'step=5-full-unit-test' "${step_waiter_err}" ||
  fail "排队心跳 stderr 应包含持锁方 step=5-full-unit-test：$(cat "${step_waiter_err}")"

echo "==> gate_resolve_chrome_timeout_scale 随负载自适应并在显式环境变量存在时退让"
scale_low="$(
  source "${runtime_sh}"
  env -u CHROME_MEASUREMENT_TIMEOUT_SCALE REDWHISK_GATE_CPU_COUNT=8 REDWHISK_GATE_LOAD_1M=4.0 \
    bash -c 'source "$1"; gate_resolve_chrome_timeout_scale' _ "${runtime_sh}"
)"
[[ -z "${scale_low}" ]] || fail "低负载不应缩放 Chrome 超时，实际：${scale_low}"

scale_mid="$(
  env -u CHROME_MEASUREMENT_TIMEOUT_SCALE REDWHISK_GATE_CPU_COUNT=8 REDWHISK_GATE_LOAD_1M=8.0 \
    bash -c 'source "$1"; gate_resolve_chrome_timeout_scale' _ "${runtime_sh}"
)"
[[ "${scale_mid}" == "1.5" ]] || fail "load >= ncpu 应返回 1.5，实际：${scale_mid}"

scale_high="$(
  env -u CHROME_MEASUREMENT_TIMEOUT_SCALE REDWHISK_GATE_CPU_COUNT=8 REDWHISK_GATE_LOAD_1M=16.5 \
    bash -c 'source "$1"; gate_resolve_chrome_timeout_scale' _ "${runtime_sh}"
)"
[[ "${scale_high}" == "2" ]] || fail "load >= 2*ncpu 应返回 2，实际：${scale_high}"

scale_override="$(
  CHROME_MEASUREMENT_TIMEOUT_SCALE=3 REDWHISK_GATE_CPU_COUNT=8 REDWHISK_GATE_LOAD_1M=24.0 \
    bash -c 'source "$1"; gate_resolve_chrome_timeout_scale' _ "${runtime_sh}"
)"
[[ -z "${scale_override}" ]] || fail "已显式设置 CHROME_MEASUREMENT_TIMEOUT_SCALE 时应返回空，实际：${scale_override}"

echo "==> 等待心跳包含 load1m= 与持锁 ps=，以及 gate_check_load_pressure 告警/熔断"
obs_lock="${tmp_dir}/obs.lock"
obs_ready="${tmp_dir}/obs.ready"
obs_stop="${tmp_dir}/obs.stop"
obs_err="${tmp_dir}/obs.err"
REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_FILE="${obs_lock}" \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "obs-holder"
    : >"$3"
    for _ in $(seq 1 2400); do [[ -f "$4" ]] && break; sleep 0.05; done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${main_repo}" "${obs_ready}" "${obs_stop}" &
obs_pid=$!
extra_bg_pids+=("${obs_pid}")
for _ in $(seq 1 200); do
  [[ -f "${obs_ready}" ]] && break
  sleep 0.05
done
[[ -f "${obs_ready}" ]] || fail "obs 持锁进程未就绪"

set +e
REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_FILE="${obs_lock}" \
  REDWHISK_GATE_LOAD_1M=14.25 \
  REDWHISK_GATE_LOCK_HEARTBEAT_SECS=0.1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
  REDWHISK_GATE_LOCK_ON_TIMEOUT=fail \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "obs-waiter"
  ' _ "${runtime_sh}" "${wt_b}" 2>"${obs_err}"
obs_rc=$?
set -e
: >"${obs_stop}"
wait "${obs_pid}"
[[ "${obs_rc}" == "124" ]] || fail "obs 等待者应超时 124，实际 ${obs_rc}"
grep -Fq 'load1m=14.25' "${obs_err}" || fail "等待心跳/超时缺少 load1m=14.25：$(cat "${obs_err}")"
grep -Fq 'ps=' "${obs_err}" || fail "等待心跳缺少持锁进程 ps= 摘要：$(cat "${obs_err}")"

warn_err="$(
  REDWHISK_GATE_CPU_COUNT=8 REDWHISK_GATE_LOAD_1M=33.0 \
    /usr/bin/env bash -c 'source "$1"; gate_check_load_pressure "$2" "vitest"' _ "${runtime_sh}" "${main_repo}" 2>&1
)" || fail "默认过载模式应仅告警不中止：${warn_err}"
[[ "${warn_err}" == *"高负载告警"* && "${warn_err}" == *"load1m=33.00"* ]] ||
  fail "默认过载告警输出异常：${warn_err}"

set +e
abort_err="$(
  REDWHISK_GATE_CPU_COUNT=8 REDWHISK_GATE_LOAD_1M=33.0 REDWHISK_GATE_ABORT_ON_OVERLOAD=1 \
    /usr/bin/env bash -c 'source "$1"; gate_check_load_pressure "$2" "vitest"' _ "${runtime_sh}" "${main_repo}" 2>&1
)"
abort_rc=$?
set -e
[[ "${abort_rc}" == "75" ]] || fail "REDWHISK_GATE_ABORT_ON_OVERLOAD=1 过载时应退出 75，实际 ${abort_rc}"
[[ "${abort_err}" == *"过载熔断"* ]] || fail "过载熔断提示异常：${abort_err}"

ci_no_abort="$(
  GITHUB_ACTIONS=true REDWHISK_GATE_CPU_COUNT=8 REDWHISK_GATE_LOAD_1M=99.0 REDWHISK_GATE_ABORT_ON_OVERLOAD=1 \
    /usr/bin/env bash -c 'source "$1"; gate_check_load_pressure "$2" "vitest"' _ "${runtime_sh}" "${main_repo}" 2>&1
)" || fail "GITHUB_ACTIONS=true 时不应触发过载熔断：${ci_no_abort}"
[[ -z "${ci_no_abort}" ]] || fail "GITHUB_ACTIONS=true 时不应输出过载告警：${ci_no_abort}"

echo "==> FIFO 排队目录：双等待者严格按入队顺序获锁、自动清理死 PID 残留文件"
fifo_lock="${tmp_dir}/fifo.lock"
fifo_queue="${fifo_lock}.queue"
fifo_timeline="${tmp_dir}/fifo.timeline"
fifo_ready="${tmp_dir}/fifo-holder.ready"
fifo_stop="${tmp_dir}/fifo-holder.stop"
fifo_w1_err="${tmp_dir}/fifo-w1.err"
fifo_w2_err="${tmp_dir}/fifo-w2.err"

mkdir -p "${fifo_queue}"
printf '999999\n' >"${fifo_queue}/1000-999999.waiter"

REDWHISK_GATE_LOCK_FILE="${fifo_lock}" \
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "fifo-holder"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${main_repo}" "${fifo_ready}" "${fifo_stop}" &
fifo_holder_pid=$!
extra_bg_pids+=("${fifo_holder_pid}")

for _ in $(seq 1 300); do
  [[ -f "${fifo_ready}" ]] && break
  sleep 0.05
done
[[ -f "${fifo_ready}" ]] || fail "FIFO 持锁进程未就绪"
[[ ! -e "${fifo_queue}/1000-999999.waiter" ]] ||
  fail "持锁者进入时应已清理死 PID waiter 残留文件"

# 在持锁状态下再次植入死 PID waiter 文件，验证等待者轮询自动清理
printf '999999\n' >"${fifo_queue}/1000-999999.waiter"

REDWHISK_GATE_LOCK_FILE="${fifo_lock}" \
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_HEARTBEAT_SECS=0.1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=10 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "fifo-w1"
    printf "W1_START\n" >>"$3"
    sleep 0.25
    printf "W1_END\n" >>"$3"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" "${fifo_timeline}" 2>"${fifo_w1_err}" &
fifo_w1_pid=$!
extra_bg_pids+=("${fifo_w1_pid}")

for _ in $(seq 1 300); do
  if [[ ! -e "${fifo_queue}/1000-999999.waiter" ]] && grep -Fq '等待' "${fifo_w1_err}" 2>/dev/null; then
    break
  fi
  sleep 0.05
done
[[ ! -e "${fifo_queue}/1000-999999.waiter" ]] ||
  fail "等待者轮询应自动清理死 PID waiter 残留文件"

REDWHISK_GATE_LOCK_FILE="${fifo_lock}" \
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_HEARTBEAT_SECS=0.1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=10 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "fifo-w2"
    printf "W2_START\n" >>"$3"
    printf "W2_END\n" >>"$3"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" "${fifo_timeline}" 2>"${fifo_w2_err}" &
fifo_w2_pid=$!
extra_bg_pids+=("${fifo_w2_pid}")

for _ in $(seq 1 300); do
  if grep -Fq '等待' "${fifo_w2_err}" 2>/dev/null; then
    break
  fi
  sleep 0.05
done
grep -Fq '等待' "${fifo_w2_err}" || fail "FIFO W2 未进入等待态：$(cat "${fifo_w2_err}")"
waiter_count="$(find "${fifo_queue}" -maxdepth 1 -name '*.waiter' | wc -l | tr -d '[:space:]')"
[[ "${waiter_count}" == "2" ]] || fail "双等待者排队时 .queue 目录应恰好含 2 个 .waiter 文件，实际 ${waiter_count}"

: >"${fifo_stop}"
wait "${fifo_holder_pid}"
wait "${fifo_w1_pid}" || fail "FIFO W1 应获锁成功：$(cat "${fifo_w1_err}")"
wait "${fifo_w2_pid}" || fail "FIFO W2 应获锁成功：$(cat "${fifo_w2_err}")"

fifo_actual="$(tr '\n' ',' <"${fifo_timeline}")"
[[ "${fifo_actual}" == "W1_START,W1_END,W2_START,W2_END," ]] ||
  fail "双等待者未严格按 FIFO 顺序获锁：${fifo_actual}"
waiter_left="$(find "${fifo_queue}" -maxdepth 1 -name '*.waiter' | wc -l | tr -d '[:space:]')"
[[ "${waiter_left}" == "0" ]] ||
  fail "全部等待者获锁退出后 .queue 目录不应残留 .waiter 文件，实际 ${waiter_left}"

echo "==> --status 与等锁心跳输出持锁 PID 直系子进程摘要（children=<name> / children=none）"
child_lock="${tmp_dir}/child-status.lock"
child_ready="${tmp_dir}/child-status.ready"
child_stop="${tmp_dir}/child-status.stop"
child_hb_err="${tmp_dir}/child-hb.err"
REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_FILE="${child_lock}" \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "child-holder"
    sleep 30 &
    child_pid=$!
    : >"$3"
    while [[ ! -f "$4" ]]; do
      sleep 0.05
    done
    kill "${child_pid}" 2>/dev/null || true
    wait "${child_pid}" 2>/dev/null || true
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${main_repo}" "${child_ready}" "${child_stop}" &
child_holder_pid=$!
extra_bg_pids+=("${child_holder_pid}")
for _ in $(seq 1 200); do
  [[ -f "${child_ready}" ]] && break
  sleep 0.05
done
[[ -f "${child_ready}" ]] || fail "子进程摘要测试持锁进程未就绪"

status_with_child="$(
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
    REDWHISK_GATE_LOCK_FILE="${child_lock}" \
    bash "${runtime_sh}" --status "${main_repo}" 2>&1
)" || fail "带子进程 --status 应退出 0：${status_with_child}"
[[ "${status_with_child}" == *"children=sleep("* ]] ||
  fail "--status 应展示直系子进程摘要 children=sleep(...)：${status_with_child}"

set +e
REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_FILE="${child_lock}" \
  REDWHISK_GATE_LOCK_HEARTBEAT_SECS=0.1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
  REDWHISK_GATE_LOCK_ON_TIMEOUT=fail \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "child-hb-waiter"
  ' _ "${runtime_sh}" "${wt_b}" 2>"${child_hb_err}"
child_hb_rc=$?
set -e
: >"${child_stop}"
wait "${child_holder_pid}"
[[ "${child_hb_rc}" == "124" ]] || fail "child 心跳测试等待者应超时 124，实际 ${child_hb_rc}"
grep -Fq 'children=sleep(' "${child_hb_err}" ||
  fail "等锁心跳应展示直系子进程摘要 children=sleep(...)：$(cat "${child_hb_err}")"

no_child_pipe="${tmp_dir}/no-child.pipe"
no_child_ready="${tmp_dir}/no-child.ready"
mkfifo "${no_child_pipe}"
REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_FILE="${child_lock}" \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "no-child-holder"
    : >"$3"
    read -r _ <"$4" || true
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${main_repo}" "${no_child_ready}" "${no_child_pipe}" &
no_child_pid=$!
extra_bg_pids+=("${no_child_pid}")
for _ in $(seq 1 200); do
  [[ -f "${no_child_ready}" ]] && break
  sleep 0.05
done
[[ -f "${no_child_ready}" ]] || fail "无子进程摘要测试持锁进程未就绪"

status_no_child="$(
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
    REDWHISK_GATE_LOCK_FILE="${child_lock}" \
    bash "${runtime_sh}" --status "${main_repo}" 2>&1
)" || fail "无子进程 --status 应退出 0：${status_no_child}"
printf 'go\n' >"${no_child_pipe}"
wait "${no_child_pid}"
[[ "${status_no_child}" == *"children=none"* ]] ||
  fail "无直系子进程时 --status 应展示 children=none：${status_no_child}"

help_runtime_out="$(bash "${runtime_sh}" --help)"
[[ "${help_runtime_out}" == *"默认 300"* ]] ||
  fail "gate-runtime.sh --help 缺少默认 300 秒锁超时说明：${help_runtime_out}"
[[ "${help_runtime_out}" == *"proceed（默认"* ]] ||
  fail "gate-runtime.sh --help 缺少默认 proceed 超时策略说明：${help_runtime_out}"

echo "PASS: 跨 worktree 重型门禁运行时测试全部通过"
