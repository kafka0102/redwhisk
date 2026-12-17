#!/usr/bin/env bash
# diff 里新增的 command reason 字面量必须写入 Tauri 契约。
# 只看 src-tauri/src 的新增行：with_reason("...")、("reason", "...")、=> "reason"，
# 以及把参数转发给 with_reason 的本地 helper 调用。
# reason 须是含大写字母的 camelCase。存量 reason 不追溯。测试文件里的断言不查。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${RUS_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"
FROM_REF=""

usage() {
  cat <<'USAGE'
用法:
  check-rust-command-reasons.sh              检查相对 HEAD 的未提交新增 reason
  check-rust-command-reasons.sh --from <ref> 检查 <ref>..HEAD 的新增 reason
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
python3 - <<'PY'
import os
import re
import subprocess
import sys

root = os.getcwd()
from_ref = os.environ.get("RUS_FROM_REF", "")
contract_path = os.path.join(root, "docs/architecture-design/tauri-contract.md")
call_re = re.compile(r'with_reason\(\s*"([A-Za-z_][A-Za-z0-9_]*)"')
const_call_re = re.compile(
    r'with_reason\(\s*(?:[A-Za-z0-9_]+::)*([A-Z][A-Z0-9_]*)\s*\)'
)
const_decl_re = re.compile(
    r'\bconst\s+([A-Z][A-Z0-9_]*)\s*:\s*&\s*(?:\'static\s+)?str\s*=\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*;'
)
tuple_re = re.compile(r'\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*,\s*"')
arm_re = re.compile(r'=>\s*"([A-Za-z_][A-Za-z0-9_]*)"')
fn_re = re.compile(
    r"(?m)^[ \t]*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)"
)
reason_param_re = re.compile(r"\.with_reason\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)")


def git(*args):
    return subprocess.check_output(["git", *args], text=True, errors="replace")


def is_source(path):
    if path is None or not path.endswith(".rs"):
        return False
    if not path.startswith("src-tauri/src/"):
        return False
    name = os.path.basename(path)
    if name.endswith("_test.rs") or name.endswith("_tests.rs"):
        return False
    return "/tests/" not in path


def code_only(text):
    return text.split("//", 1)[0]


def is_reason(token):
    return bool(re.fullmatch(r"[a-z][A-Za-z0-9]*", token) and re.search(r"[A-Z]", token))


def reason_helper_names(text):
    matches = list(fn_re.finditer(text))
    names = set()
    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
        body = text[match.end() : end]
        parameter = reason_param_re.search(body)
        if parameter is not None:
            names.add(match.group(1))
    return names


def helper_call_re(pattern):
    return re.compile(
        rf"\b{re.escape(pattern)}\s*\(\s*\"([A-Za-z_][A-Za-z0-9_]*)\""
    )


def helper_const_call_re(pattern):
    return re.compile(
        rf"\b{re.escape(pattern)}\s*\(\s*(?:[A-Za-z0-9_]+::)*([A-Z][A-Z0-9_]*)\s*(?:,|\))"
    )


def load_reason_consts():
    const_map = {}
    src_root = os.path.join(root, "src-tauri", "src")
    if not os.path.isdir(src_root):
        return const_map
    for dirpath, _dirnames, filenames in os.walk(src_root):
        for filename in filenames:
            full_path = os.path.join(dirpath, filename)
            rel_path = os.path.relpath(full_path, root).replace(os.sep, "/")
            if not is_source(rel_path):
                continue
            with open(full_path, encoding="utf-8") as handle:
                text = handle.read()
            for match in const_decl_re.finditer(text):
                name, token = match.group(1), match.group(2)
                if is_reason(token):
                    const_map.setdefault(name, set()).add(token)
    return const_map


def literals(text, helper_names=(), const_map=None):
    line = code_only(text)
    found = []
    consts = const_map or {}
    for pattern in (call_re, tuple_re, arm_re):
        for match in pattern.finditer(line):
            token = match.group(1)
            if is_reason(token):
                found.append(token)
    for match in const_call_re.finditer(line):
        for token in sorted(consts.get(match.group(1), ())):
            found.append(token)
    for helper in helper_names:
        for match in helper_call_re(helper).finditer(line):
            token = match.group(1)
            if is_reason(token):
                found.append(token)
        for match in helper_const_call_re(helper).finditer(line):
            for token in sorted(consts.get(match.group(1), ())):
                found.append(token)
    return found


def diff_has_source_changes(diff):
    path = None
    for raw in diff.splitlines():
        if raw.startswith("diff --git "):
            path = None
            continue
        if raw.startswith("+++ b/"):
            path = raw[6:]
            continue
        if not is_source(path):
            continue
        if raw.startswith("+") and not raw.startswith("+++"):
            return True
    return False


def parse_diff(diff, const_map=None):
    path = None
    added = set()
    removed = set()
    helpers = set()
    for raw in diff.splitlines():
        if raw.startswith("diff --git "):
            path = None
            helpers = set()
            continue
        if raw.startswith("+++ b/"):
            path = raw[6:]
            if is_source(path):
                with open(os.path.join(root, path), encoding="utf-8") as handle:
                    helpers = reason_helper_names(handle.read())
            continue
        if not is_source(path):
            continue
        if raw.startswith("+") and not raw.startswith("+++"):
            added.update(literals(raw[1:], helpers, const_map))
        elif raw.startswith("-") and not raw.startswith("---"):
            removed.update(literals(raw[1:], helpers, const_map))
    return added - removed


def untracked_reasons(const_map=None, paths=None):
    found = set()
    if paths is None:
        listing = git("ls-files", "--others", "--exclude-standard", "--", "src-tauri/src")
        paths = [rel for rel in listing.splitlines() if is_source(rel)]
    for rel in paths:
        if not is_source(rel):
            continue
        with open(os.path.join(root, rel), encoding="utf-8") as handle:
            text = handle.read()
            helpers = reason_helper_names(text)
            for line in text.splitlines():
                found.update(literals(line, helpers, const_map))
    return found


def added_reasons():
    if from_ref:
        diff = git("diff", "-U0", f"{from_ref}...HEAD", "--", "src-tauri/src")
        if not diff_has_source_changes(diff):
            return set()
        const_map = load_reason_consts()
        return parse_diff(diff, const_map)
    diff = git("diff", "-U0", "HEAD", "--", "src-tauri/src")
    has_diff = diff_has_source_changes(diff)
    listing = git("ls-files", "--others", "--exclude-standard", "--", "src-tauri/src")
    untracked = [rel for rel in listing.splitlines() if is_source(rel)]
    if not has_diff and not untracked:
        return set()
    const_map = load_reason_consts()
    found = parse_diff(diff, const_map) if has_diff else set()
    if untracked:
        found |= untracked_reasons(const_map, untracked)
    return found


def contract_has(token, contract):
    return re.search(rf"(?<![A-Za-z0-9_]){re.escape(token)}(?![A-Za-z0-9_])", contract) is not None


reasons = sorted(added_reasons())
if not reasons:
    print("没有新增 command reason。契约检查通过。")
    sys.exit(0)

with open(contract_path, encoding="utf-8") as handle:
    contract = handle.read()

missing = [token for token in reasons if not contract_has(token, contract)]
if missing:
    print("新增 command reason 没有写入 docs/architecture-design/tauri-contract.md。")
    for token in missing:
        print(f"  {token}")
    sys.exit(1)

print("新增 command reason 的契约检查通过。")
PY
