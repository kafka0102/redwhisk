#!/usr/bin/env bash
# 拦截 src-tauri/src 生产代码中绕过 SQLite 连接池的直接开库与重复迁移：
# 在白名单之外，禁止调用 DatabaseConfig::new(...).open(...)、同函数绑定 DatabaseConfig 后调用 <var>.open(...)，
# 或直接调用 MigrationRunner::default() / MigrationRunner::new()。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${RDBP_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"
MODE="all"
FROM_REF=""

usage() {
  cat <<'USAGE'
用法:
  check-rust-db-pool-bypass.sh              全量扫描工作区 src-tauri/src/**/*.rs 生产代码
  check-rust-db-pool-bypass.sh --cached     检查暂存区触及的 src-tauri/src/**/*.rs 索引内容（pre-commit 用）
  check-rust-db-pool-bypass.sh --from <ref> 检查 <ref>...HEAD 触及文件的 HEAD 快照
  check-rust-db-pool-bypass.sh -h|--help    显示此帮助
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --cached)
      if [[ "${MODE}" == "from" ]]; then
        echo "参数冲突：--cached 不能与 --from 同时使用" >&2
        usage >&2
        exit 2
      fi
      MODE="cached"
      shift
      ;;
    --from)
      if [[ "${MODE}" == "cached" ]]; then
        echo "参数冲突：--from 不能与 --cached 同时使用" >&2
        usage >&2
        exit 2
      fi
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
      if [[ "${MODE}" == "cached" ]]; then
        echo "参数冲突：--from 不能与 --cached 同时使用" >&2
        usage >&2
        exit 2
      fi
      MODE="from"
      FROM_REF="${1#--from=}"
      if [[ -z "${FROM_REF}" ]]; then
        echo "缺少 --from 的 ref" >&2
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
export RDBP_MODE="$MODE"
export RDBP_FROM_REF="$FROM_REF"
export PYTHONDONTWRITEBYTECODE=1
export PYTHONPATH="${SCRIPT_DIR}/lib${PYTHONPATH:+:${PYTHONPATH}}"

python3 - <<'PY'
from __future__ import annotations

import os
import re
import subprocess
import sys

from rust_source_scan import (
    RustStructure,
    analyze_rust_structure,
    collect_cfg_test_targets,
    is_cfg_test_module_path,
    is_test_file,
    line_of,
    norm_rel,
)

root = os.getcwd()
mode = os.environ["RDBP_MODE"]
from_ref = os.environ.get("RDBP_FROM_REF", "")

ALLOWED_METHODS = {
    ("src-tauri/src/local_data_service.rs", "initialize"),
    ("src-tauri/src/local_data_service.rs", "new"),
    ("src-tauri/src/db/connection.rs", "open_or_migrate_with"),
    ("src-tauri/src/db/connection.rs", "open"),
}
ALLOWED_FILES = {
    "src-tauri/src/db/migrations.rs",
}

DB_CONFIG_NEW_RE = re.compile(r"\bDatabaseConfig\s*::\s*new\s*\(")
LET_DB_CONFIG_RE = re.compile(
    r"\blet\s+(?:mut\s+)?([A-Za-z_][A-Za-z0-9_]*)(?:\s*:\s*[^=;]+)?\s*=\s*(?:&\s*(?:mut\s+)?)?(?:::\s*)?(?:[A-Za-z_][A-Za-z0-9_]*\s*::\s*)*DatabaseConfig\s*::\s*new\s*\("
)
VAR_OPEN_RE = re.compile(r"(?<![A-Za-z0-9_:])([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*open\s*\(")
DOT_OPEN_PREFIX_RE = re.compile(r"\s*\.\s*open\s*\(")
MIGRATION_RUNNER_RE = re.compile(r"\bMigrationRunner\s*::\s*(?:default|new)\s*\(")
NON_OPEN_RECEIVERS = {
    "options",
    "open_options",
    "file",
    "fs",
    "opener",
    "cmd",
    "command",
}


