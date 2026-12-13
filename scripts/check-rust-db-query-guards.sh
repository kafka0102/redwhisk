#!/usr/bin/env bash
# 拦截 Rust 生产代码两类高频数据查询隐患：
# 1. 新增 SELECT ... FROM projects 查询漏过滤 removed_at IS NULL（允许 // allow-removed-projects: 显式豁免）；
# 2. src-tauri/src/db/**/*.rs 新增对 decode_*() 或 serde_json::from_str() 调用 .unwrap_or_default() 静默吞错。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${RDG_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"
MODE="working"
FROM_REF=""

usage() {
  cat <<'USAGE'
用法:
  check-rust-db-query-guards.sh              检查相对 HEAD 的未提交改动
  check-rust-db-query-guards.sh --cached     检查暂存区改动（pre-commit 用）
  check-rust-db-query-guards.sh --from <ref> 检查 <ref>..HEAD 的改动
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
export RDG_MODE="$MODE"
export RDG_FROM_REF="$FROM_REF"

python3 - <<'PY'
import os
import re
import subprocess
import sys

root = os.getcwd()
mode = os.environ["RDG_MODE"]
from_ref = os.environ.get("RDG_FROM_REF", "")

SELECT_RE = re.compile(r"\bSELECT\b", re.IGNORECASE)
FROM_PROJECTS_RE = re.compile(r"\bFROM\s+projects\b", re.IGNORECASE)
REMOVED_AT_RE = re.compile(r"\bremoved_at\b", re.IGNORECASE)
ALLOW_COMMENT_RE = re.compile(r"//\s*allow-removed-projects:")
SWALLOW_DECODE_RE = re.compile(
    r"(?:\bdecode_[A-Za-z0-9_]*|serde_json::from_str)\s*\([^;{}]*?\)\s*\.unwrap_or_default\s*\(",
    re.DOTALL,
)


def is_test_file(rel_path: str) -> bool:
    parts = rel_path.replace("\\", "/").split("/")
    name = parts[-1]
    if any(part in ("tests", "test_support") or part.endswith("_tests") for part in parts[:-1]):
        return True
    return (
        name in ("tests.rs", "test.rs", "test_support.rs")
        or name.startswith("tests_")
        or name.endswith(("_tests.rs", "_test.rs", "_test_support.rs"))
    )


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
    if mode == "from":
        try:
            return subprocess.check_output(
                ["git", "show", f"HEAD:{rel_path}"],
                text=True,
                errors="replace",
                stderr=subprocess.DEVNULL,
            )
        except subprocess.CalledProcessError:
            return None
    if mode == "cached":
        try:
            return subprocess.check_output(
                ["git", "show", f":{rel_path}"],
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


def has_allow_comment(lines: list[str], start_line: int, end_line: int) -> bool:
    lo = max(1, start_line - 2)
    hi = min(len(lines), end_line)
    for ln in range(lo, hi + 1):
        if ALLOW_COMMENT_RE.search(lines[ln - 1]):
            return True
    return False


def scan_file(rel_path: str, text: str, added_lines: set[int]) -> list[str]:
    violations = []
    lines = text.splitlines()
    brace_depth = 0
    cfg_test_pending = False
    cfg_test_depth = None
    in_block_comment = False
    in_string = False
    string_start_line = 0
    string_buf: list[str] = []
    raw_hashes: int | None = None
    prod_code_lines: list[tuple[int, str]] = []

    for idx, line in enumerate(lines, start=1):
        stripped = line.strip()
        if not in_string and not in_block_comment and cfg_test_depth is None:
            if re.match(r"^#\s*\[\s*cfg\s*\(\s*test\s*\)\s*\]", stripped):
                cfg_test_pending = True

        line_code_buf: list[str] = []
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
                            span = set(range(string_start_line, end_line + 1))
                            if (span & added_lines) and SELECT_RE.search(literal) and FROM_PROJECTS_RE.search(literal):
                                if not REMOVED_AT_RE.search(literal) and not has_allow_comment(lines, string_start_line, end_line):
                                    violations.append(
                                        f"  {rel_path}:{string_start_line}: 查询 projects 须过滤 removed_at IS NULL（或附 // allow-removed-projects: 原因）"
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
                            span = set(range(string_start_line, end_line + 1))
                            if (span & added_lines) and SELECT_RE.search(literal) and FROM_PROJECTS_RE.search(literal):
                                if not REMOVED_AT_RE.search(literal) and not has_allow_comment(lines, string_start_line, end_line):
                                    violations.append(
                                        f"  {rel_path}:{string_start_line}: 查询 projects 须过滤 removed_at IS NULL（或附 // allow-removed-projects: 原因）"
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
                    string_buf.clear()
                    i = j + 1
                    continue

            if ch == '"':
                in_string = True
                raw_hashes = None
                string_start_line = idx
                string_buf.clear()
                i += 1
                continue

            line_code_buf.append(ch)

            if ch == "{":
                brace_depth += 1
                if cfg_test_pending and cfg_test_depth is None:
                    cfg_test_depth = brace_depth
                    cfg_test_pending = False
            elif ch == "}":
                if cfg_test_depth is not None and brace_depth <= cfg_test_depth:
                    cfg_test_depth = None
                brace_depth = max(0, brace_depth - 1)
            elif ch == ";":
                if cfg_test_pending and cfg_test_depth is None:
                    cfg_test_pending = False

            i += 1

        if in_string:
            string_buf.append("\n")
        if cfg_test_depth is None:
            prod_code_lines.append((idx, "".join(line_code_buf)))

    # 规则 2：仅对 src-tauri/src/db/**/*.rs 新增行拦截 decode_* / serde_json::from_str().unwrap_or_default()
    if rel_path.startswith("src-tauri/src/db/"):
        joined_lines: list[tuple[int, str]] = []
        # 将连续非测试行拼合做窗口匹配（覆盖跨行调用）
        for k in range(len(prod_code_lines)):
            ln_start, first_code = prod_code_lines[k]
            window_lines = [prod_code_lines[m] for m in range(k, min(k + 4, len(prod_code_lines)))]
            window_nums = {ln for ln, _ in window_lines}
            if not (window_nums & added_lines):
                continue
            window_text = "\n".join(txt for _, txt in window_lines)
            if not first_code.strip():
                continue
            m = SWALLOW_DECODE_RE.search(window_text)
            if m and m.start() < len(first_code):
                violations.append(
                    f"  {rel_path}:{ln_start}: 禁止对 decode_* / serde_json::from_str 调用 .unwrap_or_default() 吞错，请用 ? 向上传播错误"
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
    print("检测到 Rust 数据库查询护栏违规：")
    for item in all_violations:
        print(item)
    sys.exit(1)

print("Rust 数据库查询护栏检查通过。")
PY
