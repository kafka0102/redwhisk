#!/usr/bin/env bash
# 拦截 src-tauri/src 生产代码中绕过 Worktree 租约释放的裸 SQL：
# 在白名单仓库方法之外，禁止新增直接将 agent_sessions 标为 del = 1 或 status = 'closed' 的 UPDATE 语句。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${RSL_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"
FROM_REF=""

usage() {
  cat <<'USAGE'
用法:
  check-rust-session-lease-bypass.sh              检查相对 HEAD 的未提交改动
  check-rust-session-lease-bypass.sh --from <ref> 检查 <ref>..HEAD 的改动
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --from)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "缺少 --from 的 ref" >&2
        usage >&2
        exit 2
      fi
      FROM_REF="$2"
      shift 2
      ;;
    --from=*)
      FROM_REF="${1#--from=}"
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
export RSL_FROM_REF="$FROM_REF"
python3 - <<'PY'
import os
import re
import subprocess
import sys

root = os.getcwd()
from_ref = os.environ.get("RSL_FROM_REF", "")

ALLOWED_METHODS = {
    ("src-tauri/src/db/agent_session_repository.rs", "soft_delete_in_transaction"),
    ("src-tauri/src/db/agent_session_repository.rs", "mark_completed_in_transaction"),
    ("src-tauri/src/db/agent_session_repository.rs", "mark_terminated_in_transaction"),
    ("src-tauri/src/db/agent_session_repository.rs", "mark_terminated_without_fetch_in_transaction"),
    # 存量待收口批量裁剪路径（变更这些方法本身外，严禁在别处新增同类裸 UPDATE）
    ("src-tauri/src/db/agent_session_repository.rs", "prune_completed_over_limit"),
    ("src-tauri/src/db/agent_session_repository.rs", "prune_broken_structured_standalone_sessions"),
    ("src-tauri/src/db/issue_stage_repository.rs", "close_non_closed_session_in_transaction"),
}

UPDATE_SESSION_RE = re.compile(r"\bUPDATE\s+agent_sessions\b", re.IGNORECASE)
BYPASS_ASSIGN_RE = re.compile(r"\bdel\s*=\s*1\b|\bstatus\s*=\s*'closed'", re.IGNORECASE)
FN_DEF_RE = re.compile(
    r"^\s*(?:pub(?:\s*\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\b"
)


def is_test_file(rel_path: str) -> bool:
    parts = rel_path.replace("\\", "/").split("/")
    name = parts[-1]
    if any(
        part in ("tests", "test_support") or part.endswith("_tests")
        for part in parts[:-1]
    ):
        return True
    return (
        name in ("tests.rs", "test.rs", "test_support.rs")
        or name.startswith("tests_")
        or name.endswith(("_tests.rs", "_test.rs", "_test_support.rs"))
    )


