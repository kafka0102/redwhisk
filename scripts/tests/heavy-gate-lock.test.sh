#!/usr/bin/env bash
# 契约测试：gate-runtime.sh 跨 worktree 重型门禁互斥锁、重入保护、崩溃自动释放、FD 9 不泄漏与调度降权。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
runtime_sh="${repo_root}/scripts/gate-runtime.sh"

tmp_dir="$(mktemp -d)"
bg_sleeper_pid=""
cleanup() {
  if [[ -n "${bg_sleeper_pid}" ]]; then
    kill "${bg_sleeper_pid}" 2>/dev/null || true
  fi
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

echo "==> 跨 worktree 并发抢锁严格串行并打印等待提示"
timeline_file="${tmp_dir}/timeline.log"
ready_flag="${tmp_dir}/holder.ready"
holder_stop="${tmp_dir}/holder.stop"
waiter_err="${tmp_dir}/waiter.err"

/usr/bin/env bash -c '
  set -euo pipefail
  source "$1"
  acquire_heavy_gate_lock "$2" "label-a"
  printf "A_START\n" >>"$3"
  : >"$4"
  for _ in $(seq 1 400); do
    [[ -f "$5" ]] && break
    sleep 0.05
  done
  printf "A_END\n" >>"$3"
  release_heavy_gate_lock
' _ "${runtime_sh}" "${main_repo}" "${timeline_file}" "${ready_flag}" "${holder_stop}" &
holder_pid=$!

for _ in $(seq 1 300); do
  [[ -f "${ready_flag}" ]] && break
  sleep 0.05
done
[[ -f "${ready_flag}" ]] || fail "持锁进程未按预期就绪"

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

echo "==> 重入保护：子进程不自锁死且子进程释放不提前解锁父锁"
reentrant_ready="${tmp_dir}/reentrant.ready"
reentrant_stop="${tmp_dir}/reentrant.stop"
reentrant_err="${tmp_dir}/reentrant.err"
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
  for _ in $(seq 1 400); do
    [[ -f "$4" ]] && break
    sleep 0.05
  done
  release_heavy_gate_lock
' _ "${runtime_sh}" "${main_repo}" "${reentrant_ready}" "${reentrant_stop}" 2>"${reentrant_err}" &
reentrant_pid=$!

for _ in $(seq 1 300); do
  [[ -f "${reentrant_ready}" ]] && break
  sleep 0.05
done
[[ -f "${reentrant_ready}" ]] || fail "重入父持锁进程未就绪：$(cat "${reentrant_err}")"

set +e
REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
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

echo "==> 持锁进程被 kill -9 崩溃后内核自动释放锁"
crash_ready="${tmp_dir}/crash.ready"
/usr/bin/env bash -c '
  set -euo pipefail
  source "$1"
  acquire_heavy_gate_lock "$2" "will-crash"
  : >"$3"
  sleep 30
' _ "${runtime_sh}" "${main_repo}" "${crash_ready}" &
crash_pid=$!

for _ in $(seq 1 300); do
  [[ -f "${crash_ready}" ]] && break
  sleep 0.05
done
[[ -f "${crash_ready}" ]] || fail "崩溃测试持锁进程未就绪"

kill -9 "${crash_pid}" 2>/dev/null || true
wait "${crash_pid}" 2>/dev/null || true

REDWHISK_GATE_LOCK_TIMEOUT_SECS=2 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "after-crash"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" || fail "持锁进程 kill -9 后应立即可重新抢到锁"

echo "==> REDWHISK_GATE_NO_LOCK=1 绕过锁，超时返回 124"
bypass_ready="${tmp_dir}/bypass.ready"
bypass_stop="${tmp_dir}/bypass.stop"
/usr/bin/env bash -c '
  set -euo pipefail
  source "$1"
  acquire_heavy_gate_lock "$2" "bypass-check"
  : >"$3"
  for _ in $(seq 1 400); do
    [[ -f "$4" ]] && break
    sleep 0.05
  done
  release_heavy_gate_lock
' _ "${runtime_sh}" "${main_repo}" "${bypass_ready}" "${bypass_stop}" &
bypass_holder_pid=$!

for _ in $(seq 1 300); do
  [[ -f "${bypass_ready}" ]] && break
  sleep 0.05
done
[[ -f "${bypass_ready}" ]] || fail "bypass 测试持锁进程未就绪"

REDWHISK_GATE_NO_LOCK=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "no-lock"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" || fail "REDWHISK_GATE_NO_LOCK=1 应立即放行"

set +e
REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.4 \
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
  acquire_heavy_gate_lock "${main_repo}" "fd-leak-check"
  run_with_gate_priority /usr/bin/env bash -c 'sleep 10 & echo "$!" >"$1"' _ "${sleeper_pid_file}"
  release_heavy_gate_lock
)
bg_sleeper_pid="$(cat "${sleeper_pid_file}")"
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

echo "==> 分域并发：持 rust 锁不阻塞 frontend 锁；REDWHISK_GATE_LOCK_SCOPE=shared 时互锁"
domain_ready="${tmp_dir}/domain.ready"
domain_stop="${tmp_dir}/domain.stop"
/usr/bin/env bash -c '
  set -euo pipefail
  source "$1"
  acquire_heavy_gate_lock "$2" "rust-holder" "rust"
  : >"$3"
  for _ in $(seq 1 400); do
    [[ -f "$4" ]] && break
    sleep 0.05
  done
  release_heavy_gate_lock
' _ "${runtime_sh}" "${main_repo}" "${domain_ready}" "${domain_stop}" &
domain_holder_pid=$!

for _ in $(seq 1 300); do
  [[ -f "${domain_ready}" ]] && break
  sleep 0.05
done
[[ -f "${domain_ready}" ]] || fail "rust 分域持锁进程未就绪"

REDWHISK_GATE_LOCK_TIMEOUT_SECS=1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "frontend-concurrent" "frontend"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" || fail "持 rust 锁期间不应阻塞 frontend 分域锁"

set +e
REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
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
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "shared-rust" "rust"
    : >"$3"
    for _ in $(seq 1 400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${main_repo}" "${shared_ready}" "${shared_stop}" &
shared_holder_pid=$!

for _ in $(seq 1 300); do
  [[ -f "${shared_ready}" ]] && break
  sleep 0.05
done
[[ -f "${shared_ready}" ]] || fail "shared 模式持锁进程未就绪"

set +e
REDWHISK_GATE_LOCK_SCOPE=shared REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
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

echo "PASS: 跨 worktree 重型门禁运行时测试全部通过"
