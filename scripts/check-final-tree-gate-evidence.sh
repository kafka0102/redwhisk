#!/usr/bin/env bash
# 只读核验工作区干净且 <base>..HEAD 受影响前/后端均具备 domainMatch=true（老凭证回退 treeMatch=true）的全量门禁凭证。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${REPO_ROOT}"

base_ref="${REDWHISK_RUN_BASE_SHA:-HEAD}"
json_output=0

usage() {
  cat <<'USAGE'
用法:
  check-final-tree-gate-evidence.sh [--base <ref>] [--json]

选项:
  --base <ref>   对比基线 commit/ref（默认取 REDWHISK_RUN_BASE_SHA，缺失回退 HEAD）
  --json         以 JSON 输出核验结果
  -h, --help     显示帮助
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --base)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "缺少 --base 的 ref" >&2
        usage >&2
        exit 2
      fi
      base_ref="$2"
      shift 2
      ;;
    --base=*)
      base_ref="${1#*=}"
      if [[ -z "${base_ref}" ]]; then
        echo "缺少 --base 的 ref" >&2
        usage >&2
        exit 2
      fi
      shift
      ;;
    --json)
      json_output=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "未知参数：$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

emit_result() {
  local ok="$1"
  local dirty="$2"
  local fe_req="$3"
  local be_req="$4"
  local fe_ok="$5"
  local be_ok="$6"
  local reason="$7"
  local message="$8"
  if (( json_output )); then
    node - "${base_ref}" "${ok}" "${dirty}" "${fe_req}" "${be_req}" "${fe_ok}" "${be_ok}" "${reason}" "${message}" <<'NODE'
const [baseRef, ok, dirty, feReq, beReq, feOk, beOk, reason, message] = process.argv.slice(2);
const b = (v) => v === "true";
process.stdout.write(
  `${JSON.stringify({
    ok: b(ok),
    baseRef,
    dirty: b(dirty),
    frontendRequired: b(feReq),
    backendRequired: b(beReq),
    frontendOk: feOk === "null" ? null : b(feOk),
    backendOk: beOk === "null" ? null : b(beOk),
    reason: reason || null,
    message,
  })}\n`,
);
NODE
  else
    if [[ "${ok}" == "true" ]]; then
      printf 'PASS: %s\n' "${message}"
    else
      printf 'FAIL: %s\n' "${message}" >&2
    fi
  fi
}

status_out="$(git status --porcelain 2>/dev/null || true)"
if [[ -n "${status_out}" ]]; then
  dirty_summary="$(printf '%s\n' "${status_out}" | sed -n '1,10p' | awk '{sub(/^..[[:space:]]+/, ""); print}' | paste -sd ', ' -)"
  emit_result "false" "true" "false" "false" "null" "null" "dirty_workspace" "Working tree is dirty: ${dirty_summary}"
  exit 1
fi

if ! git rev-parse --verify "${base_ref}^{commit}" >/dev/null 2>&1; then
  emit_result "false" "false" "false" "false" "null" "null" "invalid_base_ref" "Invalid base ref: ${base_ref}"
  exit 1
fi

changed_files="$(git diff --name-only "${base_ref}..HEAD")"
frontend_required="false"
backend_required="false"

if [[ -n "${changed_files}" ]]; then
  while IFS= read -r rel; do
    [[ -n "${rel}" ]] || continue
    case "${rel}" in
      src/*|package.json|pnpm-lock.yaml|vite.config.ts|vitest*.config.ts|tsconfig*.json|index.html|eslint*|prettier.config.mjs)
        frontend_required="true"
        ;;
    esac
    case "${rel}" in
      src-tauri/*)
        backend_required="true"
        ;;
    esac
  done <<< "${changed_files}"
fi

frontend_ok="null"
backend_ok="null"
failures=()

if [[ "${frontend_required}" == "true" ]]; then
  fe_rc=0
  fe_out="$(bash "${SCRIPT_DIR}/check-frontend-gates.sh" --print-stamp --json 2>/dev/null)" || fe_rc=$?
  if (( fe_rc == 0 )) && node -e '
const raw = process.argv[1];
let d;
try { d = JSON.parse(raw); } catch { process.exit(1); }
const okMatch = typeof d?.domainMatch === "boolean" ? d.domainMatch : d?.treeMatch === true;
if (!d || d.found !== true || d.unit !== "full" || okMatch !== true) process.exit(1);
' "${fe_out}"; then
    frontend_ok="true"
  else
    frontend_ok="false"
    failures+=("frontend full gate stamp missing or stale (found=true, unit=full, and domainMatch=true (or treeMatch=true) required)")
  fi
fi

if [[ "${backend_required}" == "true" ]]; then
  be_rc=0
  be_out="$(bash "${SCRIPT_DIR}/check-rust-gates.sh" --print-stamp --json 2>/dev/null)" || be_rc=$?
  if (( be_rc == 0 )) && node -e '
const raw = process.argv[1];
let d;
try { d = JSON.parse(raw); } catch { process.exit(1); }
const okMatch = typeof d?.domainMatch === "boolean" ? d.domainMatch : d?.treeMatch === true;
if (!d || d.found !== true || d.mode !== "full" || okMatch !== true) process.exit(1);
' "${be_out}"; then
    backend_ok="true"
  else
    backend_ok="false"
    failures+=("backend full gate stamp missing or stale (found=true, mode=full, and domainMatch=true (or treeMatch=true) required)")
  fi
fi

if (( ${#failures[@]} > 0 )); then
  joined="$(printf '%s; ' "${failures[@]}")"
  joined="${joined%; }"
  emit_result "false" "false" "${frontend_required}" "${backend_required}" "${frontend_ok}" "${backend_ok}" "gate_stamp_invalid" "${joined}"
  exit 1
fi

if [[ "${frontend_required}" == "false" && "${backend_required}" == "false" ]]; then
  emit_result "true" "false" "false" "false" "null" "null" "" "No frontend or backend files changed in ${base_ref}..HEAD"
else
  emit_result "true" "false" "${frontend_required}" "${backend_required}" "${frontend_ok}" "${backend_ok}" "" "Final-tree full gate evidence verified (frontend=${frontend_required}, backend=${backend_required})"
fi
