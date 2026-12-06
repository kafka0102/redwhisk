#!/usr/bin/env python3
"""为 export-review-diff.sh 生成带行号索引与直接调用方列表的评审 diff。"""

import io
import os
import re
import subprocess
import sys

repo_root = os.environ["REVIEW_REPO_ROOT"]
base_ref = os.environ.get("REVIEW_BASE_REF") or "HEAD"
include_deleted_body = os.environ.get("REVIEW_INCLUDE_DELETED_BODY") == "1"
index_only = os.environ.get("REVIEW_INDEX_ONLY") == "1"
generated_excludes = {
    "src/shared/commands/__parity__/rust-dto-signatures.json",
}


def git(*args: str) -> str:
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
deleted_line_counts: dict[str, str] = {}
if deleted_files and not include_deleted_body:
    for line in git("diff", "--numstat", "--diff-filter=D", base_ref).splitlines():
        parts = line.split("\t", 2)
        if len(parts) == 3 and parts[2] in deleted_files:
            deleted_line_counts[parts[2]] = parts[1]
untracked = [
    p
    for p in git("ls-files", "--others", "--exclude-standard").splitlines()
    if p and not p.startswith(".scratch/")
]
changed_files = sorted({p for p in tracked + untracked if p})
changed_set = set(changed_files)

# 2. 从 stdin 解析 diff 正文中每个文件块的相对行号范围与 +add/-del 统计
body_lines = io.TextIOWrapper(
    sys.stdin.buffer, encoding="utf-8", errors="replace"
).readlines()

blocks: list[dict[str, object]] = []
current: dict[str, object] | None = None
diff_header_re = re.compile(r"^diff --git a/(.+?) b/(.+)$")
hunk_header_re = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@")


def finalize_block(block: dict[str, object] | None, end_line: int) -> None:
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
            src_ranges = current["src_ranges"]
            assert isinstance(src_ranges, list)
            if count == 0:
                src_ranges.append(f"L{start}")
            else:
                end = start + count - 1
                src_ranges.append(f"L{start}" if start == end else f"L{start}-L{end}")
    elif line.startswith("+") and not line.startswith("+++"):
        current["adds"] = int(current["adds"]) + 1  # type: ignore[arg-type]
    elif line.startswith("-") and not line.startswith("---"):
        current["dels"] = int(current["dels"]) + 1  # type: ignore[arg-type]

finalize_block(current, len(body_lines))

block_by_path: dict[str, dict[str, object]] = {}
for b in blocks:
    p = str(b["path"])
    if p and p not in block_by_path:
        block_by_path[p] = b

# 3. 收集 TS/JS 与 Rust 直接调用方
callers: set[str] = set()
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
            src_ranges = b["src_ranges"]
            assert isinstance(src_ranges, list)
            src_summary = ",".join(src_ranges) if src_ranges else "binary"
            if index_only:
                sys.stdout.write(
                    f"#   - {cf} (src {src_summary}, +{b['adds']}/-{b['dels']})\n"
                )
            else:
                abs_start = header_lines + int(b["rel_start"])  # type: ignore[arg-type]
                abs_end = header_lines + int(b["rel_end"])  # type: ignore[arg-type]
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
