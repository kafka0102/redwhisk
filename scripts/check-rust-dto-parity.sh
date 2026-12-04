#!/usr/bin/env bash
# Rust DTO 或快照变更时运行 dto_parity_export 校验，避免 rust-dto-signatures.json 漂移漏过本地门禁。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${DTO_PARITY_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"
CARGO_BIN="${CARGO_BIN:-cargo}"
mode=cached
from_ref=""
files=()

usage() {
  cat <<'USAGE'
用法:
  check-rust-dto-parity.sh                 检查已暂存的 DTO / 快照变更
  check-rust-dto-parity.sh --cached        检查已暂存的 DTO / 快照变更
  check-rust-dto-parity.sh --working-tree  检查工作区（相对 HEAD 含未跟踪）的 DTO / 快照变更
  check-rust-dto-parity.sh --from <ref>    检查 <ref>..HEAD 的 DTO / 快照变更
  check-rust-dto-parity.sh --files f1 f2   检查指定文件（脚本测试用）

命中 DTO / 快照变更时运行:
  cargo test --offline --test dto_parity_export
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --cached)
      mode=cached
      shift
      ;;
    --working-tree)
      mode=working_tree
      shift
      ;;
    --from)
      mode=from
      from_ref="${2:-}"
      if [[ -z "$from_ref" ]]; then
        echo "缺少 --from 的 ref" >&2
        exit 2
      fi
      shift 2
      ;;
    --from=*)
      mode=from
      from_ref="${1#--from=}"
      shift
      ;;
    --files)
      mode=files
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      if [[ "$mode" != files ]]; then
        echo "未知参数：$1" >&2
        usage >&2
        exit 2
      fi
      files+=("$1")
      shift
      ;;
  esac
done

collect_paths() {
  case "$mode" in
    cached)
      git -C "$REPO_ROOT" diff --cached --name-only --diff-filter=ACMRD
      ;;
    working_tree)
      {
        git -C "$REPO_ROOT" diff --name-only --diff-filter=ACMRD HEAD
        git -C "$REPO_ROOT" ls-files --others --exclude-standard
      } | sort -u
      ;;
    from)
      if ! git -C "$REPO_ROOT" rev-parse --verify -q "${from_ref}^{commit}" >/dev/null; then
        echo "无法解析 --from ${from_ref}" >&2
        exit 2
      fi
      git -C "$REPO_ROOT" diff --name-only --diff-filter=ACMRD "${from_ref}" HEAD
      ;;
    files)
      printf '%s\n' "${files[@]}"
      ;;
  esac
}

is_dto_parity_path() {
  case "$1" in
    src-tauri/src/types/*.rs | \
      src-tauri/tests/dto_parity_export.rs | \
      src/shared/commands/__parity__/rust-dto-signatures.json)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

changed=()
while IFS= read -r path; do
  [[ -n "$path" ]] || continue
  if is_dto_parity_path "$path"; then
    changed+=("$path")
  fi
done < <(collect_paths)

if (( ${#changed[@]} == 0 )); then
  echo "  (无 Rust DTO 变更，跳过 dto_parity_export)"
  exit 0
fi

echo "检测到 Rust DTO 或快照变更，运行 dto_parity_export 校验:"
printf '  %s\n' "${changed[@]}"
cd "$REPO_ROOT/src-tauri"
env \
  -u GIT_DIR \
  -u GIT_WORK_TREE \
  -u GIT_INDEX_FILE \
  -u GIT_OBJECT_DIRECTORY \
  -u GIT_ALTERNATE_OBJECT_DIRECTORIES \
  -u GIT_COMMON_DIR \
  -u GIT_PREFIX \
  "$CARGO_BIN" test --offline --test dto_parity_export
