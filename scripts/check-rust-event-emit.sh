#!/usr/bin/env bash
# diff 里新增的 app.emit / app_handle.emit 必须位于函数名以 emit_ 开头的函数中，
# 且新增的已知事件 emit_* 调用须已在 docs/architecture-design/tauri-contract.md 的 Event 注册表生产者列登记。
# 只检查新增调用，不追溯存量。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${RUS_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"
MODE="working"
FROM_REF=""

usage() {
  cat <<'USAGE'
用法:
  check-rust-event-emit.sh              检查相对 HEAD 的未提交新增 emit
  check-rust-event-emit.sh --cached     检查暂存区新增 emit（pre-commit 用）
  check-rust-event-emit.sh --from <ref> 检查 <ref>..HEAD 的新增 emit（支持 --base 别名）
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
    -h|--help) usage; exit 0;;
    *) echo "未知参数：$1" >&2; usage >&2; exit 2;;
  esac
done

cd "$REPO_ROOT"
export RUS_MODE="$MODE"
export RUS_FROM_REF="$FROM_REF"
python3 - <<'PY'
import os
import re
import subprocess
import sys

root = os.getcwd()
mode = os.environ["RUS_MODE"]
from_ref = os.environ.get("RUS_FROM_REF", "")
emit_re = re.compile(r"\b(?:app|app_handle)\.emit\s*\(")
fn_re = re.compile(r"\bfn\s+([A-Za-z_][A-Za-z0-9_]*)\s*[<(]")
fn_def_re = re.compile(
    r"(?m)^[ \t]*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\b"
)
const_event_re = re.compile(
    r'\bconst\s+([A-Z0-9_]+)\s*:\s*&str\s*=\s*"([a-z0-9-]+)"\s*;'
)
emit_call_arg_re = re.compile(
    r'\.emit(?:_to)?\s*\([^)]*?([A-Z][A-Z0-9_]+|"[a-z0-9-]+")'
)
emit_fn_call_re = re.compile(r"\b(emit_[a-z0-9_]+)\s*\(")
contract_rel_path = "docs/architecture-design/tauri-contract.md"


def git(*args):
    return subprocess.check_output(["git", *args], text=True, errors="replace")


def git_quiet(*args):
    return subprocess.check_output(
        ["git", *args], text=True, errors="replace", stderr=subprocess.DEVNULL
    )


def is_test_file(rel_path: str) -> bool:
    norm = rel_path.replace("\\", "/")
    parts = norm.split("/")
    name = parts[-1]
    if any(part in ("tests", "test_support") or part.endswith("_tests") for part in parts[:-1]):
        return True
    return (
        name in ("tests.rs", "test.rs", "test_support.rs")
        or name.startswith("tests_")
        or name.endswith(("_tests.rs", "_test.rs", "_test_support.rs", "_test_fixtures.rs"))
    )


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


def strip_cfg_test_text(text: str) -> str:
    lines = text.splitlines()
    test_lines = find_cfg_test_lines(lines)
    return "\n".join(line for idx, line in enumerate(lines, start=1) if idx not in test_lines)


def added_lines():
    if mode == "from":
        diff = git("diff", "-U0", f"{from_ref}...HEAD", "--", "src-tauri/src")
    elif mode == "cached":
        diff = git("diff", "--cached", "-U0", "--", "src-tauri/src")
    else:
        diff = git("diff", "-U0", "HEAD", "--", "src-tauri/src")
    path = None
    new_line = 0
    for raw in diff.splitlines():
        if raw.startswith("diff --git "):
            path = None
            continue
        if raw.startswith("+++ b/"):
            path = raw[6:]
            continue
        if raw.startswith("@@"):
            match = re.search(r"\+(\d+)", raw)
            new_line = int(match.group(1)) if match else 0
            continue
        if path is None or not path.endswith(".rs"):
            continue
        if raw.startswith("+") and not raw.startswith("+++"):
            yield path, new_line, raw[1:]
            new_line += 1
        elif raw.startswith("-") and not raw.startswith("---"):
            continue
        else:
            new_line += 1


def read_new_file(rel):
    if mode == "cached":
        try:
            text = git_quiet("show", f":{rel}")
        except subprocess.CalledProcessError:
            return []
        return text.splitlines()
    if mode == "working":
        full = os.path.join(root, rel)
        if os.path.exists(full):
            with open(full, encoding="utf-8", errors="replace") as handle:
                return handle.read().splitlines()
        return []
    try:
        text = git_quiet("show", f"HEAD:{rel}")
    except subprocess.CalledProcessError:
        return []
    return text.splitlines()


def enclosing_function(lines, line_number):
    for index in range(min(line_number, len(lines)) - 1, -1, -1):
        match = fn_re.search(lines[index])
        if match:
            return match.group(1)
    return ""


