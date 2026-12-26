#!/usr/bin/env bash
# 新增的 Rust 生产字符串不得含中文（按 hunk 扣减既有存量中文，避免重缩进/搬移误报）。
# 用户可见错误走英文 code，由前端 i18n 翻译。
# 只检查 src-tauri/src 生产源码本次 diff 的净增中文字符串；注释、生产文件内嵌 #[cfg(test)] 项与纯测试文件不查。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${RUS_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"
FROM_REF=""

usage() {
  cat <<'USAGE'
用法:
  check-rust-user-strings.sh              检查相对 HEAD 的未提交净增行
  check-rust-user-strings.sh --from <ref> 检查 <ref>..HEAD 的净增行
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --from)
      FROM_REF="${2:-}"
      shift
      [[ $# -gt 0 ]] && shift
      ;;
    --from=*) FROM_REF="${1#--from=}"; shift;;
    -h|--help) usage; exit 0;;
    *) echo "未知参数：$1" >&2; usage >&2; exit 2;;
  esac
done

cd "$REPO_ROOT"
export RUS_FROM_REF="$FROM_REF"
export PYTHONDONTWRITEBYTECODE=1
export PYTHONPATH="${SCRIPT_DIR}/lib${PYTHONPATH:+:${PYTHONPATH}}"

python3 - <<'PY'
from __future__ import annotations

from collections import Counter
import os
import re
import subprocess
import sys

from rust_source_scan import (
    analyze_rust_structure,
    extract_cjk_literals_from_lines,
    extract_string_literals_with_lines,
    is_test_file,
)

cjk = re.compile(r"[\u4e00-\u9fff]")
root = os.getcwd()
from_ref = os.environ.get("RUS_FROM_REF", "")


def parse_diff_hunks(diff: str):
    """按 hunk 返回 (path, removed_lines[(old_ln, text)], added_lines[(new_ln, text)])。"""
    path = None
    old_line = 0
    new_line = 0
    removed: list[tuple[int, str]] = []
    added: list[tuple[int, str]] = []

    def flush():
        nonlocal removed, added
        if path is not None and path.endswith(".rs") and not is_test_file(path) and (removed or added):
            yield path, removed, added
        removed = []
        added = []

    for raw in diff.splitlines():
        if raw.startswith("diff --git "):
            yield from flush()
            path = None
            continue
        if raw.startswith("+++ b/"):
            yield from flush()
            path = raw[6:]
            continue
        if raw.startswith("+++ /dev/null"):
            yield from flush()
            path = None
            continue
        if raw.startswith("@@"):
            yield from flush()
            m_old = re.search(r"-(\d+)", raw)
            m_new = re.search(r"\+(\d+)", raw)
            old_line = int(m_old.group(1)) if m_old else 0
            new_line = int(m_new.group(1)) if m_new else 0
            continue
        if path is None or not path.endswith(".rs") or is_test_file(path):
            continue
        if raw.startswith("+") and not raw.startswith("+++"):
            added.append((new_line, raw[1:]))
            new_line += 1
        elif raw.startswith("-") and not raw.startswith("---"):
            removed.append((old_line, raw[1:]))
            old_line += 1
        elif not raw.startswith("\\"):
            old_line += 1
            new_line += 1

    yield from flush()


def diff_hunks():
    if from_ref:
        diff = subprocess.check_output(
            ["git", "diff", "-U0", f"{from_ref}...HEAD", "--", "src-tauri/src"],
            text=True,
            errors="replace",
        )
        yield from parse_diff_hunks(diff)
        return
    diff = subprocess.check_output(
        ["git", "diff", "-U0", "HEAD", "--", "src-tauri/src"],
        text=True,
        errors="replace",
    )
    yield from parse_diff_hunks(diff)
    untracked = subprocess.check_output(
        ["git", "ls-files", "--others", "--exclude-standard", "--", "src-tauri/src"],
        text=True,
        errors="replace",
    )
    for rel in untracked.splitlines():
        if not rel.endswith(".rs") or is_test_file(rel):
            continue
        with open(os.path.join(root, rel), encoding="utf-8", errors="replace") as handle:
            added = [(number, line.rstrip("\n")) for number, line in enumerate(handle, start=1)]
        if added:
            yield rel, [], added


def read_source(rel_path: str, ref: str | None = None) -> str | None:
    if ref is not None:
        try:
            return subprocess.check_output(
                ["git", "show", f"{ref}:{rel_path}"],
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


cfg_cache: dict[tuple[str, str | None], set[int]] = {}


def get_cfg_test_lines(rel_path: str, ref: str | None) -> set[int]:
    key = (rel_path, ref)
    if key not in cfg_cache:
        src = read_source(rel_path, ref)
        cfg_cache[key] = (
            analyze_rust_structure(src).cfg_test_lines if src is not None else set()
        )
    return cfg_cache[key]


def old_ref() -> str:
    return f"{from_ref}" if from_ref else "HEAD"


def new_ref() -> str | None:
    return "HEAD" if from_ref else None


violations: list[str] = []
for path, removed, added in diff_hunks():
    new_cfg = get_cfg_test_lines(path, new_ref())
    old_cfg = get_cfg_test_lines(path, old_ref()) if removed else set()

    removed_prod_texts = [text for ln, text in removed if ln not in old_cfg]
    removed_cjk = Counter(extract_cjk_literals_from_lines(removed_prod_texts))

    added_prod = [(ln, text) for ln, text in added if ln not in new_cfg]
    if not added_prod:
        continue

    added_map = dict(added_prod)
    joined_added = "\n".join(text for _, text in added_prod)
    for local_ln, literal in extract_string_literals_with_lines(joined_added):
        if not cjk.search(literal):
            continue
        if removed_cjk[literal] > 0:
            removed_cjk[literal] -= 1
            continue
        real_ln, real_text = added_prod[min(local_ln - 1, len(added_prod) - 1)]
        violations.append(f"{path}:{real_ln}: {real_text.strip()}")

if violations:
    print("新增 Rust 字符串含中文。用户可见错误用英文 code，文案放 locales。")
    for item in violations:
        print(f"  {item}")
    sys.exit(1)

print("Rust 新增字符串检查通过。")
PY