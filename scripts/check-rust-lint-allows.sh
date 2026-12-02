#!/usr/bin/env bash
set -euo pipefail

ROOT="${RLA_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"

usage() {
  cat <<'EOF'
用法:
  bash scripts/check-rust-lint-allows.sh [--from <ref> | --from=<ref> | --cached]

说明:
  仅检查 src-tauri/src 下新增 Rust 代码中是否引入了 allow(dead_code) 或
  allow(unused_imports)（含 #[allow(...)]、#![allow(...)] 与 cfg_attr）。
  既有的基线文件不会触发报错，注释与字符串字面量会被忽略。

选项:
  --from <ref>   检查 <ref>...HEAD 之间的新增改动（默认检查工作区相对 HEAD 的改动与未跟踪 .rs 文件）
  --cached       仅检查暂存区相对 HEAD 的新增改动（适用于 pre-commit）
  -h, --help     显示本帮助并退出

环境变量:
  RLA_ROOT       覆盖仓库根目录（供测试使用）
EOF
}

FROM_REF=""
CACHED=0

while (($# > 0)); do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --from)
      shift
      if (($# == 0)); then
        echo "ERROR: --from 需要传入 Git ref" >&2
        exit 2
      fi
      FROM_REF="$1"
      shift
      ;;
    --from=*)
      FROM_REF="${1#--from=}"
      if [[ -z "$FROM_REF" ]]; then
        echo "ERROR: --from 需要传入 Git ref" >&2
        exit 2
      fi
      shift
      ;;
    --cached)
      CACHED=1
      shift
      ;;
    *)
      echo "ERROR: 未知参数: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ -n "$FROM_REF" && "$CACHED" -eq 1 ]]; then
  echo "ERROR: --from 与 --cached 不能同时使用" >&2
  exit 2
fi

cd "$ROOT"

DIFF_TMP="$(mktemp)"
UNTRACKED_TMP="$(mktemp)"
trap 'rm -f "$DIFF_TMP" "$UNTRACKED_TMP"' EXIT

if [[ -n "$FROM_REF" ]]; then
  git diff -U0 "$FROM_REF...HEAD" -- src-tauri/src >"$DIFF_TMP"
elif [[ "$CACHED" -eq 1 ]]; then
  git diff -U0 --cached -- src-tauri/src >"$DIFF_TMP"
else
  git diff -U0 HEAD -- src-tauri/src >"$DIFF_TMP"
  git ls-files --others --exclude-standard -- src-tauri/src >"$UNTRACKED_TMP"
fi

python3 - "$ROOT" "$DIFF_TMP" "$UNTRACKED_TMP" <<'PY'
import re
import sys
from pathlib import Path

root = Path(sys.argv[1])
diff_path = Path(sys.argv[2])
untracked_list_path = Path(sys.argv[3])

ALLOW_RE = re.compile(r"\ballow\s*\([^)]*\b(?:dead_code|unused_imports)\b")
ALLOW_OPEN_RE = re.compile(r"\ballow\s*\(")
FORBIDDEN_LINT_RE = re.compile(r"\b(?:dead_code|unused_imports)\b")
HUNK_RE = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@")


def strip_comments_and_strings(lines: list[tuple[int, str]]) -> list[tuple[int, str]]:
    """逐行剥离注释、常规字符串字面量与单/多行原始字符串字面量。"""
    cleaned: list[tuple[int, str]] = []
    in_block_comment = False
    raw_hashes: int | None = None

    for line_no, raw in lines:
        stripped = raw.lstrip()
        if raw_hashes is None and not in_block_comment:
            if stripped.startswith(("///", "//!", "//")):
                cleaned.append((line_no, ""))
                continue
            if stripped.startswith("*"):
                cleaned.append((line_no, ""))
                continue

        out: list[str] = []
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

            # 匹配原始字符串 r"...", r#"..."#, br#"..."#, cr#"..."#
            raw_prefix_len = 0
            if raw[i] == "r":
                raw_prefix_len = 1
            elif raw[i : i + 2] in ("br", "cr"):
                raw_prefix_len = 2

            if raw_prefix_len > 0 and (i == 0 or not (raw[i - 1].isalnum() or raw[i - 1] == "_")):
                j = i + raw_prefix_len
                while j < n and raw[j] == "#":
                    j += 1
                if j < n and raw[j] == '"':
                    hashes = j - (i + raw_prefix_len)
                    out.append(" ")
                    raw_hashes = hashes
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


def scan_block(
    rel_path: str,
    raw_lines: list[tuple[int, str]],
    violations: list[tuple[str, int, str]],
) -> None:
    if not raw_lines:
        return
    cleaned = strip_comments_and_strings(raw_lines)
    raw_map = dict(raw_lines)
    in_open_allow = False

    for line_no, code in cleaned:
        trimmed = code.strip()
        if ALLOW_RE.search(code):
            violations.append((rel_path, line_no, raw_map[line_no].strip()))
            in_open_allow = False
            continue

        if in_open_allow:
            if FORBIDDEN_LINT_RE.search(code):
                violations.append((rel_path, line_no, raw_map[line_no].strip()))
            if ")" in code or ";" in code or "{" in code or "}" in code or not trimmed:
                in_open_allow = False
            continue

        # 检测跨多行的 allow(\n dead_code \n)
        for match in ALLOW_OPEN_RE.finditer(code):
            tail = code[match.end() :]
            if ")" not in tail:
                in_open_allow = True
                break


violations: list[tuple[str, int, str]] = []

diff_text = diff_path.read_text(encoding="utf-8", errors="replace")
current_file: str | None = None
next_line_no = 0
block_lines: list[tuple[int, str]] = []


def flush_block() -> None:
    global block_lines
    if current_file and current_file.endswith(".rs") and block_lines:
        scan_block(current_file, block_lines, violations)
    block_lines = []


for raw_line in diff_text.splitlines():
    if raw_line.startswith("diff --git "):
        flush_block()
        current_file = None
        continue
    if raw_line.startswith("+++ "):
        flush_block()
        target = raw_line[4:].strip()
        if target == "/dev/null":
            current_file = None
        elif target.startswith("b/"):
            current_file = target[2:]
        else:
            current_file = target
        continue
    hunk_match = HUNK_RE.match(raw_line)
    if hunk_match:
        flush_block()
        next_line_no = int(hunk_match.group(1))
        continue
    if current_file is None:
        continue
    if raw_line.startswith("+") and not raw_line.startswith("+++"):
        block_lines.append((next_line_no, raw_line[1:]))
        next_line_no += 1
    elif not raw_line.startswith("-"):
        # -U0 之外若出现上下文或 "\ No newline"
        if not raw_line.startswith("\\"):
            flush_block()
            next_line_no += 1

flush_block()

for rel in untracked_list_path.read_text(encoding="utf-8", errors="replace").splitlines():
    rel = rel.strip()
    if not rel or not rel.endswith(".rs"):
        continue
    file_path = root / rel
    if not file_path.is_file():
        continue
    lines = [
        (idx, line)
        for idx, line in enumerate(
            file_path.read_text(encoding="utf-8", errors="replace").splitlines(), start=1
        )
    ]
    scan_block(rel, lines, violations)

if violations:
    print(
        "ERROR: 检测到 src-tauri/src 新增不允许的 #[allow(dead_code)] / #[allow(unused_imports)]：",
        file=sys.stderr,
    )
    for rel_path, line_no, snippet in violations:
        print(f"  {rel_path}:{line_no}: {snippet}", file=sys.stderr)
    print(
        '说明：src-tauri/Cargo.toml 启用了 warnings = "deny"，禁止用 #[allow(dead_code)] 或 #[allow(unused_imports)] 压掉正式构建警告。',
        file=sys.stderr,
    )
    print("正向替代：", file=sys.stderr)
    print(
        "  1. 删除未使用的导入/死代码，或在模块入口使用 pub mod + pub 符号替代无非测试调用方的 pub use。",
        file=sys.stderr,
    )
    print(
        "  2. 仅限 #[cfg(test)] 模块或测试使用的重导出与辅助函数，必须直接标注 #[cfg(test)]。",
        file=sys.stderr,
    )
    sys.exit(1)

print("PASS: src-tauri/src 未新增 allow(dead_code) / allow(unused_imports)")
PY
