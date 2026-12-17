#!/usr/bin/env bash
# Rust 门禁单一入口。顺序以 --help 为准。
# 任一步失败即停止。编译检查不接受 --from，其余检查在传入 --from 时把范围转给子脚本。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${REPO_ROOT}"

if [[ -f "${SCRIPT_DIR}/gate-runtime.sh" ]]; then
  # shellcheck source=scripts/gate-runtime.sh
  source "${SCRIPT_DIR}/gate-runtime.sh"
else
  acquire_heavy_gate_lock() { :; }
  release_heavy_gate_lock() { :; }
fi
trap release_heavy_gate_lock EXIT

from_ref=""
static_only=0

usage() {
  cat <<'USAGE'
用法:
  check-rust-gates.sh                      检查未提交改动
  check-rust-gates.sh --from <ref>         已提交后按 <ref>..HEAD 复查 diff 类门禁（支持 --base 别名）
  check-rust-gates.sh --static-only        仅跑第 1–14 与第 18 项静态/契约检查（跳过需要 target/ 锁的 cargo 校验，适用于纯文档或只读沙盒；可与 --from <ref> 联用）

顺序:
  1. check-rustfmt.sh
  2. check-rust-file-size.sh
  3. check-rust-user-strings.sh
  4. check-rust-warning-allows.sh
  5. check-rust-command-failure-tests.sh
  6. check-rust-event-emit.sh
  7. check-rust-command-reasons.sh
  8. check-rust-reason-locales.sh
  9. check-rust-command-dto.sh
  10. check-rust-session-lease-bypass.sh
  11. check-rust-db-query-guards.sh
  12. check-rust-prod-safety.sh
  13. check-rust-test-env-lock.sh
  14. check-diff-gate-checklist.mjs
  15. check-rust-compile.sh
  16. check-migration-schema.sh
  17. check-rust-dto-parity.sh
  18. check-doc-links.mjs（当 src-tauri/ 存在删除/重命名或改动 AGENTS.md / CONTEXT.md / docs/**/*.md 时触发）
  19. 工作区 .redwhisk 残留检查

check-rust-compile.sh 不看 diff，也不接受 --from。其余 cargo test（--lib / 其他集成测试）不在此入口里。
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --from|--base)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "缺少 --from / --base 的 ref" >&2
        usage >&2
        exit 2
      fi
      from_ref="$2"
      shift 2
      ;;
    --from=*|--base=*)
      from_ref="${1#*=}"
      if [[ -z "${from_ref}" ]]; then
        echo "缺少 --from / --base 的 ref" >&2
        usage >&2
        exit 2
      fi
      shift
      ;;
    --static-only)
      static_only=1
      shift
      ;;
    -h|--help) usage; exit 0;;
    *) echo "未知参数：$1" >&2; usage >&2; exit 2;;
  esac
done

failed_static_checks=()

run_static_diff() {
  local script="$1"
  local rc=0
  printf '\n==> %s\n' "${script}"
  if [[ -n "${from_ref}" ]]; then
    bash "${SCRIPT_DIR}/${script}" --from "${from_ref}" || rc=$?
  else
    bash "${SCRIPT_DIR}/${script}" || rc=$?
  fi
  if (( rc != 0 )); then
    failed_static_checks+=("${script}")
  fi
}

run_static_diff check-rustfmt.sh
run_static_diff check-rust-file-size.sh
run_static_diff check-rust-user-strings.sh
run_static_diff check-rust-warning-allows.sh
run_static_diff check-rust-command-failure-tests.sh
run_static_diff check-rust-event-emit.sh
run_static_diff check-rust-command-reasons.sh
run_static_diff check-rust-reason-locales.sh
run_static_diff check-rust-command-dto.sh
run_static_diff check-rust-session-lease-bypass.sh
run_static_diff check-rust-db-query-guards.sh
run_static_diff check-rust-prod-safety.sh
run_static_diff check-rust-test-env-lock.sh

rc=0
checklist_output=""
printf '\n==> %s\n' "check-diff-gate-checklist.mjs"
if [[ -n "${from_ref}" ]]; then
  checklist_output="$(DIFF_GATE_CHECKLIST_REPO_ROOT="${REPO_ROOT}" node "${SCRIPT_DIR}/check-diff-gate-checklist.mjs" --scope rust --fail-on-stacking --from "${from_ref}" 2>&1)" || rc=$?
else
  checklist_output="$(DIFF_GATE_CHECKLIST_REPO_ROOT="${REPO_ROOT}" node "${SCRIPT_DIR}/check-diff-gate-checklist.mjs" --scope rust --fail-on-stacking 2>&1)" || rc=$?
