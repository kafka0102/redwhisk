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
ts_prod_path_re = re.compile(r"^src/.*\.(ts|tsx|js|jsx)$")
ts_test_path_re = re.compile(r"\.(test|spec|browser\.test)\.(ts|tsx|js|jsx)$")
opt_prop_re = re.compile(r"^(?:readonly\s+)?[A-Za-z_$][\w$]*\?:")
default_assign_re = re.compile(r"\b[A-Za-z_$][\w$]*\s*=\s*(?![=>])")
non_param_prefix_re = re.compile(
    r"^(?:const|let|var|return|if|else|for|while|switch|case|type|interface|import|export|class|//|\*|<)"
)
added_opt_props: list[str] = []
curr_new_line = 0


def finalize_block(block: dict[str, object] | None, end_line: int) -> None:
    if block is not None:
        block["rel_end"] = end_line
        blocks.append(block)


for idx, line in enumerate(body_lines, start=1):
    if line.startswith("diff --git "):
        finalize_block(current, idx - 1)
        m = diff_header_re.match(line.rstrip("\r\n"))
        guess_path = m.group(2) if m else ""
        curr_new_line = 0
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
            curr_new_line = start
            src_ranges = current["src_ranges"]
            assert isinstance(src_ranges, list)
            if count == 0:
                src_ranges.append(f"L{start}")
            else:
                end = start + count - 1
                src_ranges.append(f"L{start}" if start == end else f"L{start}-L{end}")
    elif line.startswith("+") and not line.startswith("+++"):
        current["adds"] = int(current["adds"]) + 1  # type: ignore[arg-type]
        cur_path = str(current["path"])
        if (
            curr_new_line > 0
            and ts_prod_path_re.match(cur_path)
            and not ts_test_path_re.search(cur_path)
        ):
            stripped_add = line[1:].strip()
            is_opt_prop = bool(opt_prop_re.match(stripped_add))
            is_default_param = (
                bool(default_assign_re.search(stripped_add))
                and not non_param_prefix_re.match(stripped_add)
                and (
                    stripped_add.endswith(",")
                    or stripped_add.endswith(")")
                    or stripped_add.endswith("= {")
                    or stripped_add.endswith("= [")
                    or "}: {" in stripped_add
                    or ") {" in stripped_add
                )
            )
            if is_opt_prop or is_default_param:
                added_opt_props.append(f"{cur_path}:{curr_new_line}: {stripped_add[:90]}")
        curr_new_line += 1
    elif line.startswith("-") and not line.startswith("---"):
        current["dels"] = int(current["dels"]) + 1  # type: ignore[arg-type]
    elif line.startswith(" "):
        curr_new_line += 1

finalize_block(current, len(body_lines))

block_by_path: dict[str, dict[str, object]] = {}
for b in blocks:
    p = str(b["path"])
    if p and p not in block_by_path:
        block_by_path[p] = b

# 3. 收集 TS/JS 与 Rust 直接调用方（Rust 精确路径消歧 + TS/JS 路径解析 + 上限折叠）
STD_CRATE_PREFIXES = {"std", "core", "alloc"}


def rust_caller_matches_target(
    caller: str,
    stripped: str,
    cf_dir: str,
    base: str,
    parent_segs: list[str],
    local_mod_re: re.Pattern[str],
    local_use_re: re.Pattern[str],
    local_prefix_re: re.Pattern[str],
    sibling_super_re: re.Pattern[str],
    child_super_re: re.Pattern[str],
    qualified_re: re.Pattern[str],
    qualified_brace_re: re.Pattern[str],
) -> bool:
    caller_dir = os.path.dirname(caller)

    # 1) 父模块文件局部引用：mod / use / <base>::
    parent_files = {f"{cf_dir}/mod.rs"}
    if not parent_segs:
        parent_files.update({f"{cf_dir}/lib.rs", f"{cf_dir}/main.rs"})
    else:
        grand_dir = os.path.dirname(cf_dir)
        parent_files.add(f"{grand_dir}/{parent_segs[-1]}.rs")
    if caller in parent_files and (
        local_mod_re.search(stripped)
        or local_use_re.search(stripped)
        or local_prefix_re.search(stripped)
    ):
        return True

    # 2) 同目录兄弟模块 super::<base>
    if caller_dir == cf_dir and sibling_super_re.search(stripped):
        return True

    # 3) 直系子模块目录 (<cf_dir>/<base>/*.rs) 引用 super::
    if caller_dir == f"{cf_dir}/{base}" and child_super_re.search(stripped):
        return True

    # 4) 后代子目录逐级 super::...::<base>
    prefix = f"{cf_dir}/"
    if caller_dir.startswith(prefix) and caller_dir != f"{cf_dir}/{base}":
        rel = caller_dir[len(prefix) :]
        depth = len(rel.split("/"))
        ups = "super::" * (depth + 1)
        descendant_re = re.compile(
            rf"(?<![:\w]){re.escape(ups)}(?:\{{[^}};]*\b{re.escape(base)}\b|{re.escape(base)}\b)"
        )
        if descendant_re.search(stripped):
            return True

    # 5) 跨目录限定路径引用
    for pattern in (qualified_re, qualified_brace_re):
        for match in pattern.finditer(stripped):
            parts = match.group(1).rstrip(":").split("::")
            if not parts:
                continue
            head = parts[0]
            if head in STD_CRATE_PREFIXES:
                continue
            if head == "crate":
                if parts[1:] == parent_segs:
                    return True
            elif head in {"super", "self"}:
                rest = [seg for seg in parts if seg not in {"super", "self"}]
                if (
                    rest
                    and len(rest) <= len(parent_segs)
                    and parent_segs[-len(rest) :] == rest
                ):
                    return True
            elif len(parts) <= len(parent_segs) and parent_segs[-len(parts) :] == parts:
                return True

    return False


