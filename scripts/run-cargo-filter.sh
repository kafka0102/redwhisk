#!/usr/bin/env bash
# 执行 Rust 聚焦测试；过滤未命中任何用例时直接失败，避免 cargo test 以 0 退出。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${CARGO_FILTER_REPO_ROOT:-$(cd "${SCRIPT_DIR}/.." && pwd)}"
CARGO_BIN="${CARGO_BIN:-cargo}"
CARGO_ROOT="${CARGO_ROOT:-${REPO_ROOT}/src-tauri}"

if [[ -f "${SCRIPT_DIR}/gate-runtime.sh" ]]; then
  # shellcheck source=scripts/gate-runtime.sh
  source "${SCRIPT_DIR}/gate-runtime.sh"
else
  acquire_heavy_gate_lock() { :; }
  release_heavy_gate_lock() { :; }
  run_with_gate_priority() { "$@"; }
  run_with_cargo_gate_priority() { "$@"; }
fi

_CARGO_FILTER_TMP_FILES=()
cleanup_on_exit() {
  local f
  for f in "${_CARGO_FILTER_TMP_FILES[@]+"${_CARGO_FILTER_TMP_FILES[@]}"}"; do
    [[ -n "${f}" ]] && rm -f "${f}" 2>/dev/null || true
  done
  release_heavy_gate_lock
}
trap cleanup_on_exit EXIT

usage() {
  cat <<'USAGE'
用法:
  run-cargo-filter.sh --lib <filter> [cargo-args...] [-- <test-args...>]
  run-cargo-filter.sh --lib-all [cargo-args...]
  run-cargo-filter.sh --test <test-target> [filter] [cargo-args...] [-- <test-args...>]
  run-cargo-filter.sh --changed [--from <ref> | --from=<ref> | --base <ref>] [--changed-tests-only] [cargo-args...] [-- <test-args...>]

聚焦模式（`--lib` / `--test`）先剥离宿主 `REDWHISK_*` 环境变量后执行单次 `cargo test ... --no-run --message-format=json-render-diagnostics` 编译，随后直调测试二进制执行 `--list` 确认每个 filter 至少命中一个测试，再执行真实测试（不支持在 `cargo-args` 中传入 `--message-format`）；
命中用例数超过 `${REDWHISK_CARGO_AUTO_THREAD_THRESHOLD:-20}` 且未显式传入 `--test-threads` 时，自动追加 `--test-threads=${REDWHISK_CARGO_TEST_THREADS:-4}` 防止高并发 PTY/子进程超时。
全量模式（`--lib-all`）剥离宿主 `REDWHISK_*` 环境变量后执行全量 `cargo test --lib`；
未显式传入 `--test-threads` 时，默认追加 `--test-threads=${REDWHISK_CARGO_TEST_THREADS:-4}` 防止高并发 PTY/SQLite I/O 超时抖动。
`--changed` 模式根据 `src-tauri/` 变更自动推导全部受影响 Rust 模块与集成测试（改动 `features/<name>/...` 且存在 `tests/<name>.rs` 时同步执行 `--test <name>`；若改到根配置/migration/`main.rs` 或 `lib.rs`/`features/mod.rs` 非纯注册/模块导出变更，则升级为单次 `--lib-all`）。非全量路径单次编译受影响目标并合并执行 `--lib` 多 filter 与各 `--test <target>` 二进制；升级 `--lib-all` 时先执行全量库测试再单次编译并执行受影响集成测试二进制。支持 `--base` 作为 `--from` 别名；传入 `--changed-tests-only` 时，若改动全为 Rust 测试，或非测试 `src-tauri/` 文件指纹与上次 `--lib-all` / `--changed`（当无 `--lib-all` 升级时）通过记录一致且存在派生测试切片，则仅运行变更或派生测试切片（否则安全回落完整受影响集合或 `--lib-all`）。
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

reject_reserved_cargo_arg() {
  local arg="$1"
  case "${arg}" in
    --message-format | --message-format=*)
      printf '错误：不支持自定义 %s；脚本内部固定使用 --message-format=json-render-diagnostics 解析编译产物。\n' "${arg}" >&2
      exit 2
      ;;
  esac
}

