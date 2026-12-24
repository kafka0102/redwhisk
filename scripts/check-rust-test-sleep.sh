#!/usr/bin/env bash
# 拦截 Rust 测试中新增的一次性 thread::sleep(...) 盲等，防止高负载下时序竞态假绿。
# 放行带非空理由的 // allow-test-sleep: <原因> 与轮询退避循环（条件 while 或含 break/return 的 for/loop）。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${RTS_ROOT:-$(cd "${SCRIPT_DIR}/.." && pwd)}"
MODE="working"
FROM_REF=""

usage() {
  cat <<'USAGE'
用法:
  check-rust-test-sleep.sh              检查相对 HEAD 的未提交改动
  check-rust-test-sleep.sh --cached     检查暂存区改动（pre-commit 用）
  check-rust-test-sleep.sh --from <ref> 检查 <ref>..HEAD 的改动（支持 --base 别名）
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --cached)
      MODE="cached"
      shift
      ;;
    --from|--base)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "缺少 --from / --base 的 ref" >&2
        usage >&2
        exit 2
      fi
      MODE="from"
      FROM_REF="$2"
      shift 2
      ;;
    --from=*|--base=*)
      MODE="from"
      FROM_REF="${1#*=}"
      if [[ -z "${FROM_REF}" ]]; then
        echo "缺少 --from / --base 的 ref" >&2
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
export RTS_MODE="$MODE"
export RTS_FROM_REF="$FROM_REF"

python3 - <<'PY'
import os
import re
import subprocess
import sys

root = os.getcwd()
mode = os.environ["RTS_MODE"]
from_ref = os.environ.get("RTS_FROM_REF", "")

SLEEP_RE = re.compile(r"\b(?:std::)?thread::sleep\s*\(")
ALLOW_COMMENT_RE = re.compile(r"//\s*allow-test-sleep:\s*\S")
WHILE_RE = re.compile(r"\bwhile\b\s+(.+)$")
FOR_OR_LOOP_RE = re.compile(r"\b(?:for\b.+|loop)\s*$")
EXIT_CTRL_RE = re.compile(r"\b(?:break|return)\b")


def is_test_file(rel_path: str) -> bool:
    parts = rel_path.replace("\\", "/").split("/")
    name = parts[-1]
    if len(parts) >= 2 and parts[0] == "src-tauri" and parts[1] == "tests":
        return True
    if any(part == "tests" or part.endswith("_tests") for part in parts[:-1]):
        return True
    return (
        name in ("tests.rs", "test.rs")
        or name.startswith("tests_")
        or name.endswith(("_tests.rs", "_test.rs", "_test_fixtures.rs", "_test_support.rs"))
        or name == "test_support.rs"
    )


def collect_added_lines():
    added = {}
    targets = ["src-tauri/src", "src-tauri/tests"]
    if mode == "from":
        diff_cmd = ["git", "diff", "-U0", f"{from_ref}..HEAD", "--", *targets]
    elif mode == "cached":
        diff_cmd = ["git", "diff", "--cached", "-U0", "--", *targets]
    else:
        diff_cmd = ["git", "diff", "-U0", "HEAD", "--", *targets]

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
        if cur_path is None or not cur_path.endswith(".rs"):
            continue
        if raw.startswith("+") and not raw.startswith("+++"):
            added.setdefault(cur_path, set()).add(line_no)
            line_no += 1
        elif not raw.startswith("-"):
            line_no += 1

    if mode == "working":
        untracked = subprocess.check_output(
            ["git", "ls-files", "--others", "--exclude-standard", "--", *targets],
            text=True,
            errors="replace",
        )
        for rel in untracked.splitlines():
            if not rel.endswith(".rs"):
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


def strip_line_comment(raw: str) -> str:
    idx = raw.find("//")
    if idx == -1:
        return raw
    return raw[:idx]


def find_cfg_test_lines(lines: list[str]) -> set[int]:
    test_lines = set()
    pending_cfg_test = False
    in_test_block = False
    depth = 0
    for idx, raw in enumerate(lines, start=1):
        stripped = raw.strip()
        if not in_test_block:
            if re.search(r"#\[\s*cfg\s*\(\s*test\s*\)\s*\]", stripped):
                pending_cfg_test = True
                test_lines.add(idx)
                continue
            if pending_cfg_test:
                test_lines.add(idx)
                code = strip_line_comment(raw)
                opens = code.count("{")
                closes = code.count("}")
                if opens > 0:
                    in_test_block = True
                    depth = opens - closes
                    pending_cfg_test = False
                    if depth <= 0:
                        in_test_block = False
                        depth = 0
                elif stripped.endswith(";"):
                    pending_cfg_test = False
        else:
            test_lines.add(idx)
            code = strip_line_comment(raw)
            depth += code.count("{") - code.count("}")
            if depth <= 0:
                in_test_block = False
                depth = 0
    return test_lines


