#!/usr/bin/env bash
# 只读导出完整评审 diff（指定基线对比当前工作区改动 + 排除 .scratch/ 的未跟踪新文件），绝不修改 git 暂存区。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${REVIEW_DIFF_ROOT:-$(cd "${SCRIPT_DIR}/.." && pwd)}"

usage() {
  cat <<'USAGE'
用法:
  export-review-diff.sh [--base <ref>] [--with-callers] [--index-only] [--include-deleted-body] [out-path]
  export-review-diff.sh -h | --help

说明:
  汇总 `git diff <base>` 与未跟踪新文件（默认 `<base>` 为 `HEAD`，排除 `.scratch/` 与纯生成快照 `rust-dto-signatures.json`），
  默认省略已删除文件的逐行 `-` 正文（加 `--include-deleted-body` 可输出完整删除正文）；
  传入 out-path 时写入目标文件，不传时输出到 stdout；
  加 `--with-callers` 时在 diff 头部输出改动文件（区分聚合文件 `diff L*` 与真实源码 `src L*` 区间）与 TS/Rust 直接调用方索引；
  加 `--index-only` 时仅输出 `# Review Index` 与 `# Direct callers`，不输出 diff 正文（隐含 `--with-callers`）。
USAGE
}

base_ref="HEAD"
with_callers=0
index_only=0
include_deleted_body=0
out_path=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --base)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "缺少 --base 参数值" >&2
        usage >&2
        exit 2
      fi
      base_ref="$2"
      shift 2
      ;;
    --base=*)
      base_ref="${1#--base=}"
      if [[ -z "${base_ref}" ]]; then
        echo "缺少 --base 参数值" >&2
        usage >&2
        exit 2
      fi
      shift
      ;;
    --with-callers)
      with_callers=1
      shift
      ;;
    --index-only)
      with_callers=1
      index_only=1
      shift
      ;;
    --include-deleted-body)
      include_deleted_body=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "未知参数：$1" >&2
      usage >&2
      exit 2
      ;;
    *)
      if [[ -n "${out_path}" ]]; then
        echo "多余位置参数：$1" >&2
        usage >&2
        exit 2
      fi
      out_path="$1"
      shift
      ;;
  esac
done

list_changed_files() {
  {
    git -C "${REPO_ROOT}" diff --name-only "${base_ref}"
    git -C "${REPO_ROOT}" ls-files --others --exclude-standard |
      grep -v '^\.scratch/' || true
  } | sed '/^$/d' | LC_ALL=C sort -u
}

GENERATED_EXCLUDES=(
  "src/shared/commands/__parity__/rust-dto-signatures.json"
)

