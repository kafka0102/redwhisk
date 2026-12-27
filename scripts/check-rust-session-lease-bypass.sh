#!/usr/bin/env bash
# 拦截 src-tauri/src 生产代码中绕过 Worktree 租约释放的裸 SQL：
# 在白名单仓库方法之外，禁止新增直接将 agent_sessions 标为 del = 1 或 status = 'closed' 的 UPDATE 语句。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${RSL_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"
MODE="working"
FROM_REF=""

usage() {
  cat <<'USAGE'
用法:
  check-rust-session-lease-bypass.sh              检查相对 HEAD 的未提交改动
  check-rust-session-lease-bypass.sh --cached     检查暂存区改动（pre-commit 用）
  check-rust-session-lease-bypass.sh --from <ref> 检查 <ref>..HEAD 的改动
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --cached)
      MODE="cached"
      shift
      ;;
    --from)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "缺少 --from 的 ref" >&2
        usage >&2
        exit 2
      fi
      MODE="from"
      FROM_REF="$2"
      shift 2
      ;;
    --from=*)
      MODE="from"
      FROM_REF="${1#*=}"
      if [[ -z "${FROM_REF}" ]]; then
        echo "缺少 --from 的 ref" >&2
        usage >&2
        exit 2
      fi
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "未知参数：$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

cd "$REPO_ROOT"
export RSL_MODE="$MODE"
export RSL_FROM_REF="$FROM_REF"
export PYTHONDONTWRITEBYTECODE=1
export PYTHONPATH="${SCRIPT_DIR}/lib${PYTHONPATH:+:${PYTHONPATH}}"

python3 - <<'PY'
from __future__ import annotations

import os
import re
import subprocess
import sys

from rust_source_scan import (
    analyze_rust_structure,
    extract_string_literals_with_lines,
    is_test_file,
)

root = os.getcwd()
mode = os.environ.get("RSL_MODE", "working")
from_ref = os.environ.get("RSL_FROM_REF", "")

ALLOWED_METHODS = {
    ("src-tauri/src/db/agent_session_repository.rs", "soft_delete_in_transaction"),
    ("src-tauri/src/db/agent_session_repository.rs", "mark_completed_in_transaction"),
    ("src-tauri/src/db/agent_session_repository.rs", "mark_terminated_in_transaction"),
    ("src-tauri/src/db/agent_session_repository.rs", "mark_terminated_without_fetch_in_transaction"),
    ("src-tauri/src/db/agent_session_repository.rs", "prune_completed_over_limit"),
    ("src-tauri/src/db/agent_session_repository.rs", "prune_broken_structured_standalone_sessions"),
    ("src-tauri/src/db/issue_stage_repository.rs", "close_non_closed_session_in_transaction"),
}

AGENT_SESSION_DB_FILE_RE = re.compile(r"^src-tauri/src/db/agent_session[^/]*\.rs$")
LEASE_RELEASE_CALL_RE = re.compile(
    r"\b(?:release_lease_for_session_in_transaction|release_pruned_leases)\s*\("
)
UPDATE_SESSION_RE = re.compile(r"\bUPDATE\s+agent_sessions\b", re.IGNORECASE)
BYPASS_ASSIGN_RE = re.compile(r"\bdel\s*=\s*1\b|\bstatus\s*=\s*'closed'", re.IGNORECASE)


