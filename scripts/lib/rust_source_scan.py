"""共享 Rust 源码词法与结构扫描库，供 scripts/check-rust-*.sh 统一复用。

仅按 Rust 项级关键字追踪 #[cfg(test)] 作用域，避免字段/match 分支上的条件编译属性
向后续生产代码泄漏，也避免为泛型/where/比较运算符维护脆弱的角括号计数器。
"""
from __future__ import annotations

import bisect
import posixpath
import re
from dataclasses import dataclass

CFG_TEST_INNER_RE = re.compile(r"^\s*cfg\s*\(\s*test\s*\)\s*$")
CFG_ALL_TEST_RE = re.compile(r"^\s*cfg\s*\(\s*all\s*\((.*)\)\s*\)\s*$", re.DOTALL)
PATH_ATTR_RE = re.compile(r'^\s*path\s*=\s*"([^"]+)"\s*$')
ITEM_KEYWORDS = frozenset(
    {
        "mod",
        "fn",
        "impl",
        "trait",
        "struct",
        "enum",
        "union",
        "type",
        "static",
        "const",
        "use",
        "macro_rules",
    }
)
ITEM_MODIFIERS = frozenset({"default", "unsafe", "async", "const"})


@dataclass
class RustStructure:
    stripped_text: str
    prod_text: str
    line_starts: list[int]
    cfg_test_lines: set[int]
    fn_ranges: list[tuple[int, int, str]]
    mod_decls: list[tuple[str, str | None, bool]]
    file_is_cfg_test: bool


def norm_rel(path: str) -> str:
    return posixpath.normpath(path.replace("\\", "/"))


def is_test_file(rel_path: str) -> bool:
    parts = norm_rel(rel_path).split("/")
    name = parts[-1]
    if any(
        part in ("tests", "test_support") or part.endswith("_tests")
        for part in parts[:-1]
    ):
        return True
    return (
        name in ("tests.rs", "test.rs", "test_support.rs")
        or name.startswith("tests_")
        or name.endswith(("_tests.rs", "_test.rs", "_test_support.rs"))
    )


def match_raw_string_prefix(text: str, i: int, n: int) -> tuple[int, int] | None:
    if i > 0 and (text[i - 1].isalnum() or text[i - 1] == "_"):
        return None
    prefix_end = None
    if text[i] == "r":
        prefix_end = i + 1
    elif text[i] in ("b", "c") and i + 1 < n and text[i + 1] == "r":
        prefix_end = i + 2
    if prefix_end is None:
        return None
    j = prefix_end
    while j < n and text[j] == "#":
        j += 1
    if j < n and text[j] == '"':
        return (j, j - prefix_end)
    return None


def match_normal_string_prefix(text: str, i: int, n: int) -> int | None:
    if text[i] == '"':
        return i
    if i > 0 and (text[i - 1].isalnum() or text[i - 1] == "_"):
        return None
    if text[i] in ("b", "c") and i + 1 < n and text[i + 1] == '"':
        return i + 1
    return None


def match_char_literal_end(text: str, i: int, n: int) -> int | None:
    # 仅匹配完整字符字面量（如 'a'、'\''、'}'、'"'），不误吞生命周期 'a
    if text[i] != "'":
        return None
    if i + 2 < n and text[i + 1] != "\\" and text[i + 1] != "'" and text[i + 2] == "'":
        return i + 3
    if (
        i + 3 < n
        and text[i + 1] == "\\"
        and text[i + 2] not in ("x", "u")
        and text[i + 3] == "'"
    ):
        return i + 4
    if i + 1 < n and text[i + 1] == "\\":
        j = i + 2
        if j < n and text[j] == "x" and j + 3 < n and text[j + 3] == "'":
            return j + 4
        if j < n and text[j] == "u" and j + 1 < n and text[j + 1] == "{":
            close = text.find("}", j + 2)
            if close != -1 and close + 1 < n and text[close + 1] == "'":
                return close + 2
    return None


