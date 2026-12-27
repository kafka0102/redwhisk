#!/usr/bin/env bash
# Rust 单文件大小门禁脚本
# 规范: docs/architecture-design/backend-large-file-splitting-rules.md
# 阈值（沿用 ADR 0013）: 常规 500 / 编排主文件 800 / 硬上限 1000
# 白名单是棘轮：条目登记行数是上限，长过登记值即违规。
# 默认、--cached、--from、--files 按 rustfmt --edition 2021 之后的行数计。挤在同一行不能压低行数。
# --all 只数原文，供维护白名单，不作为提交门禁。
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${RFS_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"
SRC_ROOT="$REPO_ROOT/src-tauri/src"
ALLOWLIST="${RFS_ALLOWLIST:-$SCRIPT_DIR/rust-file-size-allowlist.txt}"

LIMIT_REGULAR=500
LIMIT_ORCHESTRATION=800
LIMIT_HARD=1000

# 相对仓库根的路径（用于显示与通配判定）
relpath() {
  local f="$1"
  if [[ "$f" == "$REPO_ROOT"/* ]]; then
    echo "${f#"$REPO_ROOT"/}"
  else
    echo "$f"
  fi
}

# 返回文件适用的阈值（编排主文件 800，其余 500）
threshold_for() {
  local rel="$1"
  if [[ "$rel" == src-tauri/src/features/*/service.rs ]] \
     || [[ "$rel" == src-tauri/src/features/*/commands.rs ]]; then
    echo "$LIMIT_ORCHESTRATION"
  else
    echo "$LIMIT_REGULAR"
  fi
}

# 打印白名单条目（原文，仅去首尾空白、去 \r），跳过注释与空行。
# 保留 `#` 之后的部分，供解析登记行数使用。
allowlist_entries() {
  [[ -f "$ALLOWLIST" ]] || return 0
  awk '{
    sub(/\r$/,"");
    line=$0;
    gsub(/^[ \t]+|[ \t]+$/,"",line);
    if (line=="" || line ~ /^#/) next;
    print line
  }' "$ALLOWLIST"
}

# 打印白名单相对路径（去掉注释与首尾空白），忽略空行
allowlist_paths() {
  local line path_part
  while IFS= read -r line; do
    path_part="${line%%#*}"
    printf '%s\n' "$(printf '%s' "$path_part" | tr -d '[:space:]')"
  done < <(allowlist_entries)
}

# 读取某条目登记的基线行数（`<path> # <N> lines, ...` 里的 N）；
# 解析不出时非零退出，避免格式漂移让棘轮静默失效。
allowlist_registered_count() {
  local rel="$1" line path_part count
  while IFS= read -r line; do
    path_part="$(printf '%s' "${line%%#*}" | tr -d '[:space:]')"
    [[ "$path_part" == "$rel" ]] || continue
    count="$(printf '%s' "$line" | sed -n 's/.*#[[:space:]]*\([0-9][0-9]*\)[[:space:]]*lines.*/\1/p')"
    [[ -n "$count" ]] || return 1
    printf '%s\n' "$count"
    return 0
  done < <(allowlist_entries)
  return 1
}

is_allowlisted() {
  local rel="$1" p
  while IFS= read -r p; do
    [[ "$p" == "$rel" ]] && return 0
  done < <(allowlist_paths)
  return 1
}

# git / --files 门禁按 rustfmt 后的行数计。--all 只扫原文，避免全仓格式化。
FORMAT_COUNTS=0

# 经 stdin 管道格式化后再数行（零写盘，兼容只读沙盒）。失败时返回非零，调用方不得退回原文行数。
measured_lines() {
  local src="$1" formatted rc
  if ! command -v rustfmt >/dev/null 2>&1; then
    echo "未找到 rustfmt，无法按格式化后的行数计算。" >&2
    return 1
  fi
  formatted="$(rustfmt --edition 2021 --config skip_children=true --emit stdout < "$src" | wc -l)"
  rc=$?
  if (( rc != 0 )); then
    return "${rc}"
  fi
  printf '%s\n' "$(printf '%s' "$formatted" | tr -d '[:space:]')"
}

measured_cached_lines() {
  local rel="$1" formatted rc
  if ! command -v rustfmt >/dev/null 2>&1; then
    echo "未找到 rustfmt，无法按格式化后的行数计算。" >&2
    return 1
  fi
  formatted="$(git -C "$REPO_ROOT" show ":${rel}" | rustfmt --edition 2021 --config skip_children=true --emit stdout | wc -l)"
  rc=$?
  if (( rc != 0 )); then
    return "${rc}"
  fi
  printf '%s\n' "$(printf '%s' "$formatted" | tr -d '[:space:]')"
}

file_lines() {
  local f="$1"
  if [[ "$FORMAT_COUNTS" == 1 ]]; then
    measured_lines "$f"
  else
    wc -l < "$f" | tr -d '[:space:]'
  fi
}

# 判定已数好的行数是否超阈值；超阈值则 stdout 打印 "<kind>|<threshold>"
classify_lines() {
  local rel="$1" lines="$2" thr
  thr="$(threshold_for "$rel")"
  if (( lines > LIMIT_HARD )); then
    printf 'hard|%s\n' "$LIMIT_HARD"
  elif (( lines > thr )); then
    printf 'over|%s\n' "$thr"
  fi
  return 0
}

# --all 仍按原文。门禁路径不要用这个函数。
classify() {
  local f="$1" rel lines
  rel="$(relpath "$f")"
  [[ "$rel" == *.rs ]] || return 0
  [[ -f "$f" ]] || return 0
  lines="$(wc -l < "$f" | tr -d '[:space:]')"
  classify_lines "$rel" "$lines"
}

VIOL=0

# 检查单个文件并打印报告；违规则 VIOL++
report_file() {
  local f="$1" rel lines raw cls registered thr note
  if [[ "$mode" == "cached" ]]; then
    rel="$f"
    [[ "$rel" == *.rs ]] || return 0
    git -C "$REPO_ROOT" cat-file -e ":${rel}" 2>/dev/null || return 0
    raw="$(git -C "$REPO_ROOT" show ":${rel}" | wc -l | tr -d '[:space:]')"
    if ! lines="$(measured_cached_lines "$rel")"; then
      printf '  [VIOLATION] %s: rustfmt --edition 2021 失败，不能用原文行数通过\n' "$rel"
      VIOL=$((VIOL+1))
      return 0
    fi
  else
    rel="$(relpath "$f")"
    [[ "$rel" == *.rs ]] || return 0
    [[ -f "$f" ]] || return 0
    raw="$(wc -l < "$f" | tr -d '[:space:]')"
    if [[ "$FORMAT_COUNTS" == 1 ]]; then
      if ! lines="$(file_lines "$f")"; then
        printf '  [VIOLATION] %s: rustfmt --edition 2021 失败，不能用原文行数通过\n' "$rel"
        VIOL=$((VIOL+1))
        return 0
      fi
    else
      lines="$raw"
    fi
  fi
  if [[ "$lines" == "$raw" ]]; then
    note="$lines"
  else
    note="rustfmt 后 ${lines} (原文 ${raw})"
  fi
  if is_allowlisted "$rel"; then
    # 白名单是棘轮：登记行数只允许下调。已登记文件长过登记值 → 违规，
    # 迫使「本次增长」显式出现在 diff 里（调登记值或先拆分），而不是静默漂移。
    if ! registered="$(allowlist_registered_count "$rel")"; then
      printf '  [VIOLATION] %s: 白名单条目缺少可解析的登记行数（格式应为 `<path> # <N> lines, ...`）\n' "$rel"
      VIOL=$((VIOL+1))
      return 0
    fi
    if (( lines > registered )); then
      printf '  [VIOLATION] %s: %s lines > 登记行数 %s（白名单只允许缩小；先拆分或先下调登记值）\n' \
        "$rel" "$note" "$registered"
      VIOL=$((VIOL+1))
      return 0
    fi
    thr="$(threshold_for "$rel")"
    if (( lines <= thr )); then
      printf '  [VIOLATION] %s: %s lines 已回到阈值 %s 以内，请删除白名单条目\n' "$rel" "$lines" "$thr"
      VIOL=$((VIOL+1))
      return 0
    fi
    printf '  [allowlisted] %s (%s lines ≤ 登记 %s，存量待拆分)\n' "$rel" "$lines" "$registered"
    return 0
  fi
  cls="$(classify_lines "$rel" "$lines")"
  if [[ -n "$cls" ]]; then
    local kind="${cls%%|*}" thr="${cls##*|}"
    if [[ "$kind" == hard ]]; then
      printf '  [VIOLATION] %s: %s lines > 硬上限 %s\n' "$rel" "$note" "$thr"
    else
      printf '  [VIOLATION] %s: %s lines > 阈值 %s\n' "$rel" "$note" "$thr"
    fi
    VIOL=$((VIOL+1))
  else
    local limit warn_at remaining
    limit="$(threshold_for "$rel")"
    warn_at=$((limit * 88 / 100))
    if (( lines >= warn_at )); then
      remaining=$((limit - lines))
      printf '  [near-limit] %s (%s / %s lines，已超 88%% 预警线，距阈值仅剩 %s 行，建议提前拆分)\n' \
        "$rel" "$note" "$limit" "$remaining"
    elif [[ "$mode" == "files" ]]; then
      printf '  [ok] %s (%s / %s lines)\n' "$rel" "$note" "$limit"
    fi
  fi
}

# 白名单护栏：白名单内文件不得是仓库内「无 git 历史」的新建文件
# --files 模式下跳过显式入参的条目（入参文件由调用方负责，护栏只校验其余条目）；
# git 模式下 files 为空，护栏会校验全部白名单条目，避免漏过新建文件。
check_allowlist_no_new_files() {
  [[ -f "$ALLOWLIST" ]] || return 0
  local p f skip
  local candidates=()
  while IFS= read -r p; do
    [[ -n "$p" ]] || continue
    [[ -f "$REPO_ROOT/$p" ]] || continue
    if [[ "$mode" == "files" ]]; then
      skip=0
      for f in "${files[@]+"${files[@]}"}"; do
        if [[ "$(relpath "$f")" == "$p" ]]; then
          skip=1
          break
        fi
      done
      [[ "$skip" == 1 ]] && continue
    fi
    candidates+=("$p")
  done < <(allowlist_paths)

  (( ${#candidates[@]} > 0 )) || return 0

  local tracked_in_head=""
  if git -C "$REPO_ROOT" rev-parse --verify HEAD >/dev/null 2>&1; then
    tracked_in_head="$(git -C "$REPO_ROOT" ls-tree -r --name-only HEAD -- "${candidates[@]}" 2>/dev/null || true)"
  fi

  local nl=$'\n'
  local head_set="${nl}${tracked_in_head}${nl}"
  for p in "${candidates[@]}"; do
    if [[ -n "${tracked_in_head}" && "${head_set}" == *"${nl}${p}${nl}"* ]]; then
      continue
    fi
    if ! git -C "$REPO_ROOT" log -1 --format=%H -- "$p" 2>/dev/null | grep -q .; then
      printf '  [VIOLATION] 白名单包含新建文件 %s（白名单仅登记存量，禁止放入新建文件）\n' "$p"
      VIOL=$((VIOL+1))
    fi
  done
}

collect_changed_rust_files() {
  if [[ "$mode" == "cached" ]]; then
    git -C "$REPO_ROOT" diff --cached --name-only --diff-filter=ACMR -- src-tauri/src 2>/dev/null || true
    return
  fi
  if [[ -n "$FROM_REF" ]]; then
    git -C "$REPO_ROOT" diff --name-only "$FROM_REF" HEAD -- src-tauri/src 2>/dev/null || true
    return
  fi
  # pathspec 用目录前缀 src-tauri/src（不用 '*.rs' 全仓匹配，否则会波及 src-tauri/tests/ 等测试文件；
  # 也不用 'src-tauri/src/*.rs'，git pathspec 的 * 不跨 /，会漏掉子目录）。非 .rs 由 report_file 守卫过滤。
  git -C "$REPO_ROOT" diff --name-only HEAD -- src-tauri/src 2>/dev/null || true
  git -C "$REPO_ROOT" ls-files --others --exclude-standard -- src-tauri/src 2>/dev/null || true
}

# 空转告警：git 模式只看未提交改动，提交后再跑将看不到任何文件而「通过」。
# 若 HEAD 提交本身触及了受管源码，显式说明这次运行等于没检查，避免把空转当成门禁通过。
warn_gate_noop() {
  echo "  (无待检查的 Rust 文件改动)"
  if [[ -n "$FROM_REF" ]]; then
    local from_sha head_sha rel dirty_counted=0
    from_sha="$(git -C "$REPO_ROOT" rev-parse --verify -q "${FROM_REF}^{commit}" 2>/dev/null || true)"
    head_sha="$(git -C "$REPO_ROOT" rev-parse --verify -q HEAD 2>/dev/null || true)"
    [[ -n "$from_sha" && "$from_sha" == "$head_sha" ]] || return 0
    while IFS= read -r rel; do
      [[ "$rel" == *.rs ]] || continue
      dirty_counted=$((dirty_counted + 1))
    done < <(
      {
        git -C "$REPO_ROOT" diff --name-only HEAD -- src-tauri/src 2>/dev/null || true
        git -C "$REPO_ROOT" ls-files --others --exclude-standard -- src-tauri/src 2>/dev/null || true
      } | sort -u
    )
    (( dirty_counted > 0 )) || return 0
    echo
    printf '  [告警] --from %s 与当前 HEAD 为同一提交，但工作区存在 %s 个未提交的 Rust 源码改动：本次运行属于空转，未检查未提交改动。\n' "$FROM_REF" "$dirty_counted"
    echo "         检查未提交改动时请去掉 --from 直接运行："
    echo "         bash scripts/check-rust-file-size.sh"
    return 0
  fi
  # 默认模式（未指定 --from）下判断是否空转：HEAD 提交自身触及受管源码、
  # 而工作区干净，说明门禁很可能是在 commit 之后才跑的。
  local base rel counted=0
  base="$(git -C "$REPO_ROOT" rev-parse --verify -q HEAD~1 2>/dev/null || true)"
  [[ -n "$base" ]] || return 0
  # 只统计受管的 .rs 源文件（测试文件不在本门禁范围内）。
  while IFS= read -r rel; do
    [[ "$rel" == *.rs ]] || continue
    counted=$((counted + 1))
  done < <(git -C "$REPO_ROOT" diff --name-only "$base" HEAD -- src-tauri/src 2>/dev/null || true)
  (( counted > 0 )) || return 0
  echo
  printf '  [告警] HEAD 提交触及 %s 个 Rust 源码文件，但工作区无未提交改动：本次运行属于空转，未检查任何文件。\n' "$counted"
  echo "         门禁须在 git commit 之前运行；改动已提交时用 --from 指定范围复查，例如："
  echo "         bash scripts/check-rust-file-size.sh --from HEAD~1"
}

usage() {
  cat <<'USAGE'
用法:
  check-rust-file-size.sh                     检查本次 git 改动触及的 .rs 文件（门禁默认）
  check-rust-file-size.sh --cached            检查暂存区触及的 .rs 文件（按暂存 blob 计行，pre-commit 用）
  check-rust-file-size.sh --from <ref>        检查 <ref>..HEAD 之间改动触及的 .rs 文件
  check-rust-file-size.sh --files f1 f2 ..    检查指定文件（测试用）
  check-rust-file-size.sh --all               扫描全仓原文行数，打印报告（不阻断，不跑 rustfmt）
  check-rust-file-size.sh --all --names-only  仅打印超阈值路径（维护白名单用）
  默认、--cached、--from、--files 按 rustfmt --edition 2021 之后的行数计。挤在同一行不能压低行数。
环境变量:
  RFS_ROOT       仓库根路径（默认脚本上级目录）
  RFS_ALLOWLIST  白名单路径（默认 scripts/rust-file-size-allowlist.txt）
USAGE
}

mode=git
names_only=0
FROM_REF=""
files=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --all) mode=all; shift;;
    --cached) mode=cached; shift;;
    --files) mode=files; shift;;
    --from)
      FROM_REF="${2:-}"
      shift
      [[ $# -gt 0 ]] && shift
      ;;
    --from=*) FROM_REF="${1#--from=}"; shift;;
    --names-only) names_only=1; shift;;
    -h|--help) usage; exit 0;;
    *) files+=("$1"); shift;;
  esac