fi
if [[ -n "${checklist_output}" ]]; then
  printf '%s\n' "${checklist_output}"
fi
if (( rc != 0 )); then
  failed_static_checks+=("check-diff-gate-checklist.mjs")
fi

if (( ${#failed_static_checks[@]} > 0 )); then
  printf '\nRust 静态门禁失败（共 %d 项）：%s\n' "${#failed_static_checks[@]}" "${failed_static_checks[*]}" >&2
  exit 1
fi

if (( static_only )); then
  printf '\n==> 跳过第 15–17 项（--static-only：不运行 check-rust-compile.sh / check-migration-schema.sh / check-rust-dto-parity.sh）\n'
else
  acquire_heavy_gate_lock "${REPO_ROOT}" "rust-gates" "rust"

  printf '\n==> %s\n' "check-rust-compile.sh"
  bash "${SCRIPT_DIR}/check-rust-compile.sh"

  printf '\n==> %s\n' "check-migration-schema.sh"
  if [[ -n "${from_ref}" ]]; then
    bash "${SCRIPT_DIR}/check-migration-schema.sh" --from "${from_ref}"
  else
    bash "${SCRIPT_DIR}/check-migration-schema.sh" --working-tree
  fi

  printf '\n==> %s\n' "check-rust-dto-parity.sh"
  if [[ -n "${from_ref}" ]]; then
    bash "${SCRIPT_DIR}/check-rust-dto-parity.sh" --from "${from_ref}"
  else
    bash "${SCRIPT_DIR}/check-rust-dto-parity.sh" --working-tree
  fi

  release_heavy_gate_lock
fi

deleted_or_renamed_rust=""
changed_doc_files=""
if [[ -n "${from_ref}" ]]; then
  deleted_or_renamed_rust="$(git diff --name-only --diff-filter=DR "${from_ref}..HEAD" -- src-tauri)"
  changed_doc_files="$(git diff --name-only --diff-filter=ACMR "${from_ref}..HEAD" | grep -E '^(AGENTS\.md|CONTEXT\.md|docs/.*\.md)$' || true)"
elif git rev-parse --verify HEAD >/dev/null 2>&1; then
  deleted_or_renamed_rust="$(git diff --name-only --diff-filter=DR HEAD -- src-tauri)"
  changed_doc_files="$({
    git diff --name-only --diff-filter=ACMR HEAD
    git ls-files --others --exclude-standard
  } | grep -E '^(AGENTS\.md|CONTEXT\.md|docs/.*\.md)$' || true)"
fi

if [[ -n "${deleted_or_renamed_rust}" || -n "${changed_doc_files}" ]]; then
  printf '\n==> %s\n' "check-doc-links.mjs"
  if [[ -n "${from_ref}" ]]; then
    node "${SCRIPT_DIR}/check-doc-links.mjs" --from "${from_ref}"
  else
    node "${SCRIPT_DIR}/check-doc-links.mjs"
  fi
else
  printf '\n==> %s\n' "check-doc-links.mjs（src-tauri/ 无删除或重命名文件且无文档改动，跳过）"
fi

printf '\n==> %s\n' "工作区 .redwhisk 残留检查"
redwhisk_residue=0
if [[ -e "${REPO_ROOT}/.redwhisk" ]]; then
  printf '错误：Rust 门禁检测到工作区遗留 %s\n' "${REPO_ROOT}/.redwhisk" >&2
  redwhisk_residue=1
fi
if [[ -e "${REPO_ROOT}/src-tauri/.redwhisk" ]]; then
  printf '错误：Rust 门禁检测到工作区遗留 %s\n' "${REPO_ROOT}/src-tauri/.redwhisk" >&2
  redwhisk_residue=1
fi
if (( redwhisk_residue )); then
  exit 1
fi

pending_gate_items="$(
  printf '%s\n' "${checklist_output}" | grep -E '^[[:space:]]*- src-tauri/' || true
)"
if [[ -n "${pending_gate_items}" ]]; then
  pending_gate_count="$(printf '%s\n' "${pending_gate_items}" | wc -l | tr -d '[:space:]')"
  printf '\n==> 待锁门控摘要（共 %s 项，交审前请逐条核对删掉即红测试）\n%s\n' \
    "${pending_gate_count}" "${pending_gate_items}"
fi

if (( static_only )); then
  printf '\nRust 静态门禁通过（已加 --static-only，跳过 cargo 编译/迁移/DTO 快照门禁）\n'
else
  printf '\nRust 门禁通过\n'
fi
