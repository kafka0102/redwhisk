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
  gate_resolve_cargo_test_threads() { printf '%s\n' "${REDWHISK_CARGO_TEST_THREADS:-4}"; }
  gate_is_high_load() { return 1; }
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
  run-cargo-filter.sh --lib <filter> [filter2 ...] [cargo-args...] [-- <test-args...>]
  run-cargo-filter.sh --lib-all [cargo-args...]
  run-cargo-filter.sh --test <test-target> [filter] [cargo-args...] [-- <test-args...>]
  run-cargo-filter.sh --changed [--from <ref> | --from=<ref> | --base <ref>] [--changed-tests-only] [--direct-only] [--dry-run] [cargo-args...] [-- <test-args...>]

聚焦模式（`--lib` / `--test`）先剥离宿主 `REDWHISK_*` 环境变量后执行单次 `cargo test ... --no-run --message-format=json-render-diagnostics` 编译，随后直调测试二进制执行 `--list` 确认每个 filter 至少命中一个测试，再执行真实测试（不支持在 `cargo-args` 中传入 `--message-format`）；`--lib` 支持空格分隔多个子串 filter（不支持 `|` 正则）。
命中用例数超过 `${REDWHISK_CARGO_AUTO_THREAD_THRESHOLD:-20}`（未显式设置该变量且 `load1m >= 2 × ncpu` 时自动降至 `1`）且未显式传入 `--test-threads` 时，经 `gate_resolve_cargo_test_threads` 按宿主负载与跨 `frontend`/`rust` 活跃槽位自适应追加 `--test-threads`（低负载单域 `2..4`，高负载/多域 `1..2`，极端负载 `1`，可用 `REDWHISK_CARGO_TEST_THREADS` 覆盖）防止高并发 PTY/子进程超时。
重型门禁等锁超时由 `REDWHISK_GATE_LOCK_TIMEOUT_SECS` 控制（默认 300，设 0 无限等待），超时策略由 `REDWHISK_GATE_LOCK_ON_TIMEOUT` 控制（默认 proceed 降级无锁继续，设 fail 退出 124）。
全量模式（`--lib-all`）剥离宿主 `REDWHISK_*` 环境变量后执行全量 `cargo test --lib`；
未显式传入 `--test-threads` 时，默认同样经 `gate_resolve_cargo_test_threads` 自适应追加 `--test-threads` 防止高并发 PTY/SQLite I/O 超时抖动。
`--changed` 模式根据 `src-tauri/` 变更自动推导全部受影响 Rust 模块与集成测试（改动 `features/<name>/...` 且存在 `tests/<name>.rs` 时同步执行 `--test <name>`；改动共享层 `git`/`agent_skill`/`db`/`agent`/`types` 非测试源码时自动反查并追加下游 `features::<name>::` 切片；传入 `--direct-only` 时跳过共享层下游传递扇出，仅保留直接改动模块与同名集成测试，适合多票连续系列中间票；`src-tauri/src/*/mod.rs` 仅含 `#[cfg(test)]` 模块注册变更按测试处理；若改到根配置/migration/`main.rs` 或 `lib.rs`/`features/mod.rs` 非纯注册/模块导出变更，则升级为单次 `--lib-all`）。非全量路径单次编译受影响目标并合并执行 `--lib` 多 filter 与各 `--test <target>` 二进制；升级 `--lib-all` 时先执行全量库测试再单次编译并执行受影响集成测试二进制。支持 `--base` 作为 `--from` 别名；传入 `--dry-run` 时仅打印推导出的 `mode`、`lib_filters` 与 `integration_tests`，不申请重型门禁锁、不编译、不执行 cargo、不写 stamp；传入 `--changed-tests-only` 时，若改动全为 Rust 测试，或非测试 `src-tauri/` 文件指纹与上次 `--lib-all` / `--changed`（当无 `--lib-all` 升级时）通过记录一致且存在派生测试切片，则仅运行变更或派生测试切片（否则安全回落完整受影响集合或 `--lib-all`）。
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
direct_only=0
dry_run=0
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
    focus_filters=()
    while [[ $# -gt 0 && "$1" != "--" && "$1" != -* ]]; do
      if [[ -z "$1" ]]; then
        usage >&2
        exit 2
      fi
      focus_filters+=("$1")
      shift
    done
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
        --direct-only)
          direct_only=1
          shift
          ;;
        --dry-run)
          dry_run=1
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
  [[ "${rel}" =~ ^src-tauri/src/.*(_tests?|_test_fixtures|_test_helpers|_test_support|/test_support|/tests)\.rs$ ]] && return 0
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
      if is_rust_test_path "${rel}" || is_pure_cfg_test_mod_file "${rel}"; then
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