def find_polling_loop_lines(lines: list[str]) -> set[int]:
    """返回属于轮询循环（非 while true 条件循环，或块内含 break/return 的 loop/for/while true）的行号集合。"""
    blocks = []
    stack = []
    prev_header = ""
    for idx, raw in enumerate(lines, start=1):
        code = strip_line_comment(raw)
        stripped = code.strip()
        search_pos = 0
        while True:
            next_open = code.find("{", search_pos)
            next_close = code.find("}", search_pos)
            if next_open == -1 and next_close == -1:
                break
            if next_open != -1 and (next_close == -1 or next_open < next_close):
                before_brace = code[search_pos:next_open].strip()
                header = before_brace if before_brace else prev_header
                # 若 header 不以循环关键字开头，检查上一行拼接（如多行 for/while）。
                kind = None
                while_match = WHILE_RE.search(header)
                if while_match:
                    cond = while_match.group(1).strip()
                    kind = "while_true" if cond == "true" else "while_cond"
                elif FOR_OR_LOOP_RE.search(header):
                    kind = "loop_or_for"
                stack.append({"kind": kind, "start": idx, "end": None, "has_exit": False})
                prev_header = ""
                search_pos = next_open + 1
            else:
                if stack:
                    blk = stack.pop()
                    blk["end"] = idx
                    if blk["kind"] is not None:
                        blocks.append(blk)
                search_pos = next_close + 1
        if stack and EXIT_CTRL_RE.search(code):
            for blk in stack:
                blk["has_exit"] = True
        if stripped and not stripped.endswith((";", "}", "{")):
            prev_header = f"{prev_header} {stripped}".strip()
        elif stripped.endswith((";", "}")):
            prev_header = ""

    allowed = set()
    for blk in blocks:
        if blk["kind"] == "while_cond" or (
            blk["kind"] in ("while_true", "loop_or_for") and blk["has_exit"]
        ):
            allowed.update(range(blk["start"], blk["end"] + 1))
    return allowed


added_by_file = collect_added_lines()
if not added_by_file:
    print("Rust 测试盲等检查通过（无新增测试 thread::sleep）。")
    sys.exit(0)

violations = []
checked_test_files = 0
for rel_path, touched in sorted(added_by_file.items()):
    src = read_source(rel_path)
    if src is None:
        continue
    lines = src.splitlines()
    test_file = is_test_file(rel_path)
    cfg_test_lines = set() if test_file else find_cfg_test_lines(lines)
    if not test_file and not cfg_test_lines:
        continue

    checked_test_files += 1
    polling_lines = find_polling_loop_lines(lines)

    for ln in sorted(touched):
        if ln < 1 or ln > len(lines):
            continue
        if not test_file and ln not in cfg_test_lines:
            continue
        raw = lines[ln - 1]
        prev_raw = lines[ln - 2] if ln >= 2 else ""
        if ALLOW_COMMENT_RE.search(raw) or ALLOW_COMMENT_RE.search(prev_raw):
            continue
        if ln in polling_lines:
            continue
        code = strip_line_comment(raw)
        if not code.strip():
            continue
        if SLEEP_RE.search(code):
            violations.append(
                f"{rel_path}:{ln}: Rust 测试新增一次性 thread::sleep(...) 盲等，高负载下易发生时序竞态假绿；请改用 #[cfg(test)] 同步钩子 + mpsc::sync_channel 握手（范式见 src-tauri/src/features/project_terminal/service.rs 的 RestoreTestHooks），或在确需等待真实外部时间窗口时加注释 \"// allow-test-sleep: <原因>\"。"
            )

if violations:
    print("Rust 测试盲等检查失败：", file=sys.stderr)
    for item in violations:
        print(f"  - {item}", file=sys.stderr)
    sys.exit(1)

print(f"Rust 测试盲等检查通过（检查 {checked_test_files} 个含测试的 Rust 文件，0 违规）。")
PY