def strip_comments_and_strings(text: str) -> tuple[str, list[int]]:
    """返回等长去注释/去字符串文本（保留换行与原始偏移）以及各行起始偏移表。"""
    n = len(text)
    out = [" "] * n
    line_starts = [0]
    i = 0
    block_comment_depth = 0

    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ""

        if block_comment_depth > 0:
            if ch == "\n":
                out[i] = "\n"
                line_starts.append(i + 1)
                i += 1
            elif ch == "/" and nxt == "*":
                block_comment_depth += 1
                i += 2
            elif ch == "*" and nxt == "/":
                block_comment_depth -= 1
                i += 2
            else:
                i += 1
            continue

        if ch == "/" and nxt == "/":
            i += 2
            while i < n and text[i] != "\n":
                i += 1
            continue

        if ch == "/" and nxt == "*":
            block_comment_depth = 1
            i += 2
            continue

        raw_match = match_raw_string_prefix(text, i, n)
        if raw_match is not None:
            quote_idx, hashes = raw_match
            closing = '"' + ("#" * hashes)
            i = quote_idx + 1
            while i < n:
                if text.startswith(closing, i):
                    i += len(closing)
                    break
                if text[i] == "\n":
                    out[i] = "\n"
                    line_starts.append(i + 1)
                i += 1
            continue

        str_quote = match_normal_string_prefix(text, i, n)
        if str_quote is not None:
            i = str_quote + 1
            while i < n:
                c = text[i]
                if c == "\\":
                    if i + 1 < n and text[i + 1] == "\n":
                        out[i + 1] = "\n"
                        line_starts.append(i + 2)
                    i += 2
                    continue
                if c == "\n":
                    out[i] = "\n"
                    line_starts.append(i + 1)
                    i += 1
                    continue
                if c == '"':
                    i += 1
                    break
                i += 1
            continue

        char_end = match_char_literal_end(text, i, n)
        if char_end is not None:
            i = char_end
            continue

        if ch == "\n":
            line_starts.append(i + 1)
        out[i] = ch
        i += 1

    return "".join(out), line_starts


def line_of(line_starts: list[int], offset: int) -> int:
    return bisect.bisect_right(line_starts, offset)


def is_cfg_test_attr(raw_inner: str) -> bool:
    if CFG_TEST_INNER_RE.match(raw_inner):
        return True
    m_all = CFG_ALL_TEST_RE.match(raw_inner)
    if not m_all:
        return False
    args_text = m_all.group(1)
    # 按顶层逗号拆分 cfg(all(...))，避免误把 not(test) 当成 test
    depth = 0
    start = 0
    for idx, ch in enumerate(args_text):
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth = max(0, depth - 1)
        elif ch == "," and depth == 0:
            if args_text[start:idx].strip() == "test":
                return True
            start = idx + 1
    return args_text[start:].strip() == "test"


def read_attr_range(
    raw_text: str, stripped: str, hash_idx: int
) -> tuple[int, str, bool] | None:
    """若 hash_idx 处为属性 #[...] 或 #![...]，返回 (end_idx_exclusive, raw_inner, is_inner)。"""
    n = len(stripped)
    j = hash_idx + 1
    while j < n and stripped[j].isspace():
        j += 1
    is_inner = False
    if j < n and stripped[j] == "!":
        is_inner = True
        j += 1
        while j < n and stripped[j].isspace():
            j += 1
    if j >= n or stripped[j] != "[":
        return None
    depth = 1
    inner_start = j + 1
    j += 1
    while j < n and depth > 0:
        if stripped[j] == "[":
            depth += 1
        elif stripped[j] == "]":
            depth -= 1
            if depth == 0:
                return (j + 1, raw_text[inner_start:j], is_inner)
        j += 1
    return None


def _skip_balanced_parens(text: str, open_idx: int) -> int:
    n = len(text)
    depth = 1
    j = open_idx + 1
    while j < n and depth > 0:
        if text[j] == "(":
            depth += 1
        elif text[j] == ")":
            depth -= 1
        j += 1
    return j


def _read_ident(text: str, start: int) -> tuple[str, int]:
    n = len(text)
    end = start
    while end < n and (text[end].isalnum() or text[end] == "_"):
        end += 1
    return text[start:end], end


