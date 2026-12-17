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

echo "==> 未设 REDWHISK_GATE_LOCK_TIMEOUT_SECS 时默认启用 180s 有限上限提示"
default_ready="${tmp_dir}/default.ready"
default_stop="${tmp_dir}/default.stop"
default_err="${tmp_dir}/default.err"
/usr/bin/env bash -c '
  set -euo pipefail
  source "$1"
  acquire_heavy_gate_lock "$2" "default-limit-holder"
  : >"$3"
  for _ in $(seq 1 400); do
    [[ -f "$4" ]] && break
    sleep 0.05
  done
  release_heavy_gate_lock
' _ "${runtime_sh}" "${main_repo}" "${default_ready}" "${default_stop}" &
default_holder_pid=$!

for _ in $(seq 1 300); do
  [[ -f "${default_ready}" ]] && break
  sleep 0.05
done
[[ -f "${default_ready}" ]] || fail "默认超时持锁进程未就绪"

env -u REDWHISK_GATE_LOCK_TIMEOUT_SECS \
  REDWHISK_GATE_LOCK_HEARTBEAT_SECS=0.1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "default-limit-waiter"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" 2>"${default_err}" &
default_waiter_pid=$!

for _ in $(seq 1 300); do
  if grep -Fq '上限 180s' "${default_err}" 2>/dev/null; then
    break
  fi
  if ! kill -0 "${default_waiter_pid}" 2>/dev/null; then
    break
  fi
  sleep 0.05
done
: >"${default_stop}"
wait "${default_waiter_pid}" || fail "默认 180s 超时等待者在锁释放后应通过：$(cat "${default_err}")"
wait "${default_holder_pid}"
grep -Fq '上限 180s' "${default_err}" ||
  fail "未设 REDWHISK_GATE_LOCK_TIMEOUT_SECS 时应提示 上限 180s：$(cat "${default_err}")"

echo "==> 显式 REDWHISK_GATE_LOCK_TIMEOUT_SECS=0 表示无限等待且心跳不含上限"
inf_ready="${tmp_dir}/inf.ready"
inf_stop="${tmp_dir}/inf.stop"
inf_err="${tmp_dir}/inf.err"
/usr/bin/env bash -c '
  set -euo pipefail
  source "$1"
  acquire_heavy_gate_lock "$2" "inf-holder"
  : >"$3"
  for _ in $(seq 1 400); do
    [[ -f "$4" ]] && break
    sleep 0.05
  done
  release_heavy_gate_lock
' _ "${runtime_sh}" "${main_repo}" "${inf_ready}" "${inf_stop}" &
inf_holder_pid=$!

for _ in $(seq 1 300); do
  [[ -f "${inf_ready}" ]] && break
  sleep 0.05
done
[[ -f "${inf_ready}" ]] || fail "无限等待持锁进程未就绪"

REDWHISK_GATE_LOCK_TIMEOUT_SECS=0 \
  REDWHISK_GATE_LOCK_HEARTBEAT_SECS=0.1 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "inf-waiter"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" 2>"${inf_err}" &
inf_waiter_pid=$!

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
/usr/bin/env bash -c '
  set -euo pipefail
  source "$1"
  acquire_heavy_gate_lock "$2" "proceed-holder"
  : >"$3"
  for _ in $(seq 1 400); do
    [[ -f "$4" ]] && break
    sleep 0.05
  done
  release_heavy_gate_lock
' _ "${runtime_sh}" "${main_repo}" "${proceed_ready}" "${proceed_stop}" &
proceed_holder_pid=$!

for _ in $(seq 1 300); do
  [[ -f "${proceed_ready}" ]] && break
  sleep 0.05
done
[[ -f "${proceed_ready}" ]] || fail "proceed 测试持锁进程未就绪"

fail_err="${tmp_dir}/fail-timeout.err"
set +e
REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "fail-waiter"
  ' _ "${runtime_sh}" "${wt_b}" 2>"${fail_err}"
fail_timeout_rc=$?
set -e
[[ "${fail_timeout_rc}" == "124" ]] || fail "默认 fail 超时应退出 124，实际 ${fail_timeout_rc}"
fail_err_text="$(cat "${fail_err}")"
[[ "${fail_err_text}" == *"main-repo"* && "${fail_err_text}" == *"proceed-holder"* && "${fail_err_text}" == *"REDWHISK_GATE_NO_LOCK=1"* ]] ||
  fail "默认超时提示应含持锁方信息与 REDWHISK_GATE_NO_LOCK=1 绕过指引：${fail_err_text}"

proceed_err="${tmp_dir}/proceed-timeout.err"
REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
  REDWHISK_GATE_LOCK_ON_TIMEOUT=proceed \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "proceed-waiter"
    release_heavy_gate_lock
  ' _ "${runtime_sh}" "${wt_b}" 2>"${proceed_err}" ||
  fail "REDWHISK_GATE_LOCK_ON_TIMEOUT=proceed 超时后应降级放行退出 0：$(cat "${proceed_err}")"
proceed_err_text="$(cat "${proceed_err}")"
[[ "${proceed_err_text}" == *"REDWHISK_GATE_LOCK_ON_TIMEOUT=proceed"* ]] ||
  fail "proceed 降级输出缺少策略标识：${proceed_err_text}"
[[ -f "${lock_main}.meta" ]] || fail "proceed 降级调用 release 后不应删除原持锁方的 .meta"
proceed_meta_text="$(cat "${lock_main}.meta")"
[[ "${proceed_meta_text}" == *"main-repo"* && "${proceed_meta_text}" == *"proceed-holder"* ]] ||
  fail "proceed 降级不应覆盖或破坏持锁方 .meta：${proceed_meta_text}"

set +e
REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "third-fail-waiter"
  ' _ "${runtime_sh}" "${wt_b}" 2>/dev/null
third_rc=$?
set -e
[[ "${third_rc}" == "124" ]] ||
  fail "proceed 降级释放后原持锁方仍应独占锁（第三个 waiter 预期 124，实际 ${third_rc}）"

invalid_err="${tmp_dir}/invalid-mode.err"
set +e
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

echo "PASS: 跨 worktree 重型门禁运行时测试全部通过"
