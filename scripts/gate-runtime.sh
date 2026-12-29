#!/usr/bin/env bash
# 前后端门禁共享运行时：跨 worktree 重型门禁多槽并发信号量、自适应并发档位、低优先级调度与 git 目录解析。
# 兼容 macOS 内置 GNU bash 3.2（不使用关联数组、exec {fd}>> 或 mapfile）。
# 下游调用方：check-frontend-gates.sh / check-changed-branch-coverage.sh / run-cargo-filter.sh / check-rust-compile.sh
# 对应契约测试：scripts/tests/{heavy-gate-lock,frontend-gates-wrapper,cargo-filter,changed-branch-coverage,rust-compile-gate}.test.sh

_REDWHISK_GATE_LOCK_OWNED=0
_REDWHISK_GATE_LOCK_BASE=""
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
  local domain="${2:-}"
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
  if [[ "${REDWHISK_GATE_LOCK_SCOPE:-}" == "shared" || -z "${domain}" || "${domain}" == "shared" ]]; then
    printf '%s/redwhisk-heavy-gate.lock\n' "${common_dir}"
  else
    local safe_domain="${domain//[^A-Za-z0-9_-]/-}"
    printf '%s/redwhisk-heavy-gate-%s.lock\n' "${common_dir}" "${safe_domain}"
  fi
}

gate_resolve_cpu_count() {
  local raw="${REDWHISK_GATE_CPU_COUNT:-}"
  if [[ "${raw}" =~ ^[1-9][0-9]*$ ]]; then
    printf '%s\n' "${raw}"
    return 0
  fi

  local val=""
  if command -v sysctl >/dev/null 2>&1; then
    val="$(sysctl -n hw.ncpu 2>/dev/null || true)"
    val="${val// /}"
    val="${val//$'\t'/}"
    val="${val//$'\r'/}"
    if [[ "${val}" =~ ^[1-9][0-9]*$ ]]; then
      printf '%s\n' "${val}"
      return 0
    fi
  fi
  if command -v nproc >/dev/null 2>&1; then
    val="$(nproc 2>/dev/null || true)"
    val="${val// /}"
    val="${val//$'\t'/}"
    val="${val//$'\r'/}"
    if [[ "${val}" =~ ^[1-9][0-9]*$ ]]; then
      printf '%s\n' "${val}"
      return 0
    fi
  fi
  if command -v getconf >/dev/null 2>&1; then
    val="$(getconf _NPROCESSORS_ONLN 2>/dev/null || true)"
    val="${val// /}"
    val="${val//$'\t'/}"
    val="${val//$'\r'/}"
    if [[ "${val}" =~ ^[1-9][0-9]*$ ]]; then
      printf '%s\n' "${val}"
      return 0
    fi
  fi
  printf '4\n'
}

gate_resolve_max_concurrency() {
  local raw="${REDWHISK_GATE_MAX_CONCURRENCY:-}"
  if [[ "${raw}" =~ ^[1-9][0-9]*$ ]]; then
    printf '%s\n' "${raw}"
    return 0
  fi

  local ncpu
  ncpu="$(gate_resolve_cpu_count)"
  local slots=$(( ncpu / 4 ))
  if (( slots < 1 )); then
    slots=1
  elif (( slots > 3 )); then
    slots=3
  fi
  printf '%s\n' "${slots}"
}

gate_resolve_cargo_build_jobs() {
  if [[ -n "${CARGO_BUILD_JOBS:-}" ]]; then
    return 0
  fi

  local raw="${REDWHISK_CARGO_BUILD_JOBS:-}"
  case "${raw}" in
    0|auto|unlimited)
      return 0
      ;;
  esac
  if [[ "${raw}" =~ ^[1-9][0-9]*$ ]]; then
    printf '%s\n' "${raw}"
    return 0
  fi
  if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
    return 0
  fi

  local ncpu
  ncpu="$(gate_resolve_cpu_count)"
  local jobs=$(( ncpu / 2 ))
  if (( jobs < 2 )); then
    jobs=2
  elif (( jobs > 4 )); then
    jobs=4
  fi
  printf '%s\n' "${jobs}"
}

_gate_slot_lock_file() {
  local base_lock_file="$1"
  local slot_idx="$2"
  if (( slot_idx <= 1 )); then
    printf '%s\n' "${base_lock_file}"
  else
    printf '%s.slot-%s\n' "${base_lock_file}" "${slot_idx}"
  fi
}