def collect_added_lines():
    added = {}
    diff_cmd = (
        ["git", "diff", "-U0", f"{from_ref}...HEAD", "--", "src-tauri/src"]
        if from_ref
        else ["git", "diff", "-U0", "HEAD", "--", "src-tauri/src"]
    )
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

    if not from_ref:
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
    if from_ref:
        try:
            return subprocess.check_output(
                ["git", "show", f"HEAD:{rel_path}"],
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


def scan_file(rel_path: str, text: str, added_lines: set[int]) -> list[str]:
    violations = []
    lines = text.splitlines()
    brace_depth = 0
    cfg_test_pending = False
    cfg_test_depth = None
    fn_stack: list[tuple[int, str]] = []
    pending_fn_name: str | None = None
    pending_fn_decl_depth: int | None = None

    in_block_comment = False
    in_string = False
    string_start_line = 0
    string_buf: list[str] = []
    string_fn_name: str | None = None
    raw_hashes: int | None = None

    for idx, line in enumerate(lines, start=1):
        stripped = line.strip()
        if not in_string and not in_block_comment:
            if cfg_test_depth is None:
                if re.match(r"^#\s*\[\s*cfg\s*\(\s*test\s*\)\s*\]", stripped):
                    cfg_test_pending = True
                if pending_fn_name is None:
                    m_fn = FN_DEF_RE.match(line)
                    if m_fn:
                        pending_fn_name = m_fn.group(1)
                        pending_fn_decl_depth = brace_depth

        i = 0
        n = len(line)
        while i < n:
            ch = line[i]
            nxt = line[i + 1] if i + 1 < n else ""

            if in_block_comment:
                if ch == "*" and nxt == "/":
                    in_block_comment = False
                    i += 2
                    continue
                i += 1
                continue

            if in_string:
                if raw_hashes is not None:
                    if ch == '"' and line[i + 1 : i + 1 + raw_hashes] == "#" * raw_hashes:
                        in_string = False
                        literal = "".join(string_buf)
                        end_line = idx
                        if cfg_test_depth is None:
                            if UPDATE_SESSION_RE.search(literal) and BYPASS_ASSIGN_RE.search(literal):
                                span = set(range(string_start_line, end_line + 1))
                                if span & added_lines:
                                    if (rel_path, string_fn_name) not in ALLOWED_METHODS:
                                        fn_label = string_fn_name or "<module>"
                                        violations.append(
                                            f"  {rel_path}:{string_start_line} (fn {fn_label}): 禁止在白名单仓库方法之外直接 UPDATE agent_sessions 设置 del = 1 或 status = 'closed'"
                                        )
                        string_buf.clear()
                        closing_len = 1 + raw_hashes
                        raw_hashes = None
                        i += closing_len
                        continue
                    string_buf.append(ch)
                    i += 1
                    continue
                else:
                    if ch == "\\" and i + 1 < n:
                        string_buf.append(line[i : i + 2])
                        i += 2
                        continue
                    if ch == '"':
                        in_string = False
                        literal = "".join(string_buf)
                        end_line = idx
                        if cfg_test_depth is None:
                            if UPDATE_SESSION_RE.search(literal) and BYPASS_ASSIGN_RE.search(literal):
                                span = set(range(string_start_line, end_line + 1))
                                if span & added_lines:
                                    if (rel_path, string_fn_name) not in ALLOWED_METHODS:
                                        fn_label = string_fn_name or "<module>"
                                        violations.append(
                                            f"  {rel_path}:{string_start_line} (fn {fn_label}): 禁止在白名单仓库方法之外直接 UPDATE agent_sessions 设置 del = 1 或 status = 'closed'"
                                        )
                        string_buf.clear()
                        i += 1
                        continue
                    string_buf.append(ch)
                    i += 1
                    continue

            if ch == "/" and nxt == "/":
                break
            if ch == "/" and nxt == "*":
                in_block_comment = True
                i += 2
                continue

            if ch == "r":
                j = i + 1
                while j < n and line[j] == "#":
                    j += 1
                if j < n and line[j] == '"' and (i == 0 or not (line[i - 1].isalnum() or line[i - 1] == "_")):
                    in_string = True
                    raw_hashes = j - (i + 1)
                    string_start_line = idx
                    string_fn_name = fn_stack[-1][1] if fn_stack else None
                    string_buf.clear()
                    i = j + 1
                    continue

            if ch == '"':
                in_string = True
                raw_hashes = None
                string_start_line = idx
                string_fn_name = fn_stack[-1][1] if fn_stack else None
                string_buf.clear()
                i += 1
                continue

            if ch == "{":
                brace_depth += 1
                if cfg_test_pending and cfg_test_depth is None:
                    cfg_test_depth = brace_depth
                    cfg_test_pending = False
                if pending_fn_name is not None and pending_fn_decl_depth is not None:
                    if brace_depth == pending_fn_decl_depth + 1:
                        fn_stack.append((brace_depth, pending_fn_name))
                    pending_fn_name = None
                    pending_fn_decl_depth = None
            elif ch == "}":
                while fn_stack and fn_stack[-1][0] >= brace_depth:
                    fn_stack.pop()
                if cfg_test_depth is not None and brace_depth <= cfg_test_depth:
                    cfg_test_depth = None
                brace_depth = max(0, brace_depth - 1)
            elif ch == ";":
                if pending_fn_name is not None and brace_depth == (pending_fn_decl_depth or 0):
                    pending_fn_name = None
                    pending_fn_decl_depth = None
                if cfg_test_pending and cfg_test_depth is None:
                    cfg_test_pending = False

            i += 1

        if in_string:
            string_buf.append("\n")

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
