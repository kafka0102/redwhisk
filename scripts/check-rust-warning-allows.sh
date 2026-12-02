#!/usr/bin/env bash
# 禁止在 src-tauri/src 新增 #[allow(dead_code)] / #[allow(unused_imports)] / #[allow(unused)]
# 压制 Cargo.toml warnings = "deny"；仅测试使用的项请标 #[cfg(test)]。
# 支持默认（工作区相对 HEAD）、--cached（暂存区）与 --from <ref>（<ref>..HEAD）。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${RWA_ROOT:-$(cd "${SCRIPT_DIR}/.." && pwd)}"
MODE="working-tree"
FROM_REF=""

usage() {
  cat <<'USAGE'
用法:
  check-rust-warning-allows.sh              检查工作区相对 HEAD 的新增行与未跟踪 .rs
  check-rust-warning-allows.sh --cached     检查暂存区相对 HEAD 的新增行
  check-rust-warning-allows.sh --from <ref> 检查 <ref>...HEAD 的新增行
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
      FROM_REF="${1#--from=}"
      if [[ -z "${FROM_REF}" ]]; then
        echo "缺少 --from 的 ref" >&2
        usage >&2
        exit 2
      fi
      MODE="from"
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

cd "${REPO_ROOT}"
export RWA_MODE="${MODE}"
export RWA_FROM_REF="${FROM_REF}"

python3 - <<'PY'
import os
import re
import subprocess
import sys

root = os.getcwd()
mode = os.environ.get("RWA_MODE", "working-tree")
from_ref = os.environ.get("RWA_FROM_REF", "")

BANNED_LINTS = {"dead_code", "unused_imports", "unused"}
STRING_RE = re.compile(r'"(?:\\.|[^"\\])*"')
BLOCK_COMMENT_RE = re.compile(r"/\*.*?\*/")
ALLOW_ATTR_RE = re.compile(r"#!?\s*\[\s*allow\s*\(([^)]*)\)\s*\]")


def has_head():
    res = subprocess.run(
        ["git", "rev-parse", "--verify", "HEAD"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return res.returncode == 0


def parse_diff(diff_text):
    path = None
    line_no = 0
    for raw in diff_text.splitlines():
        if raw.startswith("+++ b/"):
            path = raw[6:]
            continue
        if raw.startswith("@@"):
            match = re.search(r"\+(\d+)", raw)
            line_no = int(match.group(1)) if match else 0
            continue
        if path is None or not path.endswith(".rs"):
            continue
        if raw.startswith("+") and not raw.startswith("+++"):
            yield path, line_no, raw[1:]
            line_no += 1
        elif not raw.startswith("-"):
            line_no += 1


def added_lines():
    if mode == "from":
        diff = subprocess.check_output(
            ["git", "diff", "-U0", f"{from_ref}...HEAD", "--", "src-tauri/src"],
            text=True,
            errors="replace",
        )
        yield from parse_diff(diff)
        return

    if mode == "cached":
        diff = subprocess.check_output(
            ["git", "diff", "-U0", "--cached", "--", "src-tauri/src"],
            text=True,
            errors="replace",
        )
        yield from parse_diff(diff)
        return

    if has_head():
        diff = subprocess.check_output(
            ["git", "diff", "-U0", "HEAD", "--", "src-tauri/src"],
            text=True,
            errors="replace",
        )
        yield from parse_diff(diff)
    else:
        diff = subprocess.check_output(
            ["git", "diff", "-U0", "--cached", "--", "src-tauri/src"],
            text=True,
            errors="replace",
        )
        yield from parse_diff(diff)

    untracked = subprocess.check_output(
        ["git", "ls-files", "--others", "--exclude-standard", "--", "src-tauri/src"],
        text=True,
        errors="replace",
    )
    for rel in untracked.splitlines():
        if not rel.endswith(".rs"):
            continue
        full_path = os.path.join(root, rel)
        if not os.path.isfile(full_path):
            continue
        with open(full_path, encoding="utf-8", errors="replace") as handle:
            for number, line in enumerate(handle, start=1):
                yield rel, number, line.rstrip("\n")


def strip_strings_and_comments(line):
    stripped = line.strip()
    if (
        stripped.startswith("//")
        or stripped.startswith("/*")
        or stripped.startswith("*")
    ):
        return ""
    without_strings = STRING_RE.sub('""', line)
    without_block = BLOCK_COMMENT_RE.sub("", without_strings)
    comment_idx = without_block.find("//")
    if comment_idx != -1:
        return without_block[:comment_idx]
    return without_block


def line_has_banned_allow(line):
    code = strip_strings_and_comments(line)
    if not code:
        return False
    for match in ALLOW_ATTR_RE.finditer(code):
        for raw_item in match.group(1).split(","):
            item = raw_item.strip()
            if item.startswith("rust::"):
                item = item[len("rust::") :].strip()
            if item in BANNED_LINTS:
                return True
    return False


violations = []
for path, number, line in added_lines():
    if line_has_banned_allow(line):
        violations.append(f"{path}:{number}: {line.strip()}")

if violations:
    print(
        '禁止在 src-tauri/src 新增 #[allow(dead_code)] / #[allow(unused_imports)] / #[allow(unused)] 压制 warnings = "deny"；仅测试使用的项请标 #[cfg(test)]。'
    )
    for item in violations:
        print(f"  {item}")
    sys.exit(1)

print("Rust 新增 warning allow 检查通过。")
PY