def peek_cfg_test_target_is_item(raw_text: str, stripped: str, idx: int) -> bool:
    """判断 #[cfg(test)] 后继目标是否为项级声明（mod/fn/impl/trait/struct/enum/...）。"""
    n = len(stripped)
    i = idx
    saw_modifier = False
    while i < n:
        while i < n and stripped[i].isspace():
            i += 1
        if i >= n:
            return False
        if stripped[i] == "#":
            attr = read_attr_range(raw_text, stripped, i)
            if attr is None:
                return False
            i = attr[0]
            continue
        if not (stripped[i].isalpha() or stripped[i] == "_"):
            return False
        word, end = _read_ident(stripped, i)
        if word == "pub":
            i = end
            while i < n and stripped[i].isspace():
                i += 1
            if i < n and stripped[i] == "(":
                i = _skip_balanced_parens(stripped, i)
            saw_modifier = True
            continue
        if word == "extern":
            i = end
            saw_modifier = True
            continue
        if word == "const":
            # 区分 `const fn ...` 与 `const X: T = ...;`
            k = end
            while k < n and stripped[k].isspace():
                k += 1
            if k < n and (stripped[k].isalpha() or stripped[k] == "_"):
                next_word, _ = _read_ident(stripped, k)
                if next_word in ("fn", "unsafe", "async", "extern"):
                    i = end
                    saw_modifier = True
                    continue
            return True
        if word in ITEM_MODIFIERS:
            i = end
            saw_modifier = True
            continue
        if word in ITEM_KEYWORDS:
            return True
        # 结构体字段（如 `pub flag: bool`）在 `pub` 之后直接跟字段名，不算项级声明
        if saw_modifier:
            return False
        return False
    return False


