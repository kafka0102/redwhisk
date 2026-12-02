#!/usr/bin/env bash
# 只读导出完整评审 diff（HEAD 改动 + 排除 .scratch/ 的未跟踪新文件），绝不修改 git 暂存区。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${REVIEW_DIFF_ROOT:-$(cd "${SCRIPT_DIR}/.." && pwd)}"

usage() {
  cat <<'USAGE'
用法:
  export-review-diff.sh [--with-callers] [out-path]
  export-review-diff.sh -h | --help

说明:
  汇总 `git diff HEAD` 与未跟踪新文件（排除 `.scratch/`），
  传入 out-path 时写入目标文件，不传时输出到 stdout；
  加 `--with-callers` 时在 diff 头部输出改动文件与直接调用方索引。
USAGE
}

with_callers=0
out_path=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --with-callers)
      with_callers=1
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
    git -C "${REPO_ROOT}" diff --name-only HEAD
    git -C "${REPO_ROOT}" ls-files --others --exclude-standard |
      grep -v '^\.scratch/' || true
  } | sed '/^$/d' | LC_ALL=C sort -u
}

emit_review_index() {
  local changed_file base caller
  local -a changed_files=()
  local -a callers=()

  while IFS= read -r changed_file; do
    [[ -n "${changed_file}" ]] || continue
    changed_files+=("${changed_file}")
  done < <(list_changed_files)

  printf '# Review Index\n'
  printf '# Changed files:\n'
  if (( ${#changed_files[@]} == 0 )); then
    printf '#   (none)\n'
  else
    for changed_file in "${changed_files[@]}"; do
      printf '#   - %s\n' "${changed_file}"
    done
  fi

  printf '# Direct callers:\n'
  for changed_file in "${changed_files[@]}"; do
    case "${changed_file}" in
      src/*.test.ts|src/*.test.tsx|src/*.spec.ts|src/*.spec.tsx)
        continue
        ;;
      src/*.ts|src/*.tsx|src/*.js|src/*.jsx)
        base="$(basename "${changed_file}")"
        base="${base%.*}"
        [[ "${#base}" -ge 3 ]] || continue
        while IFS= read -r caller; do
          [[ -n "${caller}" ]] || continue
          if printf '%s\n' "${changed_files[@]}" | grep -Fxq "${caller}"; then
            continue
          fi
          callers+=("${caller}")
        done < <(
          git -C "${REPO_ROOT}" grep -l -E "(from|import).*['\"][^'\"]*/${base}(['\"]|\.[a-z]+['\"])" -- src 2>/dev/null || true
        )
        ;;
    esac
  done

  if (( ${#callers[@]} == 0 )); then
    printf '#   (none)\n'
  else
    printf '%s\n' "${callers[@]}" | LC_ALL=C sort -u | while IFS= read -r caller; do
      printf '#   - %s\n' "${caller}"
    done
  fi
  printf '\n'
}

emit_diff() {
  if (( with_callers )); then
    emit_review_index
  fi

  git -C "${REPO_ROOT}" diff HEAD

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

if [[ -n "${out_path}" ]]; then
  mkdir -p "$(dirname "${out_path}")"
  emit_diff >"${out_path}"
else
  emit_diff
fi