emit_body() {
  local -a diff_excludes=()
  local gen
  for gen in "${GENERATED_EXCLUDES[@]}"; do
    diff_excludes+=(":!${gen}")
  done

  if (( !include_deleted_body )); then
    local del_file
    while IFS= read -r del_file; do
      [[ -n "${del_file}" ]] || continue
      diff_excludes+=(":!${del_file}")
    done < <(git -C "${REPO_ROOT}" diff --name-only --diff-filter=D "${base_ref}")
  fi

  git -C "${REPO_ROOT}" diff "${base_ref}" -- . "${diff_excludes[@]}"

  local file rc
  while IFS= read -r file; do
    [[ -n "${file}" ]] || continue
    case "${file}" in
      .scratch/*) continue ;;
    esac

    set +e
    git -C "${REPO_ROOT}" diff --no-index -- /dev/null "${file}"
    rc=$?
    set -e
    if (( rc != 0 && rc != 1 )); then
      echo "导出未跟踪文件 diff 失败：${file} (exit ${rc})" >&2
      return "${rc}"
    fi
  done < <(git -C "${REPO_ROOT}" ls-files --others --exclude-standard | LC_ALL=C sort)
}

emit_with_callers() {
  local body_file
  body_file="$(mktemp)"
  trap "rm -f '${body_file}'" RETURN
  emit_body >"${body_file}"

  REVIEW_REPO_ROOT="${REPO_ROOT}" \
    REVIEW_BASE_REF="${base_ref}" \
    REVIEW_BODY_FILE="${body_file}" \
    REVIEW_INCLUDE_DELETED_BODY="${include_deleted_body}" \
    REVIEW_INDEX_ONLY="${index_only}" \
    python3 - <<'PY'
import os
import re
import subprocess
import sys

repo_root = os.environ["REVIEW_REPO_ROOT"]
base_ref = os.environ.get("REVIEW_BASE_REF") or "HEAD"
body_file = os.environ["REVIEW_BODY_FILE"]
include_deleted_body = os.environ.get("REVIEW_INCLUDE_DELETED_BODY") == "1"
index_only = os.environ.get("REVIEW_INDEX_ONLY") == "1"
generated_excludes = {
    "src/shared/commands/__parity__/rust-dto-signatures.json",
}

def git(*args):
    return subprocess.check_output(
        ["git", "-C", repo_root, *args],
        text=True,
        errors="replace",
    )

# 1. 收集所有改动文件（与 list_changed_files 口径一致）
tracked = git("diff", "--name-only", base_ref).splitlines()
deleted_files = {
    p for p in git("diff", "--name-only", "--diff-filter=D", base_ref).splitlines() if p
}
deleted_line_counts = {}
if deleted_files and not include_deleted_body:
    for line in git("diff", "--numstat", "--diff-filter=D", base_ref).splitlines():
        parts = line.split("\t", 2)
        if len(parts) == 3 and parts[2] in deleted_files:
            deleted_line_counts[parts[2]] = parts[1]
untracked = [
    p for p in git("ls-files", "--others", "--exclude-standard").splitlines()
    if p and not p.startswith(".scratch/")
]
changed_files = sorted({p for p in tracked + untracked if p})
changed_set = set(changed_files)

# 2. 解析 diff 正文中每个文件块的相对行号范围与 +add/-del 统计
with open(body_file, "r", encoding="utf-8", errors="replace") as f:
    body_lines = f.readlines()

blocks = []
current = None
diff_header_re = re.compile(r"^diff --git a/(.+?) b/(.+)$")
hunk_header_re = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@")

def finalize_block(block, end_line):
    if block is not None:
        block["rel_end"] = end_line
        blocks.append(block)

for idx, line in enumerate(body_lines, start=1):
    if line.startswith("diff --git "):
        finalize_block(current, idx - 1)
        m = diff_header_re.match(line.rstrip("\r\n"))
        guess_path = m.group(2) if m else ""
        current = {
            "path": guess_path,
            "a_path": m.group(1) if m else "",
            "b_path": m.group(2) if m else "",
            "rel_start": idx,
            "rel_end": idx,
            "src_ranges": [],
            "adds": 0,
            "dels": 0,
        }
        continue
    if current is None:
        continue
    if line.startswith("--- a/"):
        current["a_path"] = line[6:].rstrip("\r\n")
    elif line.startswith("+++ b/"):
        current["b_path"] = line[6:].rstrip("\r\n")
        current["path"] = current["b_path"]
    elif line.startswith("+++ /dev/null"):
        if current["a_path"]:
            current["path"] = current["a_path"]
    elif line.startswith("@@ "):
        hm = hunk_header_re.match(line)
        if hm:
            start = int(hm.group(1))
            count = int(hm.group(2)) if hm.group(2) is not None else 1
            if count == 0:
                current["src_ranges"].append(f"L{start}")
            else:
                end = start + count - 1
                current["src_ranges"].append(
                    f"L{start}" if start == end else f"L{start}-L{end}"
                )
    elif line.startswith("+") and not line.startswith("+++"):
        current["adds"] += 1
    elif line.startswith("-") and not line.startswith("---"):
        current["dels"] += 1

finalize_block(current, len(body_lines))

block_by_path = {}
for b in blocks:
    p = b["path"]
    if p and p not in block_by_path:
        block_by_path[p] = b

# 3. 收集 TS/JS 与 Rust 直接调用方
callers = set()
ts_test_re = re.compile(r"^src/.*\.(test|spec)\.(ts|tsx|js|jsx)$")
ts_src_re = re.compile(r"^src/.*\.(ts|tsx|js|jsx)$")
rust_src_re = re.compile(r"^src-tauri/src/.*\.rs$")
rust_skip_re = re.compile(r"(^|/)(mod|lib|main)\.rs$|_(test|tests)\.rs$|/tests/")

for cf in changed_files:
    if not ts_test_re.match(cf) and ts_src_re.match(cf):
        base = os.path.splitext(os.path.basename(cf))[0]
        if len(base) >= 3:
            pat = rf"""(from|import).*['"][^'"]*/{re.escape(base)}(['"]|\.[a-z]+['"])"""
            proc = subprocess.run(
                ["git", "-C", repo_root, "grep", "-l", "-E", pat, "--", "src"],
                capture_output=True,
                text=True,
                errors="replace",
            )
            for caller in proc.stdout.splitlines():
                caller = caller.strip()
                if caller and caller not in changed_set:
                    callers.add(caller)
    elif rust_src_re.match(cf) and not rust_skip_re.search(cf):
        base = os.path.splitext(os.path.basename(cf))[0]
        if len(base) >= 3:
            proc = subprocess.run(
                ["git", "-C", repo_root, "grep", "-l", "-F", base, "--", "src-tauri/src"],
                capture_output=True,
                text=True,
                errors="replace",
            )
            ref_re = re.compile(
                rf"(?:^|[^\w])(?:mod\s+{re.escape(base)}\b|(?:use|pub\s+use)\s+[^;]*\b{re.escape(base)}\b|(?:super|crate)::[A-Za-z0-9_:]*\b{re.escape(base)}\b)"
            )
            for caller in proc.stdout.splitlines():
                caller = caller.strip()
                if not caller or caller in changed_set:
                    continue
                full_caller = os.path.join(repo_root, caller)
                if not os.path.isfile(full_caller):
                    continue
                with open(full_caller, "r", encoding="utf-8", errors="replace") as rf:
                    code_lines = [ln.split("//", 1)[0] for ln in rf]
                stripped = "\n".join(code_lines)
                if ref_re.search(stripped):
                    callers.add(caller)

sorted_callers = sorted(callers)

# 4. 计算精确 header 行数并输出头部 + 正文
num_changed_lines = len(changed_files) if changed_files else 1
num_caller_lines = len(sorted_callers) if sorted_callers else 1
# header 行结构:
#   1: # Review Index
#   1: # (diff L* 为导出文件行号，src L* 为真实源码行号)
#   1: # Changed files:
#   N:   changed lines (or (none))
#   1: # Direct callers:
#   M:   caller lines (or (none))
#   1: blank line
header_lines = 1 + 1 + 1 + num_changed_lines + 1 + num_caller_lines + 1

sys.stdout.write("# Review Index\n")
sys.stdout.write("# (diff L* 为导出文件行号，src L* 为真实源码行号)\n")
sys.stdout.write("# Changed files:\n")
if not changed_files:
    sys.stdout.write("#   (none)\n")
else:
    for cf in changed_files:
        b = block_by_path.get(cf)
        if b is None:
            if cf in generated_excludes:
                sys.stdout.write(f"#   - {cf} (generated snapshot, body omitted)\n")
            elif cf in deleted_files and not include_deleted_body:
                dels = deleted_line_counts.get(cf, "?")
                sys.stdout.write(f"#   - {cf} (deleted, -{dels} lines, body omitted)\n")
            else:
                sys.stdout.write(f"#   - {cf}\n")
        else:
            src_summary = ",".join(b["src_ranges"]) if b["src_ranges"] else "binary"
            if index_only:
                sys.stdout.write(
                    f"#   - {cf} (src {src_summary}, +{b['adds']}/-{b['dels']})\n"
                )
            else:
                abs_start = header_lines + b["rel_start"]
                abs_end = header_lines + b["rel_end"]
                sys.stdout.write(
                    f"#   - {cf} (diff L{abs_start}-L{abs_end}, src {src_summary}, +{b['adds']}/-{b['dels']})\n"
                )

sys.stdout.write("# Direct callers:\n")
if not sorted_callers:
    sys.stdout.write("#   (none)\n")
else:
    for c in sorted_callers:
        sys.stdout.write(f"#   - {c}\n")
if not index_only:
    sys.stdout.write("\n")
    sys.stdout.writelines(body_lines)
PY
}

emit_output() {
  if (( with_callers )); then
    emit_with_callers
  else
    emit_body
  fi
}

if [[ -n "${out_path}" ]]; then
  mkdir -p "$(dirname "${out_path}")"
  emit_output >"${out_path}"
else
  emit_output
fi