def find_rust_callers(repo_root: str, cf: str, changed_set: set[str]) -> set[str]:
    base = os.path.splitext(os.path.basename(cf))[0]
    if len(base) < 3:
        return set()

    cf_dir = os.path.dirname(cf)
    rel_dir = os.path.relpath(cf_dir, "src-tauri/src")
    parent_segs = [] if rel_dir == "." else rel_dir.split("/")

    proc = subprocess.run(
        ["git", "-C", repo_root, "grep", "-l", "-F", base, "--", "src-tauri/src"],
        capture_output=True,
        text=True,
        errors="replace",
    )

    escaped_base = re.escape(base)
    local_mod_re = re.compile(
        rf"(?<![:\w])(?:pub(?:\([^)]*\))?\s+)?mod\s+{escaped_base}\b"
    )
    local_use_re = re.compile(
        rf"(?:^|[^\w])(?:use|pub(?:\([^)]*\))?\s+use)\s+(?:self::)?(?:\{{[^}};]*\b{escaped_base}\b|{escaped_base}\b)"
    )
    local_prefix_re = re.compile(rf"(?<![:\w])(?:self::)?{escaped_base}::")
    sibling_super_re = re.compile(
        rf"(?<![:\w])super::(?:\{{[^}};]*\b{escaped_base}\b|{escaped_base}\b)"
    )
    child_super_re = re.compile(r"(?<![:\w])super::")
    qualified_re = re.compile(rf"(?<![:\w])((?:[A-Za-z_]\w*::)+){escaped_base}\b")
    qualified_brace_re = re.compile(
        rf"(?<![:\w])((?:[A-Za-z_]\w*::)+)\{{[^}};]*\b{escaped_base}\b"
    )

    found: set[str] = set()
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
        if rust_caller_matches_target(
            caller,
            stripped,
            cf_dir,
            base,
            parent_segs,
            local_mod_re,
            local_use_re,
            local_prefix_re,
            sibling_super_re,
            child_super_re,
            qualified_re,
            qualified_brace_re,
        ):
            found.add(caller)
    return found


# 3. 收集 TS/JS 与 Rust 直接调用方（按模块路径精确消歧，避免跨目录同名误报）
ts_callers: set[str] = set()
rust_callers: set[str] = set()
ts_test_re = re.compile(r"^src/.*\.(test|spec)\.(ts|tsx|js|jsx)$")
ts_src_re = re.compile(r"^src/.*\.(ts|tsx|js|jsx)$")
ts_ext_re = re.compile(r"\.(?:ts|tsx|js|jsx|mjs|cjs)$")
ts_import_re = re.compile(
    r"""(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]"""
)
rust_src_re = re.compile(r"^src-tauri/src/.*\.rs$")
rust_skip_re = re.compile(r"(^|/)(mod|lib|main)\.rs$|_(test|tests)\.rs$|/tests/")
rust_test_re = re.compile(
    r"(?:_(?:test|tests|test_support)\.rs$|/tests/|/test_support\.rs$)"
)


def is_test_caller(path: str) -> bool:
    return bool(ts_test_re.match(path) or rust_test_re.search(path))


def strip_ts_ext(path: str) -> str:
    return ts_ext_re.sub("", path)