def analyze_rust_structure(raw_text: str) -> RustStructure:
    """解析 Rust 源码结构，精准隔离 #[cfg(test)] 项级声明并保持字符偏移 1:1 对齐。"""
    stripped, line_starts = strip_comments_and_strings(raw_text)
    n = len(stripped)
    prod_chars = list(stripped)
    cfg_test_lines: set[int] = set()
    fn_ranges: list[tuple[int, int, str]] = []
    mod_decls: list[tuple[str, str | None, bool]] = []

    brace_depth = 0
    paren_depth = 0
    bracket_depth = 0
    cfg_test_item_pending = False
    cfg_test_pending_depth: int | None = None
    cfg_test_depth: int | None = None
    pending_path_attr: str | None = None
    pending_fn_name: str | None = None
    pending_fn_decl_depth: int | None = None
    fn_stack: list[tuple[int, int, str]] = []
    file_is_cfg_test = False

    def mark_cfg_range(start_off: int, end_off: int) -> None:
        start_ln = line_of(line_starts, start_off)
        end_ln = line_of(line_starts, max(start_off, end_off - 1))
        cfg_test_lines.update(range(start_ln, end_ln + 1))
        for k in range(start_off, end_off):
            if prod_chars[k] != "\n":
                prod_chars[k] = " "

    i = 0
    while i < n:
        ch = stripped[i]

        if file_is_cfg_test:
            if ch != "\n":
                prod_chars[i] = " "
            i += 1
            continue

        if ch == "#" and paren_depth == 0 and bracket_depth == 0:
            attr = read_attr_range(raw_text, stripped, i)
            if attr is not None:
                end_idx, raw_inner, is_inner = attr
                if is_cfg_test_attr(raw_inner):
                    if is_inner and brace_depth == 0:
                        file_is_cfg_test = True
                        cfg_test_lines.update(range(1, len(line_starts) + 1))
                        mark_cfg_range(i, end_idx)
                    elif cfg_test_depth is None:
                        if peek_cfg_test_target_is_item(raw_text, stripped, end_idx):
                            cfg_test_item_pending = True
                            cfg_test_pending_depth = brace_depth
                            mark_cfg_range(i, end_idx)
                elif cfg_test_depth is None and brace_depth == 0:
                    m_path = PATH_ATTR_RE.match(raw_inner)
                    if m_path:
                        pending_path_attr = m_path.group(1)
                if cfg_test_depth is not None or cfg_test_item_pending:
                    mark_cfg_range(i, end_idx)
                i = end_idx
                continue

        if cfg_test_depth is not None:
            if ch != "\n":
                prod_chars[i] = " "
        elif cfg_test_item_pending and ch != "\n":
            prod_chars[i] = " "
            if ch == "\n":
                pass

        if ch == "(":
            paren_depth += 1
            i += 1
            continue
        if ch == ")":
            paren_depth = max(0, paren_depth - 1)
            i += 1
            continue
        if ch == "[":
            bracket_depth += 1
            i += 1
            continue
        if ch == "]":
            bracket_depth = max(0, bracket_depth - 1)
            i += 1
            continue

        if paren_depth == 0 and bracket_depth == 0:
            if ch == "{":
                brace_depth += 1
                if (
                    cfg_test_item_pending
                    and cfg_test_depth is None
                    and brace_depth == (cfg_test_pending_depth or 0) + 1
                ):
                    cfg_test_depth = brace_depth
                    cfg_test_item_pending = False
                    cfg_test_pending_depth = None
                    mark_cfg_range(i, i + 1)
                if pending_fn_name is not None and pending_fn_decl_depth is not None:
                    if brace_depth == pending_fn_decl_depth + 1 and cfg_test_depth is None:
                        fn_stack.append((brace_depth, i, pending_fn_name))
                    pending_fn_name = None
                    pending_fn_decl_depth = None
                pending_path_attr = None
                i += 1
                continue
            if ch == "}":
                while fn_stack and fn_stack[-1][0] >= brace_depth:
                    _, start_off, fn_name = fn_stack.pop()
                    fn_ranges.append((start_off, i + 1, fn_name))
                if cfg_test_depth is not None and brace_depth <= cfg_test_depth:
                    cfg_test_depth = None
                    mark_cfg_range(i, i + 1)
                brace_depth = max(0, brace_depth - 1)
                if (
                    cfg_test_item_pending
                    and cfg_test_depth is None
                    and cfg_test_pending_depth is not None
                    and brace_depth < cfg_test_pending_depth
                ):
                    cfg_test_item_pending = False
                    cfg_test_pending_depth = None
                pending_path_attr = None
                i += 1
                continue
            if ch == ";":
                if (
                    pending_fn_name is not None
                    and brace_depth == (pending_fn_decl_depth or 0)
                ):
                    pending_fn_name = None
                    pending_fn_decl_depth = None
                if (
                    cfg_test_item_pending
                    and cfg_test_depth is None
                    and brace_depth == (cfg_test_pending_depth or 0)
                ):
                    mark_cfg_range(i, i + 1)
                    cfg_test_item_pending = False
                    cfg_test_pending_depth = None
                pending_path_attr = None
                i += 1
                continue

            if ch.isalpha() or ch == "_":
                word, j = _read_ident(stripped, i)
                prev_non_ws = i - 1
                while prev_non_ws >= 0 and stripped[prev_non_ws].isspace():
                    prev_non_ws -= 1
                is_qualified = prev_non_ws >= 0 and (
                    stripped[prev_non_ws] == "."
                    or (
                        stripped[prev_non_ws] == ":"
                        and prev_non_ws > 0
                        and stripped[prev_non_ws - 1] == ":"
                    )
                )
                if cfg_test_depth is not None or cfg_test_item_pending:
                    cfg_test_lines.add(line_of(line_starts, i))
                if not is_qualified:
                    if word == "fn" and cfg_test_depth is None and pending_fn_name is None:
                        k = j
                        while k < n and stripped[k].isspace():
                            k += 1
                        if k < n and (stripped[k].isalpha() or stripped[k] == "_"):
                            pending_fn_name, _ = _read_ident(stripped, k)
                            pending_fn_decl_depth = brace_depth
                    elif word == "mod" and brace_depth == 0:
                        k = j
                        while k < n and stripped[k].isspace():
                            k += 1
                        if k < n and (stripped[k].isalpha() or stripped[k] == "_"):
                            mod_name, m_end = _read_ident(stripped, k)
                            after = m_end
                            while after < n and stripped[after].isspace():
                                after += 1
                            if after < n and stripped[after] == ";":
                                mod_decls.append(
                                    (
                                        mod_name,
                                        pending_path_attr,
                                        cfg_test_item_pending or cfg_test_depth is not None,
                                    )
                                )
                                pending_path_attr = None
                i = j
                continue

        if cfg_test_depth is not None or cfg_test_item_pending:
            cfg_test_lines.add(line_of(line_starts, i))
        i += 1

    return RustStructure(
        stripped_text=stripped,
        prod_text="".join(prod_chars),
        line_starts=line_starts,
        cfg_test_lines=cfg_test_lines,
        fn_ranges=fn_ranges,
        mod_decls=mod_decls,
        file_is_cfg_test=file_is_cfg_test,
    )