def expand_producer_paths(cell: str) -> set[str]:
    expanded = set()
    for tok in re.findall(r"`([^`]+)`", cell):
        norm = tok.strip()
        if "{" in norm and "}" in norm:
            match = re.match(r"^([^{]*)\{([^}]+)\}(.*)$", norm)
            if match:
                pre, mid, suf = match.groups()
                for part in mid.split(","):
                    expanded.add((pre + part.strip() + suf).removeprefix("src-tauri/src/"))
                continue
        expanded.add(norm.removeprefix("src-tauri/src/"))
    return {p for p in expanded if p.endswith(".rs")}


def load_contract_events() -> dict[str, tuple[str, set[str]]]:
    contract_path = os.path.join(root, contract_rel_path)
    if not os.path.isfile(contract_path):
        return {}
    with open(contract_path, encoding="utf-8", errors="replace") as handle:
        lines = handle.read().splitlines()
    in_event_table = False
    events = {}
    for line in lines:
        if line.startswith("## Event 注册表"):
            in_event_table = True
            continue
        if in_event_table and line.startswith("## "):
            break
        if in_event_table and line.startswith("| `"):
            cols = [c.strip() for c in re.split(r"(?<!\\)\|", line.strip().strip("|"))]
            if len(cols) >= 3:
                event_name = cols[0].strip("`")
                producer_cell = cols[2]
                events[event_name] = (producer_cell, expand_producer_paths(producer_cell))
    return events


def read_src_index_file(rel: str) -> str:
    if mode == "cached":
        try:
            return git_quiet("show", f":{rel}")
        except subprocess.CalledProcessError:
            return ""
    full = os.path.join(root, rel)
    if os.path.isfile(full):
        with open(full, encoding="utf-8", errors="replace") as handle:
            return handle.read()
    return ""


def build_event_index(events: dict[str, tuple[str, set[str]]]):
    if not events:
        return {}, {}, {}
    sources = {}
    if mode == "cached":
        try:
            listed = git_quiet("ls-files", "--cached", "--", "src-tauri/src").splitlines()
        except subprocess.CalledProcessError:
            return {}, {}, {}
        rel_paths = sorted(
            {rel for rel in listed if rel.endswith(".rs") and not is_test_file(rel)}
        )
    else:
        src_root = os.path.join(root, "src-tauri", "src")
        if not os.path.isdir(src_root):
            return {}, {}, {}
        rel_paths = []
        for dirpath, _dirnames, filenames in os.walk(src_root):
            for filename in sorted(filenames):
                if not filename.endswith(".rs"):
                    continue
                full = os.path.join(dirpath, filename)
                rel = os.path.relpath(full, root).replace(os.sep, "/")
                if not is_test_file(rel):
                    rel_paths.append(rel)
    for rel in rel_paths:
        text = read_src_index_file(rel)
        if text:
            sources[rel] = strip_cfg_test_text(text)

    const_to_event = {}
    for text in sources.values():
        for match in const_event_re.finditer(text):
            if match.group(2) in events:
                const_to_event[match.group(1)] = match.group(2)

    emit_fn_to_events: dict[str, set[str]] = {}
    emit_fn_def_files: dict[str, set[str]] = {}
    for rel, prod in sources.items():
        rel_from_src = rel.removeprefix("src-tauri/src/")
        matches = list(fn_def_re.finditer(prod))
        for idx, match in enumerate(matches):
            fn_name = match.group(1)
            if not fn_name.startswith("emit_"):
                continue
            end = matches[idx + 1].start() if idx + 1 < len(matches) else len(prod)
            body = prod[match.end() : end]
            matched_events = set()
            for em in emit_call_arg_re.finditer(body):
                token = em.group(1)
                if token.startswith('"'):
                    ev = token.strip('"')
                    if ev in events:
                        matched_events.add(ev)
                elif token in const_to_event:
                    matched_events.add(const_to_event[token])
            if matched_events:
                emit_fn_to_events.setdefault(fn_name, set()).update(matched_events)
                emit_fn_def_files.setdefault(fn_name, set()).add(rel_from_src)
    return const_to_event, emit_fn_to_events, emit_fn_def_files


def producer_registered(
    event_name: str,
    rel_from_src: str,
    events: dict[str, tuple[str, set[str]]],
    called_emit_fn: str | None,
    emit_fn_def_files: dict[str, set[str]],
) -> bool:
    producer_cell, expanded_paths = events[event_name]
    if rel_from_src in expanded_paths:
        return True
    if os.path.basename(rel_from_src) in expanded_paths:
        return True
    if (
        called_emit_fn
        and re.search(rf"(?<![A-Za-z0-9_]){re.escape(called_emit_fn)}(?![A-Za-z0-9_])", producer_cell)
        and rel_from_src in emit_fn_def_files.get(called_emit_fn, set())
    ):
        return True
    return False


