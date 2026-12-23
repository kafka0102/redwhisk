#!/usr/bin/env bash
# 前端单文件大小门禁脚本
# 规范: docs/architecture-design/frontend-large-component-splitting-rules.md
# 阈值（沿用 ADR 0016，与后端对称）: 常规 500 / 编排容器 800 / 硬上限 1000
# 白名单是棘轮：条目里登记的行数是上限，文件只能缩小；涨过登记值即违规。
# 已回到阈值以内的文件必须从白名单删除，否则同样违规。
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${FFS_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"
SRC_ROOT="$REPO_ROOT/src"
ALLOWLIST="${FFS_ALLOWLIST:-$SCRIPT_DIR/frontend-file-size-allowlist.txt}"
TEST_ALLOWLIST="${FFS_TEST_ALLOWLIST:-$SCRIPT_DIR/frontend-test-file-size-allowlist.txt}"

LIMIT_REGULAR=500
LIMIT_ORCHESTRATION=800
LIMIT_HARD=1000
LIMIT_TEST=1500
LIMIT_NEW_TEST="${FFS_NEW_TEST_LIMIT:-1000}"
WARN_NEW_TEST="${FFS_NEW_TEST_WARN_LINES:-900}"
NEAR_LIMIT_MARGIN=20
NEAR_LIMIT_PERCENT=92

# 相对仓库根的路径（用于显示与通配判定）
relpath() {
  local f="$1"
  if [[ "$f" == "$REPO_ROOT"/* ]]; then
    echo "${f#"$REPO_ROOT"/}"
  else
    echo "$f"
  fi
}

# 返回文件适用的阈值（编排容器 800，其余 500）
threshold_for() {
  local rel="$1"
  if [[ "$rel" == src/features/*/*-activity.tsx ]] \
     || [[ "$rel" == src/app/app.tsx ]]; then
    echo "$LIMIT_ORCHESTRATION"
  else
    echo "$LIMIT_REGULAR"
  fi
}

# 是否计入门禁的源码文件：是 .ts/.tsx，且非测试文件、非 src/test/ 基础设施
is_counted_source() {
  local rel="$1"
  [[ "$rel" == *.ts || "$rel" == *.tsx ]] || return 1
  [[ "$rel" == *.test.ts || "$rel" == *.test.tsx || "$rel" == *.spec.ts || "$rel" == *.spec.tsx ]] && return 1
  [[ "$rel" == src/test/* ]] && return 1
  return 0
}

# 是否计入门禁的测试文件：*.test.ts(x) / *.spec.ts(x)，排除 src/test/ 基础设施
is_counted_test() {
  local rel="$1"
  [[ "$rel" == *.test.ts || "$rel" == *.test.tsx || "$rel" == *.spec.ts || "$rel" == *.spec.tsx ]] || return 1
  [[ "$rel" == src/test/* ]] && return 1
  return 0
}

# 打印白名单条目（原文，仅去首尾空白、去 \r），跳过注释与空行。
# 保留 `#` 之后的部分，供解析登记行数使用。
allowlist_entries() {
  local target="${1:-$ALLOWLIST}"
  [[ -f "$target" ]] || return 0
  awk '{
    sub(/\r$/,"");
    line=$0;
    gsub(/^[ \t]+|[ \t]+$/,"",line);
    if (line=="" || line ~ /^#/) next;
    print line
  }' "$target"
}

# 打印白名单相对路径（去掉注释与首尾空白），忽略空行
allowlist_paths() {
  local target="${1:-$ALLOWLIST}"
  local line path_part
  while IFS= read -r line; do
    path_part="${line%%#*}"
    printf '%s\n' "$(printf '%s' "$path_part" | tr -d '[:space:]')"
  done < <(allowlist_entries "$target")
}

# 读取某条目登记的基线行数（`<path> # <N> lines, ...` 里的 N）；
# 解析不出时非零退出，避免格式漂移让棘轮静默失效。
allowlist_registered_count() {
  local rel="$1" target="${2:-$ALLOWLIST}" line path_part count
  while IFS= read -r line; do
    path_part="$(printf '%s' "${line%%#*}" | tr -d '[:space:]')"
    [[ "$path_part" == "$rel" ]] || continue
    count="$(printf '%s' "$line" | sed -n 's/.*#[[:space:]]*\([0-9][0-9]*\)[[:space:]]*lines.*/\1/p')"
    [[ -n "$count" ]] || return 1
    printf '%s\n' "$count"
    return 0
  done < <(allowlist_entries "$target")
  return 1
}

is_allowlisted() {
  local rel="$1" target="${2:-$ALLOWLIST}" p
  while IFS= read -r p; do
    [[ "$p" == "$rel" ]] && return 0
  done < <(allowlist_paths "$target")
  return 1
}

is_new_test_in_git() {
  local rel="$1"
  [[ "$mode" == "git" ]] || return 1
  if [[ -n "$FROM_REF" ]]; then
    git -C "$REPO_ROOT" diff --name-only --diff-filter=A "$FROM_REF" HEAD -- "$rel" 2>/dev/null | grep -q .
    return $?
  fi
  git -C "$REPO_ROOT" rev-parse --verify -q HEAD >/dev/null 2>&1 || return 1
  ! git -C "$REPO_ROOT" cat-file -e "HEAD:${rel}" 2>/dev/null
}

# 判定单个文件是否超阈值；超阈值则 stdout 打印 "<kind>|<threshold>"
# kind=hard 表示超硬上限，kind=over 表示超类型阈值
classify() {
  local f="$1" rel lines thr
  rel="$(relpath "$f")"
  [[ -f "$f" ]] || return 0
  if is_counted_source "$rel"; then
    lines="$(wc -l < "$f" | tr -d '[:space:]')"
    thr="$(threshold_for "$rel")"
    if (( lines > LIMIT_HARD )); then
      printf 'hard|%s\n' "$LIMIT_HARD"
    elif (( lines > thr )); then
      printf 'over|%s\n' "$thr"
    fi
  elif is_counted_test "$rel"; then
    lines="$(wc -l < "$f" | tr -d '[:space:]')"
    if (( lines > LIMIT_TEST )); then
      printf 'test|%s\n' "$LIMIT_TEST"
    fi
  fi
  return 0
}

VIOL=0

report_with_allowlist() {
  local f="$1" rel="$2" target_allowlist="$3" thr="$4" hard_limit="$5" file_kind="$6"
  local lines cls registered remaining
  lines="$(wc -l < "$f" | tr -d '[:space:]')"
  if is_allowlisted "$rel" "$target_allowlist"; then
    # 白名单是棘轮：登记行数只允许下调。已登记文件长过登记值 → 违规，
    # 迫使「本次增长」显式出现在 diff 里（调登记值或先拆分），而不是静默漂移。
    if ! registered="$(allowlist_registered_count "$rel" "$target_allowlist")"; then
      printf '  [VIOLATION] %s: 白名单条目缺少可解析的登记行数（格式应为 `<path> # <N> lines, ...`）\n' "$rel"
      VIOL=$((VIOL+1))
      return 0
    fi
    if (( lines > registered )); then
      if [[ "$file_kind" == test ]]; then
        printf '  [VIOLATION] %s: %s lines > 登记行数 %s（白名单只允许缩小；新增测试请新建同目录聚焦 *.test.ts(x) 或先拆分原文件）\n' \
          "$rel" "$lines" "$registered"
      else
        printf '  [VIOLATION] %s: %s lines > 登记行数 %s（白名单只允许缩小；先拆分或先下调登记值）\n' \
          "$rel" "$lines" "$registered"
      fi
      VIOL=$((VIOL+1))
      return 0
    fi
    if (( lines <= thr )); then
      printf '  [VIOLATION] %s: %s lines 已回到阈值 %s 以内，请删除白名单条目\n' "$rel" "$lines" "$thr"
      VIOL=$((VIOL+1))
      return 0
    fi
    remaining=$((registered - lines))
    if (( remaining <= NEAR_LIMIT_MARGIN )); then
      printf '  [allowlisted][near-limit] %s (%s lines ≤ 登记 %s，距棘轮仅剩 %s 行，下次改动前建议拆分)\n' \
        "$rel" "$lines" "$registered" "$remaining"
    else
      printf '  [allowlisted] %s (%s lines ≤ 登记 %s，存量待拆分)\n' "$rel" "$lines" "$registered"
    fi
    return 0
  fi
  if [[ "$file_kind" == test ]] && is_new_test_in_git "$rel"; then
    if [[ -z "$FROM_REF" ]]; then
      if (( lines > LIMIT_NEW_TEST )); then
        printf '  [VIOLATION] %s: %s lines > 新建测试文件上限 %s（请按纯状态/Hook 单测与组件/集成测试拆分为多个聚焦 *.test.ts(x)）\n' \
          "$rel" "$lines" "$LIMIT_NEW_TEST"
        VIOL=$((VIOL+1))
        return 0
      fi
      if (( lines > WARN_NEW_TEST )); then
        remaining=$((LIMIT_NEW_TEST - lines))
        printf '  [near-limit] %s (%s/%s lines，新建测试文件已超 %s 行预警线，距新文件上限仅剩 %s 行，建议拆建同目录聚焦 *.test.ts(x))\n' \
          "$rel" "$lines" "$LIMIT_NEW_TEST" "$WARN_NEW_TEST" "$remaining"
        return 0
      fi
      return 0
    fi
    if (( lines > LIMIT_NEW_TEST && lines <= LIMIT_TEST )); then
      printf '  [new-test-large] %s (%s lines > 新建测试文件建议上限 %s，存量兼容上限 %s，后续新增用例请拆分聚焦文件)\n' \
        "$rel" "$lines" "$LIMIT_NEW_TEST" "$LIMIT_TEST"
      return 0
    fi
  fi
  cls="$(classify "$f")"
  if [[ -n "$cls" ]]; then
    local kind="${cls%%|*}" cls_thr="${cls##*|}"
    if [[ "$kind" == hard ]]; then
      printf '  [VIOLATION] %s: %s lines > 硬上限 %s\n' "$rel" "$lines" "$cls_thr"
    elif [[ "$kind" == test ]]; then
      printf '  [VIOLATION] %s: %s lines > 测试文件阈值 %s（请拆分为聚焦 *.test.ts(x)）\n' "$rel" "$lines" "$cls_thr"
    else
      printf '  [VIOLATION] %s: %s lines > 阈值 %s\n' "$rel" "$lines" "$cls_thr"
    fi
    VIOL=$((VIOL+1))
  else
    remaining=$((thr - lines))
    if (( lines * 100 > thr * NEAR_LIMIT_PERCENT )); then
      if [[ "$file_kind" == test ]]; then
        printf '  [near-limit] %s (%s/%s lines，已超 %s%% 预警线，距阈值仅剩 %s 行，新用例请拆建同目录聚焦 *.test.ts(x))\n' \
          "$rel" "$lines" "$thr" "$NEAR_LIMIT_PERCENT" "$remaining"
      else
        printf '  [near-limit] %s (%s/%s lines，已超 %s%% 预警线，距阈值仅剩 %s 行，建议提前拆分)\n' \
          "$rel" "$lines" "$thr" "$NEAR_LIMIT_PERCENT" "$remaining"
      fi
    fi
  fi
}

# 检查单个文件并打印报告；违规则 VIOL++
report_file() {
  local f="$1" rel
  [[ -f "$f" ]] || return 0
  rel="$(relpath "$f")"
  if is_counted_source "$rel"; then
    report_with_allowlist "$f" "$rel" "$ALLOWLIST" "$(threshold_for "$rel")" "$LIMIT_HARD" "source"
  elif is_counted_test "$rel"; then
    report_with_allowlist "$f" "$rel" "$TEST_ALLOWLIST" "$LIMIT_TEST" 0 "test"
  fi
}

# 白名单护栏：白名单内文件不得是仓库内「无 git 历史」的新建文件
# --files 模式下跳过显式入参的条目；git 模式下校验全部白名单条目，避免漏过新建文件。
check_single_allowlist_no_new_files() {
  local target_allowlist="$1"
  [[ -f "$target_allowlist" ]] || return 0
  local p f skip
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
    if ! git -C "$REPO_ROOT" log -1 --format=%H -- "$p" 2>/dev/null | grep -q .; then
      printf '  [VIOLATION] 白名单包含新建文件 %s（白名单仅登记存量，禁止放入新建文件）\n' "$p"
      VIOL=$((VIOL+1))
    fi
  done < <(allowlist_paths "$target_allowlist")
}

check_allowlist_no_new_files() {
  check_single_allowlist_no_new_files "$ALLOWLIST"
  check_single_allowlist_no_new_files "$TEST_ALLOWLIST"
}

collect_changed_frontend_files() {
  if [[ -n "$FROM_REF" ]]; then
    git -C "$REPO_ROOT" diff --name-only "$FROM_REF" HEAD -- src 2>/dev/null || true
    return
  fi
  # pathspec 用目录前缀 src；非源码（测试文件、src/test/）由 is_counted_source 过滤。
  git -C "$REPO_ROOT" diff --name-only HEAD -- src 2>/dev/null || true
  git -C "$REPO_ROOT" ls-files --others --exclude-standard -- src 2>/dev/null || true
}

# 空转告警：git 模式只看未提交改动，提交后再跑将看不到任何文件而「通过」。
# 若 HEAD 提交本身触及了受管源码，显式说明这次运行等于没检查，避免把空转当成门禁通过。
warn_gate_noop() {
  echo "  (无待检查的前端源码文件改动)"
  if [[ -n "$FROM_REF" ]]; then
    local from_sha head_sha rel dirty_counted=0
    from_sha="$(git -C "$REPO_ROOT" rev-parse --verify -q "${FROM_REF}^{commit}" 2>/dev/null || true)"
    head_sha="$(git -C "$REPO_ROOT" rev-parse --verify -q HEAD 2>/dev/null || true)"
    [[ -n "$from_sha" && "$from_sha" == "$head_sha" ]] || return 0
    while IFS= read -r rel; do
      [[ -n "$rel" ]] || continue
      is_counted_source "$rel" && dirty_counted=$((dirty_counted + 1))
    done < <(
      {
        git -C "$REPO_ROOT" diff --name-only HEAD -- src 2>/dev/null || true
        git -C "$REPO_ROOT" ls-files --others --exclude-standard -- src 2>/dev/null || true
      } | sort -u
    )
    (( dirty_counted > 0 )) || return 0
    echo
    printf '  [告警] --from %s 与当前 HEAD 为同一提交，但工作区存在 %s 个未提交的前端源码改动：本次运行属于空转，未检查未提交改动。\n' "$FROM_REF" "$dirty_counted"
    echo "         检查未提交改动时请去掉 --from 直接运行："
    echo "         bash scripts/check-frontend-file-size.sh"
    return 0
  fi
  # 默认模式（未指定 --from）下判断是否空转：HEAD 提交自身触及受管源码、
  # 而工作区干净，说明门禁很可能是在 commit 之后才跑的。
  local base rel counted=0
  base="$(git -C "$REPO_ROOT" rev-parse --verify -q HEAD~1 2>/dev/null || true)"
  [[ -n "$base" ]] || return 0
  # 只统计门禁真正管的文件，测试文件与 src/test/ 不计入。
  while IFS= read -r rel; do
    [[ -n "$rel" ]] || continue
    is_counted_source "$rel" && counted=$((counted + 1))
  done < <(git -C "$REPO_ROOT" diff --name-only "$base" HEAD -- src 2>/dev/null || true)
  (( counted > 0 )) || return 0
  echo
  printf '  [告警] HEAD 提交触及 %s 个前端源码文件，但工作区无未提交改动：本次运行属于空转，未检查任何文件。\n' "$counted"
  echo "         门禁须在 git commit 之前运行；改动已提交时用 --from 指定范围复查，例如："
  echo "         bash scripts/check-frontend-file-size.sh --from HEAD~1"
}

usage() {
  cat <<'USAGE'
用法:
  check-frontend-file-size.sh                     检查本次 git 改动触及的前端源码与测试文件（门禁默认）
  check-frontend-file-size.sh --from <ref>        检查 <ref>..HEAD 之间改动触及的前端源码与测试文件
  check-frontend-file-size.sh --files f1 f2 ..    检查指定文件（测试用）
  check-frontend-file-size.sh --all               扫描全仓，打印报告（不阻断）
  check-frontend-file-size.sh --all --names-only  仅打印超阈值路径（维护白名单用）
阈值与白名单棘轮:
  源码阈值: 常规 500 / 编排容器(*-activity.tsx, app/app.tsx) 800 / 硬上限 1000（scripts/frontend-file-size-allowlist.txt）。
  测试阈值: 存量 1500（*.test.ts(x) / *.spec.ts(x)，排除 src/test/；scripts/frontend-test-file-size-allowlist.txt）；新建测试文件默认 1000 行上限 / 900 行预警（--from 模式 1001–1500 仅提示 [new-test-large]）。
  条目格式 `<path> # <N> lines, registered <date>`；实际行数 > N 视为违规。
  文件回到阈值以内时须删除条目；维护时用 `--all` 复核登记行数。
环境变量:
  FFS_ROOT                仓库根路径（默认脚本上级目录）
  FFS_ALLOWLIST           源码白名单路径（默认 scripts/frontend-file-size-allowlist.txt）
  FFS_TEST_ALLOWLIST      测试白名单路径（默认 scripts/frontend-test-file-size-allowlist.txt）
  FFS_NEW_TEST_LIMIT      新建测试文件上限（默认 1000）
  FFS_NEW_TEST_WARN_LINES 新建测试文件预警行数（默认 900）
USAGE
}

mode=git
names_only=0
FROM_REF=""
files=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --all) mode=all; shift;;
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
        if is_counted_source "$rel"; then
          is_allowlisted "$rel" "$ALLOWLIST" && continue
        elif is_counted_test "$rel"; then
          is_allowlisted "$rel" "$TEST_ALLOWLIST" && continue
        else
          continue
        fi
        if [[ "$file_kind" == test ]] && is_new_test_in_git "$rel"; then
    if [[ -z "$FROM_REF" ]]; then
      if (( lines > LIMIT_NEW_TEST )); then
        printf '  [VIOLATION] %s: %s lines > 新建测试文件上限 %s（请按纯状态/Hook 单测与组件/集成测试拆分为多个聚焦 *.test.ts(x)）\n' \
          "$rel" "$lines" "$LIMIT_NEW_TEST"
        VIOL=$((VIOL+1))
        return 0
      fi
      if (( lines > WARN_NEW_TEST )); then
        remaining=$((LIMIT_NEW_TEST - lines))
        printf '  [near-limit] %s (%s/%s lines，新建测试文件已超 %s 行预警线，距新文件上限仅剩 %s 行，建议拆建同目录聚焦 *.test.ts(x))\n' \
          "$rel" "$lines" "$LIMIT_NEW_TEST" "$WARN_NEW_TEST" "$remaining"
        return 0
      fi
      return 0
    fi
    if (( lines > LIMIT_NEW_TEST && lines <= LIMIT_TEST )); then
      printf '  [new-test-large] %s (%s lines > 新建测试文件建议上限 %s，存量兼容上限 %s，后续新增用例请拆分聚焦文件)\n' \
        "$rel" "$lines" "$LIMIT_NEW_TEST" "$LIMIT_TEST"
      return 0
    fi
  fi
  cls="$(classify "$f")"
        [[ -n "$cls" ]] && printf '%s\n' "$rel"
      done < <(find "$SRC_ROOT" -type f \( -name '*.ts' -o -name '*.tsx' \) | sort)
      exit 0
    fi
    echo "扫描全仓前端源码与测试文件 (--all):"
    while IFS= read -r f; do
      report_file "$f"
    done < <(find "$SRC_ROOT" -type f \( -name '*.ts' -o -name '*.tsx' \) | sort)
    printf '未豁免超阈值: %s 个（报告模式，不阻断）\n' "$VIOL"
    exit 0
    ;;
  files)
    echo "检查指定文件 (--files):"
    for f in "${files[@]+"${files[@]}"}"; do report_file "$f"; done
    check_allowlist_no_new_files
    ;;
  git)
    if [[ -n "$FROM_REF" ]]; then
      echo "检查 $FROM_REF..HEAD 触及的前端源码文件:"
    else
      echo "检查本次 git 改动触及的前端源码文件:"
    fi
    changed="$(collect_changed_frontend_files | sort -u)"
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
  printf '失败: %s 个违规。拆分指引见 docs/architecture-design/frontend-large-component-splitting-rules.md\n' "$VIOL"
  exit 1
fi
echo "通过: 无违规。"
exit 0
