#!/usr/bin/env bash
# 拦截 Rust 生产代码四类机械反模式：
# 1. 在非测试代码中实例化测试替身（InMemorySecretStore::new / FixedForge::new）；
# 2. 对常见字符串/文本变量或字面量偏移直接做不安全的字节切片（[..N] / [.."...".len()]），易在非 ASCII 边界 panic；
# 3. 新增同步 #[tauri::command] pub fn（阻塞型命令须改用 pub async fn + spawn_blocking，纯内存命令需显式 // allow-sync-tauri-command:）；
# 4. 在白名单外的生产业务代码中直接实例化 KeyringSecretStore（集成测试下 cfg(test) 为 false 会误触宿主钥匙串）。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${RPS_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"
MODE="working"
FROM_REF=""

usage() {
  cat <<'USAGE'
用法:
  check-rust-prod-safety.sh              检查相对 HEAD 的未提交改动
  check-rust-prod-safety.sh --cached     检查暂存区改动（pre-commit 用）
  check-rust-prod-safety.sh --from <ref> 检查 <ref>..HEAD 的改动（支持 --base 别名）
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
export RPS_MODE="$MODE"
export RPS_FROM_REF="$FROM_REF"

python3 - <<'PY'
import os
import re
import subprocess
import sys

root = os.getcwd()
mode = os.environ["RPS_MODE"]
from_ref = os.environ.get("RPS_FROM_REF", "")

TEST_DOUBLE_RE = re.compile(r"\b(?:InMemorySecretStore|FixedForge)::new\s*\(")
KEYRING_STORE_RE = re.compile(r"\bKeyringSecretStore::(?:default|new)\s*\(")
KEYRING_STORE_ALLOWLIST = {
    "src-tauri/src/app_state.rs",
    "src-tauri/src/secret_store.rs",
}
STR_LITERAL_SLICE_RE = re.compile(
    r'\[(?:\s*\d+\s*)?\.\.(?:=|(?:\s*))?"[^"]*"\s*\.len\s*\(\s*\)\s*\]'
)
STR_IDENT_SLICE_RE = re.compile(
    r'\b(?:trimmed|text|raw|input|line|key|name|value|str|body|title|summary|message|prompt|url|path_str|prefix|suffix|token)\s*\[\s*(?:\d+\s*)?\.\.=?\s*[A-Za-z0-9_.:()]+\s*\]'
)
ALLOW_SLICE_COMMENT_RE = re.compile(r"//\s*allow-unchecked-slice:")
TAURI_CMD_ATTR_RE = re.compile(r"#\[\s*tauri::command\b")
SYNC_PUB_FN_RE = re.compile(r"^\s*pub(?:\([^)]*\))?\s+fn\s+([A-Za-z_][A-Za-z0-9_]*)\b")
ALLOW_SYNC_CMD_RE = re.compile(r"//\s*allow-sync-tauri-command:")


def is_test_file(rel_path: str) -> bool:
    parts = rel_path.replace("\\", "/").split("/")
    name = parts[-1]
    if any(part in ("tests", "test_support") or part.endswith("_tests") for part in parts[:-1]):
        return True
    return (
        name in ("tests.rs", "test.rs", "test_support.rs")
        or name.startswith("tests_")
        or name.endswith(("_tests.rs", "_test.rs", "_test_support.rs", "_test_fixtures.rs"))
    )


def collect_added_lines():
    added = {}
    if mode == "from":
        diff_cmd = ["git", "diff", "-U0", f"{from_ref}..HEAD", "--", "src-tauri/src"]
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


added_by_file = collect_added_lines()
if not added_by_file:
    print("Rust 生产安全守卫检查通过（无新增生产 Rust 行）。")
    sys.exit(0)

violations = []
for rel_path, touched in sorted(added_by_file.items()):
    src = read_source(rel_path)
    if src is None:
        continue
    lines = src.splitlines()
    cfg_test_lines = find_cfg_test_lines(lines)
    for ln in sorted(touched):
        if ln in cfg_test_lines or ln < 1 or ln > len(lines):
            continue
        raw = lines[ln - 1]
        code = raw.split("//", 1)[0]
        if not code.strip():
            continue
        if TEST_DOUBLE_RE.search(code):
            violations.append(
                f"{rel_path}:{ln}: 禁止在生产代码中实例化测试替身 ({code.strip()})；请通过注入真实 trait / SecretStore 依赖处理。"
            )
        if rel_path not in KEYRING_STORE_ALLOWLIST and KEYRING_STORE_RE.search(code):
            violations.append(
                f"{rel_path}:{ln}: 禁止在生产业务代码中直接实例化 KeyringSecretStore ({code.strip()})；集成测试下 cfg(test) 为 false 会误触宿主钥匙串，请通过 &dyn SecretStore 或 Option<&dyn SecretStore> 参数注入。"
            )
        if not ALLOW_SLICE_COMMENT_RE.search(raw):
            if STR_LITERAL_SLICE_RE.search(code) or STR_IDENT_SLICE_RE.search(code):
                violations.append(
                    f"{rel_path}:{ln}: 避免直接对文本做固定字节偏移切片 ({code.strip()})，遇非 ASCII UTF-8 易 panic；请改用 .as_bytes().get(..) 或 .get(..)。"
                )
        fn_match = SYNC_PUB_FN_RE.match(code)
        if fn_match and not ALLOW_SYNC_CMD_RE.search(raw):
            attr_line = None
            has_allow_comment = False
            for back in range(1, min(8, ln)):
                prev_idx = ln - back
                if prev_idx in cfg_test_lines:
                    break
                prev_raw = lines[prev_idx - 1]
                if ALLOW_SYNC_CMD_RE.search(prev_raw):
                    has_allow_comment = True
                prev_code = prev_raw.split("//", 1)[0].strip()
                if not prev_code:
                    continue
                if TAURI_CMD_ATTR_RE.search(prev_code):
                    attr_line = prev_idx
                    break
                if not prev_code.startswith("#["):
                    break
            if attr_line is not None and not has_allow_comment:
                fn_name = fn_match.group(1)
                violations.append(
                    f"{rel_path}:{ln}: 禁止新增同步 #[tauri::command] pub fn {fn_name}；请改用 pub async fn + tauri::async_runtime::spawn_blocking（纯内存非阻塞命令可标注 // allow-sync-tauri-command: <原因>）。"
                )

if violations:
    print("Rust 生产安全守卫检查失败：", file=sys.stderr)
    for item in violations:
        print(f"  - {item}", file=sys.stderr)
    sys.exit(1)

print(f"Rust 生产安全守卫检查通过（检查 {len(added_by_file)} 个生产 Rust 文件，0 违规）。")
PY
