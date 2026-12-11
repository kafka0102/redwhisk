#!/usr/bin/env bash
# 执行 Rust 聚焦测试；过滤未命中任何用例时直接失败，避免 cargo test 以 0 退出。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${CARGO_FILTER_REPO_ROOT:-$(cd "${SCRIPT_DIR}/.." && pwd)}"
CARGO_BIN="${CARGO_BIN:-cargo}"
CARGO_ROOT="${CARGO_ROOT:-${REPO_ROOT}/src-tauri}"

usage() {
  cat <<'USAGE'
用法:
  run-cargo-filter.sh --lib <filter> [cargo-args...] [-- <test-args...>]
  run-cargo-filter.sh --lib-all [cargo-args...]
  run-cargo-filter.sh --test <test-target> [filter] [cargo-args...] [-- <test-args...>]
  run-cargo-filter.sh --changed [--from <ref> | --from=<ref>] [cargo-args...] [-- <test-args...>]

聚焦模式先剥离宿主 `REDWHISK_*` 环境变量后执行 `cargo test ... -- --list` 确认过滤至少命中一个测试，再执行真实测试；
命中用例数超过 `${REDWHISK_CARGO_AUTO_THREAD_THRESHOLD:-20}` 且未显式传入 `--test-threads` 时，自动追加 `--test-threads=${REDWHISK_CARGO_TEST_THREADS:-2}` 防止高并发 PTY/子进程超时。
全量模式（`--lib-all`）剥离宿主 `REDWHISK_*` 环境变量后执行全量 `cargo test --lib`；
未显式传入 `--test-threads` 时，默认追加 `--test-threads=${REDWHISK_CARGO_TEST_THREADS:-2}` 防止高并发 PTY/子进程超时。
`--changed` 模式根据 `src-tauri/` 变更自动推导全部受影响 Rust 模块与集成测试并串行执行（若改到根配置/migration/`lib.rs`/`main.rs` 则升级为单次 `--lib-all`）。
所有模式在执行后均拦截仓库根与 `src-tauri/` 下的未隔离 `.redwhisk/` 残留目录。
USAGE
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

if [[ $# -lt 1 ]]; then
  usage >&2
  exit 2
fi

cargo_extra_args=()
test_extra_args=()

split_extra_args() {
  local seen_sep=0
  while [[ $# -gt 0 ]]; do
    if (( seen_sep )); then
      test_extra_args+=("$1")
    elif [[ "$1" == "--" ]]; then
      seen_sep=1
    elif [[ "$1" == -* ]]; then
      cargo_extra_args+=("$1")
    else
      usage >&2
      exit 2
    fi
    shift
  done
}

selector="$1"
shift
run_all_lib=0
run_changed=0
from_ref=""
lib_all_args=()
case "${selector}" in
  --lib)
    if [[ $# -lt 1 || -z "$1" || "$1" == "--" || "$1" == -* ]]; then
      usage >&2
      exit 2
    fi
    cargo_args=(test --lib "$1")
    shift
    split_extra_args "$@"
    ;;
  --lib-all)
    run_all_lib=1
    lib_all_args=("$@")
    ;;
  --test)
    if [[ $# -lt 1 || -z "$1" || "$1" == -* ]]; then
      usage >&2
      exit 2
    fi
    cargo_args=(test --test "$1")
    shift
    if [[ $# -gt 0 && "$1" != "--" && "$1" != -* ]]; then
      if [[ -z "$1" ]]; then
        usage >&2
        exit 2
      fi
      cargo_args+=("$1")
      shift
    fi
    split_extra_args "$@"
    ;;
  --changed)
    run_changed=1
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --from)
          if [[ $# -lt 2 || -z "${2:-}" || "${2}" == -* ]]; then
            printf '错误：--from 缺少有效的 ref。\n' >&2
            usage >&2
            exit 2
          fi
          from_ref="$2"
          shift 2
          ;;
        --from=*)
          from_ref="${1#--from=}"
          if [[ -z "${from_ref}" || "${from_ref}" == -* ]]; then
            printf '错误：--from 缺少有效的 ref。\n' >&2
            usage >&2
            exit 2
          fi
          shift
          ;;
        --)
          break
          ;;
        -*)
          cargo_extra_args+=("$1")
          shift
          ;;
        *)
          usage >&2
          exit 2
          ;;
      esac
    done
    split_extra_args "$@"
    ;;
  *)
    usage >&2
    exit 2
    ;;
esac

cd "${CARGO_ROOT}"

run_clean_cargo() {
  env \
    -u REDWHISK_SESSION_ID \
    -u REDWHISK_AGENT_KIND \
    -u REDWHISK_HOOK_SOCKET \
    -u REDWHISK_HOOK_TOKEN \
    "${CARGO_BIN}" "$@"
}

assert_no_redwhisk_residue() {
  local found=0
  if [[ -e "${REPO_ROOT}/.redwhisk" ]]; then
    printf '错误：Rust 测试在工作区遗留了未隔离数据目录：%s\n' "${REPO_ROOT}/.redwhisk" >&2
    found=1
  fi
  if [[ "${CARGO_ROOT}" != "${REPO_ROOT}" && -e "${CARGO_ROOT}/.redwhisk" ]]; then
    printf '错误：Rust 测试在工作区遗留了未隔离数据目录：%s\n' "${CARGO_ROOT}/.redwhisk" >&2
    found=1
  fi
  if (( found )); then
    printf '请排查内存 SQLite 或测试 data_dir 回退路径是否误用了相对目录 `.redwhisk`。\n' >&2
    return 1
  fi
  return 0
}

run_and_verify_clean() {
  local status=0
  run_clean_cargo "$@" || status=$?
  if ! assert_no_redwhisk_residue; then
    return 1
  fi
  return "${status}"
}

run_lib_all() {
  local all_args=(test --lib "$@")
  local has_test_threads=0
  local has_double_dash=0
  local arg
  for arg in "$@"; do
    case "${arg}" in
      --test-threads | --test-threads=*)
        has_test_threads=1
        ;;
      --)
        has_double_dash=1
        ;;
    esac
  done
  if (( ! has_test_threads )); then
    local default_threads="${REDWHISK_CARGO_TEST_THREADS:-2}"
    if (( has_double_dash )); then
      all_args+=("--test-threads=${default_threads}")
    else
      all_args+=(-- "--test-threads=${default_threads}")
    fi
  fi
  printf '==> Rust 全量库测试（已剥离宿主 REDWHISK_* 环境变量）：cargo %s\n' "${all_args[*]}"
  run_and_verify_clean "${all_args[@]}"
}

run_filtered_cargo() {
  local base_args=("$@")
  local list_args=("${base_args[@]}")
  if (( ${#cargo_extra_args[@]} > 0 )); then
    list_args+=("${cargo_extra_args[@]}")
  fi
  list_args+=(--)

  local local_test_args=("${test_extra_args[@]+"${test_extra_args[@]}"}")
  local has_test_threads=0
  if (( ${#local_test_args[@]} > 0 )); then
    local i=0
    local arg
    while (( i < ${#local_test_args[@]} )); do
      arg="${local_test_args[$i]}"
      case "${arg}" in
        --exact | --ignored | --include-ignored | --skip=*)
          list_args+=("${arg}")
          ;;
        --skip)
          list_args+=("${arg}")
          if (( i + 1 < ${#local_test_args[@]} )); then
            i=$((i + 1))
            list_args+=("${local_test_args[$i]}")
          fi
          ;;
        --test-threads | --test-threads=*)
          has_test_threads=1
          ;;
      esac
      i=$((i + 1))
    done
  fi
  list_args+=(--list)

  local list_output matched
  list_output="$(run_clean_cargo "${list_args[@]}")"
  matched="$(
    printf '%s\n' "${list_output}" |
      awk '/: test$/ { count += 1 } END { print count + 0 }'
  )"
  if [[ "${matched}" -eq 0 ]]; then
    printf '错误：Rust 聚焦测试过滤未命中任何测试。\n' >&2
    printf 'cargo %s\n' "${base_args[*]}" >&2
    return 1
  fi

  local auto_threshold="${REDWHISK_CARGO_AUTO_THREAD_THRESHOLD:-20}"
  if (( ! has_test_threads && matched > auto_threshold )); then
    local default_threads="${REDWHISK_CARGO_TEST_THREADS:-2}"
    local_test_args+=("--test-threads=${default_threads}")
  fi

  local exec_args=("${base_args[@]}")
  if (( ${#cargo_extra_args[@]} > 0 )); then
    exec_args+=("${cargo_extra_args[@]}")
  fi
  if (( ${#local_test_args[@]} > 0 )); then
    exec_args+=(-- "${local_test_args[@]}")
  fi

  printf '==> Rust 聚焦测试命中 %s 项：cargo %s\n' "${matched}" "${exec_args[*]}"
  run_and_verify_clean "${exec_args[@]}"
}

run_changed_targets() {
  local raw_changed=""
  if [[ -n "${from_ref}" ]]; then
    raw_changed="$(git -C "${REPO_ROOT}" diff --name-only "${from_ref}..HEAD" -- src-tauri)"
  elif git -C "${REPO_ROOT}" rev-parse --verify HEAD >/dev/null 2>&1; then
    raw_changed="$({
      git -C "${REPO_ROOT}" diff --name-only HEAD -- src-tauri
      git -C "${REPO_ROOT}" ls-files --others --exclude-standard -- src-tauri
    })"
  else
    raw_changed="$({
      git -C "${REPO_ROOT}" diff --cached --name-only -- src-tauri
      git -C "${REPO_ROOT}" ls-files --others --exclude-standard -- src-tauri
    })"
  fi

  local changed_files
  changed_files="$(printf '%s\n' "${raw_changed}" | sed '/^$/d' | LC_ALL=C sort -u)"
  if [[ -z "${changed_files}" ]]; then
    printf '(无 src-tauri/ 变更，跳过 Rust 测试)\n'
    assert_no_redwhisk_residue
    return $?
  fi

  local needs_all_lib=0
  local lib_filters_raw=""
  local integration_tests_raw=""
  local rel sub feature stem

  while IFS= read -r rel; do
    [[ -n "${rel}" ]] || continue
    case "${rel}" in
      src-tauri/Cargo.toml | src-tauri/Cargo.lock | src-tauri/build.rs | src-tauri/src/lib.rs | src-tauri/src/main.rs | src-tauri/src/features/mod.rs | src-tauri/migrations/*)
        needs_all_lib=1
        ;;
      src-tauri/tests/*.rs)
        stem="${rel#src-tauri/tests/}"
        if [[ "${stem}" != */* ]]; then
          stem="${stem%.rs}"
          integration_tests_raw+="${stem}"$'\n'
        fi
        ;;
      src-tauri/src/local_data_service.rs)
        integration_tests_raw+="local_data"$'\n'
        ;;
      src-tauri/src/features/*)
        sub="${rel#src-tauri/src/features/}"
        if [[ "${sub}" == */* ]]; then
          feature="${sub%%/*}"
          lib_filters_raw+="features::${feature}::"$'\n'
        elif [[ "${sub}" == *.rs ]]; then
          lib_filters_raw+="features::"$'\n'
        fi
        ;;
      src-tauri/src/*/*)
        sub="${rel#src-tauri/src/}"
        stem="${sub%%/*}"
        lib_filters_raw+="${stem}::"$'\n'
        ;;
      src-tauri/src/*.rs)
        sub="${rel#src-tauri/src/}"
        stem="${sub%.rs}"
        stem="${stem%_tests}"
        lib_filters_raw+="${stem}::"$'\n'
        ;;
      *)
        ;;
    esac
  done <<< "${changed_files}"

  local lib_filters integration_tests
  lib_filters="$(printf '%s' "${lib_filters_raw}" | sed '/^$/d' | LC_ALL=C sort -u)"
  integration_tests="$(printf '%s' "${integration_tests_raw}" | sed '/^$/d' | LC_ALL=C sort -u)"

  if (( needs_all_lib == 0 )) && [[ -z "${lib_filters}" && -z "${integration_tests}" ]]; then
    printf '(无受影响的 Rust 测试目标，跳过执行)\n'
    assert_no_redwhisk_residue
    return $?
  fi

  if (( needs_all_lib )); then
    local forward_all_args=("${cargo_extra_args[@]+"${cargo_extra_args[@]}"}")
    if (( ${#test_extra_args[@]} > 0 )); then
      forward_all_args+=(-- "${test_extra_args[@]}")
    fi
    run_lib_all "${forward_all_args[@]+"${forward_all_args[@]}"}"
  elif [[ -n "${lib_filters}" ]]; then
    local filter
    while IFS= read -r filter; do
      [[ -n "${filter}" ]] || continue
      run_filtered_cargo test --lib "${filter}"
    done <<< "${lib_filters}"
  fi

  if [[ -n "${integration_tests}" ]]; then
    local target
    while IFS= read -r target; do
      [[ -n "${target}" ]] || continue
      run_filtered_cargo test --test "${target}"
    done <<< "${integration_tests}"
  fi
}

if (( run_changed )); then
  run_changed_targets
  exit $?
fi

if (( run_all_lib )); then
  run_lib_all "${lib_all_args[@]+"${lib_all_args[@]}"}"
  exit $?
fi

run_filtered_cargo "${cargo_args[@]}"
exit $?