for cf in changed_files:
    if not ts_test_re.match(cf) and ts_src_re.match(cf):
        cf_no_ext = strip_ts_ext(cf)
        base = os.path.basename(cf_no_ext)
        search_token = (
            os.path.basename(os.path.dirname(cf_no_ext))
            if base == "index"
            else base
        )
        if len(search_token) >= 3:
            proc = subprocess.run(
                [
                    "git",
                    "-C",
                    repo_root,
                    "grep",
                    "-l",
                    "-F",
                    search_token,
                    "--",
                    "src",
                ],
                capture_output=True,
                text=True,
                errors="replace",
            )
            index_dir = (
                os.path.dirname(cf_no_ext) if base == "index" else None
            )
            for caller in proc.stdout.splitlines():
                caller = caller.strip()
                if not caller or caller in changed_set:
                    continue
                full_caller = os.path.join(repo_root, caller)
                if not os.path.isfile(full_caller):
                    continue
                with open(full_caller, "r", encoding="utf-8", errors="replace") as tf:
                    content = tf.read()
                caller_dir = os.path.dirname(caller)
                matched = False
                for m in ts_import_re.finditer(content):
                    spec = m.group(1)
                    if spec.startswith("./") or spec.startswith("../"):
                        resolved = os.path.normpath(
                            os.path.join(caller_dir, strip_ts_ext(spec))
                        ).replace("\\", "/")
                    elif spec.startswith("@/"):
                        resolved = os.path.normpath(
                            "src/" + strip_ts_ext(spec[2:])
                        ).replace("\\", "/")
                    else:
                        continue
                    if resolved == cf_no_ext or (
                        index_dir is not None and resolved == index_dir
                    ):
                        matched = True
                        break
                if matched:
                    ts_callers.add(caller)
    elif rust_src_re.match(cf) and not rust_skip_re.search(cf):
        rust_callers.update(find_rust_callers(repo_root, cf, changed_set))

all_callers = rust_callers | ts_callers
prod_callers = sorted(c for c in all_callers if not is_test_caller(c))
test_callers = sorted(c for c in all_callers if is_test_caller(c))
ordered_callers = prod_callers + test_callers

raw_max_callers = os.environ.get("REVIEW_MAX_CALLERS", "40")
try:
    max_callers = int(raw_max_callers)
except ValueError:
    max_callers = 40

if not ordered_callers:
    caller_output_lines = ["#   (none)\n"]
elif max_callers > 0 and len(ordered_callers) > max_callers:
    visible_callers = ordered_callers[:max_callers]
    omitted_callers = ordered_callers[max_callers:]
    omitted_prod = sum(1 for c in omitted_callers if not is_test_caller(c))
    omitted_test = len(omitted_callers) - omitted_prod
    caller_output_lines = [f"#   - {c}\n" for c in visible_callers]
    caller_output_lines.append(
        f"#   ... (omitted {len(omitted_callers)} more direct callers: {omitted_prod} prod, {omitted_test} test; set REVIEW_MAX_CALLERS=0 for full list)\n"
    )
else:
    caller_output_lines = [f"#   - {c}\n" for c in ordered_callers]

opt_prop_output_lines: list[str] = []
if added_opt_props:
    opt_prop_output_lines.append(
        "# Added optional props / defaults (check delete-to-fail tests):\n"
    )
    max_opt_props = 20
    for item in added_opt_props[:max_opt_props]:
        opt_prop_output_lines.append(f"#   - {item}\n")
    if len(added_opt_props) > max_opt_props:
        opt_prop_output_lines.append(
            f"#   ... (omitted {len(added_opt_props) - max_opt_props} more optional props/defaults)\n"
        )

# 4. 计算精确 header 行数并输出头部 + 正文
num_changed_lines = len(changed_files) if changed_files else 1
num_caller_lines = len(caller_output_lines)
num_opt_prop_lines = len(opt_prop_output_lines)
# header 行结构:
#   1: # Review Index
#   1: # (diff L* 为导出文件行号，src L* 为真实源码行号)
#   1: # Changed files:
#   N:   changed lines (or (none))
#   1: # Direct callers:
#   M:   caller lines (or (none) / omitted summary)
#   K: optional props/defaults section (when non-empty)
#   1: blank line
header_lines = (
    1 + 1 + 1 + num_changed_lines + 1 + num_caller_lines + num_opt_prop_lines + 1
)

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
sys.stdout.writelines(caller_output_lines)
if opt_prop_output_lines:
    sys.stdout.writelines(opt_prop_output_lines)
if not index_only:
    sys.stdout.write("\n")
    sys.stdout.writelines(body_lines)
