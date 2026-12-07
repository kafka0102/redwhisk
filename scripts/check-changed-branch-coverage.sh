#!/usr/bin/env bash
# 聚焦改动文件的前端分支覆盖率自检脚本：对改动到的 src/*.{ts,tsx} 生产文件
# 自动定位关联单测并输出 Vitest v8 text 覆盖率表（含 % Branch 与 Uncovered Line #s）。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${CBC_ROOT:-$(cd "${SCRIPT_DIR}/.." && pwd)}"

usage() {
  printf '%s\n' \
    "用法:" \
    "  check-changed-branch-coverage.sh                         检查工作区未提交/未跟踪改动到的前端生产文件" \
    "  check-changed-branch-coverage.sh --from <ref>            检查 <ref>..HEAD 改动到的前端生产文件" \
    "  check-changed-branch-coverage.sh --files f1 [f2 ...] [--tests t1 [t2 ...]]" \
    "  check-changed-branch-coverage.sh --allow-unmatched [...]  未自动匹配到关联单测时打印 --tests 提示并退出 0" \
    "  check-changed-branch-coverage.sh -h | --help"
}

mode="worktree"
from_ref=""
allow_unmatched=0
manual_files=()
manual_tests=()
parsing_target="files"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --allow-unmatched)
      allow_unmatched=1
      shift
      ;;
    --from)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "错误：--from 需要提供 git ref" >&2
        exit 2
      fi
      mode="from"
      from_ref="$2"
      shift 2
      ;;
    --from=*)
      mode="from"
      from_ref="${1#--from=}"
      [[ -n "${from_ref}" ]] || { echo "错误：--from 需要提供 git ref" >&2; exit 2; }
      shift
      ;;
    --files)
      mode="files"
      parsing_target="files"
      shift
      ;;
    --tests)
      parsing_target="tests"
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
      if [[ "${parsing_target}" == "tests" ]]; then
        manual_tests+=("$1")
      else
        mode="files"
        manual_files+=("$1")
      fi
      shift
      ;;
  esac
done

relpath() {
  local f="$1"
  if [[ "$f" == "${REPO_ROOT}/"* ]]; then
    printf '%s\n' "${f#"${REPO_ROOT}/"}"
  else
    printf '%s\n' "$f"
  fi
}