extract_test_threads_value() {
  local prev_flag=0
  local arg
  for arg in "$@"; do
    if (( prev_flag )); then
      printf '%s\n' "${arg}"
      return 0
    fi
    case "${arg}" in
      --test-threads)
        prev_flag=1
        ;;
      --test-threads=*)
        printf '%s\n' "${arg#--test-threads=}"
        return 0
        ;;
    esac
  done
  return 0
}

maybe_print_high_load_rerun_hint() {
  local threads="$1"
  if [[ "${threads}" =~ ^[0-9]+$ ]] && (( threads > 1 )); then
    printf '提示：若为高负载 PTY/SQLite 并发抖动，可用 REDWHISK_CARGO_TEST_THREADS=1 定向复跑核实。\n' >&2
  fi
}

run_lib_all() {
  acquire_heavy_gate_lock "${REPO_ROOT}" "cargo-lib-all" "rust"
  local all_args=(test --lib "$@")
  local has_test_threads=0
  local has_double_dash=0
  local effective_threads=""
  local prev_test_threads=0
  local arg
  for arg in "$@"; do
    if (( prev_test_threads )); then
      effective_threads="${arg}"
      prev_test_threads=0
      continue
    fi
    case "${arg}" in
      --test-threads)
        has_test_threads=1
        prev_test_threads=1
        ;;
      --test-threads=*)
        has_test_threads=1
        effective_threads="${arg#--test-threads=}"
        ;;
      --)
        has_double_dash=1
        ;;
    esac
  done
  if (( ! has_test_threads )); then
    local default_threads
    default_threads="$(gate_resolve_cargo_test_threads "${REPO_ROOT}")"
    effective_threads="${default_threads}"
    if (( has_double_dash )); then
      all_args+=("--test-threads=${default_threads}")
    else
      all_args+=(-- "--test-threads=${default_threads}")
    fi
  fi
  printf '==> Rust 全量库测试（已剥离宿主 REDWHISK_* 环境变量）：cargo %s\n' "${all_args[*]}"
  local status=0
  run_and_verify_clean "${all_args[@]}" || status=$?
  if (( status != 0 )); then
    maybe_print_high_load_rerun_hint "${effective_threads}"
  fi
  return "${status}"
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
        msg = (
            "错误：Rust 聚焦测试过滤未命中任何测试（未命中 filter：" + ", ".join(missing) + "）。\n"
        )
        if any("|" in item for item in missing):
            msg += (
                "（提示：libtest 仅支持空格分隔多个子串 filter，不支持 `|` 正则，请改用：--lib <filter1> <filter2>）\n"
            )
        sys.stderr.write(msg)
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

  local auto_threshold="${REDWHISK_CARGO_AUTO_THREAD_THRESHOLD:-}"
  if [[ -z "${auto_threshold}" ]]; then
    if gate_is_high_load; then
      auto_threshold=1
    else
      auto_threshold=20
    fi
  fi
  local effective_threads=""
  if (( has_test_threads )); then
    effective_threads="$(extract_test_threads_value "${local_test_args[@]+"${local_test_args[@]}"}")"
  elif (( matched > auto_threshold )); then
    local default_threads
    default_threads="$(gate_resolve_cargo_test_threads "${REPO_ROOT}")"
    effective_threads="${default_threads}"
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

  local status=0
  if (( ${#run_args[@]} > 0 )); then
    run_binary_and_verify_clean "${executable}" "${run_args[@]}" || status=$?
  else
    run_binary_and_verify_clean "${executable}" || status=$?
  fi
  if (( status != 0 )); then
    maybe_print_high_load_rerun_hint "${effective_threads}"
  fi
  return "${status}"
}

resolve_rust_diff_context() {
  DIFF_BEFORE_REV=""
  DIFF_AFTER_MODE=""
  DIFF_RANGE=""
  if [[ -n "${from_ref}" ]]; then
    DIFF_BEFORE_REV="${from_ref}"
    DIFF_AFTER_MODE="ref:HEAD"
    DIFF_RANGE="${from_ref}..HEAD"
    return 0
  elif git -C "${REPO_ROOT}" rev-parse --verify HEAD >/dev/null 2>&1; then
    DIFF_BEFORE_REV="HEAD"
    DIFF_AFTER_MODE="worktree"
    DIFF_RANGE="HEAD"
    return 0
  fi
  return 1
}

rust_diff_file_exists_both_sides() {
  local rel="$1"
  git -C "${REPO_ROOT}" cat-file -e "${DIFF_BEFORE_REV}:${rel}" >/dev/null 2>&1 || return 1
  if [[ "${DIFF_AFTER_MODE}" == "ref:HEAD" ]]; then
    git -C "${REPO_ROOT}" cat-file -e "HEAD:${rel}" >/dev/null 2>&1 || return 1
  elif [[ ! -f "${REPO_ROOT}/${rel}" ]]; then
    return 1
  fi
  return 0
}

is_pure_rust_registration_diff() {
  local rel="$1"
  command -v python3 >/dev/null 2>&1 || return 1
  resolve_rust_diff_context || return 1
  rust_diff_file_exists_both_sides "${rel}" || return 1

  python3 - "${REPO_ROOT}" "${rel}" "${DIFF_BEFORE_REV}" "${DIFF_AFTER_MODE}" "${DIFF_RANGE}" <<'PY'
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

inspect_pure_cfg_test_mod_diff() {
  local rel="$1"
  command -v python3 >/dev/null 2>&1 || return 1
  resolve_rust_diff_context || return 1
  rust_diff_file_exists_both_sides "${rel}" || return 1

  python3 - "${REPO_ROOT}" "${rel}" "${DIFF_BEFORE_REV}" "${DIFF_AFTER_MODE}" <<'PY'
import re
import subprocess
import sys

repo_root, rel, before_rev, after_mode = sys.argv[1:5]

def git_show(rev: str) -> str:
    return subprocess.check_output(
        ["git", "-C", repo_root, "show", f"{rev}:{rel}"],
        text=True,
        encoding="utf-8",
        errors="ignore",
    )

before_text = git_show(before_rev)
if after_mode == "ref:HEAD":
    after_text = git_show("HEAD")
else:
    with open(f"{repo_root}/{rel}", "r", encoding="utf-8", errors="ignore") as fh:
        after_text = fh.read()

cfg_test_re = re.compile(r"^#\[cfg\(test\)\]$")
path_attr_re = re.compile(r'^#\[path\s*=\s*"([^"]+)"\]$')
mod_decl_re = re.compile(r"^(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*);$")

def strip_cfg_test_mod_decls(text: str) -> tuple[list[str], list[tuple[str, str]]]:
    non_test_lines: list[str] = []
    cfg_test_mods: list[tuple[str, str]] = []
    buf: list[str] = []
    has_cfg_test = False
    path_val: str | None = None

    def flush_buf() -> None:
        nonlocal buf, has_cfg_test, path_val
        if buf:
            non_test_lines.extend(buf)
            buf = []
        has_cfg_test = False
        path_val = None

    for raw in text.splitlines():
        line = raw.rstrip()
        if line == "":
            flush_buf()
            continue
        if cfg_test_re.match(line):
            if has_cfg_test:
                flush_buf()
            buf.append(line)
            has_cfg_test = True
            continue
        m_path = path_attr_re.match(line)
        if m_path:
            if path_val is not None:
                flush_buf()
            buf.append(line)
            path_val = m_path.group(1)
            continue
        m_mod = mod_decl_re.match(line)
        if m_mod and has_cfg_test:
            cfg_test_mods.append((m_mod.group(1), path_val or ""))
            buf = []
            has_cfg_test = False
            path_val = None
            continue
        flush_buf()
        non_test_lines.append(line)

    flush_buf()
    return non_test_lines, cfg_test_mods

before_non_test, before_cfg_mods = strip_cfg_test_mod_decls(before_text)
after_non_test, after_cfg_mods = strip_cfg_test_mod_decls(after_text)

if before_non_test != after_non_test or before_cfg_mods == after_cfg_mods:
    sys.exit(1)

before_set = set(before_cfg_mods)
seen: set[str] = set()
for mod_name, path_val in after_cfg_mods:
    if (mod_name, path_val) not in before_set and mod_name not in seen:
        seen.add(mod_name)
        print(mod_name)

sys.exit(0)
PY
}

is_pure_cfg_test_mod_file() {
  local rel="$1"
  [[ "${rel}" == src-tauri/src/*/mod.rs && "${rel}" != "src-tauri/src/features/mod.rs" ]] || return 1
  inspect_pure_cfg_test_mod_diff "${rel}" >/dev/null 2>&1
}

dedup_prefix_filters() {
  awk 'NF == 0 { next } prev != "" && index($0, prev) == 1 { next } { print; prev = $0 }'
}

discover_downstream_feature_filters() {
  local shared_files="$1"
  [[ -n "${shared_files}" ]] || return 0
  command -v python3 >/dev/null 2>&1 || return 0
  [[ -d "${CARGO_ROOT}/src/features" ]] || return 0

  resolve_rust_diff_context || true
  local before_rev="${DIFF_BEFORE_REV:-}"
  local after_mode="${DIFF_AFTER_MODE:-worktree}"
  local diff_range="${DIFF_RANGE:-}"

  SHARED_LAYER_FILES="${shared_files}" python3 - "${REPO_ROOT}" "${CARGO_ROOT}" "${before_rev}" "${after_mode}" "${diff_range}" <<'PY'
import os
import re
import subprocess
import sys

repo_root, cargo_root, before_rev, after_mode, diff_range = sys.argv[1:6]
changed_rels = [line.strip() for line in os.environ.get("SHARED_LAYER_FILES", "").splitlines() if line.strip()]
features_dir = os.path.join(cargo_root, "src", "features")
if not changed_rels or not os.path.isdir(features_dir):
    sys.exit(0)

def git_show_opt(rev: str, rel: str) -> str:
    if not rev:
        return ""
    res = subprocess.run(
        ["git", "-C", repo_root, "show", f"{rev}:{rel}"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="ignore",
    )
    return res.stdout if res.returncode == 0 else ""

def git_exists_opt(rev: str, rel: str) -> bool:
    if not rev:
        return False
    return subprocess.run(
        ["git", "-C", repo_root, "cat-file", "-e", f"{rev}:{rel}"],
        capture_output=True,
    ).returncode == 0

def read_after_opt(rel: str) -> str:
    if after_mode == "ref:HEAD":
        return git_show_opt("HEAD", rel)
    p = os.path.join(repo_root, rel)
    try:
        with open(p, "r", encoding="utf-8", errors="ignore") as fh:
            return fh.read()
    except OSError:
        return ""

mod_only_re = re.compile(r"^(?:pub(?:\([^)]*\))?\s+)?mod\s+[A-Za-z_][A-Za-z0-9_]*;$")

def is_pure_layer_mod_registration_diff(rel: str) -> bool:
    if not diff_range or not before_rev or not git_exists_opt(before_rev, rel):
        return False
    if after_mode == "ref:HEAD":
        if not git_exists_opt("HEAD", rel):
            return False
    elif not os.path.isfile(os.path.join(repo_root, rel)):
        return False
    res = subprocess.run(
        ["git", "-C", repo_root, "diff", "-U0", diff_range, "--", rel],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="ignore",
    )
    if res.returncode != 0 or not res.stdout.strip():
        return False
    in_hunk = False
    saw_change = False
    for raw_line in res.stdout.splitlines():
        if raw_line.startswith("@@ "):
            in_hunk = True
            continue
        if raw_line.startswith(("diff ", "index ", "--- ", "+++ ", "new file ", "deleted file ", "\\")):
            continue
        if not in_hunk:
            continue
        if raw_line.startswith(("-", "+")):
            saw_change = True
            s = raw_line[1:].strip()
            if s == "" or s.startswith("//") or (s.startswith("/*") and s.endswith("*/")):
                continue
            if not mod_only_re.match(s):
                return False
    return saw_change

effective_changes: list[tuple[str, str, set[str]]] = []
top_pub_re = re.compile(
    r"^pub(?:\([^)]*\))?\s+(?:async\s+)?(?:unsafe\s+)?(?:fn|struct|enum|type|const|static|trait)\s+([A-Za-z_][A-Za-z0-9_]*)",
    re.M,
)

for rel in changed_rels:
    sub = rel.removeprefix("src-tauri/src/")
    parts = sub.split("/")
    if len(parts) < 2:
        continue
    layer = parts[0]
    first = parts[1][:-3] if parts[1].endswith(".rs") else parts[1]
    is_layer_mod = len(parts) == 2 and parts[1] == "mod.rs"
    if is_layer_mod and is_pure_layer_mod_registration_diff(rel):
        continue
    submod = "" if is_layer_mod else first
    syms: set[str] = set()
    after_src = read_after_opt(rel)
    if after_src:
        syms.update(top_pub_re.findall(after_src))
    before_src = git_show_opt(before_rev, rel)
    if before_src:
        syms.update(top_pub_re.findall(before_src))
    effective_changes.append((layer, submod, syms))

if not effective_changes:
    sys.exit(0)

target_layers = {layer for layer, _, _ in effective_changes}
use_crate_re = re.compile(r"\buse\s+crate::([^;]+);")
qual_crate_re = re.compile(
    r"\bcrate::([A-Za-z_][A-Za-z0-9_]*)::([A-Za-z_][A-Za-z0-9_]*(?:::[A-Za-z_][A-Za-z0-9_]*)*)"
)
ident_re = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
qual_pair_re = re.compile(r"\b([A-Za-z_][A-Za-z0-9_]*)::([A-Za-z_][A-Za-z0-9_]*)")
keywords = {"as", "self", "super", "crate"}

def split_top_level_commas(expr: str) -> list[str]:
    parts: list[str] = []
    depth = 0
    start = 0
    for idx, ch in enumerate(expr):
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth = max(0, depth - 1)
        elif ch == "," and depth == 0:
            parts.append(expr[start:idx])
            start = idx + 1
    parts.append(expr[start:])
    return parts

def collect_use_paths(
    prefix: list[str],
    expr: str,
    tokens_by_layer: dict[str, set[str]],
    aliases_by_layer: dict[str, set[str]],
) -> None:
    for chunk in split_top_level_commas(expr):
        c = chunk.strip()
        if not c:
            continue
        brace_idx = c.find("{")
        if brace_idx != -1:
            rbrace_idx = c.rfind("}")
            if rbrace_idx == -1:
                rbrace_idx = len(c)
            head = c[:brace_idx].strip().rstrip(":")
            head_segs = [s.strip() for s in head.split("::") if s.strip()] if head else []
            inner = c[brace_idx + 1 : rbrace_idx]
            collect_use_paths(prefix + head_segs, inner, tokens_by_layer, aliases_by_layer)
            continue
        as_parts = re.split(r"\s+as\s+", c, maxsplit=1)
        segs = [s.strip() for s in as_parts[0].strip().split("::") if s.strip()]
        full_segs = prefix + segs
        if not full_segs:
            continue
        if len(as_parts) == 2:
            candidate = as_parts[1].strip()
            alias_name = candidate if ident_re.fullmatch(candidate) else ""
        elif full_segs[-1] == "self":
            full_segs = full_segs[:-1]
            alias_name = full_segs[-1] if full_segs else ""
        elif full_segs[-1] == "*":
            full_segs = full_segs[:-1]
            alias_name = ""
        else:
            alias_name = full_segs[-1]
        if not full_segs:
            continue
        layer = full_segs[0]
        if layer not in target_layers:
            continue
        tok_set = tokens_by_layer.setdefault(layer, set())
        for seg in full_segs[1:]:
            if seg not in keywords:
                tok_set.add(seg)
        if alias_name and alias_name not in keywords:
            tok_set.add(alias_name)
            aliases_by_layer.setdefault(layer, set()).add(alias_name)

feat_tokens: dict[str, dict[str, set[str]]] = {}
feat_alias_calls: dict[str, dict[str, set[str]]] = {}

for root, _, files in os.walk(features_dir):
    rel_root = os.path.relpath(root, features_dir)
    if rel_root == ".":
        continue
    feature = rel_root.split(os.sep)[0]
    for fname in files:
        if not fname.endswith(".rs"):
            continue
        fpath = os.path.join(root, fname)
        try:
            with open(fpath, "r", encoding="utf-8", errors="ignore") as fh:
                content = fh.read()
        except OSError:
            continue
        if "crate::" not in content:
            continue
        tokens_by_layer = feat_tokens.setdefault(feature, {})
        file_aliases_by_layer: dict[str, set[str]] = {}
        for m in use_crate_re.finditer(content):
            cleaned_body = re.sub(r"//[^\n]*", "", m.group(1))
            collect_use_paths([], cleaned_body, tokens_by_layer, file_aliases_by_layer)
        for m in qual_crate_re.finditer(content):
            layer, rest = m.group(1), m.group(2)
            if layer not in target_layers:
                continue
            tok_set = tokens_by_layer.setdefault(layer, set())
            for seg in rest.split("::"):
                if seg and seg not in keywords:
                    tok_set.add(seg)
        if file_aliases_by_layer:
            alias_calls_by_layer = feat_alias_calls.setdefault(feature, {})
            for m in qual_pair_re.finditer(content):
                lhs, rhs = m.group(1), m.group(2)
                for layer, aliases in file_aliases_by_layer.items():
                    if lhs in aliases:
                        alias_calls_by_layer.setdefault(layer, set()).add(rhs)

matched_features: set[str] = set()
for feature, tokens_by_layer in feat_tokens.items():
    alias_calls_by_layer = feat_alias_calls.get(feature, {})
    for layer, submod, syms in effective_changes:
        if layer not in tokens_by_layer:
            continue
        toks = tokens_by_layer[layer]
        acalls = alias_calls_by_layer.get(layer, set())
        if submod == "" or submod in toks or submod in acalls or (syms & toks) or (syms & acalls):
            matched_features.add(feature)
            break

for feature in sorted(matched_features):
    print(f"features::{feature}::")
PY
}

run_changed_targets() {
  local changed_files
  changed_files="$(collect_changed_rust_files)"
  if [[ -z "${changed_files}" ]]; then
    if (( dry_run )); then
      printf 'mode: skip\nreason: no-src-tauri-changes\n'
      return 0
    fi
    printf '(无 src-tauri/ 变更，跳过 Rust 测试)\n'
    assert_no_redwhisk_residue
    return $?
  fi

  local needs_all_lib=0
  local has_non_test_changes=0
  local lib_filters_raw=""
  local integration_tests_raw=""
  local shared_layer_files_raw=""
  local rel sub feature stem
  local is_test_or_cfg_test_reg added_cfg_mods dir_sub mod_prefix test_mod

  while IFS= read -r rel; do
    [[ -n "${rel}" ]] || continue
    is_test_or_cfg_test_reg=0
    added_cfg_mods=""
    if is_rust_test_path "${rel}"; then
      is_test_or_cfg_test_reg=1
    elif [[ "${rel}" == src-tauri/src/*/mod.rs && "${rel}" != "src-tauri/src/features/mod.rs" ]]; then
      if added_cfg_mods="$(inspect_pure_cfg_test_mod_diff "${rel}")"; then
        is_test_or_cfg_test_reg=1
        dir_sub="${rel#src-tauri/src/}"
        dir_sub="${dir_sub%/mod.rs}"
        mod_prefix="${dir_sub//\//::}"
        while IFS= read -r test_mod; do
          [[ -n "${test_mod}" ]] || continue
          lib_filters_raw+="${mod_prefix}::${test_mod}::"$'\n'
        done <<< "${added_cfg_mods}"
        continue
      fi
    fi
    if (( ! is_test_or_cfg_test_reg )); then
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
          if (( ! is_test_or_cfg_test_reg )) && [[ -f "${CARGO_ROOT}/tests/${feature}.rs" ]]; then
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
        if (( ! is_test_or_cfg_test_reg )); then
          case "${stem}" in
            git | agent_skill | db | agent | types)
              shared_layer_files_raw+="${rel}"$'\n'
              ;;
          esac
        fi
        ;;
      src-tauri/src/*.rs)
        sub="${rel#src-tauri/src/}"
        stem="${sub%.rs}"
        stem="${stem%_tests}"
        stem="${stem%_test}"
        lib_filters_raw+="${stem}::"$'\n'
        ;;
      *)
        ;;
    esac
  done <<< "${changed_files}"

  if (( needs_all_lib == 0 && direct_only == 0 )) && [[ -n "${shared_layer_files_raw}" ]]; then
    local downstream_filters="" added_downstream_raw="" downstream_filter=""
    downstream_filters="$(discover_downstream_feature_filters "${shared_layer_files_raw}")"
    if [[ -n "${downstream_filters}" ]]; then
      while IFS= read -r downstream_filter; do
        [[ -n "${downstream_filter}" ]] || continue
        if ! grep -Fxq -- "${downstream_filter}" <<<"${lib_filters_raw}"; then
          lib_filters_raw+="${downstream_filter}"$'\n'
          added_downstream_raw+="${downstream_filter}"$'\n'
        fi
      done <<< "${downstream_filters}"
      if [[ -n "${added_downstream_raw}" ]]; then
        printf '==> 跨模块下游联动：追加受影响 feature 切片（%s）\n' \
          "$(printf '%s' "${added_downstream_raw}" | tr '\n' ' ' | sed 's/[[:space:]]*$//')"
      fi
    fi
  fi

  local lib_filters integration_tests
  lib_filters="$(printf '%s' "${lib_filters_raw}" | sed '/^$/d' | LC_ALL=C sort -u | dedup_prefix_filters)"
  integration_tests="$(printf '%s' "${integration_tests_raw}" | sed '/^$/d' | LC_ALL=C sort -u)"

  if (( needs_all_lib == 0 )) && [[ -z "${lib_filters}" && -z "${integration_tests}" ]]; then
    if (( dry_run )); then
      printf 'mode: skip\nreason: no-affected-targets\n'
      return 0
    fi
    printf '(无受影响的 Rust 测试目标，跳过执行)\n'
    assert_no_redwhisk_residue
    return $?
  fi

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

  if (( dry_run )); then
    if (( needs_all_lib && ! skip_all_via_stamp )); then
      printf 'mode: lib-all\n'
    else
      printf 'mode: filtered\n'
    fi
    if (( ${#lib_filter_list[@]} > 0 )); then
      printf 'lib_filters: %s\n' "${lib_filter_list[*]}"
    else
      printf 'lib_filters: (none)\n'
    fi
    if (( ${#integration_target_list[@]} > 0 )); then
      printf 'integration_tests: %s\n' "${integration_target_list[*]}"
    else
      printf 'integration_tests: (none)\n'
    fi
    return 0
  fi

  acquire_heavy_gate_lock "${REPO_ROOT}" "cargo-changed" "rust"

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