def collect_cfg_test_targets(
    all_files: list[str],
    read_source,
    source_cache: dict[str, str] | None = None,
    parsed_cache: dict[str, RustStructure] | None = None,
    cache_predicate=None,
) -> tuple[set[str], set[str]]:
    cfg_files: set[str] = set()
    cfg_dirs: set[str] = set()
    non_test_files: set[str] = set()
    non_test_dirs: set[str] = set()

    for rel in all_files:
        raw = source_cache.get(rel) if source_cache is not None else None
        if raw is None:
            raw = read_source(rel)
            if raw is None:
                continue
            if source_cache is not None:
                source_cache[rel] = raw
        if "mod " not in raw:
            continue
        parsed = analyze_rust_structure(raw)
        if (
            parsed_cache is not None
            and (cache_predicate is None or cache_predicate(raw))
        ):
            parsed_cache[rel] = parsed
        if not parsed.mod_decls:
            continue
        parent_dir = posixpath.dirname(rel)
        base_name = posixpath.basename(rel)
        if base_name in ("mod.rs", "lib.rs", "main.rs"):
            sub_dir = parent_dir
        else:
            sub_dir = norm_rel(posixpath.join(parent_dir, base_name[:-3]))

        for mod_name, path_attr, is_cfg_test in parsed.mod_decls:
            if path_attr is not None:
                target_file = norm_rel(posixpath.join(parent_dir, path_attr))
                if is_cfg_test:
                    cfg_files.add(target_file)
                else:
                    non_test_files.add(target_file)
            else:
                target_file = norm_rel(posixpath.join(sub_dir, f"{mod_name}.rs"))
                target_dir = norm_rel(posixpath.join(sub_dir, mod_name)) + "/"
                if is_cfg_test:
                    cfg_files.add(target_file)
                    cfg_dirs.add(target_dir)
                else:
                    non_test_files.add(target_file)
                    non_test_dirs.add(target_dir)

    return cfg_files - non_test_files, cfg_dirs - non_test_dirs


def is_cfg_test_module_path(
    rel: str, cfg_files: set[str], cfg_dirs: set[str]
) -> bool:
    if rel in cfg_files:
        return True
    return any(rel.startswith(prefix) for prefix in cfg_dirs)


def extract_string_literals_with_lines(text: str) -> list[tuple[int, str]]:
    """提取源码中全部非注释字符串字面量（含普通字符串与 raw 字符串）及其起始行号。"""
    n = len(text)
    line_no = 1
    i = 0
    block_comment_depth = 0
    literals: list[tuple[int, str]] = []

    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ""

        if block_comment_depth > 0:
            if ch == "\n":
                line_no += 1
                i += 1
            elif ch == "/" and nxt == "*":
                block_comment_depth += 1
                i += 2
            elif ch == "*" and nxt == "/":
                block_comment_depth -= 1
                i += 2
            else:
                i += 1
            continue

        if ch == "/" and nxt == "/":
            i += 2
            while i < n and text[i] != "\n":
                i += 1
            continue

        if ch == "/" and nxt == "*":
            block_comment_depth = 1
            i += 2
            continue

        raw_match = match_raw_string_prefix(text, i, n)
        if raw_match is not None:
            quote_idx, hashes = raw_match
            closing = '"' + ("#" * hashes)
            start_ln = line_no
            content_start = quote_idx + 1
            i = content_start
            while i < n:
                if text.startswith(closing, i):
                    literals.append((start_ln, text[content_start:i]))
                    i += len(closing)
                    break
                if text[i] == "\n":
                    line_no += 1
                i += 1
            continue

        str_quote = match_normal_string_prefix(text, i, n)
        if str_quote is not None:
            start_ln = line_no
            content_start = str_quote + 1
            i = content_start
            while i < n:
                c = text[i]
                if c == "\\":
                    if i + 1 < n and text[i + 1] == "\n":
                        line_no += 1
                    i += 2
                    continue
                if c == "\n":
                    line_no += 1
                    i += 1
                    continue
                if c == '"':
                    literals.append((start_ln, text[content_start:i]))
                    i += 1
                    break
                i += 1
            continue

        char_end = match_char_literal_end(text, i, n)
        if char_end is not None:
            i = char_end
            continue

        if ch == "\n":
            line_no += 1
        i += 1

    return literals


def extract_cjk_literals_from_lines(lines: list[str]) -> list[str]:
    """从一组 diff 行（已去掉前导 +/-）提取非注释字符串字面量中的中文内容（保留重复次数）。"""
    cjk_re = re.compile(r"[\u4e00-\u9fff]")
    joined = "\n".join(lines)
    return [lit for _, lit in extract_string_literals_with_lines(joined) if cjk_re.search(lit)]