acquire_heavy_gate_lock() {
  local repo_root="$1"
  local label="${2:-heavy-gate}"
  local domain="${3:-}"

  if [[ "${REDWHISK_GATE_NO_LOCK:-0}" == "1" ]]; then
    return 0
  fi

  local base_lock_file
  base_lock_file="$(gate_resolve_lock_file "${repo_root}" "${domain}")"
  [[ -n "${base_lock_file}" ]] || return 0

  # 重入保护：同进程已持锁，或父门禁进程持锁并仍存活时直接复用（不消耗第 2 槽，子进程退出也不释放父槽）。
  if (( ${_REDWHISK_GATE_LOCK_OWNED:-0} == 1 )) && [[ "${_REDWHISK_GATE_LOCK_BASE:-}" == "${base_lock_file}" ]]; then
    return 0
  fi
  if [[ "${REDWHISK_HEAVY_GATE_LOCK_HELD:-}" == "${base_lock_file}" && -n "${REDWHISK_HEAVY_GATE_LOCK_OWNER_PID:-}" ]]; then
    if kill -0 "${REDWHISK_HEAVY_GATE_LOCK_OWNER_PID}" 2>/dev/null; then
      _REDWHISK_GATE_LOCK_OWNED=0
      return 0
    fi
  fi

  local max_slots
  max_slots="$(gate_resolve_max_concurrency)"
  mkdir -p "$(dirname "${base_lock_file}")"

  local worktree_name
  worktree_name="$(basename "${repo_root}")"

  local slot_idx=1
  local slot_file=""
  local meta_file=""
  local wait_start=""
  local last_log="0"
  local entered_wait="0"
  local waiter_file=""
  local lock_rc=0

  if command -v python3 >/dev/null 2>&1; then
    while true; do
      slot_file="$(_gate_slot_lock_file "${base_lock_file}" "${slot_idx}")"
      meta_file="${slot_file}.meta"
      exec 9>>"${slot_file}"

      local py_out=""
      set +e
      py_out="$(
        GATE_LOCK_BASE="${base_lock_file}" \
          GATE_LOCK_SLOT="${slot_idx}" \
          GATE_LOCK_MAX_SLOTS="${max_slots}" \
          GATE_LOCK_META="${meta_file}" \
          GATE_LOCK_PID="$$" \
          GATE_LOCK_WORKTREE="${worktree_name}" \
          GATE_LOCK_LABEL="${label}" \
          GATE_LOCK_DOMAIN="${domain:-shared}" \
          GATE_LOCK_HEARTBEAT="${REDWHISK_GATE_LOCK_HEARTBEAT_SECS:-15}" \
          GATE_LOCK_TIMEOUT="${REDWHISK_GATE_LOCK_TIMEOUT_SECS:-300}" \
          GATE_LOCK_ON_TIMEOUT="${REDWHISK_GATE_LOCK_ON_TIMEOUT:-proceed}" \
          GATE_LOCK_WAIT_START="${wait_start}" \
          GATE_LOCK_LAST_LOG="${last_log}" \
          GATE_LOCK_ENTERED_WAIT="${entered_wait}" \
          GATE_LOCK_WAITER_FILE="${waiter_file}" \
          python3 - <<'PY'
import errno
import fcntl
import json
import os
import re
import signal
import subprocess
import sys
import time

LOCK_FD = 9
WAITER_RE = re.compile(r"^(\d+)-(\d+)\.waiter$")
base_lock = os.environ["GATE_LOCK_BASE"]
queue_dir = f"{base_lock}.queue"
current_slot = int(os.environ["GATE_LOCK_SLOT"])
max_slots = int(os.environ["GATE_LOCK_MAX_SLOTS"])
meta_path = os.environ["GATE_LOCK_META"]
my_pid = int(os.environ["GATE_LOCK_PID"])
worktree = os.environ["GATE_LOCK_WORKTREE"]
label = os.environ["GATE_LOCK_LABEL"]
domain = os.environ.get("GATE_LOCK_DOMAIN", "shared")

try:
    heartbeat = max(0.1, float(os.environ.get("GATE_LOCK_HEARTBEAT", "15")))
except ValueError:
    heartbeat = 15.0

try:
    timeout = float(os.environ.get("GATE_LOCK_TIMEOUT", "300"))
except ValueError:
    timeout = 300.0

raw_on_timeout = os.environ.get("GATE_LOCK_ON_TIMEOUT", "proceed").strip().lower()
if raw_on_timeout in ("fail", "proceed"):
    on_timeout = raw_on_timeout
else:
    sys.stderr.write(
        f"==> [heavy-gate-lock] 警告：未知 REDWHISK_GATE_LOCK_ON_TIMEOUT={raw_on_timeout!r}，安全回落为 fail\n"
    )
    sys.stderr.flush()
    on_timeout = "fail"

raw_wait_start = os.environ.get("GATE_LOCK_WAIT_START", "")
wait_start = float(raw_wait_start) if raw_wait_start else None

try:
    last_log = float(os.environ.get("GATE_LOCK_LAST_LOG", "0"))
except ValueError:
    last_log = 0.0

entered_wait = os.environ.get("GATE_LOCK_ENTERED_WAIT", "0") == "1"


def slot_lock_path(idx):
    return base_lock if idx <= 1 else f"{base_lock}.slot-{idx}"


def is_pid_alive(pid):
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def probe_slot_free(idx):
    path = slot_lock_path(idx)
    fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o666)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            if exc.errno in (errno.EACCES, errno.EAGAIN):
                return False
            raise
        try:
            fcntl.flock(fd, fcntl.LOCK_UN)
        except OSError:
            pass
        return True
    finally:
        os.close(fd)


def read_meta_for_slot(idx):
    path = f"{slot_lock_path(idx)}.meta"
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        if isinstance(data, dict):
            return data
    except (OSError, ValueError):
        pass
    return {}


waiter_path = os.environ.get("GATE_LOCK_WAITER_FILE", "").strip()
waiter_name = os.path.basename(waiter_path) if waiter_path else ""
keep_waiter = False


def _on_term(_signum, _frame):
    raise SystemExit(143)


signal.signal(signal.SIGTERM, _on_term)