def check_line_for_contract(
    rel: str,
    line_number: int,
    text: str,
    events: dict[str, tuple[str, set[str]]],
    const_to_event: dict[str, str],
    emit_fn_to_events: dict[str, set[str]],
    emit_fn_def_files: dict[str, set[str]],
    producer_failures: list[str],
    seen_producer: set[tuple[str, int, str]],
):
    code = text.split("//", 1)[0]
    stripped = code.strip()
    if not stripped:
        return
    rel_from_src = rel.removeprefix("src-tauri/src/")
    is_fn_def = bool(fn_def_re.match(code))

    if not is_fn_def:
        for match in emit_fn_call_re.finditer(code):
            fn_name = match.group(1)
            for ev in sorted(emit_fn_to_events.get(fn_name, ())):
                if not producer_registered(ev, rel_from_src, events, fn_name, emit_fn_def_files):
                    key = (rel, line_number, ev)
                    if key not in seen_producer:
                        seen_producer.add(key)
                        producer_failures.append(
                            f"{rel}:{line_number} 调用 {fn_name} 触发事件 `{ev}`，但 `{rel_from_src}` 未在 {contract_rel_path} 的 Event 注册表生产者列登记"
                        )

    for match in emit_call_arg_re.finditer(code):
        token = match.group(1)
        ev = token.strip('"') if token.startswith('"') else const_to_event.get(token)
        if not ev or ev not in events:
            continue
        if not producer_registered(ev, rel_from_src, events, None, emit_fn_def_files):
            key = (rel, line_number, ev)
            if key not in seen_producer:
                seen_producer.add(key)
                producer_failures.append(
                    f"{rel}:{line_number} 直接发射事件 `{ev}`，但 `{rel_from_src}` 未在 {contract_rel_path} 的 Event 注册表生产者列登记"
                )


events = load_contract_events()
const_to_event, emit_fn_to_events, emit_fn_def_files = build_event_index(events)

failures = []
producer_failures = []
seen = set()
seen_producer = set()
file_cache = {}
cfg_test_cache = {}

def ensure_file_loaded(rel: str):
    if rel not in file_cache:
        lines = read_new_file(rel)
        file_cache[rel] = lines
        cfg_test_cache[rel] = find_cfg_test_lines(lines)

for rel, line_number, text in added_lines():
    if emit_re.search(text) and not text.strip().startswith("//"):
        key = (rel, line_number, text.strip())
        if key not in seen:
            seen.add(key)
            ensure_file_loaded(rel)
            name = enclosing_function(file_cache[rel], line_number)
            if not name.startswith("emit_"):
                failures.append(f"{rel}:{line_number} {name or '<unknown>'} 直接调用 emit")
    if events and not is_test_file(rel):
        ensure_file_loaded(rel)
        if line_number not in cfg_test_cache[rel]:
            check_line_for_contract(
                rel,
                line_number,
                text,
                events,
                const_to_event,
                emit_fn_to_events,
                emit_fn_def_files,
                producer_failures,
                seen_producer,
            )

if mode == "working":
    untracked = git("ls-files", "--others", "--exclude-standard", "--", "src-tauri/src")
    for rel in untracked.splitlines():
        if not rel.endswith(".rs"):
            continue
        with open(os.path.join(root, rel), encoding="utf-8", errors="replace") as handle:
            lines = handle.read().splitlines()
        cfg_test_lines = find_cfg_test_lines(lines)
        for index, text in enumerate(lines, start=1):
            if emit_re.search(text) and not text.strip().startswith("//"):
                name = enclosing_function(lines, index)
                if not name.startswith("emit_"):
                    failures.append(f"{rel}:{index} {name or '<unknown>'} 直接调用 emit")
            if events and not is_test_file(rel) and index not in cfg_test_lines:
                check_line_for_contract(
                    rel,
                    index,
                    text,
                    events,
                    const_to_event,
                    emit_fn_to_events,
                    emit_fn_def_files,
                    producer_failures,
                    seen_producer,
                )

if failures:
    print("新增 Tauri emit 必须位于 emit_* 函数中：", file=sys.stderr)
    for failure in failures:
        print(f"  {failure}", file=sys.stderr)
if producer_failures:
    print("新增已知事件调用须在 docs/architecture-design/tauri-contract.md 的 Event 注册表生产者列登记：", file=sys.stderr)
    for failure in producer_failures:
        print(f"  {failure}", file=sys.stderr)
if failures or producer_failures:
    sys.exit(1)
PY