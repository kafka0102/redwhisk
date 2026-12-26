#!/usr/bin/env bash
# 禁止在 src-tauri/src 新增 #[allow(dead_code)] / #[allow(unused_imports)] / #[allow(unused)]
# （含 #![allow(...)]、cfg_attr 与跨行写法）压制 Cargo.toml warnings = "deny"；
# 并在非测试生产代码中禁止新增 #[allow(clippy::...)]（测试文件与 #[cfg(test)] 块内豁免）。
# 支持默认（工作区相对 HEAD）、--cached（暂存区）与 --from <ref>（<ref>...HEAD）。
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

环境变量:
  RWA_ROOT                                  覆盖仓库根目录（供契约测试使用）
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

if [[ "${MODE}" == "from" && -z "${FROM_REF}" ]]; then
  echo "缺少 --from 的 ref" >&2
  exit 2
fi

cd "${REPO_ROOT}"
export RWA_MODE="${MODE}"
export RWA_FROM_REF="${FROM_REF}"
export PYTHONDONTWRITEBYTECODE=1
export PYTHONPATH="${SCRIPT_DIR}/lib${PYTHONPATH:+:${PYTHONPATH}}"

python3 - <<'PY'
from __future__ import annotations

import os
import re
import subprocess
import sys

from rust_source_scan import analyze_rust_structure, is_test_file

root = os.getcwd()
mode = os.environ.get("RWA_MODE", "working-tree")
from_ref = os.environ.get("RWA_FROM_REF", "")

BANNED_LINTS = {"dead_code", "unused_imports", "unused"}
ALLOW_CALL_RE = re.compile(r"\ballow\s*\(([^)]*)\)")
ALLOW_OPEN_RE = re.compile(r"\ballow\s*\(([^)]*)$")
HUNK_RE = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@")