done

case "$mode" in
  all)
    if [[ "$names_only" == 1 ]]; then
      while IFS= read -r f; do
        rel="$(relpath "$f")"
        is_allowlisted "$rel" && continue
        cls="$(classify "$f")"
        [[ -n "$cls" ]] && printf '%s\n' "$rel"
      done < <(find "$SRC_ROOT" -name '*.rs' -type f | sort)
      exit 0
    fi
    echo "扫描全仓 Rust 文件 (--all):"
    while IFS= read -r f; do
      report_file "$f"
    done < <(find "$SRC_ROOT" -name '*.rs' -type f | sort)
    printf '未豁免超阈值: %s 个（报告模式，不阻断）\n' "$VIOL"
    exit 0
    ;;
  files)
    echo "检查指定文件 (--files):"
    FORMAT_COUNTS=1
    for f in "${files[@]+"${files[@]}"}"; do report_file "$f"; done
    check_allowlist_no_new_files
    ;;
  cached)
    changed="$(collect_changed_rust_files | sort -u)"
    cached_rs_count=0
    FORMAT_COUNTS=1
    if [[ -n "$changed" ]]; then
      while IFS= read -r rel; do
        [[ "$rel" == *.rs ]] || continue
        cached_rs_count=$((cached_rs_count + 1))
        report_file "$rel"
      done <<< "$changed"
    fi
    if (( cached_rs_count > 0 )) || git -C "$REPO_ROOT" diff --cached --name-only -- scripts/rust-file-size-allowlist.txt 2>/dev/null | grep -q .; then
      check_allowlist_no_new_files
    fi
    if (( cached_rs_count == 0 && VIOL == 0 )); then
      exit 0
    fi
    ;;
  git)
    if [[ -n "$FROM_REF" ]]; then
      echo "检查 $FROM_REF..HEAD 触及的 Rust 文件:"
    else
      echo "检查本次 git 改动触及的 Rust 文件:"
    fi
    changed="$(collect_changed_rust_files | sort -u)"
    FORMAT_COUNTS=1
    if [[ -z "$changed" ]]; then
      warn_gate_noop
    else
      while IFS= read -r rel; do
        [[ -n "$rel" ]] || continue
        report_file "$REPO_ROOT/$rel"
      done <<< "$changed"
    fi
    check_allowlist_no_new_files
    ;;
esac

if (( VIOL > 0 )); then
  echo
  printf '失败: %s 个违规。拆分指引见 docs/architecture-design/backend-large-file-splitting-rules.md\n' "$VIOL"
  exit 1
fi
echo "通过: 无违规。"
exit 0
