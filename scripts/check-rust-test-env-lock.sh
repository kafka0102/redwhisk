#!/usr/bin/env bash
# 拦截未持有 crate::agent::test_support::pty_test_lock() 的 Rust 测试环境变量修改，
# 防止并行 cargo test 下 HOME / XDG_CONFIG_HOME / PATH / SHELL / ZDOTDIR 相互污染。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${RTEL_ROOT:-$(cd "${SCRIPT_DIR}/.." && pwd)}"
MODE="working"
FROM_REF=""

usage() {
  cat <<'USAGE'
用法:
  check-rust-test-env-lock.sh              检查相对 HEAD 的未提交改动
  check-rust-test-env-lock.sh --cached     检查暂存区改动（pre-commit 用）
  check-rust-test-env-lock.sh --from <ref> 检查 <ref>..HEAD 的改动（支持 --base 别名）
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
export RTEL_MODE="$MODE"
export RTEL_FROM_REF="$FROM_REF"

python3 - <<'PY'
import os
import re
import subprocess
import sys

root = os.getcwd()
mode = os.environ["RTEL_MODE"]
from_ref = os.environ.get("RTEL_FROM_REF", "")

ENV_MUTATION_RE = re.compile(r"\b(?:std::)?env::(?:set_var|remove_var)\s*\(")
ALLOW_COMMENT_RE = re.compile(r"//\s*allow-env-without-pty-lock:")
PTY_LOCK_RE = re.compile(r"\bpty_test_lock\b")


def is_support_file(rel_path: str) -> bool:
    parts = rel_path.replace("\\", "/").split("/")
    name = parts[-1]
    if "test_support" in parts[:-1]:
        return True
    return name == "test_support.rs" or name.endswith("_test_support.rs")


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
        or name.endswith(("_tests.rs", "_test.rs", "_test_fixtures.rs"))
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
        if cur_path is None or not cur_path.endswith(".rs") or is_support_file(cur_path):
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
            if not rel.endswith(".rs") or is_support_file(rel):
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
                opens = raw.count("{")
                closes = raw.count("}")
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
            depth += raw.count("{") - raw.count("}")
            if depth <= 0:
                in_test_block = False
                depth = 0
    return test_lines


def strip_line_comment(raw: str) -> str:
    stripped = raw.lstrip()
    if stripped.startswith("//"):
        return ""
    return raw


added_by_file = collect_added_lines()
if not added_by_file:
    print("Rust 测试环境锁检查通过（无新增测试环境变量修改）。")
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
    non_comment_src = "\n".join(strip_line_comment(line) for line in lines)
    has_pty_lock = bool(PTY_LOCK_RE.search(non_comment_src))
    if has_pty_lock:
        continue

    for ln in sorted(touched):
        if ln < 1 or ln > len(lines):
            continue
        if not test_file and ln not in cfg_test_lines:
            continue
        raw = lines[ln - 1]
        if ALLOW_COMMENT_RE.search(raw):
            continue
        code = strip_line_comment(raw)
        if not code.strip():
            continue
        if ENV_MUTATION_RE.search(code):
            violations.append(
                f"{rel_path}:{ln}: 测试代码修改进程级环境变量 ({code.strip()}) 但未使用 crate::agent::test_support::pty_test_lock() 串行保护，避免自建局部 Mutex 造成并发污染。"
            )
            break

if violations:
    print("Rust 测试环境锁检查失败：", file=sys.stderr)
    for item in violations:
        print(f"  - {item}", file=sys.stderr)
    sys.exit(1)

print(f"Rust 测试环境锁检查通过（检查 {checked_test_files} 个含测试的 Rust 文件，0 违规）。")
PY