def run_git_text(cmd: list[str]) -> str:
    try:
        return subprocess.check_output(
            cmd,
            text=True,
            errors="replace",
            stderr=subprocess.PIPE,
        )
    except subprocess.CalledProcessError as exc:
        detail = (exc.stderr or "").strip() or str(exc)
        print(f"错误：执行 git 命令失败（{' '.join(cmd)}）：{detail}", file=sys.stderr)
        sys.exit(2)


def list_all_source_files() -> list[str]:
    if mode == "all":
        files: set[str] = set()
        if os.path.isdir(os.path.join(root, ".git")) or os.path.isfile(os.path.join(root, ".git")):
            out = run_git_text(
                ["git", "ls-files", "--cached", "--others", "--exclude-standard", "--", "src-tauri/src"]
            )
            for rel in out.splitlines():
                rel = norm_rel(rel)
                if rel.endswith(".rs") and os.path.isfile(os.path.join(root, rel)):
                    files.add(rel)
        else:
            src_root = os.path.join(root, "src-tauri", "src")
            if os.path.isdir(src_root):
                for dirpath, _, filenames in os.walk(src_root):
                    for fn in filenames:
                        if fn.endswith(".rs"):
                            files.add(norm_rel(os.path.relpath(os.path.join(dirpath, fn), root)))
        return sorted(files)

    if mode == "cached":
        out = run_git_text(["git", "ls-files", "--cached", "--", "src-tauri/src"])
    else:
        out = run_git_text(["git", "ls-tree", "-r", "--name-only", "HEAD", "--", "src-tauri/src"])
    return sorted({norm_rel(rel) for rel in out.splitlines() if rel.endswith(".rs")})


def collect_target_files(all_files: list[str]) -> list[str]:
    if mode == "all":
        return all_files
    if mode == "cached":
        diff_cmd = [
            "git",
            "diff",
            "--cached",
            "--name-only",
            "--diff-filter=ACMR",
            "--",
            "src-tauri/src",
        ]
    else:
        diff_cmd = [
            "git",
            "diff",
            "--name-only",
            "--diff-filter=ACMR",
            f"{from_ref}...HEAD",
            "--",
            "src-tauri/src",
        ]
    out = run_git_text(diff_cmd)
    return sorted({norm_rel(rel) for rel in out.splitlines() if rel.endswith(".rs")})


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


def find_matching_paren(text: str, open_idx: int) -> int | None:
    depth = 1
    i = open_idx + 1
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return None


def enclosing_fn_name(fn_ranges: list[tuple[int, int, str]], offset: int) -> str | None:
    best_span = None
    best_name = None
    for start, end, name in fn_ranges:
        if start <= offset < end:
            span = end - start
            if best_span is None or span < best_span:
                best_span = span
                best_name = name
    return best_name