def collect_added_lines():
    added = {}
    if mode == "from":
        diff_cmd = ["git", "diff", "-U0", f"{from_ref}...HEAD", "--", "src-tauri/src"]
    elif mode == "cached":
        diff_cmd = ["git", "diff", "--cached", "-U0", "--", "src-tauri/src"]
    else:
        diff_cmd = ["git", "diff", "-U0", "HEAD", "--", "src-tauri/src"]
    diff = subprocess.check_output(diff_cmd, text=True, errors="replace")
    cur_path = None
    line_no = 0
    for raw in diff.splitlines():
        if raw.startswith("+++ b/"):
            cur_path = raw[6:]
            continue
        if raw.startswith("@@"):
            m = re.search(r"\+(\d+)", raw)
            line_no = int(m.group(1)) if m else 0
            continue
        if cur_path is None or not cur_path.endswith(".rs") or is_test_file(cur_path):
            continue
        if raw.startswith("+") and not raw.startswith("+++"):
            added.setdefault(cur_path, set()).add(line_no)
            line_no += 1
        elif not raw.startswith("-"):
            line_no += 1

    if mode == "working":
        untracked = subprocess.check_output(
            ["git", "ls-files", "--others", "--exclude-standard", "--", "src-tauri/src"],
            text=True,
            errors="replace",
        )
        for rel in untracked.splitlines():
            if not rel.endswith(".rs") or is_test_file(rel):
                continue
            full = os.path.join(root, rel)
            if os.path.isfile(full):
                with open(full, encoding="utf-8", errors="replace") as f:
                    count = sum(1 for _ in f)
                added[rel] = set(range(1, count + 1))
    return added


def read_source(rel_path: str) -> str | None:
    if mode in ("from", "cached"):
        spec = f"HEAD:{rel_path}" if mode == "from" else f":{rel_path}"
        try:
            return subprocess.check_output(
                ["git", "show", spec],
                text=True,
                errors="replace",
                stderr=subprocess.DEVNULL,
            )
        except subprocess.CalledProcessError:
            return None
    full = os.path.join(root, rel_path)
    if not os.path.isfile(full):
        return None
    with open(full, encoding="utf-8", errors="replace") as f:
        return f.read()


def enclosing_fn_for_line(info, target_line: int) -> tuple[str | None, tuple[int, int] | None]:
    import bisect

    if not info.line_starts:
        return None, None
    best_span = None
    best_name = None
    best_range = None
    for start, end, name in info.fn_ranges:
        if bisect.bisect_right(info.line_starts, start) <= target_line <= bisect.bisect_right(info.line_starts, max(start, end - 1)):
            span = end - start
            if best_span is None or span < best_span:
                best_span = span
                best_name = name
                best_range = (start, end)
    return best_name, best_range


def body_calls_lease_release(body: str) -> bool:
    for match in LEASE_RELEASE_CALL_RE.finditer(body):
        prefix = body[: match.start()].rstrip()
        if re.search(r"\bfn$", prefix):
            continue
        return True
    return False


def scan_file(rel_path: str, text: str, added_lines: set[int]) -> list[str]:
    info = analyze_rust_structure(text)
    violations = []
    for start_line, literal in extract_string_literals_with_lines(text):
        end_line = start_line + literal.count("\n")
        span = set(range(start_line, end_line + 1))
        if not (span & added_lines):
            continue
        if span & info.cfg_test_lines:
            continue
        if not (UPDATE_SESSION_RE.search(literal) and BYPASS_ASSIGN_RE.search(literal)):
            continue
        fn_name, fn_range = enclosing_fn_for_line(info, start_line)
        if (rel_path, fn_name) in ALLOWED_METHODS:
            continue
        if (
            fn_range is not None
            and AGENT_SESSION_DB_FILE_RE.match(rel_path)
            and body_calls_lease_release(info.prod_text[fn_range[0] : fn_range[1]])
        ):
            continue
        fn_label = fn_name or "<module>"
        violations.append(
            f"  {rel_path}:{start_line} (fn {fn_label}): 禁止在白名单仓库方法之外直接 UPDATE agent_sessions 设置 del = 1 或 status = 'closed'"
        )
    return violations


added_map = collect_added_lines()
all_violations = []
for rel_path, lines_set in sorted(added_map.items()):
    if not lines_set:
        continue
    src = read_source(rel_path)
    if src is None:
        continue
    all_violations.extend(scan_file(rel_path, src, lines_set))

if all_violations:
    print("检测到绕过 Worktree 租约释放的 agent_sessions 状态/软删更新：")
    for item in all_violations:
        print(item)
    sys.exit(1)

print("Rust 会话租约一致性检查通过。")
PY