is_prod_ts_file() {
  local rel="$1"
  [[ "$rel" == src/*.ts || "$rel" == src/*.tsx ]] || return 1
  [[ "$rel" == *.d.ts ]] && return 1
  [[ "$rel" == *.test.ts || "$rel" == *.test.tsx || "$rel" == *.spec.ts || "$rel" == *.spec.tsx ]] && return 1
  [[ "$rel" == src/test/* ]] && return 1
  [[ -f "${REPO_ROOT}/${rel}" ]] || return 1
  return 0
}

is_unit_test_file() {
  local rel="$1"
  [[ "$rel" == src/*.test.ts || "$rel" == src/*.test.tsx || "$rel" == src/*.spec.ts || "$rel" == src/*.spec.tsx ]] || return 1
  [[ "$rel" == *.browser.test.ts || "$rel" == *.browser.test.tsx ]] && return 1
  [[ -f "${REPO_ROOT}/${rel}" ]] || return 1
  return 0
}

dedupe_lines() {
  awk '!seen[$0]++'
}

changed_all=()
if [[ "${mode}" == "files" ]]; then
  for f in "${manual_files[@]+"${manual_files[@]}"}"; do
    changed_all+=("$(relpath "$f")")
  done
elif [[ "${mode}" == "from" ]]; then
  while IFS= read -r rel; do
    [[ -n "$rel" ]] && changed_all+=("$rel")
  done < <(git -C "${REPO_ROOT}" diff --name-only "${from_ref}..HEAD" -- src 2>/dev/null || true)
else
  while IFS= read -r rel; do
    [[ -n "$rel" ]] && changed_all+=("$rel")
  done < <(
    {
      git -C "${REPO_ROOT}" diff --name-only HEAD -- src 2>/dev/null || true
      git -C "${REPO_ROOT}" ls-files --others --exclude-standard -- src 2>/dev/null || true
    } | dedupe_lines
  )
fi

prod_files=()
while IFS= read -r rel; do
  [[ -n "$rel" ]] || continue
  if is_prod_ts_file "$rel"; then
    prod_files+=("$rel")
  fi
done < <(printf '%s\n' "${changed_all[@]+"${changed_all[@]}"}" | dedupe_lines)

if (( ${#prod_files[@]} == 0 )); then
  echo "未检测到改动的前端生产文件（src/**/*.{ts,tsx}），跳过分支覆盖率检查。"
  exit 0
fi

test_files=()
if (( ${#manual_tests[@]} > 0 )); then
  for tf in "${manual_tests[@]}"; do
    rel="$(relpath "$tf")"
    if [[ -f "${REPO_ROOT}/${rel}" ]]; then
      test_files+=("$rel")
    fi
  done
else
  for rel in "${prod_files[@]}"; do
    dir="${rel%/*}"
    base="${rel##*/}"
    stem="${base%.*}"
    local_found=0
    for ext in test.ts test.tsx spec.ts spec.tsx; do
      candidate="${dir}/${stem}.${ext}"
      if is_unit_test_file "${candidate}"; then
        test_files+=("${candidate}")
        local_found=1
      fi
    done

    # 同目录中通过相对导入引用 ./<stem> 的单测
    if (( ${#stem} >= 3 )); then
      while IFS= read -r match; do
        [[ -n "${match}" ]] || continue
        if is_unit_test_file "${match}"; then
          test_files+=("${match}")
          local_found=1
        fi
      done < <(
        git -C "${REPO_ROOT}" grep -l -E "(from|import).*['\"]\.\/${stem}(['\"]|\.[a-z]+['\"])" -- "${dir}" 2>/dev/null || true
      )

      # 同目录 ./<stem> 未命中任何单测时，回退在 src 内查找跨目录引用该文件的单测
      if (( ! local_found )); then
        while IFS= read -r match; do
          [[ -n "${match}" ]] || continue
          if is_unit_test_file "${match}"; then
            test_files+=("${match}")
          fi
        done < <(
          git -C "${REPO_ROOT}" grep -l -E "(from|import).*['\"][^'\"]*/${stem}(['\"]|\.[a-z]+['\"])" -- src 2>/dev/null || true
        )
      fi
    fi
  done

  # 同时纳入本次工作区/提交范围内的非浏览器测试文件
  for rel in "${changed_all[@]+"${changed_all[@]}"}"; do
    [[ -n "$rel" ]] || continue
    if is_unit_test_file "$rel"; then
      test_files+=("$rel")
    fi
  done
fi

deduped_tests=()
while IFS= read -r tf; do
  [[ -n "$tf" ]] && deduped_tests+=("$tf")
done < <(printf '%s\n' "${test_files[@]+"${test_files[@]}"}" | dedupe_lines)

if (( ${#deduped_tests[@]} == 0 )); then
  if (( allow_unmatched )); then
    echo "提示：未自动匹配到改动文件对应的单测，跳过分支覆盖率汇总；可手动运行 pnpm test:coverage-changed -- --files ... --tests ... 复核："
    for rel in "${prod_files[@]}"; do
      echo "  - ${rel}"
    done
    exit 0
  fi
  echo "未自动匹配到改动文件对应的单测：" >&2
  for rel in "${prod_files[@]}"; do
    echo "  - ${rel}" >&2
  done
  echo "请通过 --tests <test-file...> 显式指定要运行的测试文件。" >&2
  exit 1
fi

include_args=()
for rel in "${prod_files[@]}"; do
  include_args+=("--coverage.include=${rel}")
done

echo "聚焦覆盖率目标文件 (${#prod_files[@]} 个):"
for rel in "${prod_files[@]}"; do
  echo "  - ${rel}"
done
echo "关联测试文件 (${#deduped_tests[@]} 个):"
for tf in "${deduped_tests[@]}"; do
  echo "  - ${tf}"
done

cd "${REPO_ROOT}"
CI=true pnpm exec vitest run \
  --exclude '**/*.browser.test.tsx' \
  --coverage.enabled \
  --coverage.provider=v8 \
  --coverage.reporter=text \
  "${include_args[@]}" \
  "${deduped_tests[@]}"