def read_children_summary(pid):
    if not isinstance(pid, int) or pid <= 0:
        return ""
    try:
        pg = subprocess.run(
            ["pgrep", "-P", str(pid)],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    if pg.returncode == 1:
        return "children=none"
    if pg.returncode != 0:
        return ""
    child_pids = [tok for tok in pg.stdout.split() if tok.isdigit()]
    if not child_pids:
        return "children=none"
    try:
        cp = subprocess.run(
            ["ps", "-o", "comm=,pcpu=", "-p", ",".join(child_pids)],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    entries = []
    for raw_line in cp.stdout.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        parts = line.rsplit(None, 1)
        if len(parts) == 2:
            name = os.path.basename(parts[0].strip()) or parts[0].strip()
            entries.append(f"{name}({parts[1]}%)")
        else:
            name = os.path.basename(line) or line
            entries.append(name)
    if not entries:
        return "children=none"
    if len(entries) > 5:
        shown = ",".join(entries[:5]) + f",+{len(entries) - 5}"
    else:
        shown = ",".join(entries)
    return f"children={shown}"


def read_ps_summary(pid):
    if not isinstance(pid, int) or pid <= 0:
        return ""
    try:
        proc = subprocess.run(
            ["ps", "-o", "state=,pcpu=,etime=", "-p", str(pid)],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    fields = proc.stdout.strip().split()
    if len(fields) >= 3:
        summary = f"ps={fields[0]} {fields[1]}% etime={fields[2]}"
        children = read_children_summary(pid)
        if children:
            summary = f"{summary} {children}"
        return summary
    return ""


def cleanup_and_list_waiters():
    if not os.path.isdir(queue_dir):
        return []
    try:
        names = os.listdir(queue_dir)
    except OSError:
        return []
    alive = []
    for name in names:
        match = WAITER_RE.match(name)
        if not match:
            continue
        epoch_ns = int(match.group(1))
        pid = int(match.group(2))
        if not is_pid_alive(pid):
            try:
                os.unlink(os.path.join(queue_dir, name))
            except OSError:
                pass
            continue
        alive.append((epoch_ns, pid, name))
    alive.sort()
    return alive


def ensure_waiter_registered():
    global waiter_path, waiter_name
    if waiter_path and os.path.exists(waiter_path):
        return
    try:
        os.makedirs(queue_dir, exist_ok=True)
    except OSError:
        return
    ts = time.time_ns()
    for offset in range(100):
        candidate_name = f"{ts + offset}-{my_pid}.waiter"
        candidate_path = os.path.join(queue_dir, candidate_name)
        try:
            fd = os.open(candidate_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o666)
            try:
                os.write(fd, f"{my_pid}\n".encode("ascii"))
            finally:
                os.close(fd)
            waiter_path = candidate_path
            waiter_name = candidate_name
            return
        except FileExistsError:
            continue
        except OSError:
            return


def my_queue_rank(alive_waiters):
    if not waiter_name:
        return None
    for idx, (_ts, _pid, name) in enumerate(alive_waiters):
        if name == waiter_name:
            return idx
    return None


def read_load1m_summary():
    raw_load = os.environ.get("REDWHISK_GATE_LOAD_1M", "").strip()
    if raw_load:
        try:
            val = float(raw_load)
            if val >= 0:
                return f"{val:.2f}"
        except ValueError:
            pass
    try:
        return f"{os.getloadavg()[0]:.2f}"
    except OSError:
        return "unavailable"


def format_slot_holder(idx, now):
    meta = read_meta_for_slot(idx)
    holder_pid = meta.get("pid")
    if holder_pid is not None and not is_pid_alive(holder_pid):
        meta = {}
    holder_wt = meta.get("worktree")
    holder_pid = meta.get("pid")
    holder_label = meta.get("label")
    started_at = meta.get("started_at")
    if holder_wt or holder_pid or holder_label:
        parts = []
        if max_slots > 1:
            parts.append(f"槽位{idx}")
        if holder_pid is not None:
            parts.append(f"pid={holder_pid}")
        if holder_label:
            parts.append(str(holder_label))
        holder_step = meta.get("step")
        if holder_step:
            parts.append(f"step={holder_step}")
        if isinstance(started_at, (int, float)):
            elapsed = max(0, int(now - started_at))
            parts.append(f"已占用 {elapsed}s")
        ps_summary = read_ps_summary(holder_pid)
        if ps_summary:
            parts.append(ps_summary)
        detail = f" ({', '.join(parts)})" if parts else ""
        return f"{holder_wt or 'unknown'}{detail}"
    if max_slots > 1:
        return f"其他重型门禁任务 (槽位{idx})"
    return "其他重型门禁任务"


def format_holders(now):
    holders = []
    for idx in range(1, max_slots + 1):
        if probe_slot_free(idx):
            continue
        holders.append(format_slot_holder(idx, now))
    if holders:
        return "; ".join(holders)
    return "其他重型门禁任务"


def find_free_other_slot():
    for idx in range(1, max_slots + 1):
        if idx == current_slot:
            continue
        if probe_slot_free(idx):
            return idx
    return None


try:
    try:
        while True:
            alive_waiters = cleanup_and_list_waiters()
            if waiter_name:
                rank = my_queue_rank(alive_waiters)
                if rank is None:
                    ensure_waiter_registered()
                    alive_waiters = cleanup_and_list_waiters()
                    rank = my_queue_rank(alive_waiters)
                can_try_lock = rank is None or rank < max_slots
            elif len(alive_waiters) >= max_slots:
                ensure_waiter_registered()
                alive_waiters = cleanup_and_list_waiters()
                rank = my_queue_rank(alive_waiters)
                can_try_lock = rank is None or rank < max_slots
            else:
                can_try_lock = True

            locked = False
            if can_try_lock:
                try:
                    fcntl.flock(LOCK_FD, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    locked = True
                except OSError as exc:
                    if exc.errno not in (errno.EACCES, errno.EAGAIN):
                        raise

            if locked:
                break

            ensure_waiter_registered()
            if wait_start is None:
                wait_start = time.monotonic()

            if can_try_lock:
                free_slot = find_free_other_slot()
                if free_slot is not None:
                    keep_waiter = True
                    sys.stdout.write(f"SWITCH:{free_slot}\n")
                    sys.stdout.write(f"WAIT_START:{wait_start}\n")
                    sys.stdout.write(f"LAST_LOG:{last_log}\n")
                    sys.stdout.write(f"ENTERED_WAIT:{1 if entered_wait else 0}\n")
                    sys.stdout.write(f"WAITER_FILE:{waiter_path}\n")
                    sys.stdout.flush()
                    sys.exit(11)

            entered_wait = True
            now = time.monotonic()
            wall_now = time.time()
            waited = now - wait_start
            if timeout > 0 and waited >= timeout:
                load_note = f", load1m={read_load1m_summary()}"
                if on_timeout == "proceed":
                    sys.stderr.write(
                        f"==> [heavy-gate-lock] 等待重型门禁锁超时（{int(waited)}s，槽位 {max_slots}/{max_slots} 已满{load_note}），当前持锁：{format_holders(wall_now)}；按 REDWHISK_GATE_LOCK_ON_TIMEOUT=proceed 降级为无锁继续执行\n"
                    )
                    sys.stderr.flush()
                    sys.exit(125)
                sys.stderr.write(
                    f"==> [heavy-gate-lock] 等待重型门禁锁超时（{int(waited)}s，槽位 {max_slots}/{max_slots} 已满{load_note}），当前持锁：{format_holders(wall_now)}；可重试或设 REDWHISK_GATE_NO_LOCK=1 绕过锁直跑\n"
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
                    f"==> [heavy-gate-lock] 等待 {format_holders(wall_now)} 释放重型门禁锁...（槽位 {max_slots}/{max_slots} 已满，本任务：{worktree} / {label}，已等待 {int(waited)}s{limit_note}，load1m={read_load1m_summary()}）\n"
                )
                sys.stderr.flush()
                last_log = now
            time.sleep(0.2)

        tmp_meta = f"{meta_path}.{my_pid}.tmp"
        payload = {
            "pid": my_pid,
            "worktree": worktree,
            "label": label,
            "domain": domain,
            "slot": current_slot,
            "max_slots": max_slots,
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

        if entered_wait and wait_start is not None:
            waited = int(time.monotonic() - wait_start)
            sys.stderr.write(
                f"==> [heavy-gate-lock] 已获取重型门禁锁（槽位 {current_slot}/{max_slots}，等待 {waited}s，当前任务：{worktree} / {label}）\n"
            )
            sys.stderr.flush()
    except KeyboardInterrupt:
        sys.exit(130)
finally:
    if not keep_waiter and waiter_path:
        try:
            os.unlink(waiter_path)
        except OSError:
            pass
PY
      )"
      lock_rc=$?
      set -e
      if (( lock_rc == 0 )); then
        break
      elif (( lock_rc == 11 )); then
        exec 9>&-
        local next_slot=""
        local py_line=""
        while IFS= read -r py_line; do
          case "${py_line}" in
            SWITCH:*) next_slot="${py_line#SWITCH:}" ;;
            WAIT_START:*) wait_start="${py_line#WAIT_START:}" ;;
            LAST_LOG:*) last_log="${py_line#LAST_LOG:}" ;;
            ENTERED_WAIT:*) entered_wait="${py_line#ENTERED_WAIT:}" ;;
            WAITER_FILE:*) waiter_file="${py_line#WAITER_FILE:}" ;;
          esac
        done <<< "${py_out}"
        if [[ "${next_slot}" =~ ^[1-9][0-9]*$ ]]; then
          slot_idx="${next_slot}"
        fi
        continue
      elif (( lock_rc == 125 )); then
        exec 9>&-
        if [[ -n "${waiter_file}" ]]; then
          rm -f "${waiter_file}" 2>/dev/null || true
        fi
        _REDWHISK_GATE_LOCK_OWNED=0
        _REDWHISK_GATE_LOCK_BASE=""
        _REDWHISK_GATE_LOCK_FILE=""
        _REDWHISK_GATE_LOCK_META=""
        return 0
      else
        exec 9>&-
        if [[ -n "${waiter_file}" ]]; then
          rm -f "${waiter_file}" 2>/dev/null || true
        fi
        return "${lock_rc}"
      fi
    done
  elif command -v flock >/dev/null 2>&1; then
    local acquired_fallback=0
    local k=1
    while (( k <= max_slots )); do
      slot_file="$(_gate_slot_lock_file "${base_lock_file}" "${k}")"
      meta_file="${slot_file}.meta"
      exec 9>>"${slot_file}"
      if flock -n 9 2>/dev/null; then
        acquired_fallback=1
        break
      fi
      exec 9>&-
      k=$(( k + 1 ))
    done
    if (( acquired_fallback == 0 )); then
      slot_file="${base_lock_file}"
      meta_file="${slot_file}.meta"
      exec 9>>"${slot_file}"
      set +e
      flock -x 9
      lock_rc=$?
      set -e
      if (( lock_rc != 0 )); then
        exec 9>&-
        return "${lock_rc}"
      fi
    fi
  else
    return 0
  fi

  _REDWHISK_GATE_LOCK_OWNED=1
  _REDWHISK_GATE_LOCK_BASE="${base_lock_file}"
  _REDWHISK_GATE_LOCK_FILE="${slot_file}"
  _REDWHISK_GATE_LOCK_META="${meta_file}"
  export REDWHISK_HEAVY_GATE_LOCK_HELD="${base_lock_file}"
  export REDWHISK_HEAVY_GATE_LOCK_OWNER_PID="$$"
  return 0
}

