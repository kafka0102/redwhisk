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
    info = analyze_rust_structure(text)

    for start_line, literal in extract_string_literals_with_lines(text):
        end_line = start_line + literal.count("\n")
        span = set(range(start_line, end_line + 1))
        if not (span & added_lines) or (span & info.cfg_test_lines):
            continue
        if SELECT_RE.search(literal) and FROM_PROJECTS_RE.search(literal):
            if not REMOVED_AT_RE.search(literal) and not has_allow_comment(lines, start_line, end_line):
                violations.append(
                    f"  {rel_path}:{start_line}: 查询 projects 须过滤 removed_at IS NULL（或附 // allow-removed-projects: 原因）"
                )

    if rel_path.startswith("src-tauri/src/db/"):
        prod_code_lines = [
            (idx, line)
            for idx, line in enumerate(info.prod_text.splitlines(), start=1)
            if idx not in info.cfg_test_lines
        ]
        for k in range(len(prod_code_lines)):
            ln_start, first_code = prod_code_lines[k]
            window_lines = [
                prod_code_lines[m] for m in range(k, min(k + 4, len(prod_code_lines)))
            ]
            window_nums = {ln for ln, _ in window_lines}
            if not (window_nums & added_lines) or not first_code.strip():
                continue
            window_text = "\n".join(txt for _, txt in window_lines)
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