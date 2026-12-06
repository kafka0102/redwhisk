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
  run-cargo-filter.sh --lib <filter>
  run-cargo-filter.sh --lib-all [cargo-args...]
  run-cargo-filter.sh --test <test-target> [filter]

聚焦模式先执行 `cargo test ... -- --list` 确认过滤至少命中一个测试，再执行真实测试。
全量模式（`--lib-all`）剥离宿主 `REDWHISK_*` 环境变量后执行全量 `cargo test --lib`；
未显式传入 `--test-threads` 时，默认追加 `--test-threads=${REDWHISK_CARGO_TEST_THREADS:-4}` 防止高并发 PTY/子进程超时。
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

selector="$1"
shift
run_all_lib=0
case "${selector}" in
  --lib)
    if [[ $# -ne 1 ]]; then
      usage >&2
      exit 2
    fi
    cargo_args=(test --lib "$1")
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
      default_threads="${REDWHISK_CARGO_TEST_THREADS:-4}"
      if (( has_double_dash )); then
        cargo_args+=("--test-threads=${default_threads}")
      else
        cargo_args+=(-- "--test-threads=${default_threads}")
      fi
    fi
    ;;
  --test)
    if [[ $# -lt 1 || $# -gt 2 ]]; then
      usage >&2
      exit 2
    fi
    cargo_args=(test --test "$1")
    if [[ $# -eq 2 ]]; then
      cargo_args+=("$2")
    fi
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

list_output="$(run_clean_cargo "${cargo_args[@]}" -- --list)"
matched="$(
  printf '%s\n' "${list_output}" |
    awk '/: test$/ { count += 1 } END { print count + 0 }'
)"
if [[ "${matched}" -eq 0 ]]; then
  printf '错误：Rust 聚焦测试过滤未命中任何测试。\n' >&2
  printf 'cargo %s\n' "${cargo_args[*]}" >&2
  exit 1
fi

printf '==> Rust 聚焦测试命中 %s 项：cargo %s\n' "${matched}" "${cargo_args[*]}"
exec env \
  -u REDWHISK_SESSION_ID \
  -u REDWHISK_AGENT_KIND \
  -u REDWHISK_HOOK_SOCKET \
  -u REDWHISK_HOOK_TOKEN \
  "${CARGO_BIN}" "${cargo_args[@]}"
