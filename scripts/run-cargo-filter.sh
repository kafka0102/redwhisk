#!/usr/bin/env bash
# 执行 Rust 聚焦测试；过滤未命中任何用例时直接失败，避免 cargo test 以 0 退出。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
CARGO_BIN="${CARGO_BIN:-cargo}"
CARGO_ROOT="${CARGO_ROOT:-${REPO_ROOT}/src-tauri}"

usage() {
  cat <<'USAGE'
用法:
  run-cargo-filter.sh --lib <filter> [cargo-args...] [-- <test-args...>]
  run-cargo-filter.sh --lib-all [cargo-args...]
  run-cargo-filter.sh --test <test-target> [filter] [cargo-args...] [-- <test-args...>]

聚焦模式先剥离宿主 `REDWHISK_*` 环境变量后执行 `cargo test ... -- --list` 确认过滤至少命中一个测试，再执行真实测试；
命中用例数超过 `${REDWHISK_CARGO_AUTO_THREAD_THRESHOLD:-20}` 且未显式传入 `--test-threads` 时，自动追加 `--test-threads=${REDWHISK_CARGO_TEST_THREADS:-2}` 防止高并发 PTY/子进程超时。
全量模式（`--lib-all`）剥离宿主 `REDWHISK_*` 环境变量后执行全量 `cargo test --lib`；
未显式传入 `--test-threads` 时，默认追加 `--test-threads=${REDWHISK_CARGO_TEST_THREADS:-2}` 防止高并发 PTY/子进程超时。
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
    cargo_args=(test --lib "$@")
    has_test_threads=0
    has_double_dash=0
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
      default_threads="${REDWHISK_CARGO_TEST_THREADS:-2}"
      if (( has_double_dash )); then
        cargo_args+=("--test-threads=${default_threads}")
      else
        cargo_args+=(-- "--test-threads=${default_threads}")
      fi
    fi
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

if (( run_all_lib )); then
  printf '==> Rust 全量库测试（已剥离宿主 REDWHISK_* 环境变量）：cargo %s\n' "${cargo_args[*]}"
  exec env \
    -u REDWHISK_SESSION_ID \
    -u REDWHISK_AGENT_KIND \
    -u REDWHISK_HOOK_SOCKET \
    -u REDWHISK_HOOK_TOKEN \
    "${CARGO_BIN}" "${cargo_args[@]}"
fi

list_args=("${cargo_args[@]}")
if (( ${#cargo_extra_args[@]} > 0 )); then
  list_args+=("${cargo_extra_args[@]}")
fi
list_args+=(--)

has_test_threads=0
if (( ${#test_extra_args[@]} > 0 )); then
  i=0
  while (( i < ${#test_extra_args[@]} )); do
    arg="${test_extra_args[$i]}"
    case "${arg}" in
      --exact | --ignored | --include-ignored | --skip=*)
        list_args+=("${arg}")
        ;;
      --skip)
        list_args+=("${arg}")
        if (( i + 1 < ${#test_extra_args[@]} )); then
          i=$((i + 1))
          list_args+=("${test_extra_args[$i]}")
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

list_output="$(run_clean_cargo "${list_args[@]}")"
matched="$(
  printf '%s\n' "${list_output}" |
    awk '/: test$/ { count += 1 } END { print count + 0 }'
)"
if [[ "${matched}" -eq 0 ]]; then
  printf '错误：Rust 聚焦测试过滤未命中任何测试。\n' >&2
  printf 'cargo %s\n' "${cargo_args[*]}" >&2
  exit 1
fi

auto_threshold="${REDWHISK_CARGO_AUTO_THREAD_THRESHOLD:-20}"
if (( ! has_test_threads && matched > auto_threshold )); then
  default_threads="${REDWHISK_CARGO_TEST_THREADS:-2}"
  test_extra_args+=("--test-threads=${default_threads}")
fi

exec_args=("${cargo_args[@]}")
if (( ${#cargo_extra_args[@]} > 0 )); then
  exec_args+=("${cargo_extra_args[@]}")
fi
if (( ${#test_extra_args[@]} > 0 )); then
  exec_args+=(-- "${test_extra_args[@]}")
fi

printf '==> Rust 聚焦测试命中 %s 项：cargo %s\n' "${matched}" "${exec_args[*]}"
exec env \
  -u REDWHISK_SESSION_ID \
  -u REDWHISK_AGENT_KIND \
  -u REDWHISK_HOOK_SOCKET \
  -u REDWHISK_HOOK_TOKEN \
  "${CARGO_BIN}" "${exec_args[@]}"
