#!/usr/bin/env bash
# Shell 脚本语法与 macOS bash 3.2 兼容性检查。
# 检查 scripts/**/*.sh 与 scripts/hooks/* 是否通过 bash -n，且不包含 bash 4+ 语法。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${CSS_ROOT:-$(cd "${SCRIPT_DIR}/.." && pwd)}"

usage() {
  cat <<'USAGE'
用法:
  check-shell-scripts.sh              检查工作区相对于 HEAD 的改动（含未跟踪）shell 脚本
  check-shell-scripts.sh --cached     检查暂存区改动 shell 脚本（pre-commit 用）
  check-shell-scripts.sh --from <ref> 检查 <ref>..HEAD 改动 shell 脚本（支持 --base 别名）
  check-shell-scripts.sh --all        检查全仓 scripts/**/*.sh 与 scripts/hooks/*
  check-shell-scripts.sh --files f... 检查指定文件（脚本测试用）
USAGE
}

mode="working"
from_ref=""
manual_files=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --cached)
      mode="cached"
      shift
      ;;
    --all)
      mode="all"
      shift
      ;;
    --from|--base)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "缺少 --from / --base 的 ref" >&2
        usage >&2
        exit 2
      fi
      mode="from"
      from_ref="$2"
      shift 2
      ;;
    --from=*|--base=*)
      mode="from"
      from_ref="${1#*=}"
      if [[ -z "${from_ref}" ]]; then
        echo "缺少 --from / --base 的 ref" >&2
        usage >&2
        exit 2
      fi
      shift
      ;;
    --files)
      mode="files"
      shift
      while [[ $# -gt 0 ]]; do
        manual_files+=("$1")
        shift
      done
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

is_shell_script_path() {
  local rel="$1"
  [[ "${rel}" == scripts/*.sh || "${rel}" == scripts/*/*.sh || "${rel}" == scripts/hooks/* ]]
}

collect_targets() {
  local raw=""
  case "${mode}" in
    all)
      {
        find "${REPO_ROOT}/scripts" -type f -name '*.sh' 2>/dev/null
        if [[ -d "${REPO_ROOT}/scripts/hooks" ]]; then
          find "${REPO_ROOT}/scripts/hooks" -type f 2>/dev/null
        fi
      } | sed "s#^${REPO_ROOT}/##" | sed '/^$/d' | LC_ALL=C sort -u
      return 0
      ;;
    files)
      local item
      for item in "${manual_files[@]+"${manual_files[@]}"}"; do
        if [[ "${item}" == "${REPO_ROOT}"/* ]]; then
          printf '%s\n' "${item#"${REPO_ROOT}/"}"
        else
          printf '%s\n' "${item}"
        fi
      done | sed '/^$/d' | LC_ALL=C sort -u
      return 0
      ;;
    cached)
      raw="$(git -C "${REPO_ROOT}" diff --cached --name-only --diff-filter=ACMR)"
      ;;
    from)
      if ! git -C "${REPO_ROOT}" rev-parse --verify -q "${from_ref}^{commit}" >/dev/null; then
        echo "无法解析 --from ${from_ref}" >&2
        exit 2
      fi
      raw="$(git -C "${REPO_ROOT}" diff --name-only --diff-filter=ACMR "${from_ref}" HEAD)"
      ;;
    working)
      if git -C "${REPO_ROOT}" rev-parse --verify HEAD >/dev/null 2>&1; then
        raw="$({
          git -C "${REPO_ROOT}" diff --name-only --diff-filter=ACMR HEAD
          git -C "${REPO_ROOT}" ls-files --others --exclude-standard
        })"
      else
        raw="$({
          git -C "${REPO_ROOT}" diff --cached --name-only --diff-filter=ACMR
          git -C "${REPO_ROOT}" ls-files --others --exclude-standard
        })"
      fi
      ;;
  esac

  local rel
  while IFS= read -r rel; do
    [[ -n "${rel}" ]] || continue
    if is_shell_script_path "${rel}"; then
      printf '%s\n' "${rel}"
    fi
  done <<< "${raw}" | sed '/^$/d' | LC_ALL=C sort -u
}

targets=()
while IFS= read -r rel; do
  [[ -n "${rel}" ]] || continue
  if [[ -f "${REPO_ROOT}/${rel}" ]]; then
    targets+=("${rel}")
  fi
done < <(collect_targets)

if (( ${#targets[@]} == 0 )); then
  echo "Shell 脚本检查通过（无待检查脚本变更）。"
  exit 0
fi

bash_checker="bash"
if [[ -x /bin/bash ]]; then
  bash_checker="/bin/bash"
fi

syntax_failed=0
for rel in "${targets[@]}"; do
  if ! "${bash_checker}" -n "${REPO_ROOT}/${rel}"; then
    syntax_failed=1
  fi
done
if (( syntax_failed )); then
  exit 1
fi

export CSS_CHECK_ROOT="${REPO_ROOT}"
python3 - "${targets[@]}" <<'PY'
import os
import re
import sys

root = os.environ["CSS_CHECK_ROOT"]
targets = sys.argv[1:]

NON_SHELL_HEREDOC_DELIMS = {
    "PY", "PYTHON", "JS", "NODE", "USAGE", "RS", "RUST", "JSON", "TS", "TSX", "MD", "TEXT", "TXT", "SQL", "TOML",
}

HEREDOC_START_RE = re.compile(r"<<-?\s*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\1")
ALLOW_RE = re.compile(r"#\s*allow-bash4:")

BANNED_PATTERNS = [
    ("禁止关联数组 declare -A（不兼容 macOS bash 3.2）", re.compile(r"(?:^|[;&|(\s])declare\s+[^#\n]*-A\b")),
    ("禁止关联数组 local -A（不兼容 macOS bash 3.2）", re.compile(r"(?:^|[;&|(\s])local\s+[^#\n]*-A\b")),
    ("禁止 exec {var}>> 动态文件描述符分配（不兼容 macOS bash 3.2）", re.compile(r"(?:^|[;&|(\s])exec\s+\{[A-Za-z_][A-Za-z0-9_]*\}")),
    ("禁止 mapfile / readarray（不兼容 macOS bash 3.2）", re.compile(r"(?:^|[;&|(\s])(?:mapfile|readarray)\b")),
    ("禁止 |& 重定向管道（不兼容 macOS bash 3.2，请改用 2>&1 |）", re.compile(r"\|&")),
    ("禁止 &>> 追加重定向（不兼容 macOS bash 3.2，请改用 >>file 2>&1）", re.compile(r"&>>")),
]


def strip_quotes_and_comment(line: str) -> str:
    """剥离单双引号内字面量与未加引号的 # 注释，避免对 echo/grep 参数等字面量文本误报。"""
    out = []
    i = 0
    n = len(line)
    in_single = False
    in_double = False
    while i < n:
        ch = line[i]
        if in_single:
            if ch == "'":
                in_single = False
            i += 1
            continue
        if in_double:
            if ch == "\\" and i + 1 < n:
                i += 2
                continue
            if ch == '"':
                in_double = False
            i += 1
            continue
        if ch == "\\" and i + 1 < n:
            out.append(ch)
            out.append(line[i + 1])
            i += 2
            continue
        if ch == "'":
            in_single = True
            out.append(" ")
            i += 1
            continue
        if ch == '"':
            in_double = True
            out.append(" ")
            i += 1
            continue
        if ch == "#":
            break
        out.append(ch)
        i += 1
    return "".join(out)


violations = []

for rel in targets:
    full = os.path.join(root, rel)
    with open(full, "r", encoding="utf-8", errors="replace") as fh:
        lines = fh.read().splitlines()

    heredoc_end = None
    skip_heredoc = False
    for idx, raw in enumerate(lines, start=1):
        if heredoc_end is not None:
            if raw.strip() == heredoc_end:
                heredoc_end = None
                skip_heredoc = False
            elif skip_heredoc:
                continue

        stripped = raw.lstrip()
        if stripped.startswith("#"):
            continue

        if heredoc_end is None:
            m = HEREDOC_START_RE.search(raw)
            if m:
                delim = m.group(2)
                if delim in NON_SHELL_HEREDOC_DELIMS or delim.endswith(("_PY", "_JS", "_RS", "_JSON")):
                    heredoc_end = delim
                    skip_heredoc = True

        if ALLOW_RE.search(raw):
            continue

        code_part = strip_quotes_and_comment(raw)
        if not code_part.strip():
            continue

        for msg, pat in BANNED_PATTERNS:
            if pat.search(code_part):
                violations.append(f"{rel}:{idx}: {msg} -> {stripped}")
                break

if violations:
    print("Shell 脚本 bash 3.2 兼容性检查失败：", file=sys.stderr)
    for v in violations:
        print(f"  - {v}", file=sys.stderr)
    sys.exit(1)

print(f"Shell 脚本检查通过（检查 {len(targets)} 个文件，bash -n 与 bash 3.2 兼容性 0 违规）。")
PY
