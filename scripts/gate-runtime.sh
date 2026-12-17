#!/usr/bin/env bash
# 前后端门禁共享运行时：跨 worktree 重型门禁互斥锁、低优先级调度与 git 目录解析。
# 兼容 macOS 内置 GNU bash 3.2（不使用关联数组、exec {fd}>> 或 mapfile）。

_REDWHISK_GATE_LOCK_OWNED=0
_REDWHISK_GATE_LOCK_FILE=""
_REDWHISK_GATE_LOCK_META=""

gate_resolve_repo_git_dir() {
  local repo_root="$1"
  local git_dir
  git_dir="$(git -C "${repo_root}" rev-parse --git-dir 2>/dev/null || true)"
  [[ -n "${git_dir}" ]] || return 0
  if [[ "${git_dir}" != /* ]]; then
    git_dir="${repo_root}/${git_dir}"
  fi
  if [[ -d "${git_dir}" ]]; then
    (cd "${git_dir}" && pwd -P)
  else
    printf '%s\n' "${git_dir}"
  fi
}

gate_resolve_lock_file() {
  local repo_root="$1"
  if [[ -n "${REDWHISK_GATE_LOCK_FILE:-}" ]]; then
    printf '%s\n' "${REDWHISK_GATE_LOCK_FILE}"
    return 0
  fi
  local common_dir
  common_dir="$(git -C "${repo_root}" rev-parse --git-common-dir 2>/dev/null || true)"
  [[ -n "${common_dir}" ]] || return 0
  if [[ "${common_dir}" != /* ]]; then
    common_dir="${repo_root}/${common_dir}"
  fi
  if [[ -d "${common_dir}" ]]; then
    common_dir="$(cd "${common_dir}" && pwd -P)"
  fi
  printf '%s/redwhisk-heavy-gate.lock\n' "${common_dir}"
}

acquire_heavy_gate_lock() {
  local repo_root="$1"
  local label="${2:-heavy-gate}"

  if [[ "${REDWHISK_GATE_NO_LOCK:-0}" == "1" ]]; then
    return 0
  fi

  local lock_file
  lock_file="$(gate_resolve_lock_file "${repo_root}")"
  [[ -n "${lock_file}" ]] || return 0

  # 重入保护：同进程已持锁，或父门禁进程持锁并仍存活时直接复用。
  if (( ${_REDWHISK_GATE_LOCK_OWNED:-0} == 1 )) && [[ "${_REDWHISK_GATE_LOCK_FILE:-}" == "${lock_file}" ]]; then
    return 0
  fi
  if [[ "${REDWHISK_HEAVY_GATE_LOCK_HELD:-}" == "${lock_file}" && -n "${REDWHISK_HEAVY_GATE_LOCK_OWNER_PID:-}" ]]; then
    if kill -0 "${REDWHISK_HEAVY_GATE_LOCK_OWNER_PID}" 2>/dev/null; then
      _REDWHISK_GATE_LOCK_OWNED=0
      return 0
    fi
  fi

  mkdir -p "$(dirname "${lock_file}")"
  exec 9>>"${lock_file}"

  local meta_file="${lock_file}.meta"
  local worktree_name
  worktree_name="$(basename "${repo_root}")"

  local lock_rc=0
  if command -v python3 >/dev/null 2>&1; then
    set +e
    GATE_LOCK_META="${meta_file}" \
      GATE_LOCK_PID="$$" \
      GATE_LOCK_WORKTREE="${worktree_name}" \
      GATE_LOCK_LABEL="${label}" \
      GATE_LOCK_HEARTBEAT="${REDWHISK_GATE_LOCK_HEARTBEAT_SECS:-15}" \
      GATE_LOCK_TIMEOUT="${REDWHISK_GATE_LOCK_TIMEOUT_SECS:-180}" \
      GATE_LOCK_ON_TIMEOUT="${REDWHISK_GATE_LOCK_ON_TIMEOUT:-fail}" \
      python3 - <<'PY'
import errno
import fcntl
import json
import os
import sys
import time

LOCK_FD = 9
meta_path = os.environ["GATE_LOCK_META"]
my_pid = int(os.environ["GATE_LOCK_PID"])
worktree = os.environ["GATE_LOCK_WORKTREE"]
label = os.environ["GATE_LOCK_LABEL"]

try:
    heartbeat = max(0.1, float(os.environ.get("GATE_LOCK_HEARTBEAT", "15")))
except ValueError:
    heartbeat = 15.0

try:
    timeout = float(os.environ.get("GATE_LOCK_TIMEOUT", "180"))
except ValueError:
    timeout = 180.0

raw_on_timeout = os.environ.get("GATE_LOCK_ON_TIMEOUT", "fail").strip().lower()
if raw_on_timeout in ("fail", "proceed"):
    on_timeout = raw_on_timeout
else:
    sys.stderr.write(
        f"==> [heavy-gate-lock] 警告：未知 REDWHISK_GATE_LOCK_ON_TIMEOUT={raw_on_timeout!r}，安全回落为 fail\n"
    )
    sys.stderr.flush()
    on_timeout = "fail"


def read_meta():
    try:
        with open(meta_path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        if isinstance(data, dict):
            return data
    except (OSError, ValueError):
        pass
    return {}


def format_holder(now):
    meta = read_meta()
    holder_wt = meta.get("worktree")
    holder_pid = meta.get("pid")
    holder_label = meta.get("label")
    started_at = meta.get("started_at")
    if holder_wt or holder_pid or holder_label:
        parts = []
        if holder_pid is not None:
            parts.append(f"pid={holder_pid}")
        if holder_label:
            parts.append(str(holder_label))
        if isinstance(started_at, (int, float)):
            elapsed = max(0, int(now - started_at))
            parts.append(f"已占用 {elapsed}s")
        detail = f" ({', '.join(parts)})" if parts else ""
        return f"{holder_wt or 'unknown'}{detail}"
    return "其他重型门禁任务"


wait_start = None
last_log = 0.0

try:
    while True:
        try:
            fcntl.flock(LOCK_FD, fcntl.LOCK_EX | fcntl.LOCK_NB)
            break
        except OSError as exc:
            if exc.errno not in (errno.EACCES, errno.EAGAIN):
                raise
            now = time.monotonic()
            wall_now = time.time()
            if wait_start is None:
                wait_start = now
            waited = now - wait_start
            if timeout > 0 and waited >= timeout:
                if on_timeout == "proceed":
                    sys.stderr.write(
                        f"==> [heavy-gate-lock] 等待重型门禁锁超时（{int(waited)}s），当前持锁：{format_holder(wall_now)}；按 REDWHISK_GATE_LOCK_ON_TIMEOUT=proceed 降级为无锁继续执行\n"
                    )
                    sys.stderr.flush()
                    sys.exit(125)
                sys.stderr.write(
                    f"==> [heavy-gate-lock] 等待重型门禁锁超时（{int(waited)}s），当前持锁：{format_holder(wall_now)}；可重试或设 REDWHISK_GATE_NO_LOCK=1 绕过锁直跑\n"
                )
                sys.stderr.flush()
                sys.exit(124)
            if last_log == 0.0 or (now - last_log) >= heartbeat:
                limit_note = ""
                if timeout > 0:
                    timeout_disp = (
                        f"{int(timeout)}s"
                        if timeout >= 1 and timeout.is_integer()
                        else f"{timeout:g}s"
                    )
                    limit_note = f" / 上限 {timeout_disp}"
                sys.stderr.write(
                    f"==> [heavy-gate-lock] 等待 {format_holder(wall_now)} 释放重型门禁锁...（本任务：{worktree} / {label}，已等待 {int(waited)}s{limit_note}）\n"
                )
                sys.stderr.flush()
                last_log = now
            time.sleep(0.2)

    tmp_meta = f"{meta_path}.{my_pid}.tmp"
    payload = {
        "pid": my_pid,
        "worktree": worktree,
        "label": label,
        "started_at": int(time.time()),
    }
    try:
        with open(tmp_meta, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False)
        os.replace(tmp_meta, meta_path)
    except OSError:
        try:
            os.unlink(tmp_meta)
        except OSError:
            pass

    if wait_start is not None:
        waited = int(time.monotonic() - wait_start)
        sys.stderr.write(
            f"==> [heavy-gate-lock] 已获取重型门禁锁（等待 {waited}s，当前任务：{worktree} / {label}）\n"
        )
        sys.stderr.flush()
except KeyboardInterrupt:
    sys.exit(130)
PY
    lock_rc=$?
    set -e
    if (( lock_rc == 125 )); then
      exec 9>&-
      _REDWHISK_GATE_LOCK_OWNED=0
      _REDWHISK_GATE_LOCK_FILE=""
      _REDWHISK_GATE_LOCK_META=""
      return 0
    fi
    if (( lock_rc != 0 )); then
      exec 9>&-
      return "${lock_rc}"
    fi
  elif command -v flock >/dev/null 2>&1; then
    set +e
    flock -x 9
    lock_rc=$?
    set -e
    if (( lock_rc != 0 )); then
      exec 9>&-
      return "${lock_rc}"
    fi
  else
    exec 9>&-
    return 0
  fi

  _REDWHISK_GATE_LOCK_OWNED=1
  _REDWHISK_GATE_LOCK_FILE="${lock_file}"
  _REDWHISK_GATE_LOCK_META="${meta_file}"
  export REDWHISK_HEAVY_GATE_LOCK_HELD="${lock_file}"
  export REDWHISK_HEAVY_GATE_LOCK_OWNER_PID="$$"
  return 0
}

release_heavy_gate_lock() {
  if (( ${_REDWHISK_GATE_LOCK_OWNED:-0} != 1 )); then
    return 0
  fi
  if [[ -n "${_REDWHISK_GATE_LOCK_META:-}" ]]; then
    rm -f "${_REDWHISK_GATE_LOCK_META}" 2>/dev/null || true
  fi
  exec 9>&-
  _REDWHISK_GATE_LOCK_OWNED=0
  _REDWHISK_GATE_LOCK_FILE=""
  _REDWHISK_GATE_LOCK_META=""
  unset REDWHISK_HEAVY_GATE_LOCK_HELD REDWHISK_HEAVY_GATE_LOCK_OWNER_PID
  return 0
}

run_with_gate_priority() {
  if [[ "${REDWHISK_GATE_PRIORITY_APPLIED:-0}" == "1" ]]; then
    "$@" 9>&-
    return $?
  fi

  local nice_inc="${REDWHISK_GATE_NICE:-10}"
  local qos="${REDWHISK_GATE_QOS:-default}"
  local -a prefix=()

  if [[ "${qos}" == "background" && -x /usr/sbin/taskpolicy ]]; then
    prefix+=(/usr/sbin/taskpolicy -b)
  fi
  if [[ "${nice_inc}" =~ ^[1-9][0-9]*$ ]] && command -v nice >/dev/null 2>&1; then
    prefix+=(nice -n "${nice_inc}")
  fi

  # 先永久关闭子壳继承的锁 FD 9 再 exec，规避 bash 3.2 中 `exec cmd 9>&-` 将 FD 9 转存到 FD 10 泄漏的问题。
  (
    export REDWHISK_GATE_PRIORITY_APPLIED=1
    exec 9>&-
    exec "${prefix[@]+"${prefix[@]}"}" "$@"
  )
}