def has_head():
    res = subprocess.run(
        ["git", "rev-parse", "--verify", "HEAD"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return res.returncode == 0


def parse_diff_blocks(diff_text):
    current_file = None
    line_no = 0
    block = []

    def flush():
        nonlocal block
        if current_file and current_file.endswith(".rs") and block:
            yield current_file, block
        block = []

    for raw in diff_text.splitlines():
        if raw.startswith("diff --git "):
            yield from flush()
            current_file = None
            continue
        if raw.startswith("+++ "):
            yield from flush()
            target = raw[4:].strip()
            if target == "/dev/null":
                current_file = None
            elif target.startswith("b/"):
                current_file = target[2:]
            else:
                current_file = target
            continue
        hunk_match = HUNK_RE.match(raw)
        if hunk_match:
            yield from flush()
            line_no = int(hunk_match.group(1))
            continue
        if current_file is None:
            continue
        if raw.startswith("+") and not raw.startswith("+++"):
            block.append((line_no, raw[1:]))
            line_no += 1
        elif not raw.startswith("-"):
            if not raw.startswith("\\"):
                yield from flush()
                line_no += 1

    yield from flush()


def added_blocks():
    if mode == "from":
        diff = subprocess.check_output(
            ["git", "diff", "-U0", f"{from_ref}...HEAD", "--", "src-tauri/src"],
            text=True,
            errors="replace",
        )
        yield from parse_diff_blocks(diff)
        return

    if mode == "cached":
        diff = subprocess.check_output(
            ["git", "diff", "-U0", "--cached", "--", "src-tauri/src"],
            text=True,
            errors="replace",
        )
        yield from parse_diff_blocks(diff)
        return

    if has_head():
        diff = subprocess.check_output(
            ["git", "diff", "-U0", "HEAD", "--", "src-tauri/src"],
            text=True,
            errors="replace",
        )
        yield from parse_diff_blocks(diff)
    else:
        diff = subprocess.check_output(
            ["git", "diff", "-U0", "--cached", "--", "src-tauri/src"],
            text=True,
            errors="replace",
        )
        yield from parse_diff_blocks(diff)

    untracked = subprocess.check_output(
        ["git", "ls-files", "--others", "--exclude-standard", "--", "src-tauri/src"],
        text=True,
        errors="replace",
    )
    for rel in untracked.splitlines():
        rel = rel.strip()
        if not rel or not rel.endswith(".rs"):
            continue
        full_path = os.path.join(root, rel)
        if not os.path.isfile(full_path):
            continue
        with open(full_path, encoding="utf-8", errors="replace") as handle:
            block = [
                (number, line.rstrip("\n"))
                for number, line in enumerate(handle, start=1)
            ]
        if block:
            yield rel, block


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
    with open(full, encoding="utf-8", errors="replace") as handle:
        return handle.read()


cfg_test_lines_cache: dict[str, set[int]] = {}


def get_cfg_test_lines(rel_path: str) -> set[int]:
    if rel_path not in cfg_test_lines_cache:
        src = read_source(rel_path)
        cfg_test_lines_cache[rel_path] = (
            analyze_rust_structure(src).cfg_test_lines if src is not None else set()
        )
    return cfg_test_lines_cache[rel_path]


def strip_strings_and_comments(lines):
    cleaned = []
    in_block_comment = False
    raw_hashes = None

    for line_no, raw in lines:
        stripped = raw.lstrip()
        if raw_hashes is None and not in_block_comment:
            if stripped.startswith(("//", "*")):
                cleaned.append((line_no, ""))
                continue

        out = []
        i = 0
        n = len(raw)
        while i < n:
            if raw_hashes is not None:
                if raw[i] == '"':
                    end = i + 1 + raw_hashes
                    if end <= n and raw[i + 1 : end] == "#" * raw_hashes:
                        raw_hashes = None
                        out.append(" ")
                        i = end
                        continue
                i += 1
                continue

            if in_block_comment:
                close_idx = raw.find("*/", i)
                if close_idx == -1:
                    i = n
                    break
                in_block_comment = False
                i = close_idx + 2
                continue

            if raw.startswith("//", i):
                break

            if raw.startswith("/*", i):
                in_block_comment = True
                i += 2
                continue

            raw_prefix_len = 0
            if raw[i] == "r":
                raw_prefix_len = 1
            elif raw[i : i + 2] in ("br", "cr"):
                raw_prefix_len = 2

            if raw_prefix_len > 0 and (
                i == 0 or not (raw[i - 1].isalnum() or raw[i - 1] == "_")
            ):
                j = i + raw_prefix_len
                while j < n and raw[j] == "#":
                    j += 1
                if j < n and raw[j] == '"':
                    raw_hashes = j - (i + raw_prefix_len)
                    out.append(" ")
                    i = j + 1
                    continue

            if raw[i] == '"':
                out.append(" ")
                i += 1
                while i < n:
                    if raw[i] == "\\":
                        i += 2
                        continue
                    if raw[i] == '"':
                        i += 1
                        break
                    i += 1
                continue

            out.append(raw[i])
            i += 1

        cleaned.append((line_no, "".join(out)))
    return cleaned


def contains_banned_lint(args_text: str, is_prod_line: bool) -> str | None:
    for raw_item in args_text.split(","):
        item = raw_item.strip()
        if item.startswith("rust::"):
            item = item[len("rust::") :].strip()
        if item in BANNED_LINTS:
            return "dead_code"
        if is_prod_line and item.startswith("clippy::"):
            return "clippy"
    return None


def scan_block(path, lines, banned_violations, clippy_violations):
    cleaned = strip_strings_and_comments(lines)
    raw_map = dict(lines)
    in_open_allow = False
    is_prod_file = not is_test_file(path)
    cfg_test_lines = get_cfg_test_lines(path) if is_prod_file else set()

    for line_no, code in cleaned:
        trimmed = code.strip()
        if not trimmed:
            if in_open_allow:
                in_open_allow = False
            continue

        is_prod_line = is_prod_file and (line_no not in cfg_test_lines)
        flagged = False
        if in_open_allow:
            close_idx = code.find(")")
            segment = code[:close_idx] if close_idx != -1 else code
            kind = contains_banned_lint(segment, is_prod_line)
            if kind == "dead_code":
                banned_violations.append(f"{path}:{line_no}: {raw_map[line_no].strip()}")
                flagged = True
            elif kind == "clippy":
                clippy_violations.append(f"{path}:{line_no}: {raw_map[line_no].strip()}")
                flagged = True
            if close_idx != -1 or ";" in code or "{" in code or "}" in code:
                in_open_allow = False
            if close_idx == -1:
                continue
            code = code[close_idx + 1 :]

        for match in ALLOW_CALL_RE.finditer(code):
            kind = contains_banned_lint(match.group(1), is_prod_line)
            if kind == "dead_code" and not flagged:
                banned_violations.append(f"{path}:{line_no}: {raw_map[line_no].strip()}")
                flagged = True
            elif kind == "clippy" and not flagged:
                clippy_violations.append(f"{path}:{line_no}: {raw_map[line_no].strip()}")
                flagged = True

        tail_match = ALLOW_OPEN_RE.search(code)
        if tail_match:
            kind = contains_banned_lint(tail_match.group(1), is_prod_line)
            if kind == "dead_code" and not flagged:
                banned_violations.append(f"{path}:{line_no}: {raw_map[line_no].strip()}")
            elif kind == "clippy" and not flagged:
                clippy_violations.append(f"{path}:{line_no}: {raw_map[line_no].strip()}")
            else:
                in_open_allow = True


banned_violations: list[str] = []
clippy_violations: list[str] = []
for path, block in added_blocks():
    scan_block(path, block, banned_violations, clippy_violations)

if banned_violations or clippy_violations:
    if banned_violations:
        print(
            '禁止在 src-tauri/src 新增 #[allow(dead_code)] / #[allow(unused_imports)] / #[allow(unused)]（含 cfg_attr 与跨行写法）压制 warnings = "deny"。'
        )
        for item in banned_violations:
            print(f"  {item}")
        print(
            "正向替代：仅测试使用的重导出与辅助项请标 #[cfg(test)]；向父模块暴露子模块符号时优先在父模块声明 `pub mod <child>;` + 必要 `pub` 符号，而非追加无非测试调用方的 `pub use`。"
        )
    if clippy_violations:
        print(
            "禁止在 src-tauri/src 非测试生产代码中新增 #[allow(clippy::...)]（含 #![allow(...)]、cfg_attr 与跨行写法）。"
        )
        for item in clippy_violations:
            print(f"  {item}")
        print(
            "正向替代：将过多参数收束为上下文结构体或拆分职责，而非抑制 clippy::*（测试文件与 #[cfg(test)] 块内夹具除外）。"
        )
    sys.exit(1)

print("Rust 新增 warning allow 检查通过。")
PY