split_extra_args() {
  local seen_sep=0
  while [[ $# -gt 0 ]]; do
    if (( seen_sep )); then
      test_extra_args+=("$1")
    elif [[ "$1" == "--" ]]; then
      seen_sep=1
    elif [[ "$1" == -* ]]; then
      reject_reserved_cargo_arg "$1"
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
in_changed_mode=0
changed_tests_only=0
from_ref=""
lib_all_args=()
focus_kind=""
focus_target=""
focus_filters=()
case "${selector}" in
  --lib)
    if [[ $# -lt 1 || -z "$1" || "$1" == "--" || "$1" == -* ]]; then
      usage >&2
      exit 2
    fi
    focus_kind="lib"
    focus_filters=("$1")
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
    focus_kind="test"
    focus_target="$1"
    shift
    if [[ $# -gt 0 && "$1" != "--" && "$1" != -* ]]; then
      if [[ -z "$1" ]]; then
        usage >&2
        exit 2
      fi
      focus_filters=("$1")
      shift
    fi
    split_extra_args "$@"
    ;;
  --changed)
    run_changed=1
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --from|--base)
          if [[ $# -lt 2 || -z "${2:-}" || "${2}" == -* ]]; then
            printf '错误：--from / --base 缺少有效的 ref。\n' >&2
            usage >&2
            exit 2
          fi
          from_ref="$2"
          shift 2
          ;;
        --from=*|--base=*)
          from_ref="${1#*=}"
          if [[ -z "${from_ref}" || "${from_ref}" == -* ]]; then
            printf '错误：--from / --base 缺少有效的 ref。\n' >&2
            usage >&2
            exit 2
          fi
          shift
          ;;
        --changed-tests-only)
          changed_tests_only=1
          shift
          ;;
        --)
          break
          ;;
        --message-format|--message-format=*)
          reject_reserved_cargo_arg "$1"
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
  run_with_cargo_gate_priority env \
    -u REDWHISK_SESSION_ID \
    -u REDWHISK_AGENT_KIND \
    -u REDWHISK_HOOK_SOCKET \
    -u REDWHISK_HOOK_TOKEN \
    "${CARGO_BIN}" "$@"
}

run_clean_binary() {
  run_with_gate_priority env \
    -u REDWHISK_SESSION_ID \
    -u REDWHISK_AGENT_KIND \
    -u REDWHISK_HOOK_SOCKET \
    -u REDWHISK_HOOK_TOKEN \
    "CARGO_MANIFEST_DIR=${CARGO_ROOT}" \
    "$@"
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

run_binary_and_verify_clean() {
  local status=0
  run_clean_binary "$@" || status=$?
  if ! assert_no_redwhisk_residue; then
    return 1
  fi
  return "${status}"
}

is_rust_test_path() {
  local rel="$1"
  [[ "${rel}" == src-tauri/tests/*.rs ]] && return 0
  [[ "${rel}" =~ ^src-tauri/src/.*(_tests|_test_fixtures|_test_helpers|/tests)\.rs$ ]] && return 0
  [[ "${rel}" =~ ^src-tauri/src/.*/[^/]*_tests/.*\.rs$ ]] && return 0
  return 1
}

compute_rust_non_test_fingerprint() {
  local paths="$1"
  local head_sha
  head_sha="$(git -C "${REPO_ROOT}" rev-parse HEAD 2>/dev/null || echo 'NO_HEAD')"
  {
    printf 'HEAD:%s\n' "${head_sha}"
    printf 'FROM:%s\n' "${from_ref}"
    while IFS= read -r rel; do
      [[ -n "${rel}" ]] || continue
      if is_rust_test_path "${rel}"; then
        continue
      fi
      if [[ -f "${REPO_ROOT}/${rel}" ]]; then
        printf 'F:%s:%s\n' "${rel}" "$(git -C "${REPO_ROOT}" hash-object "${REPO_ROOT}/${rel}")"
      else
        printf 'D:%s\n' "${rel}"
      fi
    done <<< "${paths}"
  } | git hash-object --stdin
}

rust_stamp_file_path() {
  local name="$1"
  local git_dir
  if git_dir="$(git -C "${REPO_ROOT}" rev-parse --git-dir 2>/dev/null)"; then
    if [[ "${git_dir}" != /* ]]; then
      git_dir="${REPO_ROOT}/${git_dir}"
    fi
    printf '%s/%s\n' "${git_dir}" "${name}"
  fi
}

rust_lib_stamp_file() {
  rust_stamp_file_path 'redwhisk-full-rust-lib-stamp'
}

rust_changed_stamp_file() {
  rust_stamp_file_path 'redwhisk-changed-rust-stamp'
}

write_rust_stamp_payload() {
  local stamp="$1"
  local paths="${2:-}"
  [[ -n "${stamp}" ]] || return 0
  mkdir -p "$(dirname "${stamp}")"
  {
    printf 'NON_TEST:%s\n' "$(compute_rust_non_test_fingerprint "${paths}")"
    while IFS= read -r rel; do
      [[ -n "${rel}" ]] || continue
      if is_rust_test_path "${rel}"; then
        if [[ -f "${REPO_ROOT}/${rel}" ]]; then
          printf 'TEST:%s:%s\n' "${rel}" "$(git -C "${REPO_ROOT}" hash-object "${REPO_ROOT}/${rel}")"
        else
          printf 'TEST_DEL:%s\n' "${rel}"
        fi
      fi
    done <<< "${paths}"
  } >"${stamp}"
}

write_rust_lib_stamp() {
  write_rust_stamp_payload "$(rust_lib_stamp_file)" "${1:-}"
}

write_rust_changed_stamp() {
  write_rust_stamp_payload "$(rust_changed_stamp_file)" "${1:-}"
}

read_stamp_non_test_fingerprint() {
  local stamp="$1"
  [[ -n "${stamp}" && -f "${stamp}" ]] || return 1
  local first_line
  first_line="$(head -n 1 "${stamp}")"
  if [[ "${first_line}" == NON_TEST:* ]]; then
    printf '%s\n' "${first_line#NON_TEST:}"
  else
    printf '%s\n' "${first_line}"
  fi
}

find_delta_changed_test_files() {
  local stamp="$1"
  local paths="$2"
  local rel current_entry
  while IFS= read -r rel; do
    [[ -n "${rel}" ]] || continue
    is_rust_test_path "${rel}" || continue
    if [[ -f "${REPO_ROOT}/${rel}" ]]; then
      current_entry="TEST:${rel}:$(git -C "${REPO_ROOT}" hash-object "${REPO_ROOT}/${rel}")"
    else
      current_entry="TEST_DEL:${rel}"
    fi
    if ! grep -Fxq -- "${current_entry}" "${stamp}"; then
      printf '%s\n' "${rel}"
    fi
  done <<< "${paths}"
}

is_full_lib_all_invocation() {
  local after_double_dash=0
  local prev_was_test_threads=0
  local arg
  for arg in "$@"; do
    if (( prev_was_test_threads )); then
      prev_was_test_threads=0
      continue
    fi
    if [[ "${arg}" == "--" ]]; then
      after_double_dash=1
      continue
    fi
    if (( ! after_double_dash )); then
      case "${arg}" in
        -*)
          ;;
        *)
          return 1
          ;;
      esac
    else
      case "${arg}" in
        --test-threads)
          prev_was_test_threads=1
          ;;
        --skip | --skip=* | --ignored)
          return 1
          ;;
        -*)
          ;;
        *)
          return 1
          ;;
      esac
    fi
  done
  return 0
}

collect_changed_rust_files() {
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
  printf '%s\n' "${raw_changed}" | sed '/^$/d' | LC_ALL=C sort -u
}

rust_test_file_to_target() {
  local rel="$1"
  [[ -f "${REPO_ROOT}/${rel}" ]] || return 1
  if [[ "${rel}" == src-tauri/tests/*.rs ]]; then
    local stem="${rel#src-tauri/tests/}"
    if [[ "${stem}" != */* ]]; then
      printf 'TEST:%s\n' "${stem%.rs}"
      return 0
    fi
    return 1
  fi
  if [[ "${rel}" =~ ^src-tauri/src/.*(_test_fixtures|_test_helpers|_test_support|test_support)\.rs$ ]]; then
    return 1
  fi
  local sub="${rel#src-tauri/src/}"
  local mod_path
  if [[ "${sub}" =~ ^(.*/[^/]*_tests)/.*\.rs$ ]]; then
    mod_path="${BASH_REMATCH[1]}"
  elif [[ "${sub}" == *.rs ]]; then
    mod_path="${sub%.rs}"
  else
    return 1
  fi
  mod_path="${mod_path//\//::}"
  printf 'LIB:%s::\n' "${mod_path}"
  return 0
}

derive_narrowed_targets_from_test_files() {
  local test_files="$1"
  local rel target item
  local can_narrow_lib=1
  local raw_lib=""
  local raw_test=""
  while IFS= read -r rel; do
    [[ -n "${rel}" ]] || continue
    if ! target="$(rust_test_file_to_target "${rel}")"; then
      if [[ "${rel}" == src-tauri/src/* ]]; then
        can_narrow_lib=0
      fi
      continue
    fi
    case "${target}" in
      LIB:*)
        raw_lib+="${target#LIB:}"$'\n'
        ;;
      TEST:*)
        raw_test+="${target#TEST:}"$'\n'
        ;;
    esac
  done <<< "${test_files}"
  printf 'CAN_NARROW_LIB=%s\n' "${can_narrow_lib}"
  while IFS= read -r item; do
    [[ -n "${item}" ]] || continue
    printf 'NARROW_LIB:%s\n' "${item}"
  done <<< "$(printf '%s' "${raw_lib}" | sed '/^$/d' | LC_ALL=C sort -u)"
  while IFS= read -r item; do
    [[ -n "${item}" ]] || continue
    printf 'NARROW_TEST:%s\n' "${item}"
  done <<< "$(printf '%s' "${raw_test}" | sed '/^$/d' | LC_ALL=C sort -u)"
}

run_lib_all() {
  acquire_heavy_gate_lock "${REPO_ROOT}" "cargo-lib-all" "rust"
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
    local default_threads="${REDWHISK_CARGO_TEST_THREADS:-4}"
    if (( has_double_dash )); then
      all_args+=("--test-threads=${default_threads}")
    else
      all_args+=(-- "--test-threads=${default_threads}")
    fi
  fi
  printf '==> Rust 全量库测试（已剥离宿主 REDWHISK_* 环境变量）：cargo %s\n' "${all_args[*]}"
  run_and_verify_clean "${all_args[@]}"
}

_COMPILED_LIB_EXE=""
_COMPILED_TEST_NAMES=()
_COMPILED_TEST_EXES=()

get_compiled_test_exe() {
  local target_name="$1"
  local i=0
  local count=${#_COMPILED_TEST_NAMES[@]}
  while (( i < count )); do
    if [[ "${_COMPILED_TEST_NAMES[$i]}" == "${target_name}" ]]; then
      printf '%s\n' "${_COMPILED_TEST_EXES[$i]}"
      return 0
    fi
    i=$((i + 1))
  done
  return 1
}

compile_test_targets() {
  local target_args=("$@")
  _COMPILED_LIB_EXE=""
  _COMPILED_TEST_NAMES=()
  _COMPILED_TEST_EXES=()

  if (( ${#target_args[@]} == 0 )); then
    printf '错误：compile_test_targets 未收到任何编译目标。\n' >&2
    return 2
  fi

  local want_lib=0
  local want_tests=()
  local i=0
  local arg
  while (( i < ${#target_args[@]} )); do
    arg="${target_args[$i]}"
    case "${arg}" in
      --lib)
        want_lib=1
        ;;
      --test)
        i=$((i + 1))
        if (( i < ${#target_args[@]} )); then
          want_tests+=("${target_args[$i]}")
        fi
        ;;
    esac
    i=$((i + 1))
  done

  local compile_args=(test "${target_args[@]}")
  if (( ${#cargo_extra_args[@]} > 0 )); then
    compile_args+=("${cargo_extra_args[@]}")
  fi
  compile_args+=(--no-run --message-format=json-render-diagnostics)

  local stdout_file
  stdout_file="$(mktemp)"
  _CARGO_FILTER_TMP_FILES+=("${stdout_file}")

  local cargo_rc=0
  set +e
  run_clean_cargo "${compile_args[@]}" >"${stdout_file}"
  cargo_rc=$?
  set -e

  if (( cargo_rc != 0 )); then
    if [[ -s "${stdout_file}" ]]; then
      cat "${stdout_file}" >&2
    fi
    rm -f "${stdout_file}" 2>/dev/null || true
    printf '错误：Rust 测试编译失败（退出码 %s）：cargo %s\n' "${cargo_rc}" "${compile_args[*]}" >&2
    return "${cargo_rc}"
  fi

  if ! command -v python3 >/dev/null 2>&1; then
    rm -f "${stdout_file}" 2>/dev/null || true
    printf '错误：缺少 python3，无法解析 cargo JSON 编译产物。\n' >&2
    return 1
  fi

  local py_args=("${stdout_file}" "${want_lib}")
  if (( ${#want_tests[@]} > 0 )); then
    py_args+=("${want_tests[@]}")
  fi

  local parsed_output=""
  local py_rc=0
  set +e
  parsed_output="$(
    python3 - "${py_args[@]}" <<'PY'
import json
import os
import sys

stdout_path = sys.argv[1]
want_lib = sys.argv[2] == "1"
want_tests = sys.argv[3:]

LIB_KINDS = ("lib", "rlib", "cdylib", "staticlib", "dylib", "proc-macro")
lib_exe = ""
test_exes = {}

with open(stdout_path, "r", encoding="utf-8", errors="replace") as fh:
    for raw_line in fh:
        line = raw_line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except ValueError:
            continue
        if not isinstance(obj, dict):
            continue
        if obj.get("reason") != "compiler-artifact":
            continue
        profile = obj.get("profile")
        if not isinstance(profile, dict) or profile.get("test") is not True:
            continue
        executable = obj.get("executable")
        if not isinstance(executable, str) or not executable:
            continue
        target = obj.get("target")
        if not isinstance(target, dict):
            continue
        kinds = target.get("kind")
        if not isinstance(kinds, list):
            continue
        if "test" in kinds:
            tname = target.get("name")
            if isinstance(tname, str) and tname:
                test_exes[tname] = executable
        elif any(k in LIB_KINDS for k in kinds):
            lib_exe = executable

def ensure_executable(path_value: str, label: str) -> None:
    if not path_value:
        sys.stderr.write(f"错误：cargo 编译产物缺少可执行文件路径（{label}）。\n")
        sys.exit(1)
    if not (os.path.isfile(path_value) and os.access(path_value, os.X_OK)):
        sys.stderr.write(f"错误：cargo 编译产物不可执行（{label}）：{path_value}\n")
        sys.exit(1)

if want_lib:
    ensure_executable(lib_exe, "--lib")
    sys.stdout.write(f"LIB={lib_exe}\n")

for tname in want_tests:
    exe = test_exes.get(tname, "")
    ensure_executable(exe, f"--test {tname}")
    sys.stdout.write(f"TEST:{tname}={exe}\n")
PY
  )"
  py_rc=$?
  set -e
  rm -f "${stdout_file}" 2>/dev/null || true

  if (( py_rc != 0 )); then
    return "${py_rc}"
  fi

  local line rest tname exe
  while IFS= read -r line; do
    [[ -n "${line}" ]] || continue
    case "${line}" in
      LIB=*)
        _COMPILED_LIB_EXE="${line#LIB=}"
        ;;
      TEST:*)
        rest="${line#TEST:}"
        tname="${rest%%=*}"
        exe="${rest#*=}"
        _COMPILED_TEST_NAMES+=("${tname}")
        _COMPILED_TEST_EXES+=("${exe}")
        ;;
    esac
  done <<< "${parsed_output}"

  return 0
}

run_compiled_test_binary() {
  local executable="$1"
  local label="$2"
  shift 2
  local filters=("$@")

  local local_test_args=("${test_extra_args[@]+"${test_extra_args[@]}"}")
  local list_flags=()
  local has_test_threads=0
  local has_exact=0
  if (( ${#local_test_args[@]} > 0 )); then
    local i=0
    local arg
    local prev_was_test_threads=0
    while (( i < ${#local_test_args[@]} )); do
      arg="${local_test_args[$i]}"
      if (( prev_was_test_threads )); then
        prev_was_test_threads=0
        i=$((i + 1))
        continue
      fi
      case "${arg}" in
        --exact)
          has_exact=1
          list_flags+=("${arg}")
          ;;
        --ignored | --include-ignored | --skip=*)
          list_flags+=("${arg}")
          ;;
        --skip)
          list_flags+=("${arg}")
          if (( i + 1 < ${#local_test_args[@]} )); then
            i=$((i + 1))
            list_flags+=("${local_test_args[$i]}")
          fi
          ;;
        --test-threads)
          has_test_threads=1
          prev_was_test_threads=1
          ;;
        --test-threads=*)
          has_test_threads=1
          ;;
      esac
      i=$((i + 1))
    done
  fi

  local list_cmd=("${executable}")
  if (( ${#filters[@]} > 0 )); then
    list_cmd+=("${filters[@]}")
  fi
  if (( ${#list_flags[@]} > 0 )); then
    list_cmd+=("${list_flags[@]}")
  fi
  list_cmd+=(--list)

  local list_output=""
  local list_rc=0
  set +e
  list_output="$(run_clean_binary "${list_cmd[@]}")"
  list_rc=$?
  set -e
  if (( list_rc != 0 )); then
    if [[ -n "${list_output}" ]]; then
      printf '%s\n' "${list_output}" >&2
    fi
    return "${list_rc}"
  fi

  local matched=0
  local check_rc=0
  set +e
  matched="$(
    printf '%s\n' "${list_output}" |
      python3 -c '
import sys

has_exact = sys.argv[1] == "1"
filters = sys.argv[2:]

test_names = []
for raw_line in sys.stdin:
    line = raw_line.rstrip("\r\n")
    if line.endswith(": test"):
        test_names.append(line[:-len(": test")])

matched = len(test_names)
if not filters:
    if matched == 0:
        sys.stderr.write("错误：Rust 聚焦测试过滤未命中任何测试。\n")
        sys.exit(1)
else:
    missing = []
    for f in filters:
        if has_exact:
            ok = any(name == f for name in test_names)
        else:
            ok = any(f in name for name in test_names)
        if not ok:
            missing.append(f)
    if missing:
        sys.stderr.write(
            "错误：Rust 聚焦测试过滤未命中任何测试（未命中 filter：" + ", ".join(missing) + "）。\n"
        )
        sys.exit(1)

sys.stdout.write(f"{matched}\n")
' "${has_exact}" "${filters[@]+"${filters[@]}"}"
  )"
  check_rc=$?
  set -e
  if (( check_rc != 0 )); then
    printf '目标：%s (%s)\n' "${label}" "${executable}" >&2
    return "${check_rc}"
  fi

  local auto_threshold="${REDWHISK_CARGO_AUTO_THREAD_THRESHOLD:-20}"
  if (( ! has_test_threads && matched > auto_threshold )); then
    local default_threads="${REDWHISK_CARGO_TEST_THREADS:-4}"
    local_test_args+=("--test-threads=${default_threads}")
  fi

  local run_args=()
  if (( ${#filters[@]} > 0 )); then
    run_args+=("${filters[@]}")
  fi
  if (( ${#local_test_args[@]} > 0 )); then
    run_args+=("${local_test_args[@]}")
  fi

  local exe_basename
  exe_basename="$(basename "${executable}")"
  if (( ${#run_args[@]} > 0 )); then
    printf '==> Rust 聚焦测试命中 %s 项：%s %s\n' "${matched}" "${exe_basename}" "${run_args[*]}"
  else
    printf '==> Rust 聚焦测试命中 %s 项：%s\n' "${matched}" "${exe_basename}"
  fi
  if (( in_changed_mode && matched > 200 )); then
    printf '提示：本次 --changed 切片命中 %s 项；单票迭代调试建议改用 --lib <子模块> 聚焦验证。\n' "${matched}"
  fi

  if (( ${#run_args[@]} > 0 )); then
    run_binary_and_verify_clean "${executable}" "${run_args[@]}"
  else
    run_binary_and_verify_clean "${executable}"
  fi
}

is_pure_rust_registration_diff() {
  local rel="$1"
  command -v python3 >/dev/null 2>&1 || return 1

  local before_rev="" after_mode=""
  local -a diff_args=()
  if [[ -n "${from_ref}" ]]; then
    before_rev="${from_ref}"
    after_mode="ref:HEAD"
    diff_args=("${from_ref}..HEAD")
  elif git -C "${REPO_ROOT}" rev-parse --verify HEAD >/dev/null 2>&1; then
    before_rev="HEAD"
    after_mode="worktree"
    diff_args=("HEAD")
  else
    return 1
  fi

  git -C "${REPO_ROOT}" cat-file -e "${before_rev}:${rel}" >/dev/null 2>&1 || return 1
  if [[ "${after_mode}" == "ref:HEAD" ]]; then
    git -C "${REPO_ROOT}" cat-file -e "HEAD:${rel}" >/dev/null 2>&1 || return 1
  elif [[ ! -f "${REPO_ROOT}/${rel}" ]]; then
    return 1
  fi

  python3 - "${REPO_ROOT}" "${rel}" "${before_rev}" "${after_mode}" "${diff_args[@]}" <<'PY'
import re
import subprocess
import sys

repo_root, rel, before_rev, after_mode, diff_range = sys.argv[1:6]

def git_show(rev: str) -> str:
    return subprocess.check_output(
        ["git", "-C", repo_root, "show", f"{rev}:{rel}"],
        text=True,
    )

before_text = git_show(before_rev)
if after_mode == "ref:HEAD":
    after_text = git_show("HEAD")
else:
    with open(f"{repo_root}/{rel}", "r", encoding="utf-8") as fh:
        after_text = fh.read()

diff_text = subprocess.check_output(
    ["git", "-C", repo_root, "diff", "-U0", diff_range, "--", rel],
    text=True,
)
if not diff_text.strip():
    sys.exit(1)

mod_re = re.compile(r"^(?:pub(?:\([^)]*\))?\s+)?mod\s+[A-Za-z_][A-Za-z0-9_]*;$")
lib_stmt_re = re.compile(r"^(?:pub(?:\([^)]*\))?\s+)?(?:mod|use)\s+[^;]+;$")
handler_item_re = re.compile(r"^[A-Za-z_][A-Za-z0-9_:]*,?$")

def handler_inner_lines(text: str) -> set[int]:
    inner: set[int] = set()
    in_handler = False
    depth = 0
    for idx, raw in enumerate(text.splitlines(), start=1):
        stripped = raw.strip()
        if not in_handler:
            if "tauri::generate_handler![" in stripped:
                open_delta = stripped.count("[") - stripped.count("]")
                if open_delta > 0:
                    in_handler = True
                    depth = open_delta
            continue
        inner.add(idx)
        depth += stripped.count("[") - stripped.count("]")
        if depth <= 0:
            inner.discard(idx)
            in_handler = False
            depth = 0
    return inner

def is_ignorable_comment_or_blank(s: str) -> bool:
    return s == "" or s.startswith("//") or (s.startswith("/*") and s.endswith("*/"))

before_handler = handler_inner_lines(before_text) if rel == "src-tauri/src/lib.rs" else set()
after_handler = handler_inner_lines(after_text) if rel == "src-tauri/src/lib.rs" else set()

hunk_re = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")
old_ln = 0
new_ln = 0
saw_change = False

for raw_line in diff_text.splitlines():
    m = hunk_re.match(raw_line)
    if m:
        old_ln = int(m.group(1))
        new_ln = int(m.group(3))
        continue
    if raw_line.startswith(("--- ", "+++ ", "diff ", "index ", "new file ", "deleted file ")):
        continue
    if raw_line.startswith("\\"):
        continue
    if raw_line.startswith("-"):
        saw_change = True
        s = raw_line[1:].strip()
        cur_ln = old_ln
        old_ln += 1
        handler_set = before_handler
    elif raw_line.startswith("+"):
        saw_change = True
        s = raw_line[1:].strip()
        cur_ln = new_ln
        new_ln += 1
        handler_set = after_handler
    else:
        continue

    if is_ignorable_comment_or_blank(s):
        continue
    if rel == "src-tauri/src/features/mod.rs":
        if not mod_re.match(s):
            sys.exit(1)
    elif rel == "src-tauri/src/lib.rs":
        if lib_stmt_re.match(s):
            continue
        if cur_ln in handler_set and handler_item_re.match(s):
            continue
        sys.exit(1)
    else:
        sys.exit(1)

sys.exit(0 if saw_change else 1)
PY
}

run_changed_targets() {
  local changed_files
  changed_files="$(collect_changed_rust_files)"
  if [[ -z "${changed_files}" ]]; then
    printf '(无 src-tauri/ 变更，跳过 Rust 测试)\n'
    assert_no_redwhisk_residue
    return $?
  fi

  local needs_all_lib=0
  local has_non_test_changes=0
  local lib_filters_raw=""
  local integration_tests_raw=""
  local rel sub feature stem

  while IFS= read -r rel; do
    [[ -n "${rel}" ]] || continue
    if ! is_rust_test_path "${rel}"; then
      has_non_test_changes=1
    fi
    case "${rel}" in
      src-tauri/Cargo.toml | src-tauri/Cargo.lock | src-tauri/build.rs | src-tauri/src/main.rs | src-tauri/migrations/*)
        needs_all_lib=1
        ;;
      src-tauri/src/lib.rs | src-tauri/src/features/mod.rs)
        if ! is_pure_rust_registration_diff "${rel}"; then
          needs_all_lib=1
        fi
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
          if [[ -f "${CARGO_ROOT}/tests/${feature}.rs" ]]; then
            integration_tests_raw+="${feature}"$'\n'
          fi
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

  acquire_heavy_gate_lock "${REPO_ROOT}" "cargo-changed" "rust"

  local matched_stamp=""
  local skip_all_via_stamp=0
  local current_fp=""
  local lib_stamp changed_stamp lib_stamp_fp changed_stamp_fp
  if (( changed_tests_only )); then
    current_fp="$(compute_rust_non_test_fingerprint "${changed_files}")"
    lib_stamp="$(rust_lib_stamp_file)"
    changed_stamp="$(rust_changed_stamp_file)"
    lib_stamp_fp="$(read_stamp_non_test_fingerprint "${lib_stamp}" 2>/dev/null || true)"
    changed_stamp_fp="$(read_stamp_non_test_fingerprint "${changed_stamp}" 2>/dev/null || true)"

    if (( has_non_test_changes == 0 )); then
      if [[ -n "${lib_stamp_fp}" && "${lib_stamp_fp}" == "${current_fp}" ]]; then
        matched_stamp="${lib_stamp}"
      elif [[ -n "${changed_stamp_fp}" && "${changed_stamp_fp}" == "${current_fp}" ]]; then
        matched_stamp="${changed_stamp}"
      fi
      if (( needs_all_lib )) && [[ -n "${lib_filters}${integration_tests}" ]]; then
        skip_all_via_stamp=1
        printf '==> --changed-tests-only：仅含测试变更，跳过重复 --lib-all，改为运行派生切片\n'
      fi
    else
      if [[ -n "${lib_stamp_fp}" && "${lib_stamp_fp}" == "${current_fp}" ]]; then
        matched_stamp="${lib_stamp}"
      elif (( needs_all_lib == 0 )) && [[ -n "${changed_stamp_fp}" && "${changed_stamp_fp}" == "${current_fp}" ]]; then
        matched_stamp="${changed_stamp}"
      fi
      if (( needs_all_lib )) && [[ -n "${matched_stamp}" && -n "${lib_filters}${integration_tests}" ]]; then
        skip_all_via_stamp=1
        printf '==> --changed-tests-only：非测试 Rust 指纹与上次 --lib-all 通过记录一致，跳过重复 --lib-all\n'
      fi
    fi
  fi

  local run_lib_filters="${lib_filters}"
  local run_integration_tests="${integration_tests}"
  if (( changed_tests_only )) && { (( has_non_test_changes == 0 )) || [[ -n "${matched_stamp}" ]]; }; then
    local target_test_files=""
    if [[ -n "${matched_stamp}" && -f "${matched_stamp}" ]]; then
      target_test_files="$(find_delta_changed_test_files "${matched_stamp}" "${changed_files}")"
    fi
    if [[ -z "${target_test_files}" ]]; then
      local rel
      while IFS= read -r rel; do
        [[ -n "${rel}" ]] || continue
        if is_rust_test_path "${rel}"; then
          target_test_files+="${rel}"$'\n'
        fi
      done <<< "${changed_files}"
      target_test_files="$(printf '%s' "${target_test_files}" | sed '/^$/d')"
    fi
    if [[ -n "${target_test_files}" ]]; then
      local narrow_output narrow_line can_narrow_lib=1 narrowed_lib="" narrowed_test=""
      narrow_output="$(derive_narrowed_targets_from_test_files "${target_test_files}")"
      while IFS= read -r narrow_line; do
        case "${narrow_line}" in
          CAN_NARROW_LIB=0)
            can_narrow_lib=0
            ;;
          NARROW_LIB:*)
            narrowed_lib+="${narrow_line#NARROW_LIB:}"$'\n'
            ;;
          NARROW_TEST:*)
            narrowed_test+="${narrow_line#NARROW_TEST:}"$'\n'
            ;;
        esac
      done <<< "${narrow_output}"
      narrowed_lib="$(printf '%s' "${narrowed_lib}" | sed '/^$/d')"
      narrowed_test="$(printf '%s' "${narrowed_test}" | sed '/^$/d')"
      if (( can_narrow_lib )) && [[ -n "${narrowed_lib}${narrowed_test}" ]]; then
        run_lib_filters="${narrowed_lib}"
        run_integration_tests="${narrowed_test}"
        printf '==> --changed-tests-only：收敛为实际变更测试目标（lib=[%s] test=[%s]）\n' \
          "$(printf '%s' "${run_lib_filters}" | tr '\n' ' ' | sed 's/[[:space:]]*$//')" \
          "$(printf '%s' "${run_integration_tests}" | tr '\n' ' ' | sed 's/[[:space:]]*$//')"
      fi
    fi
  fi

  local lib_filter_list=()
  local filter
  while IFS= read -r filter; do
    [[ -n "${filter}" ]] || continue
    lib_filter_list+=("${filter}")
  done <<< "${run_lib_filters}"

  local integration_target_list=()
  local target
  while IFS= read -r target; do
    [[ -n "${target}" ]] || continue
    integration_target_list+=("${target}")
  done <<< "${run_integration_tests}"

  if (( needs_all_lib && ! skip_all_via_stamp )); then
    local forward_all_args=("${cargo_extra_args[@]+"${cargo_extra_args[@]}"}")
    if (( ${#test_extra_args[@]} > 0 )); then
      forward_all_args+=(-- "${test_extra_args[@]}")
    fi
    run_lib_all "${forward_all_args[@]+"${forward_all_args[@]}"}"
    write_rust_lib_stamp "${changed_files}"

    if (( ${#integration_target_list[@]} > 0 )); then
      local test_target_flags=()
      for target in "${integration_target_list[@]}"; do
        test_target_flags+=(--test "${target}")
      done
      compile_test_targets "${test_target_flags[@]}"
      local target_exe
      for target in "${integration_target_list[@]}"; do
        target_exe="$(get_compiled_test_exe "${target}")"
        run_compiled_test_binary "${target_exe}" "test:${target}"
      done
    fi
  else
    local target_flags=()
    if (( ${#lib_filter_list[@]} > 0 )); then
      target_flags+=(--lib)
    fi
    for target in "${integration_target_list[@]+"${integration_target_list[@]}"}"; do
      target_flags+=(--test "${target}")
    done

    if (( ${#target_flags[@]} > 0 )); then
      compile_test_targets "${target_flags[@]}"
      if (( ${#lib_filter_list[@]} > 0 )); then
        in_changed_mode=1
        run_compiled_test_binary "${_COMPILED_LIB_EXE}" "lib" "${lib_filter_list[@]}"
        in_changed_mode=0
      fi
      local target_exe
      for target in "${integration_target_list[@]+"${integration_target_list[@]}"}"; do
        target_exe="$(get_compiled_test_exe "${target}")"
        run_compiled_test_binary "${target_exe}" "test:${target}"
      done
    fi
  fi

  write_rust_changed_stamp "${changed_files}"
  release_heavy_gate_lock
}

if (( run_changed )); then
  run_changed_targets
  exit $?
fi

if (( run_all_lib )); then
  run_lib_all "${lib_all_args[@]+"${lib_all_args[@]}"}"
  if is_full_lib_all_invocation "${lib_all_args[@]+"${lib_all_args[@]}"}"; then
    write_rust_lib_stamp "$(collect_changed_rust_files)"
  fi
  exit $?
fi

if [[ "${focus_kind}" == "lib" ]]; then
  compile_test_targets --lib
  run_compiled_test_binary "${_COMPILED_LIB_EXE}" "lib" "${focus_filters[@]}"
  exit $?
fi

compile_test_targets --test "${focus_target}"
focus_exe="$(get_compiled_test_exe "${focus_target}")"
run_compiled_test_binary "${focus_exe}" "test:${focus_target}" "${focus_filters[@]+"${focus_filters[@]}"}"
exit $?
