#!/usr/bin/env bash
# 只读导出完整评审 diff（HEAD 改动 + 排除 .scratch/ 的未跟踪新文件），绝不修改 git 暂存区。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${REVIEW_DIFF_ROOT:-$(cd "${SCRIPT_DIR}/.." && pwd)}"

usage() {
  cat <<'USAGE'
用法:
  export-review-diff.sh [out-path]
  export-review-diff.sh -h | --help

说明:
  汇总 `git diff HEAD` 与未跟踪新文件（排除 `.scratch/`），
  传入 out-path 时写入目标文件，不传时输出到 stdout。
USAGE
}

out_path=""
while [[ $# -gt 0 ]]; do
  case "$1" in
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

emit_diff() {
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
