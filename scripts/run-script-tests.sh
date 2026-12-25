#!/usr/bin/env bash
# 并行执行 scripts/tests/*.test.sh 契约测试（各测试隔离独立 REDWHISK_GATE_LOCK_FILE）。
# 兼容 macOS GNU bash 3.2（不使用关联数组、exec {fd}>> 或 mapfile）。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${RST_REPO_ROOT:-$(cd "${SCRIPT_DIR}/.." && pwd)}"

usage() {
  cat <<'USAGE'
用法:
  run-script-tests.sh                              并行执行全部 scripts/tests/*.test.sh（等价 --all）
  run-script-tests.sh --all                        并行执行全部 scripts/tests/*.test.sh
  run-script-tests.sh --changed [--from <ref>]     仅执行改动脚本及受影响下游的 scripts/tests/*.test.sh
  run-script-tests.sh --jobs <N>                   指定并行度（默认由 REDWHISK_SCRIPT_TEST_JOBS 或 min(4, max(2, ncpu/2)) 决定）
  run-script-tests.sh --dry-run                    仅列出待执行的测试脚本清单而不实际运行
  run-script-tests.sh -h | --help
USAGE
}

mode="all"
from_ref=""
jobs_override=""
dry_run=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --all)
      mode="all"
      shift
      ;;
    --changed)
      mode="changed"
      shift
      ;;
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
    --jobs)
      if [[ $# -lt 2 || ! "${2:-}" =~ ^[1-9][0-9]*$ ]]; then
        echo "错误：--jobs 需要正整数" >&2
        exit 2
      fi
      jobs_override="$2"
      shift 2
      ;;
    --jobs=*)
      jobs_override="${1#*=}"
      if [[ ! "${jobs_override}" =~ ^[1-9][0-9]*$ ]]; then
        echo "错误：--jobs 需要正整数" >&2
        exit 2
      fi
      shift
      ;;
    --dry-run)
      dry_run=1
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

resolve_jobs() {
  if [[ -n "${jobs_override}" ]]; then
    printf '%s\n' "${jobs_override}"
    return 0
  fi
  local env_jobs="${REDWHISK_SCRIPT_TEST_JOBS:-}"
  if [[ "${env_jobs}" =~ ^[1-9][0-9]*$ ]]; then
    printf '%s\n' "${env_jobs}"
    return 0
  fi
  local ncpu=4
  if command -v sysctl >/dev/null 2>&1; then
    ncpu="$(sysctl -n hw.ncpu 2>/dev/null || echo 4)"
  elif command -v nproc >/dev/null 2>&1; then
    ncpu="$(nproc 2>/dev/null || echo 4)"
  fi
  if [[ ! "${ncpu}" =~ ^[1-9][0-9]*$ ]]; then
    ncpu=4
  fi
  local calc=$((ncpu / 2))
  if (( calc < 2 )); then
    calc=2
  elif (( calc > 4 )); then
    calc=4
  fi
  printf '%s\n' "${calc}"
}

collect_changed_paths() {
  if [[ -n "${from_ref}" ]]; then
    git -C "${REPO_ROOT}" diff --name-only "${from_ref}..HEAD"
  elif git -C "${REPO_ROOT}" rev-parse --verify HEAD >/dev/null 2>&1; then
    {
      git -C "${REPO_ROOT}" diff --name-only HEAD
      git -C "${REPO_ROOT}" ls-files --others --exclude-standard
    } | sed '/^$/d' | LC_ALL=C sort -u
  else
    {
      git -C "${REPO_ROOT}" diff --cached --name-only
      git -C "${REPO_ROOT}" ls-files --others --exclude-standard
    } | sed '/^$/d' | LC_ALL=C sort -u
  fi
}

map_changed_to_tests() {
  local changed="$1"
  local rel mapped="" stem candidate
  add_if_exists() {
    local t="scripts/tests/$1"
    if [[ -f "${REPO_ROOT}/${t}" ]]; then
      mapped+="${t}"$'\n'
    fi
  }
  while IFS= read -r rel; do
    [[ -n "${rel}" ]] || continue
    case "${rel}" in
      scripts/tests/*.test.sh)
        if [[ -f "${REPO_ROOT}/${rel}" ]]; then
          mapped+="${rel}"$'\n'
        fi
        ;;
      scripts/gate-runtime.sh)
        add_if_exists heavy-gate-lock.test.sh
        add_if_exists frontend-gates-wrapper.test.sh
        add_if_exists rust-gates-wrapper.test.sh
        add_if_exists cargo-filter.test.sh
        add_if_exists changed-branch-coverage.test.sh
        add_if_exists rust-compile-gate.test.sh
        ;;
      scripts/check-shell-scripts.sh|scripts/hooks/*)
        add_if_exists shell-scripts-gate.test.sh
        add_if_exists pre-commit-hook.test.sh
        ;;
      scripts/run-script-tests.sh)
        add_if_exists run-script-tests-runner.test.sh
        ;;
      scripts/check-rust-gates.sh)
        add_if_exists rust-gates-wrapper.test.sh
        add_if_exists rust-gates-stamp.test.sh
        add_if_exists check-final-tree-gate-evidence.test.sh
        ;;
      scripts/check-rust-compile.sh)
        add_if_exists rust-compile-gate.test.sh
        ;;
      scripts/run-cargo-filter.sh)
        add_if_exists cargo-filter.test.sh
        ;;
      scripts/check-frontend-gates.sh|vitest.config.ts)
        add_if_exists frontend-gates-wrapper.test.sh
        add_if_exists check-final-tree-gate-evidence.test.sh
        ;;
      scripts/check-final-tree-gate-evidence.sh)
        add_if_exists check-final-tree-gate-evidence.test.sh
        ;;
      scripts/check-changed-branch-coverage.sh)
        add_if_exists changed-branch-coverage.test.sh
        ;;
      scripts/check-rust-file-size.sh|scripts/rust-file-size-allowlist.txt)
        add_if_exists rust-file-size-gate.test.sh
        ;;
      scripts/check-rust-reason-locales.sh|scripts/check-rust-command-reasons.sh)
        add_if_exists rust-reason-gates.test.sh
        ;;
      scripts/check-doc-links.mjs)
        add_if_exists doc-links-gate.test.sh
        ;;
      scripts/check-diff-gate-checklist.mjs)
        add_if_exists diff-gate-checklist.test.sh
        add_if_exists run-diff-mutations.test.sh
        ;;
      scripts/run-diff-mutations.mjs)
        add_if_exists run-diff-mutations.test.sh
        ;;
      scripts/check-frontend-feature-boundaries.mjs)
        add_if_exists frontend-feature-boundary-gate.test.sh
        ;;
      scripts/check-rustfmt.sh)
        add_if_exists rustfmt-check-gate.test.sh
        ;;
      scripts/check-migration-schema.sh)
        add_if_exists migration-schema-gate.test.sh
        ;;
      scripts/check-rust-dto-parity.sh)
        add_if_exists rust-dto-parity-gate.test.sh
        ;;
      scripts/check-prototype-html.mjs)
        add_if_exists prototype-html-gate.test.sh
        ;;
      scripts/build-dmg.sh)
        add_if_exists build-dmg.test.sh
        ;;
      scripts/export-review-diff.sh)
        add_if_exists export-review-diff.test.sh
        ;;
      scripts/check-*)
        stem="${rel#scripts/check-}"
        stem="${stem%.sh}"
        stem="${stem%.mjs}"
        add_if_exists "${stem}-gate.test.sh"
        candidate="${stem#rust-}"
        if [[ "${candidate}" != "${stem}" ]]; then
          add_if_exists "rust-${candidate}-gate.test.sh"
        fi
        ;;
      package.json)
        add_if_exists run-script-tests-runner.test.sh
        add_if_exists frontend-gates-wrapper.test.sh
        ;;
      .github/workflows/release.yml)
        add_if_exists rust-gates-wrapper.test.sh
        add_if_exists frontend-gates-wrapper.test.sh
        add_if_exists shell-scripts-gate.test.sh
        add_if_exists run-script-tests-runner.test.sh
        ;;
    esac
  done <<< "${changed}"
  printf '%s' "${mapped}" | sed '/^$/d' | LC_ALL=C sort -u
}

selected_tests=()
if [[ "${mode}" == "all" ]]; then
  while IFS= read -r rel; do
    [[ -n "${rel}" ]] || continue
    if [[ "${rel}" == "scripts/tests/build-dmg.test.sh" ]] && ! diskutil image --help >/dev/null 2>&1; then
      printf '==> 跳过 %s（当前环境不支持 diskutil image）\n' "${rel}"
      continue
    fi
    selected_tests+=("${rel}")
  done < <(find "${REPO_ROOT}/scripts/tests" -maxdepth 1 -type f -name '*.test.sh' 2>/dev/null | sed "s#^${REPO_ROOT}/##" | LC_ALL=C sort)
else
  changed_paths="$(collect_changed_paths)"
  if [[ -z "${changed_paths}" ]]; then
    echo "（无工作区变更，跳过脚本契约测试）"
    exit 0
  fi
  while IFS= read -r rel; do
    [[ -n "${rel}" ]] || continue
    if [[ "${rel}" == "scripts/tests/build-dmg.test.sh" ]] && ! diskutil image --help >/dev/null 2>&1; then
      printf '==> 跳过 %s（当前环境不支持 diskutil image）\n' "${rel}"
      continue
    fi
    selected_tests+=("${rel}")
  done < <(map_changed_to_tests "${changed_paths}")
fi

if (( ${#selected_tests[@]} == 0 )); then
  echo "（无受影响的脚本契约测试，跳过执行）"
  exit 0
fi

jobs="$(resolve_jobs)"
printf '==> 待执行脚本契约测试（共 %s 项，并发数 %s）：\n' "${#selected_tests[@]}" "${jobs}"
for t in "${selected_tests[@]}"; do
  printf '  - %s\n' "${t}"
done

if (( dry_run )); then
  exit 0
fi

run_tmp="$(mktemp -d)"
active_pids=()
cleanup_runner() {
  local p
  for p in "${active_pids[@]+"${active_pids[@]}"}"; do
    if kill -0 "${p}" 2>/dev/null; then
      kill "${p}" 2>/dev/null || true
    fi
  done
  rm -rf "${run_tmp}" 2>/dev/null || true
}
trap cleanup_runner EXIT

test_names=()
test_pids=()
test_logs=()
test_rcs=()

count_running() {
  local running=0 p
  for p in "${active_pids[@]+"${active_pids[@]}"}"; do
    if kill -0 "${p}" 2>/dev/null; then
      running=$((running + 1))
    fi
  done
  printf '%s\n' "${running}"
}

idx=0
for rel in "${selected_tests[@]}"; do
  while (( $(count_running) >= jobs )); do
    sleep 0.05
  done
  log_file="${run_tmp}/test-${idx}.log"
  rc_file="${run_tmp}/test-${idx}.rc"
  lock_file="${run_tmp}/lock-${idx}.lock"
  (
    set +e
    t0="$(date +%s)"
    REDWHISK_GATE_LOCK_FILE="${lock_file}" bash "${REPO_ROOT}/${rel}" >"${log_file}" 2>&1
    rc=$?
    t1="$(date +%s)"
    printf '%s %s\n' "${rc}" "$((t1 - t0))" >"${rc_file}"
    exit "${rc}"
  ) &
  pid=$!
  active_pids+=("${pid}")
  test_names+=("${rel}")
  test_pids+=("${pid}")
  test_logs+=("${log_file}")
  test_rcs+=("${rc_file}")
  idx=$((idx + 1))
done

failed_indices=()
total="${#test_names[@]}"
i=0
while (( i < total )); do
  pid="${test_pids[$i]}"
  wait "${pid}" 2>/dev/null || true
  rc=1
  dur="?"
  if [[ -f "${test_rcs[$i]}" ]]; then
    read -r rc dur <"${test_rcs[$i]}" || true
  fi
  if [[ "${rc}" == "0" ]]; then
    printf '  [PASS] %s (%ss)\n' "${test_names[$i]}" "${dur}"
  else
    printf '  [FAIL] %s (exit=%s, %ss)\n' "${test_names[$i]}" "${rc}" "${dur}"
    failed_indices+=("${i}")
  fi
  i=$((i + 1))
done

active_pids=()

if (( ${#failed_indices[@]} > 0 )); then
  printf '\n脚本契约测试失败（共 %s / %s 项）：\n' "${#failed_indices[@]}" "${total}" >&2
  for fi_idx in "${failed_indices[@]}"; do
    printf '\n----- FAIL LOG: %s -----\n' "${test_names[$fi_idx]}" >&2
    cat "${test_logs[$fi_idx]}" >&2 || true
  done
  exit 1
fi

printf '\n全部 %s 项脚本契约测试通过。\n' "${total}"