gate_format_loadavg() {
  local raw_load="${REDWHISK_GATE_LOAD_1M:-}"
  if [[ -n "${raw_load}" ]] && [[ "${raw_load}" =~ ^[0-9]+(\.[0-9]+)?$ ]]; then
    printf '%s (override)\n' "${raw_load}"
    return 0
  fi
  if command -v python3 >/dev/null 2>&1; then
    python3 - <<'PY' 2>/dev/null || printf 'unavailable\n'
import os

try:
    l1, l5, l15 = os.getloadavg()
    print(f"{l1:.2f} {l5:.2f} {l15:.2f}")
except OSError:
    print("unavailable")
PY
    return 0
  fi
  printf 'unavailable\n'
}

gate_update_lock_step() {
  local step_name="${1:-}"
  if (( ${_REDWHISK_GATE_LOCK_OWNED:-0} != 1 )); then
    return 0
  fi
  if [[ -z "${_REDWHISK_GATE_LOCK_META:-}" || -z "${step_name}" ]]; then
    return 0
  fi
  if [[ ! -f "${_REDWHISK_GATE_LOCK_META}" ]]; then
    return 0
  fi
  if ! command -v python3 >/dev/null 2>&1; then
    return 0
  fi
  GATE_LOCK_META="${_REDWHISK_GATE_LOCK_META}" \
    GATE_LOCK_PID="$$" \
    GATE_LOCK_STEP="${step_name}" \
    python3 - <<'PY' 2>/dev/null || true
import json
import os
import time

meta_path = os.environ["GATE_LOCK_META"]
my_pid = int(os.environ["GATE_LOCK_PID"])
step_name = os.environ["GATE_LOCK_STEP"]
try:
    with open(meta_path, "r", encoding="utf-8") as fh:
        data = json.load(fh)
    if not isinstance(data, dict) or data.get("pid") != my_pid:
        raise SystemExit(0)
    data["step"] = step_name
    data["step_updated_at"] = int(time.time())
    tmp_meta = f"{meta_path}.{my_pid}.tmp"
    with open(tmp_meta, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False)
    os.replace(tmp_meta, meta_path)
except (OSError, ValueError):
    tmp_meta = f"{meta_path}.{my_pid}.tmp"
    try:
        os.unlink(tmp_meta)
    except OSError:
        pass
PY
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
  _REDWHISK_GATE_LOCK_BASE=""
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

run_with_cargo_gate_priority() {
  local jobs
  jobs="$(gate_resolve_cargo_build_jobs)"
  if [[ -n "${jobs}" ]]; then
    run_with_gate_priority env "CARGO_BUILD_JOBS=${jobs}" "$@"
  else
    run_with_gate_priority "$@"
  fi
}

_gate_resolve_pressure_limit() {
  local repo_root="${1:-$(pwd)}"
  local kind="$2"
  local ncpu max_slots single_lock="" fe_lock="" rust_lock=""
  ncpu="$(gate_resolve_cpu_count)"
  max_slots="$(gate_resolve_max_concurrency)"
  if [[ -n "${REDWHISK_GATE_LOCK_FILE:-}" || "${REDWHISK_GATE_LOCK_SCOPE:-}" == "shared" ]]; then
    single_lock="$(gate_resolve_lock_file "${repo_root}")"
  else
    fe_lock="$(gate_resolve_lock_file "${repo_root}" "frontend")"
    rust_lock="$(gate_resolve_lock_file "${repo_root}" "rust")"
  fi

  GATE_PRESSURE_KIND="${kind}" \
    GATE_PRESSURE_NCPU="${ncpu}" \
    GATE_PRESSURE_MAX_SLOTS="${max_slots}" \
    GATE_PRESSURE_SINGLE_LOCK="${single_lock}" \
    GATE_PRESSURE_FE_LOCK="${fe_lock}" \
    GATE_PRESSURE_RUST_LOCK="${rust_lock}" \
    python3 - <<'PY'
import errno
import fcntl
import os

kind = os.environ.get("GATE_PRESSURE_KIND", "vitest")
ncpu = int(os.environ.get("GATE_PRESSURE_NCPU", "4"))
max_slots = int(os.environ.get("GATE_PRESSURE_MAX_SLOTS", "1"))

raw_load = os.environ.get("REDWHISK_GATE_LOAD_1M", "").strip()
if raw_load:
    try:
        load_1m = float(raw_load)
    except ValueError:
        load_1m = 0.0
else:
    try:
        load_1m = os.getloadavg()[0]
    except OSError:
        load_1m = 0.0

raw_slots = os.environ.get("REDWHISK_GATE_ACTIVE_SLOTS", "").strip()
if raw_slots:
    try:
        active_slots = int(raw_slots)
    except ValueError:
        active_slots = 0
else:
    bases = [
        p
        for p in (
            os.environ.get("GATE_PRESSURE_SINGLE_LOCK", ""),
            os.environ.get("GATE_PRESSURE_FE_LOCK", ""),
            os.environ.get("GATE_PRESSURE_RUST_LOCK", ""),
        )
        if p
    ]
    active_slots = 0
    for base in bases:
        for idx in range(1, max_slots + 1):
            path = base if idx <= 1 else f"{base}.slot-{idx}"
            if not os.path.exists(path):
                continue
            try:
                fd = os.open(path, os.O_RDONLY)
            except OSError:
                continue
            try:
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except OSError as exc:
                    if exc.errno in (errno.EACCES, errno.EAGAIN):
                        active_slots += 1
                    continue
                try:
                    fcntl.flock(fd, fcntl.LOCK_UN)
                except OSError:
                    pass
            finally:
                os.close(fd)

if load_1m >= ncpu * 2:
    print("1")
elif load_1m >= ncpu or active_slots >= 2:
    print("1" if ncpu <= 4 else "2")
elif kind == "cargo":
    print("2" if ncpu <= 4 else "4")
PY
}

gate_resolve_vitest_max_workers() {
  local repo_root="${1:-$(pwd)}"
  if [[ -n "${VITEST_MAX_WORKERS:-}" || -n "${REDWHISK_VITEST_MAX_WORKERS:-}" ]]; then
    return 0
  fi
  if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
    return 0
  fi
  if ! command -v python3 >/dev/null 2>&1; then
    return 0
  fi

  _gate_resolve_pressure_limit "${repo_root}" "vitest"
}

gate_resolve_chrome_timeout_scale() {
  if [[ -n "${CHROME_MEASUREMENT_TIMEOUT_SCALE:-}" ]]; then
    return 0
  fi
  if ! command -v python3 >/dev/null 2>&1; then
    return 0
  fi

  local ncpu
  ncpu="$(gate_resolve_cpu_count)"
  GATE_SCALE_NCPU="${ncpu}" python3 - <<'PY'
import os

ncpu = int(os.environ.get("GATE_SCALE_NCPU", "4"))
raw_load = os.environ.get("REDWHISK_GATE_LOAD_1M", "").strip()
if raw_load:
    try:
        load_1m = float(raw_load)
    except ValueError:
        load_1m = 0.0
else:
    try:
        load_1m = os.getloadavg()[0]
    except OSError:
        load_1m = 0.0

if load_1m >= ncpu * 2:
    print("2")
elif load_1m >= ncpu:
    print("1.5")
PY
}

gate_resolve_cargo_test_threads() {
  local repo_root="${1:-$(pwd)}"
  local raw="${REDWHISK_CARGO_TEST_THREADS:-}"
  if [[ "${raw}" =~ ^[1-9][0-9]*$ ]]; then
    printf '%s\n' "${raw}"
    return 0
  fi
  if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
    printf '4\n'
    return 0
  fi
  if ! command -v python3 >/dev/null 2>&1; then
    printf '4\n'
    return 0
  fi

  local resolved
  resolved="$(_gate_resolve_pressure_limit "${repo_root}" "cargo")"
  if [[ "${resolved}" =~ ^[1-9][0-9]*$ ]]; then
    printf '%s\n' "${resolved}"
  else
    printf '4\n'
  fi
}

gate_is_high_load() {
  if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
    return 1
  fi
  if ! command -v python3 >/dev/null 2>&1; then
    return 1
  fi
  local ncpu
  ncpu="$(gate_resolve_cpu_count)"
  GATE_HIGH_LOAD_NCPU="${ncpu}" python3 - <<'PY'
import os
import sys

ncpu = int(os.environ.get("GATE_HIGH_LOAD_NCPU", "4"))
raw_load = os.environ.get("REDWHISK_GATE_LOAD_1M", "").strip()
if raw_load:
    try:
        load_1m = float(raw_load)
    except ValueError:
        load_1m = 0.0
else:
    try:
        load_1m = os.getloadavg()[0]
    except OSError:
        load_1m = 0.0

sys.exit(0 if load_1m >= ncpu * 2 else 1)
PY
}

gate_check_load_pressure() {
  local _repo_root="${1:-$(pwd)}"
  local label="${2:-gate}"
  if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
    return 0
  fi
  if ! command -v python3 >/dev/null 2>&1; then
    return 0
  fi
  local ncpu
  ncpu="$(gate_resolve_cpu_count)"
  GATE_LOAD_CHECK_NCPU="${ncpu}" \
    GATE_LOAD_CHECK_LABEL="${label}" \
    python3 - <<'PY'
import os
import sys

ncpu = int(os.environ.get("GATE_LOAD_CHECK_NCPU", "4"))
label = os.environ.get("GATE_LOAD_CHECK_LABEL", "gate")
raw_mult = os.environ.get("REDWHISK_GATE_OVERLOAD_MULTIPLIER", "4").strip()
try:
    multiplier = float(raw_mult)
    if multiplier <= 0:
        multiplier = 4.0
except ValueError:
    multiplier = 4.0

raw_load = os.environ.get("REDWHISK_GATE_LOAD_1M", "").strip()
if raw_load:
    try:
        load_1m = float(raw_load)
    except ValueError:
        load_1m = 0.0
else:
    try:
        load_1m = os.getloadavg()[0]
    except OSError:
        load_1m = 0.0

threshold = ncpu * multiplier
if load_1m < threshold:
    raise SystemExit(0)

abort_on_overload = os.environ.get("REDWHISK_GATE_ABORT_ON_OVERLOAD", "0").strip() == "1"
if abort_on_overload:
    sys.stderr.write(
        f"==> [gate-load] 宿主机过载熔断（{label}）：load1m={load_1m:.2f} >= {multiplier:g}×CPU({ncpu})={threshold:.1f}；请等待负载回落或设 REDWHISK_GATE_ABORT_ON_OVERLOAD=0 继续执行\n"
    )
    sys.stderr.flush()
    raise SystemExit(75)

sys.stderr.write(
    f"==> [gate-load] 高负载告警（{label}）：load1m={load_1m:.2f} >= {multiplier:g}×CPU({ncpu})={threshold:.1f}，已自动降档并发并放宽测试超时（如需快速熔断可设 REDWHISK_GATE_ABORT_ON_OVERLOAD=1）\n"
)
sys.stderr.flush()
PY
}

gate_resolve_vitest_timeout_ms() {
  local raw_override="${VITEST_TEST_TIMEOUT_MS:-${REDWHISK_VITEST_TEST_TIMEOUT_MS:-}}"
  if [[ -n "${raw_override}" && "${raw_override}" =~ ^[1-9][0-9]*$ ]] && (( raw_override >= 1000 )); then
    printf '%s\n' "${raw_override}"
    return 0
  fi
  if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
    printf '15000\n'
    return 0
  fi
  if ! command -v python3 >/dev/null 2>&1; then
    printf '15000\n'
    return 0
  fi
  local ncpu
  ncpu="$(gate_resolve_cpu_count)"
  GATE_TIMEOUT_NCPU="${ncpu}" python3 - <<'PY'
import os

ncpu = int(os.environ.get("GATE_TIMEOUT_NCPU", "4"))
raw_load = os.environ.get("REDWHISK_GATE_LOAD_1M", "").strip()
if raw_load:
    try:
        load_1m = float(raw_load)
    except ValueError:
        load_1m = 0.0
else:
    try:
        load_1m = os.getloadavg()[0]
    except OSError:
        load_1m = 0.0

if load_1m >= ncpu * 2:
    print("30000")
elif load_1m >= ncpu:
    print("22500")
else:
    print("15000")
PY
}

run_with_vitest_gate_priority() {
  local repo_root="$1"
  shift
  gate_check_load_pressure "${repo_root}" "vitest"
  local workers
  workers="$(gate_resolve_vitest_max_workers "${repo_root}")"
  if [[ -n "${workers}" ]]; then
    run_with_gate_priority env "VITEST_MAX_WORKERS=${workers}" "$@"
  else
    run_with_gate_priority "$@"
  fi
}

gate_runtime_usage() {
  cat <<'USAGE'
用法:
  gate-runtime.sh --status [repo_root]   查看跨 worktree 重型门禁多槽信号量当前占用态与宿主负载
  gate-runtime.sh -h | --help            显示帮助信息

常用环境变量:
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=<n>    等锁上限秒数（默认 300，设 0 无限等待）
  REDWHISK_GATE_LOCK_ON_TIMEOUT=<mode>   等锁超时策略：proceed（默认，降级无锁继续）或 fail（退出 124）

作为库使用时请执行：source scripts/gate-runtime.sh
USAGE
}

gate_print_status() {
  local repo_root="${1:-$(pwd)}"
  local ncpu max_slots build_jobs
  ncpu="$(gate_resolve_cpu_count)"
  max_slots="$(gate_resolve_max_concurrency)"
  build_jobs="$(gate_resolve_cargo_build_jobs)"
  if [[ -z "${build_jobs}" ]]; then
    build_jobs="unlimited"
  fi

  local status_mode="domains"
  local single_lock=""
  local fe_lock=""
  local rust_lock=""
  if [[ -n "${REDWHISK_GATE_LOCK_FILE:-}" || "${REDWHISK_GATE_LOCK_SCOPE:-}" == "shared" ]]; then
    status_mode="single"
    single_lock="$(gate_resolve_lock_file "${repo_root}")"
  else
    fe_lock="$(gate_resolve_lock_file "${repo_root}" "frontend")"
    rust_lock="$(gate_resolve_lock_file "${repo_root}" "rust")"
  fi

  if ! command -v python3 >/dev/null 2>&1; then
    if [[ "${status_mode}" == "single" ]]; then
      printf '槽位上限：%s | CPU：%s | CARGO_BUILD_JOBS：%s | 锁文件：%s\n' \
        "${max_slots}" "${ncpu}" "${build_jobs}" "${single_lock:-UNSET}"
    else
      printf '槽位上限：%s | CPU：%s | CARGO_BUILD_JOBS：%s | [frontend] 锁文件：%s | [rust] 锁文件：%s\n' \
        "${max_slots}" "${ncpu}" "${build_jobs}" "${fe_lock:-UNSET}" "${rust_lock:-UNSET}"
    fi
    return 0
  fi

  GATE_STATUS_MODE="${status_mode}" \
    GATE_STATUS_LOCK="${single_lock}" \
    GATE_STATUS_FE_LOCK="${fe_lock}" \
    GATE_STATUS_RUST_LOCK="${rust_lock}" \
    GATE_STATUS_MAX_SLOTS="${max_slots}" \
    GATE_STATUS_NCPU="${ncpu}" \
    GATE_STATUS_BUILD_JOBS="${build_jobs}" \
    python3 - <<'PY'
import errno
import fcntl
import json
import os
import subprocess
import time

status_mode = os.environ.get("GATE_STATUS_MODE", "single")
single_lock = os.environ.get("GATE_STATUS_LOCK", "")
fe_lock = os.environ.get("GATE_STATUS_FE_LOCK", "")
rust_lock = os.environ.get("GATE_STATUS_RUST_LOCK", "")
max_slots = int(os.environ.get("GATE_STATUS_MAX_SLOTS", "2"))
ncpu = os.environ.get("GATE_STATUS_NCPU", "?")
build_jobs = os.environ.get("GATE_STATUS_BUILD_JOBS", "unlimited")

l1_val = None
raw_load = os.environ.get("REDWHISK_GATE_LOAD_1M", "").strip()
if raw_load:
    try:
        parsed_load = float(raw_load)
        if parsed_load >= 0:
            l1_val = parsed_load
    except ValueError:
        l1_val = None

if l1_val is not None:
    load_str = f"{l1_val:.2f} (override)"
else:
    try:
        l1, l5, l15 = os.getloadavg()
        l1_val = l1
        load_str = f"{l1:.2f} {l5:.2f} {l15:.2f}"
    except OSError:
        load_str = "unavailable"

print(
    f"槽位上限：{max_slots} | CPU：{ncpu} | CARGO_BUILD_JOBS：{build_jobs} | load average：{load_str}"
)


def slot_lock_path(base_lock, idx):
    return base_lock if idx <= 1 else f"{base_lock}.slot-{idx}"


def is_pid_alive(pid):
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def probe_slot_locked(base_lock, idx):
    path = slot_lock_path(base_lock, idx)
    if not os.path.exists(path):
        return False
    fd = os.open(path, os.O_RDONLY)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            if exc.errno in (errno.EACCES, errno.EAGAIN):
                return True
            raise
        try:
            fcntl.flock(fd, fcntl.LOCK_UN)
        except OSError:
            pass
        return False
    finally:
        os.close(fd)


def read_children_summary(pid):
    if not isinstance(pid, int) or pid <= 0:
        return ""
    try:
        pg = subprocess.run(
            ["pgrep", "-P", str(pid)],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    if pg.returncode == 1:
        return "children=none"
    if pg.returncode != 0:
        return ""
    child_pids = [tok for tok in pg.stdout.split() if tok.isdigit()]
    if not child_pids:
        return "children=none"
    try:
        cp = subprocess.run(
            ["ps", "-o", "comm=,pcpu=", "-p", ",".join(child_pids)],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    entries = []
    for raw_line in cp.stdout.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        parts = line.rsplit(None, 1)
        if len(parts) == 2:
            name = os.path.basename(parts[0].strip()) or parts[0].strip()
            entries.append(f"{name}({parts[1]}%)")
        else:
            name = os.path.basename(line) or line
            entries.append(name)
    if not entries:
        return "children=none"
    if len(entries) > 5:
        shown = ",".join(entries[:5]) + f",+{len(entries) - 5}"
    else:
        shown = ",".join(entries)
    return f"children={shown}"


def read_ps_summary(pid):
    if not isinstance(pid, int) or pid <= 0:
        return ""
    try:
        proc = subprocess.run(
            ["ps", "-o", "state=,pcpu=,etime=", "-p", str(pid)],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    fields = proc.stdout.strip().split()
    if len(fields) >= 3:
        summary = f"ps={fields[0]} {fields[1]}% etime={fields[2]}"
        children = read_children_summary(pid)
        if children:
            summary = f"{summary} {children}"
        return summary
    return ""


def print_pool_status(prefix, base_lock, now):
    header_prefix = f"[{prefix}] " if prefix else ""
    print(f"{header_prefix}锁文件基准：{base_lock or '（非 Git 仓库或未配置）'}")
    if not base_lock:
        return
    for idx in range(1, max_slots + 1):
        locked = probe_slot_locked(base_lock, idx)
        if not locked:
            print(f"  槽位 {idx}：空闲")
            continue
        meta_path = f"{slot_lock_path(base_lock, idx)}.meta"
        meta = {}
        try:
            with open(meta_path, "r", encoding="utf-8") as fh:
                data = json.load(fh)
            if isinstance(data, dict):
                meta = data
        except (OSError, ValueError):
            pass
        pid = meta.get("pid")
        if pid is not None and not is_pid_alive(pid):
            meta = {}
            pid = None
        wt = meta.get("worktree") or "unknown"
        label = meta.get("label") or ""
        step = meta.get("step") or ""
        started = meta.get("started_at")
        parts = []
        if pid is not None:
            parts.append(f"pid={pid}")
        if label:
            parts.append(str(label))
        if step:
            parts.append(f"step={step}")
        if isinstance(started, (int, float)):
            parts.append(f"已占用 {max(0, int(now - started))}s")
        ps_summary = read_ps_summary(pid)
        if ps_summary:
            parts.append(ps_summary)
        detail = f" ({', '.join(parts)})" if parts else ""
        print(f"  槽位 {idx}：占用 - {wt}{detail}")


now = time.time()
if status_mode == "single":
    print_pool_status("", single_lock, now)
else:
    print_pool_status("frontend", fe_lock, now)
    print_pool_status("rust", rust_lock, now)

try:
    ncpu_int = int(ncpu)
except (TypeError, ValueError):
    ncpu_int = None
if l1_val is not None and ncpu_int is not None and ncpu_int > 0 and l1_val >= ncpu_int * 1.5:
    print(
        f"提示：当前宿主负载较高（1m load {l1_val:.2f} >= 1.5×CPU {ncpu_int}），"
        "建议显式附加 VITEST_MAX_WORKERS=1 或等待重型门禁槽位释放后再跑全量测试。"
    )
PY
}

if [[ "${BASH_SOURCE[0]:-$0}" == "$0" ]]; then
  set -euo pipefail
  case "${1:-}" in
    --status)
      shift
      if [[ $# -gt 1 || "${1:-}" == -* ]]; then
        gate_runtime_usage >&2
        exit 2
      fi
      gate_print_status "${1:-$(pwd)}"
      ;;
    -h|--help)
      gate_runtime_usage
      ;;
    *)
      gate_runtime_usage >&2
      exit 2
      ;;
  esac
fi
