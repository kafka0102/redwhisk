#!/usr/bin/env bash
# 只读导出完整评审 diff（指定基线对比当前工作区改动 + 排除 .scratch/ 的未跟踪新文件），绝不修改 git 暂存区。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${REVIEW_DIFF_ROOT:-$(cd "${SCRIPT_DIR}/.." && pwd)}"

usage() {
  printf '%s\n' \
    "用法:" \
    "  export-review-diff.sh [--base <ref>] [--with-callers] [--index-only] [--include-deleted-body] [out-path]" \
    "  export-review-diff.sh -h | --help" \
    "" \
    "说明:" \
    "  汇总 \`git diff <base>\` 与未跟踪新文件（默认 \`<base>\` 为 \`HEAD\`，排除 \`.scratch/\` 与纯生成快照 \`rust-dto-signatures.json\`），" \
    "  默认省略已删除文件的逐行 \`-\` 正文（加 \`--include-deleted-body\` 可输出完整删除正文）；" \
    "  传入 out-path 时写入目标文件，不传时输出到 stdout；" \
    "  加 \`--with-callers\` 时在 diff 头部输出改动文件（区分聚合文件 \`diff L*\` 与真实源码 \`src L*\` 区间）与 TS/Rust 直接调用方索引；" \
    "  \`# Direct callers\` 默认按模块路径消歧、优先生产调用方并上限 40 条（设 \`REVIEW_MAX_CALLERS=0\` 可输出全量）；" \
    "  加 \`--index-only\` 时仅输出 \`# Review Index\` 与 \`# Direct callers\`，不输出 diff 正文（隐含 \`--with-callers\`）。"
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
  emit_body | REVIEW_REPO_ROOT="${REPO_ROOT}" \
    REVIEW_BASE_REF="${base_ref}" \
    REVIEW_INCLUDE_DELETED_BODY="${include_deleted_body}" \
    REVIEW_INDEX_ONLY="${index_only}" \
    python3 "${SCRIPT_DIR}/export-review-diff-index.py"
}

emit_output() {
  if (( with_callers )); then
    emit_with_callers
  else
    emit_body
  fi
}

validate_base_ref() {
  if ! git -C "${REPO_ROOT}" rev-parse --verify --quiet "${base_ref}^{commit}" >/dev/null 2>&1; then
    local head_sha
    head_sha="$(git -C "${REPO_ROOT}" rev-parse HEAD 2>/dev/null || echo 'UNAVAILABLE')"
    printf '错误：无效的 --base 基线引用 "%s"（当前仓库 HEAD 为 %s；审查未提交改动请传 --base HEAD，或使用完整 40 位 SHA / 有效分支名）。\n' \
      "${base_ref}" "${head_sha}" >&2
    exit 2
  fi
}

validate_base_ref

if [[ -n "${out_path}" ]]; then
  mkdir -p "$(dirname "${out_path}")"
  emit_output >"${out_path}"
else
  emit_output
fi