def scan_file(
    rel_path: str,
    raw: str,
    parsed: RustStructure | None = None,
) -> tuple[list[str], int, int]:
    if rel_path in ALLOWED_FILES:
        return [], 0, 0
    info = parsed if parsed is not None else analyze_rust_structure(raw)
    line_starts = info.line_starts
    prod_text = info.prod_text
    fn_ranges = info.fn_ranges

    violations: list[tuple[int, str]] = []
    seen_open_offsets: set[int] = set()
    open_count = 0
    migration_count = 0

    for m in DB_CONFIG_NEW_RE.finditer(prod_text):
        open_paren = m.end() - 1
        close_paren = find_matching_paren(prod_text, open_paren)
        if close_paren is None:
            continue
        m_open = DOT_OPEN_PREFIX_RE.match(prod_text[close_paren + 1 :])
        if not m_open:
            continue
        fn_name = enclosing_fn_name(fn_ranges, m.start())
        if (rel_path, fn_name) in ALLOWED_METHODS:
            continue
        ln = line_of(line_starts, m.start())
        fn_label = fn_name or "<module>"
        open_abs = close_paren + 1 + m_open.start()
        seen_open_offsets.add(open_abs)
        open_count += 1
        violations.append(
            (
                ln,
                f"  {rel_path}:{ln} (fn {fn_label}): 禁止在白名单之外调用 DatabaseConfig::new(...).open()，请改用 open_or_migrate_with 或 open_initialized",
            )
        )

    for start, end, fn_name in fn_ranges:
        if (rel_path, fn_name) in ALLOWED_METHODS:
            continue
        body = prod_text[start:end]
        if not DB_CONFIG_NEW_RE.search(body):
            continue
        bound_vars = {m.group(1) for m in LET_DB_CONFIG_RE.finditer(body)}
        for m_var in VAR_OPEN_RE.finditer(body):
            abs_dot = start + m_var.end(1)
            if abs_dot in seen_open_offsets:
                continue
            var_name = m_var.group(1)
            if var_name not in bound_vars and var_name.lower() in NON_OPEN_RECEIVERS:
                continue
            if var_name not in bound_vars and not any(
                token in var_name.lower() for token in ("db", "database", "config", "cfg")
            ):
                continue
            seen_open_offsets.add(abs_dot)
            ln = line_of(line_starts, start + m_var.start(1))
            open_count += 1
            violations.append(
                (
                    ln,
                    f"  {rel_path}:{ln} (fn {fn_name}): 同函数含 DatabaseConfig::new 且调用 {var_name}.open()，请改用 open_or_migrate_with 或 open_initialized",
                )
            )

    for m in MIGRATION_RUNNER_RE.finditer(prod_text):
        fn_name = enclosing_fn_name(fn_ranges, m.start())
        if (rel_path, fn_name) in ALLOWED_METHODS:
            continue
        ln = line_of(line_starts, m.start())
        fn_label = fn_name or "<module>"
        migration_count += 1
        violations.append(
            (
                ln,
                f"  {rel_path}:{ln} (fn {fn_label}): 禁止在白名单之外调用 MigrationRunner::default()/new()，请改用 DatabaseConfig::open_or_migrate_with",
            )
        )

    violations.sort(key=lambda item: (item[0], item[1]))
    return [msg for _, msg in violations], open_count, migration_count


all_files = list_all_source_files()
target_files = collect_target_files(all_files)
if not target_files:
    print("Rust 数据库连接池绕池检查通过（无待扫描目标文件）。")
    sys.exit(0)

source_cache: dict[str, str] = {}
parsed_cache: dict[str, RustStructure] = {}
cfg_files, cfg_dirs = collect_cfg_test_targets(
    all_files,
    read_source,
    source_cache=source_cache,
    parsed_cache=parsed_cache,
    cache_predicate=lambda raw: "DatabaseConfig" in raw or "MigrationRunner" in raw,
)

all_violations: list[str] = []
total_open = 0
total_migration = 0
violated_files: set[str] = set()

for rel in target_files:
    if is_test_file(rel) or is_cfg_test_module_path(rel, cfg_files, cfg_dirs):
        continue
    raw = source_cache.get(rel)
    if raw is None:
        raw = read_source(rel)
        if raw is None:
            continue
    if "DatabaseConfig" not in raw and "MigrationRunner" not in raw:
        continue
    file_violations, open_cnt, mig_cnt = scan_file(rel, raw, parsed_cache.get(rel))
    if file_violations:
        violated_files.add(rel)
        total_open += open_cnt
        total_migration += mig_cnt
        all_violations.extend(file_violations)

if all_violations:
    print(
        f"检测到绕过 SQLite 连接池的直接开库/重复迁移（共 {len(violated_files)} 个文件，.open() {total_open} 处，MigrationRunner {total_migration} 处）："
    )
    for item in all_violations:
        print(item)
    sys.exit(1)

print("Rust 数据库连接池绕池检查通过。")
PY