#!/usr/bin/env bash
# 契约测试：Rust 聚焦与变更测试单次编译直调二进制、多 filter 零命中失败、默认并发与多槽信号量协同。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
runner="${repo_root}/scripts/run-cargo-filter.sh"
gate_runtime="${repo_root}/scripts/gate-runtime.sh"
tmp_dir="$(mktemp -d)"
cargo_holder_pid=""
cargo_fe_pid=""

cleanup() {
  if [[ -n "${cargo_holder_pid}" ]]; then
    : >"${tmp_dir}/cargo-lock.stop" 2>/dev/null || true
    wait "${cargo_holder_pid}" 2>/dev/null || true
  fi
  if [[ -n "${cargo_fe_pid}" ]]; then
    : >"${tmp_dir}/cargo-fe.stop" 2>/dev/null || true
    wait "${cargo_fe_pid}" 2>/dev/null || true
  fi
  rm -rf "${tmp_dir}"
}
trap cleanup EXIT

export REDWHISK_GATE_LOCK_FILE="${tmp_dir}/cargo-filter-test.lock"
export REDWHISK_GATE_CPU_COUNT=10
export REDWHISK_GATE_LOAD_1M=1.0
export REDWHISK_GATE_ACTIVE_SLOTS=0

fake_cargo="${tmp_dir}/cargo"
fake_bin_dir="${tmp_dir}/fake-bins"
calls_file="${tmp_dir}/cargo-calls.txt"
bin_calls_file="${tmp_dir}/bin-calls.txt"
envs_file="${tmp_dir}/cargo-envs.txt"
bin_envs_file="${tmp_dir}/bin-envs.txt"
mkdir -p "${fake_bin_dir}"

cat >"${fake_cargo}" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >>"${CARGO_CALLS}"
printf 'SESSION=%s KIND=%s SOCKET=%s TOKEN=%s BUILD_JOBS=%s\n' \
  "${REDWHISK_SESSION_ID:-UNSET}" \
  "${REDWHISK_AGENT_KIND:-UNSET}" \
  "${REDWHISK_HOOK_SOCKET:-UNSET}" \
  "${REDWHISK_HOOK_TOKEN:-UNSET}" \
  "${CARGO_BUILD_JOBS:-UNSET}" >>"${CARGO_ENVS:-/dev/null}"

if [[ "${CARGO_COMPILE_FAIL:-0}" == "1" ]]; then
  printf 'fake cargo stdout diagnostic: compile failed\n'
  printf 'error[E0425]: cannot find value in this scope\n' >&2
  exit "${CARGO_FAIL_CODE:-101}"
fi

is_no_run=0
want_lib=0
want_tests=()
prev=""
for arg in "$@"; do
  if [[ "${prev}" == "--test" ]]; then
    want_tests+=("${arg}")
    prev=""
    continue
  fi
  case "${arg}" in
    --no-run) is_no_run=1 ;;
    --lib) want_lib=1 ;;
    --test) prev="--test" ;;
  esac
done

if (( is_no_run )); then
  bin_out_dir="${FAKE_BIN_DIR:-${0%/*}/fake-bins}"
  mkdir -p "${bin_out_dir}"
  printf 'Compiling redwhisk v0.1.0 (non-json stdout line)\n'
  printf '{"reason":"compiler-artifact","package_id":"dep 0.1.0","target":{"kind":["lib"],"name":"dep"},"profile":{"test":false},"executable":null}\n'

  make_fake_bin() {
    local bin_path="$1"
    local bin_label="$2"
    cat >"${bin_path}" <<'BINSCRIPT'
#!/usr/bin/env python3
import os
import sys

label = "__BIN_LABEL__"
args = sys.argv[1:]

bin_calls = os.environ.get("BIN_CALLS")
if bin_calls:
    with open(bin_calls, "a", encoding="utf-8") as fh:
        fh.write(f"{label} {' '.join(args)}".rstrip() + "\n")

bin_envs = os.environ.get("BIN_ENVS")
if bin_envs:
    with open(bin_envs, "a", encoding="utf-8") as fh:
        fh.write(
            f"LABEL={label} "
            f"SESSION={os.environ.get('REDWHISK_SESSION_ID', 'UNSET')} "
            f"KIND={os.environ.get('REDWHISK_AGENT_KIND', 'UNSET')} "
            f"SOCKET={os.environ.get('REDWHISK_HOOK_SOCKET', 'UNSET')} "
            f"TOKEN={os.environ.get('REDWHISK_HOOK_TOKEN', 'UNSET')} "
            f"MANIFEST_DIR={os.environ.get('CARGO_MANIFEST_DIR', 'UNSET')} "
            f"BUILD_JOBS={os.environ.get('CARGO_BUILD_JOBS', 'UNSET')}\n"
        )

is_list = "--list" in args
exact = "--exact" in args
skips = []
filters = []
i = 0
while i < len(args):
    a = args[i]
    if a == "--skip" and i + 1 < len(args):
        skips.append(args[i + 1])
        i += 2
        continue
    if a.startswith("--skip="):
        skips.append(a[len("--skip="):])
        i += 1
        continue
    if a in ("--list", "--exact", "--ignored", "--include-ignored", "--nocapture"):
        i += 1
        continue
    if a == "--test-threads" and i + 1 < len(args):
        i += 2
        continue
    if a.startswith("--test-threads="):
        i += 1
        continue
    if not a.startswith("-"):
        filters.append(a)
    i += 1

result_mode = os.environ.get("CARGO_RESULT", "one")
custom_cases = os.environ.get("FAKE_TEST_CASES")

if custom_cases is not None:
    cases = [c for c in custom_cases.split(",") if c]
elif result_mode == "zero":
    cases = []
elif result_mode == "many":
    cases = [f"module::many::case_{idx}" for idx in range(1, 22)]
elif result_mode == "huge":
    if label == "LIB":
        cases = (
            [f"features::agent_session::case_{idx}" for idx in range(1, 106)]
            + [f"features::issue::case_{idx}" for idx in range(1, 101)]
        )
    else:
        cases = [f"{label}::case_1"]
else:
    if label == "LIB":
        cases = [
            "module::target",
            "features::agent_session::case_1",
            "features::issue::case_1",
            "features::issue::flow_tests::case_1",
            "features::project::case_1",
            "features::workflow::case_1",
        ]
    else:
        cases = [f"{label}::parity_case", f"{label}::default_case"]

def matches_one(name):
    for s in skips:
        if s in name:
            return False
    if not filters:
        return True
    if exact:
        return any(name == f for f in filters)
    return any(f in name for f in filters)

matched = [c for c in cases if matches_one(c)]

if is_list:
    for c in matched:
        sys.stdout.write(f"{c}: test\n")
    sys.stdout.write(f"\n{len(matched)} tests, 0 benchmarks\n")
    sys.exit(0)

leak_dir = os.environ.get("LEAK_DIR")
if leak_dir:
    os.makedirs(leak_dir, exist_ok=True)

if os.environ.get("BIN_FAIL") == "1":
    sys.stderr.write(f"fake binary {label} failed\n")
    sys.exit(int(os.environ.get("BIN_FAIL_CODE", "101")))

sys.stdout.write(f"test result: ok. {len(matched)} passed; 0 failed\n")
BINSCRIPT
    python3 - "${bin_path}" "${bin_label}" <<'PY'
import sys
p, lbl = sys.argv[1], sys.argv[2]
with open(p, "r", encoding="utf-8") as fh:
    txt = fh.read()
with open(p, "w", encoding="utf-8") as fh:
    fh.write(txt.replace("__BIN_LABEL__", lbl))
PY
    if [[ "${CARGO_NON_EXEC:-0}" == "1" ]]; then
      chmod -x "${bin_path}"
    else
      chmod +x "${bin_path}"
    fi
  }

  lib_kind="${CARGO_LIB_KIND:-rlib}"
  if (( want_lib )) && [[ "${CARGO_OMIT_TARGET:-}" != "lib" ]]; then
    lib_exe="${bin_out_dir}/redwhisk_lib"
    make_fake_bin "${lib_exe}" "LIB"
    printf '{"reason":"compiler-artifact","package_id":"redwhisk 0.1.0","target":{"kind":["%s"],"name":"redwhisk_lib"},"profile":{"test":true},"executable":"%s"}\n' \
      "${lib_kind}" "${lib_exe}"
  fi

  if (( ${#want_tests[@]} > 0 )); then
    for tname in "${want_tests[@]}"; do
      if [[ "${CARGO_OMIT_TARGET:-}" == "${tname}" ]]; then
        continue
      fi
      test_exe="${bin_out_dir}/test_${tname}"
      make_fake_bin "${test_exe}" "TEST:${tname}"
      printf '{"reason":"compiler-artifact","package_id":"redwhisk 0.1.0","target":{"kind":["test"],"name":"%s"},"profile":{"test":true},"executable":"%s"}\n' \
        "${tname}" "${test_exe}"
    done
  fi
  exit 0
fi

if [[ -n "${LEAK_DIR:-}" ]]; then
  mkdir -p "${LEAK_DIR}"
fi
printf 'test result: ok. 1 passed; 0 failed\n'
SH
chmod +x "${fake_cargo}"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

reset_logs() {
  : >"${calls_file}"
  : >"${bin_calls_file}"
  : >"${envs_file}"
  : >"${bin_envs_file}"
}

export FAKE_BIN_DIR="${fake_bin_dir}"

echo "==> --lib 单次 --no-run JSON 编译并直调测试二进制（--list + 实跑）"
reset_logs
output="$(
  CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    BIN_CALLS="${bin_calls_file}" \
    CARGO_RESULT=one \
    bash "${runner}" --lib module::target 2>&1
)" || fail "命中用例时应通过：${output}"
[[ "$(wc -l <"${calls_file}" | tr -d '[:space:]')" == "1" ]] ||
  fail "--lib 仅应调用 1 次 cargo 编译：$(cat "${calls_file}")"
[[ "$(cat "${calls_file}")" == "test --lib --no-run --message-format=json-render-diagnostics" ]] ||
  fail "--lib 编译参数不符合预期：$(cat "${calls_file}")"
expected_bin_calls="${tmp_dir}/expected-bin-calls.txt"
printf '%s\n' \
  'LIB module::target --list' \
  'LIB module::target' \
  >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "--lib 直调二进制顺序/参数不符合预期"

echo "==> --lib 识别各类合法 crate-type（cdylib/staticlib/proc-macro）"
for kind in lib cdylib staticlib dylib proc-macro; do
  reset_logs
  CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    BIN_CALLS="${bin_calls_file}" \
    CARGO_LIB_KIND="${kind}" \
    CARGO_RESULT=one \
    bash "${runner}" --lib module::target >/dev/null ||
    fail "kind=${kind} 应被识别为 lib 测试二进制"
done

echo "==> 零命中时失败且不执行真实测试"
reset_logs
if output="$(
  CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    BIN_CALLS="${bin_calls_file}" \
    CARGO_RESULT=zero \
    bash "${runner}" --lib missing::filter 2>&1
)"; then
  fail "零命中也应失败：${output}"
fi
[[ "${output}" == *"未命中任何测试"* && "${output}" == *"missing::filter"* ]] ||
  fail "应明确报告未命中与缺失 filter：${output}"
[[ "$(wc -l <"${calls_file}" | tr -d '[:space:]')" == "1" ]] ||
  fail "零命中时只应编译 1 次"
[[ "$(cat "${bin_calls_file}")" == "LIB missing::filter --list" ]] ||
  fail "零命中时不应执行真实测试：$(cat "${bin_calls_file}")"

echo "==> --exact 精准匹配校验：子串匹配但精确相等零命中时失败"
reset_logs
if output="$(
  CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    BIN_CALLS="${bin_calls_file}" \
    FAKE_TEST_CASES="module::target_extra" \
    bash "${runner}" --lib module::target -- --exact 2>&1
)"; then
  fail "--exact 未精确命中时应失败：${output}"
fi
[[ "${output}" == *"未命中任何测试"* ]] ||
  fail "--exact 未精确命中应明确报错：${output}"
[[ "$(cat "${bin_calls_file}")" == "LIB module::target --exact --list" ]] ||
  fail "--exact 未精确命中时不应执行真实测试：$(cat "${bin_calls_file}")"

reset_logs
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  FAKE_TEST_CASES="module::target_extra" \
  bash "${runner}" --lib module::target_extra -- --exact >/dev/null ||
  fail "--exact 精确命中时应通过"

echo "==> 集成测试目标支持可选过滤、无过滤零命中失败及透传 --test-threads"
reset_logs
output="$(
  CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    BIN_CALLS="${bin_calls_file}" \
    CARGO_RESULT=one \
    bash "${runner}" --test dto_parity_export parity_case 2>&1
)" || fail "--test 目标应通过：${output}"
[[ "$(cat "${calls_file}")" == "test --test dto_parity_export --no-run --message-format=json-render-diagnostics" ]] ||
  fail "--test 编译参数错误：$(cat "${calls_file}")"
printf '%s\n' \
  'TEST:dto_parity_export parity_case --list' \
  'TEST:dto_parity_export parity_case' \
  >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "--test 带过滤二进制调用不符合预期"

reset_logs
if output="$(
  CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    BIN_CALLS="${bin_calls_file}" \
    CARGO_RESULT=zero \
    bash "${runner}" --test dto_parity_export 2>&1
)"; then
  fail "--test 无过滤且零命中时应失败：${output}"
fi
[[ "${output}" == *"未命中任何测试"* ]] ||
  fail "--test 无过滤零命中应明确报错：${output}"
[[ "$(cat "${bin_calls_file}")" == "TEST:dto_parity_export --list" ]] ||
  fail "--test 无过滤零命中不应实跑：$(cat "${bin_calls_file}")"

reset_logs
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --test dto_parity_export parity_case -- --test-threads=1 >/dev/null
printf '%s\n' \
  'TEST:dto_parity_export parity_case --list' \
  'TEST:dto_parity_export parity_case --test-threads=1' \
  >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "--test 带过滤透传 --test-threads=1 错误"

reset_logs
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --test dto_parity_export -- --test-threads=1 >/dev/null
printf '%s\n' \
  'TEST:dto_parity_export --list' \
  'TEST:dto_parity_export --test-threads=1' \
  >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "--test 省略过滤透传 --test-threads=1 错误"

echo "==> 回归保护：--message-format 冲突报错 2；编译失败原样退出；缺产物或不可执行失败"
for bad_args in \
  "--lib module::target --message-format=human" \
  "--lib module::target --message-format short" \
  "--test dto_parity_export --message-format=json" \
  "--changed --message-format=human"; do
  reset_logs
  set +e
  # shellcheck disable=SC2086
  output="$(CARGO_BIN="${fake_cargo}" CARGO_CALLS="${calls_file}" bash "${runner}" ${bad_args} 2>&1)"
  rc=$?
  set -e
  [[ "${rc}" == "2" ]] || fail "传入 ${bad_args} 应退出 2（实际 ${rc}）：${output}"
  [[ ! -s "${calls_file}" ]] || fail "传入 --message-format 冲突时不应调用 cargo"
done

reset_logs
set +e
output="$(
  CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    BIN_CALLS="${bin_calls_file}" \
    CARGO_COMPILE_FAIL=1 \
    CARGO_FAIL_CODE=101 \
    bash "${runner}" --lib module::target 2>&1
)"
rc=$?
set -e
[[ "${rc}" == "101" ]] || fail "编译失败应原样退出 101（实际 ${rc}）：${output}"
[[ "${output}" == *"fake cargo stdout diagnostic"* ]] ||
  fail "编译失败应保留 stdout 诊断到 stderr：${output}"
[[ ! -s "${bin_calls_file}" ]] || fail "编译失败不应执行测试二进制"

reset_logs
if output="$(
  CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    BIN_CALLS="${bin_calls_file}" \
    CARGO_OMIT_TARGET=lib \
    bash "${runner}" --lib module::target 2>&1
)"; then
  fail "缺少 lib 可执行产物时应报错失败：${output}"
fi
[[ ! -s "${bin_calls_file}" ]] || fail "缺少产物时不应执行二进制"

reset_logs
if output="$(
  CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    BIN_CALLS="${bin_calls_file}" \
    CARGO_OMIT_TARGET=dto_parity_export \
    bash "${runner}" --test dto_parity_export 2>&1
)"; then
  fail "缺少集成测试可执行产物时应报错失败：${output}"
fi

reset_logs
if output="$(
  CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    BIN_CALLS="${bin_calls_file}" \
    CARGO_NON_EXEC=1 \
    bash "${runner}" --lib module::target 2>&1
)"; then
  fail "测试产物不可执行时应报错失败：${output}"
fi

echo "==> --lib 支持空格多 filter 单次编译直调、零命中失败、| 正则提示与选项后多余位置参数失败"
reset_logs
multi_lib_out="$(
  CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    BIN_CALLS="${bin_calls_file}" \
    CARGO_RESULT=one \
    bash "${runner}" --lib features::agent_session:: features::issue:: 2>&1
)" || fail "--lib 空格多 filter 应通过：${multi_lib_out}"
[[ "$(wc -l <"${calls_file}" | tr -d '[:space:]')" == "1" ]] ||
  fail "--lib 多 filter 应仅编译 1 次：$(cat "${calls_file}")"
printf '%s\n' \
  'LIB features::agent_session:: features::issue:: --list' \
  'LIB features::agent_session:: features::issue::' \
  >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "--lib 多 filter 应单次 --list 与单次实跑双 filter"

reset_logs
if output="$(
  CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    BIN_CALLS="${bin_calls_file}" \
    CARGO_RESULT=one \
    bash "${runner}" --lib features::agent_session:: missing::filter 2>&1
)"; then
  fail "--lib 多 filter 任一零命中时应失败：${output}"
fi
[[ "${output}" == *"未命中任何测试"* && "${output}" == *"missing::filter"* ]] ||
  fail "--lib 多 filter 零命中报错应点名缺失 filter：${output}"
[[ "$(cat "${bin_calls_file}")" == "LIB features::agent_session:: missing::filter --list" ]] ||
  fail "--lib 多 filter 零命中时不得实跑：$(cat "${bin_calls_file}")"

reset_logs
if output="$(
  CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    BIN_CALLS="${bin_calls_file}" \
    CARGO_RESULT=one \
    bash "${runner}" --lib 'features::agent_session::|features::issue::' 2>&1
)"; then
  fail "--lib 传入 | 正则未命中时应失败：${output}"
fi
[[ "${output}" == *"不支持 \`|\` 正则"* ]] ||
  fail "--lib 传入 | 正则零命中时应输出不支持 | 正则提示：${output}"

echo "==> 非法用法失败"
if output="$(bash "${runner}" --lib 2>&1)"; then
  fail "缺少过滤参数时应失败：${output}"
fi
if output="$(bash "${runner}" --lib -- --test-threads=2 2>&1)"; then
  fail "--lib 缺 filter 时应失败：${output}"
fi
if output="$(bash "${runner}" --lib foo --offline bar 2>&1)"; then
  fail "--lib 在 cargo 选项后含多余位置参数时应失败：${output}"
fi

echo "==> 剥离宿主 REDWHISK_*、设置 CARGO_MANIFEST_DIR 并按策略注入 CARGO_BUILD_JOBS"
reset_logs
env -u CARGO_BUILD_JOBS -u REDWHISK_CARGO_BUILD_JOBS -u GITHUB_ACTIONS \
  REDWHISK_GATE_CPU_COUNT=10 \
  REDWHISK_SESSION_ID="1520" \
  REDWHISK_AGENT_KIND="antigravity" \
  REDWHISK_HOOK_SOCKET="/tmp/hook.sock" \
  REDWHISK_HOOK_TOKEN="secret-token" \
  CARGO_MANIFEST_DIR="/wrong/manifest/dir" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_ENVS="${envs_file}" \
  BIN_CALLS="${bin_calls_file}" \
  BIN_ENVS="${bin_envs_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib module::target >/dev/null

expected_cargo_env="SESSION=UNSET KIND=UNSET SOCKET=UNSET TOKEN=UNSET BUILD_JOBS=4"
[[ "$(cat "${envs_file}")" == "${expected_cargo_env}" ]] ||
  fail "cargo 编译未剥离宿主 REDWHISK_* 或未注入 CARGO_BUILD_JOBS=4：$(cat "${envs_file}")"

expected_bin_env="LABEL=LIB SESSION=UNSET KIND=UNSET SOCKET=UNSET TOKEN=UNSET MANIFEST_DIR=${repo_root}/src-tauri BUILD_JOBS=UNSET"
expected_bin_envs="${tmp_dir}/expected-bin-envs.txt"
printf '%s\n' "${expected_bin_env}" "${expected_bin_env}" >"${expected_bin_envs}"
diff -u "${expected_bin_envs}" "${bin_envs_file}" ||
  fail "测试二进制未剥离宿主 REDWHISK_* 或未设置 CARGO_MANIFEST_DIR"

reset_logs
env -u REDWHISK_CARGO_BUILD_JOBS -u GITHUB_ACTIONS \
  CARGO_BUILD_JOBS=7 \
  REDWHISK_GATE_CPU_COUNT=10 \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_ENVS="${envs_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib module::target >/dev/null
grep -Fq -- 'BUILD_JOBS=7' "${envs_file}" ||
  fail "显式 CARGO_BUILD_JOBS=7 不应被覆盖：$(cat "${envs_file}")"

reset_logs
env -u CARGO_BUILD_JOBS -u REDWHISK_CARGO_BUILD_JOBS \
  GITHUB_ACTIONS=true \
  REDWHISK_GATE_CPU_COUNT=10 \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_ENVS="${envs_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib module::target >/dev/null
grep -Fq -- 'BUILD_JOBS=UNSET' "${envs_file}" ||
  fail "GITHUB_ACTIONS=true 时不应注入 CARGO_BUILD_JOBS：$(cat "${envs_file}")"

echo "==> gate-runtime.sh 缺失回退正常"
fallback_dir="${tmp_dir}/fallback-scripts"
mkdir -p "${fallback_dir}"
cp "${runner}" "${fallback_dir}/run-cargo-filter.sh"
reset_logs
CARGO_FILTER_REPO_ROOT="${repo_root}" \
  CARGO_ROOT="${repo_root}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=one \
  bash "${fallback_dir}/run-cargo-filter.sh" --lib module::target >/dev/null ||
  fail "gate-runtime.sh 缺失回退应正常执行"

echo "==> --lib-all 默认追加 -- --test-threads=4，且保留覆盖与环境剥离"
reset_logs
env -u CARGO_BUILD_JOBS -u REDWHISK_CARGO_BUILD_JOBS -u GITHUB_ACTIONS \
  REDWHISK_GATE_CPU_COUNT=10 \
  REDWHISK_SESSION_ID="1520" \
  REDWHISK_AGENT_KIND="antigravity" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_ENVS="${envs_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all --offline -- --test-threads=8 >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib --offline -- --test-threads=8" ]] ||
  fail "--lib-all 显式 --test-threads=8 参数错误：$(cat "${calls_file}")"
grep -Fq -- 'SESSION=UNSET KIND=UNSET' "${envs_file}" ||
  fail "--lib-all 未剥离宿主 REDWHISK_*：$(cat "${envs_file}")"
grep -Fq -- 'BUILD_JOBS=4' "${envs_file}" ||
  fail "--lib-all 未注入 CARGO_BUILD_JOBS=4：$(cat "${envs_file}")"

reset_logs
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib -- --test-threads=4" ]] ||
  fail "--lib-all 无参数默认线程数应为 4：$(cat "${calls_file}")"

reset_logs
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all --offline >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib --offline -- --test-threads=4" ]] ||
  fail "--lib-all --offline 默认线程数应为 4：$(cat "${calls_file}")"

reset_logs
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all -- --nocapture >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib -- --nocapture --test-threads=4" ]] ||
  fail "--lib-all 已有 -- 时并发参数拼接错误：$(cat "${calls_file}")"

reset_logs
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all -- --test-threads 6 >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib -- --test-threads 6" ]] ||
  fail "--lib-all 空格分隔 --test-threads 6 不应被覆盖：$(cat "${calls_file}")"

reset_logs
REDWHISK_CARGO_TEST_THREADS=8 \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib -- --test-threads=8" ]] ||
  fail "REDWHISK_CARGO_TEST_THREADS 未生效：$(cat "${calls_file}")"

echo "==> --lib-all 与多用例 --lib 按宿主负载与活跃槽位自适应降档 --test-threads"
reset_logs
REDWHISK_GATE_LOAD_1M=12.0 \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib -- --test-threads=2" ]] ||
  fail "高负载 load=12.0 时 --lib-all 应降档 --test-threads=2：$(cat "${calls_file}")"

reset_logs
REDWHISK_GATE_LOAD_1M=25.0 \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib -- --test-threads=1" ]] ||
  fail "极端负载 load=25.0 时 --lib-all 应降档 --test-threads=1：$(cat "${calls_file}")"

reset_logs
REDWHISK_GATE_ACTIVE_SLOTS=2 \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib -- --test-threads=2" ]] ||
  fail "跨工作区活跃槽位>=2 时 --lib-all 应降档 --test-threads=2：$(cat "${calls_file}")"

reset_logs
REDWHISK_GATE_LOAD_1M=12.0 \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=many \
  bash "${runner}" --lib module::many >/dev/null
[[ "$(tail -n 1 "${bin_calls_file}")" == "LIB module::many --test-threads=2" ]] ||
  fail "高负载 load=12.0 时多用例 --lib 应降档 --test-threads=2：$(cat "${bin_calls_file}")"

reset_logs
REDWHISK_GATE_LOAD_1M=25.0 \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=many \
  bash "${runner}" --lib module::many >/dev/null
[[ "$(tail -n 1 "${bin_calls_file}")" == "LIB module::many --test-threads=1" ]] ||
  fail "极端负载 load=25.0 时多用例 --lib 应降档 --test-threads=1：$(cat "${bin_calls_file}")"

reset_logs
REDWHISK_GATE_ACTIVE_SLOTS=2 \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=many \
  bash "${runner}" --lib module::many >/dev/null
[[ "$(tail -n 1 "${bin_calls_file}")" == "LIB module::many --test-threads=2" ]] ||
  fail "跨工作区活跃槽位>=2 时多用例 --lib 应降档 --test-threads=2：$(cat "${bin_calls_file}")"

echo "==> --lib 命中 21 项（>20）默认追加 --test-threads=4，并支持覆盖、--nocapture 与 --skip"
reset_logs
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=many \
  bash "${runner}" --lib module::many >/dev/null
printf '%s\n' \
  'LIB module::many --list' \
  'LIB module::many --test-threads=4' \
  >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "多用例聚焦未默认追加 --test-threads=4"

reset_logs
REDWHISK_CARGO_TEST_THREADS=2 \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=many \
  bash "${runner}" --lib module::many >/dev/null
[[ "$(tail -n 1 "${bin_calls_file}")" == "LIB module::many --test-threads=2" ]] ||
  fail "多用例聚焦未响应 REDWHISK_CARGO_TEST_THREADS=2：$(cat "${bin_calls_file}")"

reset_logs
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=many \
  bash "${runner}" --lib module::many --offline -- --nocapture --skip case_21 >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib --offline --no-run --message-format=json-render-diagnostics" ]] ||
  fail "--lib 编译应保留 --offline：$(cat "${calls_file}")"
printf '%s\n' \
  'LIB module::many --skip case_21 --list' \
  'LIB module::many --nocapture --skip case_21' \
  >"${expected_bin_calls}"
# case_21 被 --skip 过滤后剩余 20 项，恰好 <= 20，不追加 --test-threads=4
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "--skip 裁剪至 20 项时列表与实跑参数不符合预期"

reset_logs
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=many \
  bash "${runner}" --lib module::many --offline -- --test-threads=2 >/dev/null
printf '%s\n' \
  'LIB module::many --list' \
  'LIB module::many --test-threads=2' \
  >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "显式 --test-threads=2 不应出现在 --list 且不应被覆盖"

echo "==> --changed 多目标单次编译、合并 --lib 执行与全联动场景"
changed_repo="${tmp_dir}/changed-repo"
mkdir -p \
  "${changed_repo}/src-tauri/src/features/agent_session" \
  "${changed_repo}/src-tauri/src/features/issue" \
  "${changed_repo}/src-tauri/migrations" \
  "${changed_repo}/src-tauri/tests" \
  "${changed_repo}/src-tauri/icons"
git -C "${changed_repo}" init -q
git -C "${changed_repo}" config user.email "redwhisk@example.test"
git -C "${changed_repo}" config user.name "RedWhisk Test"
printf 'pub fn a() {}\n' >"${changed_repo}/src-tauri/src/features/agent_session/a.rs"
printf 'pub fn b() {}\n' >"${changed_repo}/src-tauri/src/features/issue/b.rs"
printf 'pub fn root() {}\n' >"${changed_repo}/src-tauri/src/lib.rs"
printf -- '-- sql\n' >"${changed_repo}/src-tauri/migrations/001.sql"
printf '#[test] fn t() {}\n' >"${changed_repo}/src-tauri/tests/issue.rs"
printf 'png\n' >"${changed_repo}/src-tauri/icons/demo.png"
git -C "${changed_repo}" add .
git -C "${changed_repo}" -c commit.gpgsign=false commit -q -m "init"

# 1. 仅改非 Rust 资产跳过
reset_logs
printf 'png2\n' >"${changed_repo}/src-tauri/icons/demo.png"
out_no_rust="$(
  CARGO_FILTER_REPO_ROOT="${changed_repo}" \
    CARGO_ROOT="${changed_repo}/src-tauri" \
    CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    BIN_CALLS="${bin_calls_file}" \
    CARGO_RESULT=one \
    bash "${runner}" --changed 2>&1
)" || fail "仅改非 Rust 资产时 --changed 应跳过并退出 0：${out_no_rust}"
[[ ! -s "${calls_file}" && ! -s "${bin_calls_file}" ]] ||
  fail "仅改非 Rust 资产不应调用 cargo 或二进制"
git -C "${changed_repo}" checkout -q -- src-tauri/icons/demo.png

# 2. 双 feature + tests/issue.rs：仅 1 次 cargo 编译 + 合并 lib 实跑 + issue 二进制运行
reset_logs
printf 'pub fn a() { /* 1 */ }\n' >"${changed_repo}/src-tauri/src/features/agent_session/a.rs"
printf 'pub fn b() { /* 1 */ }\n' >"${changed_repo}/src-tauri/src/features/issue/b.rs"
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed >/dev/null ||
  fail "--changed 多模块未通过"
[[ "$(cat "${calls_file}")" == "test --lib --test issue --no-run --message-format=json-render-diagnostics" ]] ||
  fail "--changed 多目标应合并为单次编译：$(cat "${calls_file}")"
printf '%s\n' \
  'LIB features::agent_session:: features::issue:: --list' \
  'LIB features::agent_session:: features::issue::' \
  'TEST:issue --list' \
  'TEST:issue' \
  >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "--changed 应合并执行 1 次 lib 二进制再执行集成测试二进制"

# 3. 多 filter 中任一零命中时必须报错退出 1，且不得实跑
reset_logs
if output="$(
  CARGO_FILTER_REPO_ROOT="${changed_repo}" \
    CARGO_ROOT="${changed_repo}/src-tauri" \
    CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    BIN_CALLS="${bin_calls_file}" \
    FAKE_TEST_CASES="features::agent_session::only_one" \
    bash "${runner}" --changed 2>&1
)"; then
  fail "--changed 多 filter 中任一零命中时必须失败：${output}"
fi
[[ "${output}" == *"未命中任何测试"* && "${output}" == *"features::issue::"* ]] ||
  fail "--changed 多 filter 零命中应点名未命中 filter：${output}"
[[ "$(cat "${bin_calls_file}")" == "LIB features::agent_session:: features::issue:: --list" ]] ||
  fail "多 filter 任一零命中时不得执行实跑：$(cat "${bin_calls_file}")"

# 4. --changed 超大切片（>200 项）打印聚焦提示并自动追加 --test-threads=4
reset_logs
out_huge_changed="$(
  CARGO_FILTER_REPO_ROOT="${changed_repo}" \
    CARGO_ROOT="${changed_repo}/src-tauri" \
    CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    BIN_CALLS="${bin_calls_file}" \
    CARGO_RESULT=huge \
    bash "${runner}" --changed 2>&1
)" || fail "--changed 超大切片应通过：${out_huge_changed}"
grep -Fq '提示：本次 --changed 切片命中 205 项' <<<"${out_huge_changed}" ||
  fail "--changed 命中 >200 项时缺少聚焦提示：${out_huge_changed}"
printf '%s\n' \
  'LIB features::agent_session:: features::issue:: --list' \
  'LIB features::agent_session:: features::issue:: --test-threads=4' \
  'TEST:issue --list' \
  'TEST:issue' \
  >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "--changed 超大切片并发线程或合并运行不符合预期"

# 5. lib.rs 单改升级为 --lib-all（默认 --test-threads=4）
git -C "${changed_repo}" checkout -q -- src-tauri/src/
reset_logs
printf 'pub fn root() { /* 1 */ }\n' >"${changed_repo}/src-tauri/src/lib.rs"
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed >/dev/null ||
  fail "--changed 改 lib.rs 应通过"
[[ "$(cat "${calls_file}")" == "test --lib -- --test-threads=4" ]] ||
  fail "改 lib.rs 未执行 --lib-all（默认线程 4）：$(cat "${calls_file}")"
[[ ! -s "${bin_calls_file}" ]] || fail "仅 --lib-all 时不应额外编译或直调二进制"
git -C "${changed_repo}" checkout -q -- src-tauri/src/

# 6. lib.rs + features/issue：先 --lib-all 再单次编译执行 --test issue
reset_logs
printf 'pub fn root() { /* 2 */ }\n' >"${changed_repo}/src-tauri/src/lib.rs"
printf 'pub fn b() { /* 2 */ }\n' >"${changed_repo}/src-tauri/src/features/issue/b.rs"
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed >/dev/null ||
  fail "--changed 改 lib.rs + features/issue 应通过"
expected_calls="${tmp_dir}/expected-calls.txt"
printf '%s\n' \
  'test --lib -- --test-threads=4' \
  'test --test issue --no-run --message-format=json-render-diagnostics' \
  >"${expected_calls}"
diff -u "${expected_calls}" "${calls_file}" ||
  fail "改 lib.rs + features/issue cargo 调用顺序不符合预期"
printf '%s\n' \
  'TEST:issue --list' \
  'TEST:issue' \
  >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "改 lib.rs + features/issue 集成测试执行不符合预期"
git -C "${changed_repo}" checkout -q -- src-tauri/src/

echo "==> --changed: lib.rs 与 features/mod.rs 纯注册/导出变更不升级为 --lib-all"
cat >"${changed_repo}/src-tauri/src/lib.rs" <<'RS'
pub fn root() {}

pub fn router() {
    let _ = tauri::generate_handler![
        features::issue::cmd_a,
    ];
}
RS
cat >"${changed_repo}/src-tauri/src/features/mod.rs" <<'RS'
pub mod issue;
RS
git -C "${changed_repo}" add src-tauri/src/lib.rs src-tauri/src/features/mod.rs
git -C "${changed_repo}" -c commit.gpgsign=false commit -q -m "add registration scaffold"

cat >"${changed_repo}/src-tauri/src/lib.rs" <<'RS'
use crate::features::workflow;

pub fn root() {}

pub fn router() {
    let _ = tauri::generate_handler![
        features::issue::cmd_a,
        features::workflow::cmd_b,
    ];
}
RS
cat >"${changed_repo}/src-tauri/src/features/mod.rs" <<'RS'
pub mod issue;
pub mod workflow;
RS
mkdir -p "${changed_repo}/src-tauri/src/features/workflow"
printf 'pub fn cmd_b() {}\n' >"${changed_repo}/src-tauri/src/features/workflow/commands.rs"

reset_logs
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed >/dev/null ||
  fail "--changed 纯注册变更应通过"
[[ "$(cat "${calls_file}")" == "test --lib --no-run --message-format=json-render-diagnostics" ]] ||
  fail "纯注册变更应走单次编译而非 --lib-all：$(cat "${calls_file}")"
grep -Fq -- 'LIB features::workflow::' "${bin_calls_file}" ||
  fail "纯注册变更未执行受影响 feature 过滤测试：$(cat "${bin_calls_file}")"

cat >"${changed_repo}/src-tauri/src/features/mod.rs" <<'RS'
pub mod issue;
pub mod workflow;
pub fn helper_should_escalate() {}
RS
reset_logs
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed >/dev/null ||
  fail "--changed features/mod.rs 非纯导出变更应通过"
grep -Fq -- 'test --lib -- --test-threads=4' "${calls_file}" ||
  fail "features/mod.rs 新增函数时必须回落 --lib-all：$(cat "${calls_file}")"

rm -rf "${changed_repo}/src-tauri/src/features/workflow"
git -C "${changed_repo}" checkout -q -- src-tauri/src/

reset_logs
printf -- '-- sql 2\n' >"${changed_repo}/src-tauri/migrations/001.sql"
printf '#[test] fn t2() {}\n' >"${changed_repo}/src-tauri/tests/issue.rs"
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed --offline -- --test-threads=6 >/dev/null ||
  fail "--changed 改 migration + integration test 应通过"
printf '%s\n' \
  'test --lib --offline -- --test-threads=6' \
  'test --test issue --offline --no-run --message-format=json-render-diagnostics' \
  >"${expected_calls}"
diff -u "${expected_calls}" "${calls_file}" ||
  fail "改 migration + integration test cargo 参数传递错误"
printf '%s\n' \
  'TEST:issue --list' \
  'TEST:issue --test-threads=6' \
  >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "改 migration + integration test 二进制参数传递错误"

git -C "${changed_repo}" add -A
git -C "${changed_repo}" -c commit.gpgsign=false commit -q -m "migration and test"
reset_logs
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed --from HEAD~1 >/dev/null ||
  fail "--changed --from HEAD~1 应通过"
grep -Fq -- 'test --lib -- --test-threads=4' "${calls_file}" ||
  fail "--changed --from HEAD~1 未触发 --lib-all"
grep -Fq -- 'TEST:issue' "${bin_calls_file}" ||
  fail "--changed --from HEAD~1 未触发 issue 集成测试"

if out_bad_from="$(bash "${runner}" --changed --from 2>&1)"; then
  fail "--changed 缺少 --from 值应失败：${out_bad_from}"
fi

echo "==> --changed 支持 --base 别名与 --changed-tests-only 指纹复用"
reset_logs
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed --base HEAD~1 >/dev/null ||
  fail "--changed --base HEAD~1 应通过"
grep -Fq -- 'test --lib -- --test-threads=4' "${calls_file}" ||
  fail "--changed --base HEAD~1 应写入并触发 --lib-all"

reset_logs
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed --base HEAD~1 --changed-tests-only >/dev/null ||
  fail "--changed-tests-only 指纹命中应通过"
if grep -Fq -- 'test --lib -- --test-threads=4' "${calls_file}"; then
  fail "指纹与上次 --lib-all 一致时 --changed-tests-only 不应重跑全量：$(cat "${calls_file}")"
fi
[[ "$(cat "${calls_file}")" == "test --test issue --no-run --message-format=json-render-diagnostics" ]] ||
  fail "--changed-tests-only 应仅单次编译派生测试切片：$(cat "${calls_file}")"
grep -Fq -- 'TEST:issue' "${bin_calls_file}" ||
  fail "--changed-tests-only 仍应运行受影响测试切片"

printf -- '-- sql 3\n' >"${changed_repo}/src-tauri/migrations/001.sql"
git -C "${changed_repo}" add -A
git -C "${changed_repo}" -c commit.gpgsign=false commit -q -m "modify sql"
reset_logs
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed --from HEAD~2 --changed-tests-only >/dev/null ||
  fail "非测试指纹变化时应安全回落 --lib-all"
grep -Fq -- 'test --lib -- --test-threads=4' "${calls_file}" ||
  fail "非测试文件变化后 --changed-tests-only 必须回落全量 --lib-all"

echo "==> 独立 --lib-all 写入全量 stamp，聚焦 --lib-all filter 不写 stamp"
git_dir_standalone="$(git -C "${changed_repo}" rev-parse --git-dir)"
[[ "${git_dir_standalone}" == /* ]] || git_dir_standalone="${changed_repo}/${git_dir_standalone}"
rm -f "${git_dir_standalone}/redwhisk-full-rust-lib-stamp" "${git_dir_standalone}/redwhisk-changed-rust-stamp"

printf -- '-- sql 4\n' >"${changed_repo}/src-tauri/migrations/001.sql"
mkdir -p "${changed_repo}/src-tauri/src/features/issue"
printf '#[test] fn flow_ok() {}\n' >"${changed_repo}/src-tauri/src/features/issue/flow_tests.rs"

reset_logs
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all 'features::issue::' >/dev/null ||
  fail "带过滤的 --lib-all 应通过"
[[ ! -f "${git_dir_standalone}/redwhisk-full-rust-lib-stamp" ]] ||
  fail "带位置过滤词的 --lib-all 不得写入全量 stamp"

reset_logs
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all -- --test-threads=4 >/dev/null ||
  fail "完整独立 --lib-all 应通过"
[[ -f "${git_dir_standalone}/redwhisk-full-rust-lib-stamp" ]] ||
  fail "完整独立 --lib-all 应写入全量 stamp"

reset_logs
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed --changed-tests-only >/dev/null ||
  fail "独立 --lib-all 后工作区 --changed --changed-tests-only 应通过"
if grep -Fq -- 'test --lib -- --test-threads=4' "${calls_file}"; then
  fail "独立 --lib-all 后未改非测试文件时 --changed-tests-only 不应重跑全量"
fi
grep -Fq -- 'LIB features::issue::flow_tests::' "${bin_calls_file}" ||
  fail "独立 --lib-all 后 --changed-tests-only 应收敛到实际测试文件：$(cat "${bin_calls_file}")"

echo "==> needs_all_lib == 0 时 --changed-tests-only 仅重跑实际新增编辑的测试文件"
git -C "${changed_repo}" add -A
git -C "${changed_repo}" -c commit.gpgsign=false commit -q -m "commit flow_tests baseline"
mkdir -p "${changed_repo}/src-tauri/src/features/project"
printf 'pub fn p() {}\n' >"${changed_repo}/src-tauri/src/features/project/repo.rs"
printf 'pub fn i() {}\n' >"${changed_repo}/src-tauri/src/features/issue/command.rs"
reset_logs
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed >/dev/null ||
  fail "双 feature 首次 --changed 应通过"
[[ "$(cat "${calls_file}")" == "test --lib --test issue --no-run --message-format=json-render-diagnostics" ]] ||
  fail "双 feature 首次 --changed 应单次编译"
grep -Fq -- 'LIB features::issue:: features::project::' "${bin_calls_file}" ||
  fail "双 feature --changed 应合并运行 issue 与 project：$(cat "${bin_calls_file}")"

printf '#[test] fn flow_ok_v2() {}\n' >"${changed_repo}/src-tauri/src/features/issue/flow_tests.rs"
reset_logs
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed --changed-tests-only >/dev/null ||
  fail "仅再编辑 flow_tests.rs 后 --changed-tests-only 应通过"
[[ "$(cat "${calls_file}")" == "test --lib --no-run --message-format=json-render-diagnostics" ]] ||
  fail "--changed-tests-only 应仅编译 lib：$(cat "${calls_file}")"
grep -Fq -- 'LIB features::issue::flow_tests::' "${bin_calls_file}" ||
  fail "--changed-tests-only 应仅跑 features::issue::flow_tests::：$(cat "${bin_calls_file}")"
if grep -Fq -- 'features::project::' "${bin_calls_file}"; then
  fail "--changed-tests-only 不应重跑未改测试的 features::project::"
fi
if grep -Fq -- 'TEST:issue' "${bin_calls_file}"; then
  fail "仅改 flow_tests.rs 时不应重跑未改的集成测试 issue"
fi

echo "==> 遗留 .redwhisk 或 src-tauri/.redwhisk 时拦截失败"
if out_leak_sub="$(
  CARGO_FILTER_REPO_ROOT="${changed_repo}" \
    CARGO_ROOT="${changed_repo}/src-tauri" \
    CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    BIN_CALLS="${bin_calls_file}" \
    CARGO_RESULT=one \
    LEAK_DIR="${changed_repo}/src-tauri/.redwhisk" \
    bash "${runner}" --lib module::target 2>&1
)"; then
  fail "遗留 src-tauri/.redwhisk 时 --lib 应失败：${out_leak_sub}"
fi
[[ "${out_leak_sub}" == *".redwhisk"* ]] || fail "缺少 .redwhisk 残留报错：${out_leak_sub}"
rm -rf "${changed_repo}/src-tauri/.redwhisk"

if out_leak_root="$(
  CARGO_FILTER_REPO_ROOT="${changed_repo}" \
    CARGO_ROOT="${changed_repo}/src-tauri" \
    CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    CARGO_RESULT=one \
    LEAK_DIR="${changed_repo}/.redwhisk" \
    bash "${runner}" --lib-all 2>&1
)"; then
  fail "遗留根目录 .redwhisk 时 --lib-all 应失败：${out_leak_root}"
fi
[[ "${out_leak_root}" == *".redwhisk"* ]] || fail "缺少 .redwhisk 残留报错：${out_leak_root}"
rm -rf "${changed_repo}/.redwhisk"

echo "==> REDWHISK_GATE_MAX_CONCURRENCY=1 持 rust 重型锁时 --lib 聚焦放行，--lib-all 与 --changed 超时 124，持 frontend 锁不阻塞 --lib-all"
cargo_lock_ready="${tmp_dir}/cargo-lock.ready"
cargo_lock_stop="${tmp_dir}/cargo-lock.stop"
/usr/bin/env -u REDWHISK_GATE_LOCK_FILE REDWHISK_GATE_MAX_CONCURRENCY=1 bash -c '
  set -euo pipefail
  source "$1"
  acquire_heavy_gate_lock "$2" "cargo-filter-holder" "rust"
  : >"$3"
  for _ in $(seq 1 2400); do
    [[ -f "$4" ]] && break
    sleep 0.05
  done
  release_heavy_gate_lock
' _ "${gate_runtime}" "${changed_repo}" "${cargo_lock_ready}" "${cargo_lock_stop}" &
cargo_holder_pid=$!

for _ in $(seq 1 200); do
  [[ -f "${cargo_lock_ready}" ]] && break
  sleep 0.05
done
[[ -f "${cargo_lock_ready}" ]] || fail "cargo 锁持锁进程未就绪"

cargo_fe_ready="${tmp_dir}/cargo-fe.ready"
cargo_fe_stop="${tmp_dir}/cargo-fe.stop"
/usr/bin/env -u REDWHISK_GATE_LOCK_FILE REDWHISK_GATE_MAX_CONCURRENCY=1 bash -c '
  set -euo pipefail
  source "$1"
  acquire_heavy_gate_lock "$2" "fe-holder" "frontend"
  : >"$3"
  for _ in $(seq 1 2400); do
    [[ -f "$4" ]] && break
    sleep 0.05
  done
  release_heavy_gate_lock
' _ "${gate_runtime}" "${changed_repo}" "${cargo_fe_ready}" "${cargo_fe_stop}" &
cargo_fe_pid=$!

for _ in $(seq 1 200); do
  [[ -f "${cargo_fe_ready}" ]] && break
  sleep 0.05
done
[[ -f "${cargo_fe_ready}" ]] || fail "cargo 测试用 frontend 锁进程未就绪"

/usr/bin/env -u REDWHISK_GATE_LOCK_FILE \
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
  CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib module::target >/dev/null ||
  fail "持重型锁期间 --lib 聚焦测试不应阻塞"

set +e
/usr/bin/env -u REDWHISK_GATE_LOCK_FILE \
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
  REDWHISK_GATE_LOCK_ON_TIMEOUT=fail \
  CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all >/dev/null 2>&1
lib_all_locked_rc=$?
set -e
[[ "${lib_all_locked_rc}" == "124" ]] ||
  fail "持同域 rust 重型锁时 --lib-all 应等待锁（预期超时 124，实际 ${lib_all_locked_rc}）"

set +e
/usr/bin/env -u REDWHISK_GATE_LOCK_FILE \
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
  REDWHISK_GATE_LOCK_ON_TIMEOUT=fail \
  CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed >/dev/null 2>&1
changed_locked_rc=$?
set -e
[[ "${changed_locked_rc}" == "124" ]] ||
  fail "持同域 rust 重型锁时 --changed 应等待锁（预期超时 124，实际 ${changed_locked_rc}）"

: >"${cargo_lock_stop}"
wait "${cargo_holder_pid}"
cargo_holder_pid=""

reset_logs
/usr/bin/env -u REDWHISK_GATE_LOCK_FILE \
  REDWHISK_GATE_MAX_CONCURRENCY=1 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=2 \
  CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all >/dev/null ||
  fail "仅持 frontend 锁、释放 rust 锁后 --lib-all 应正常通过"
grep -Fq -- 'test --lib -- --test-threads=4' "${calls_file}" ||
  fail "释放 rust 锁后即使 frontend 仍持锁也应执行 --lib-all"
: >"${cargo_fe_stop}"
wait "${cargo_fe_pid}"
cargo_fe_pid=""

echo "==> REDWHISK_GATE_MAX_CONCURRENCY=2 占 1 槽时 --lib-all 与 --changed 均立即并发通过"
rm -f "${cargo_lock_ready}" "${cargo_lock_stop}"
REDWHISK_GATE_MAX_CONCURRENCY=2 \
  /usr/bin/env bash -c '
    set -euo pipefail
    source "$1"
    acquire_heavy_gate_lock "$2" "cargo-filter-slot1-holder" "rust"
    : >"$3"
    for _ in $(seq 1 2400); do
      [[ -f "$4" ]] && break
      sleep 0.05
    done
    release_heavy_gate_lock
  ' _ "${gate_runtime}" "${repo_root}" "${cargo_lock_ready}" "${cargo_lock_stop}" &
cargo_holder_pid=$!

for _ in $(seq 1 200); do
  [[ -f "${cargo_lock_ready}" ]] && break
  sleep 0.05
done
[[ -f "${cargo_lock_ready}" ]] || fail "2 槽测试持锁进程未就绪"

reset_logs
REDWHISK_GATE_MAX_CONCURRENCY=2 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.4 \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all >/dev/null ||
  fail "REDWHISK_GATE_MAX_CONCURRENCY=2 占 1 槽时 --lib-all 应立即并发通过"

reset_logs
REDWHISK_GATE_MAX_CONCURRENCY=2 \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.4 \
  CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed >/dev/null ||
  fail "REDWHISK_GATE_MAX_CONCURRENCY=2 占 1 槽时 --changed 应立即并发通过"

: >"${cargo_lock_stop}"
wait "${cargo_holder_pid}"
cargo_holder_pid=""

echo "==> --changed 共享层改动静态反查下游 feature 切片（含 facade 重导出与别名调用）"
downstream_repo="${tmp_dir}/downstream-repo"
downstream_test_cases="git::case_1,features::workflow::case_1,features::project::case_1,features::code_language::case_1,features::settings::case_1"
mkdir -p \
  "${downstream_repo}/src-tauri/src/git" \
  "${downstream_repo}/src-tauri/src/features/workflow" \
  "${downstream_repo}/src-tauri/src/features/project" \
  "${downstream_repo}/src-tauri/src/features/code_language" \
  "${downstream_repo}/src-tauri/src/features/settings" \
  "${downstream_repo}/src-tauri/tests"
git -C "${downstream_repo}" init -q
git -C "${downstream_repo}" config user.email "redwhisk@example.test"
git -C "${downstream_repo}" config user.name "RedWhisk Test"
cat >"${downstream_repo}/src-tauri/src/lib.rs" <<'RS'
pub mod features;
pub mod git;
RS
cat >"${downstream_repo}/src-tauri/src/features/mod.rs" <<'RS'
pub mod code_language;
pub mod project;
pub mod settings;
pub mod workflow;
RS
cat >"${downstream_repo}/src-tauri/src/git/mod.rs" <<'RS'
pub mod status;
pub mod worktree;
pub mod worktree_list;
RS
cat >"${downstream_repo}/src-tauri/src/git/worktree.rs" <<'RS'
pub fn list_code_workspaces() {
    super::worktree_list::list_code_workspaces();
}
RS
cat >"${downstream_repo}/src-tauri/src/git/worktree_list.rs" <<'RS'
pub fn list_code_workspaces() {}
pub fn find_linked_worktree() {}
RS
cat >"${downstream_repo}/src-tauri/src/git/worktree_list_tests.rs" <<'RS'
#[test]
fn wl_ok() {}
RS
cat >"${downstream_repo}/src-tauri/src/git/status.rs" <<'RS'
pub fn read_git_snapshot() {}
RS
cat >"${downstream_repo}/src-tauri/src/features/workflow/runtime_support.rs" <<'RS'
use crate::git::worktree_list::find_linked_worktree;
pub fn check() { find_linked_worktree(); }
RS
cat >"${downstream_repo}/src-tauri/src/features/project/service.rs" <<'RS'
use crate::git::worktree::list_code_workspaces;
pub fn load() { list_code_workspaces(); }
RS
cat >"${downstream_repo}/src-tauri/src/features/code_language/workspace.rs" <<'RS'
use crate::git::worktree;
pub fn inspect() { worktree::list_code_workspaces(); }
RS
cat >"${downstream_repo}/src-tauri/src/features/settings/service.rs" <<'RS'
use crate::git::status::read_git_snapshot;
pub fn load() {
    read_git_snapshot();
    toml::list_code_workspaces();
}
RS
printf '#[test] fn wf_it() {}\n' >"${downstream_repo}/src-tauri/tests/workflow.rs"
git -C "${downstream_repo}" add .
git -C "${downstream_repo}" -c commit.gpgsign=false commit -q -m "init downstream"

reset_logs
printf 'pub fn list_code_workspaces() { /* v2 */ }\npub fn find_linked_worktree() {}\n' >"${downstream_repo}/src-tauri/src/git/worktree_list.rs"
CARGO_FILTER_REPO_ROOT="${downstream_repo}" \
  CARGO_ROOT="${downstream_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  FAKE_TEST_CASES="${downstream_test_cases}" \
  bash "${runner}" --changed >/dev/null ||
  fail "共享层 git/worktree_list.rs 改动 --changed 应通过"
[[ "$(cat "${calls_file}")" == "test --lib --no-run --message-format=json-render-diagnostics" ]] ||
  fail "共享层下游联动应仅单次 --lib 编译且不触发 --test workflow：$(cat "${calls_file}")"
printf '%s\n' \
  'LIB features::code_language:: features::project:: features::workflow:: git:: --list' \
  'LIB features::code_language:: features::project:: features::workflow:: git::' \
  >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "共享层 git/worktree_list.rs 应精准联动 workflow/project/code_language 并排除 settings 与 tests/workflow"
git -C "${downstream_repo}" checkout -q -- src-tauri/src/

reset_logs
printf '#[test] fn wl_ok_v2() {}\n' >"${downstream_repo}/src-tauri/src/git/worktree_list_tests.rs"
CARGO_FILTER_REPO_ROOT="${downstream_repo}" \
  CARGO_ROOT="${downstream_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  FAKE_TEST_CASES="${downstream_test_cases}" \
  bash "${runner}" --changed >/dev/null ||
  fail "共享层仅改测试文件应通过"
printf '%s\n' \
  'LIB git:: --list' \
  'LIB git::' \
  >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "仅改共享层测试文件时应仅运行 git:: 且不联动下游 feature"
git -C "${downstream_repo}" checkout -q -- src-tauri/src/

reset_logs
printf 'pub mod brand_new;\npub mod status;\npub mod worktree;\npub mod worktree_list;\n' >"${downstream_repo}/src-tauri/src/git/mod.rs"
printf 'pub fn untouched() {}\n' >"${downstream_repo}/src-tauri/src/git/brand_new.rs"
CARGO_FILTER_REPO_ROOT="${downstream_repo}" \
  CARGO_ROOT="${downstream_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  FAKE_TEST_CASES="${downstream_test_cases}" \
  bash "${runner}" --changed >/dev/null ||
  fail "共享层 mod.rs 纯注册新子模块应通过"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "git/mod.rs 纯新增未引用子模块不应误扇出到 features::"
rm -f "${downstream_repo}/src-tauri/src/git/brand_new.rs"
git -C "${downstream_repo}" checkout -q -- src-tauri/src/

echo "==> --changed: mod.rs 纯 #[cfg(test)] 模块注册识别、健全性反例与前缀去重"
cfg_mod_repo="${tmp_dir}/cfg-mod-repo"
cfg_mod_test_cases="features::project::case_1,features::agent_session::case_1,features::agent_session::cache_tests::case_1,features::agent_session::alias_tests::case_1,features::agent_session::alias_mod::case_1,features::agent_session::content_search_test::case_1,features::agent_session::pre_committed_tests::case_1"
mkdir -p \
  "${cfg_mod_repo}/src-tauri/src/features/project" \
  "${cfg_mod_repo}/src-tauri/src/features/agent_session" \
  "${cfg_mod_repo}/src-tauri/tests"
git -C "${cfg_mod_repo}" init -q
git -C "${cfg_mod_repo}" config user.email "redwhisk@example.test"
git -C "${cfg_mod_repo}" config user.name "RedWhisk Test"
printf 'pub mod agent_session;\npub mod project;\n' >"${cfg_mod_repo}/src-tauri/src/features/mod.rs"
printf 'pub fn p() {}\n' >"${cfg_mod_repo}/src-tauri/src/features/project/repo.rs"
cat >"${cfg_mod_repo}/src-tauri/src/features/agent_session/mod.rs" <<'RS'
mod service;

#[cfg(test)]
mod existing_tests;
RS
printf 'pub fn s() {}\n' >"${cfg_mod_repo}/src-tauri/src/features/agent_session/service.rs"
printf '#[test] fn existing_ok() {}\n' >"${cfg_mod_repo}/src-tauri/src/features/agent_session/existing_tests.rs"
printf '#[test] fn cs_ok() {}\n' >"${cfg_mod_repo}/src-tauri/src/features/agent_session/content_search_test.rs"
printf '#[test] fn pre_committed_ok() {}\n' >"${cfg_mod_repo}/src-tauri/src/features/agent_session/pre_committed_tests.rs"
printf '#[test] fn pre_alias_ok() {}\n' >"${cfg_mod_repo}/src-tauri/src/features/agent_session/alias_target_tests.rs"
printf '#[test] fn agent_it() {}\n' >"${cfg_mod_repo}/src-tauri/tests/agent_session.rs"
git -C "${cfg_mod_repo}" add .
git -C "${cfg_mod_repo}" -c commit.gpgsign=false commit -q -m "init cfg mod repo"

reset_logs
printf 'pub fn p() { /* v2 */ }\n' >"${cfg_mod_repo}/src-tauri/src/features/project/repo.rs"
CARGO_FILTER_REPO_ROOT="${cfg_mod_repo}" \
  CARGO_ROOT="${cfg_mod_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  FAKE_TEST_CASES="${cfg_mod_test_cases}" \
  bash "${runner}" --changed >/dev/null ||
  fail "建立 changed-rust-stamp 的 project 改动应通过"
grep -Fqx -- 'LIB features::project::' "${bin_calls_file}" ||
  fail "首次 --changed 应执行 features::project::：$(cat "${bin_calls_file}")"

printf '#[test] fn cache_ok() {}\n' >"${cfg_mod_repo}/src-tauri/src/features/agent_session/cache_tests.rs"
cat >"${cfg_mod_repo}/src-tauri/src/features/agent_session/mod.rs" <<'RS'
mod service;

#[cfg(test)]
mod existing_tests;
#[cfg(test)]
mod cache_tests;
RS
reset_logs
CARGO_FILTER_REPO_ROOT="${cfg_mod_repo}" \
  CARGO_ROOT="${cfg_mod_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  FAKE_TEST_CASES="${cfg_mod_test_cases}" \
  bash "${runner}" --changed --changed-tests-only >/dev/null ||
  fail "新增 cache_tests 与纯 cfg(test) 注册后 --changed-tests-only 应通过"
[[ "$(cat "${calls_file}")" == "test --lib --no-run --message-format=json-render-diagnostics" ]] ||
  fail "纯 cfg(test) 注册新增测试不应触发 --test agent_session 编译：$(cat "${calls_file}")"
printf '%s\n' \
  'LIB features::agent_session::cache_tests:: --list' \
  'LIB features::agent_session::cache_tests::' \
  >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "stamp 命中后应仅运行新增测试 cache_tests::（不含全量、project 与集成测试）"

printf '#[test] fn alias_ok() {}\n' >"${cfg_mod_repo}/src-tauri/src/features/agent_session/alias_tests.rs"
cat >"${cfg_mod_repo}/src-tauri/src/features/agent_session/mod.rs" <<'RS'
mod service;

#[cfg(test)]
mod existing_tests;
#[cfg(test)]
mod cache_tests;
#[cfg(test)]
#[path = "alias_tests.rs"]
mod alias_mod;
RS
reset_logs
CARGO_FILTER_REPO_ROOT="${cfg_mod_repo}" \
  CARGO_ROOT="${cfg_mod_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  FAKE_TEST_CASES="${cfg_mod_test_cases}" \
  bash "${runner}" --changed --changed-tests-only >/dev/null ||
  fail "新增 #[path] cfg(test) 注册后 --changed-tests-only 应通过"
printf '%s\n' \
  'LIB features::agent_session::alias_tests:: --list' \
  'LIB features::agent_session::alias_tests::' \
  >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "#[path] cfg(test) 注册后 stamp 仍应命中并仅运行 alias_tests::"

rm -f "${cfg_mod_repo}/src-tauri/src/features/agent_session/cache_tests.rs" \
  "${cfg_mod_repo}/src-tauri/src/features/agent_session/alias_tests.rs"
git -C "${cfg_mod_repo}" checkout -q -- src-tauri/src/

cat >"${cfg_mod_repo}/src-tauri/src/features/agent_session/mod.rs" <<'RS'
mod service;

#[cfg(test)]
mod existing_tests;
#[cfg(test)]
#[path = "alias_target_tests.rs"]
mod alias_mod;
RS
reset_logs
CARGO_FILTER_REPO_ROOT="${cfg_mod_repo}" \
  CARGO_ROOT="${cfg_mod_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  FAKE_TEST_CASES="${cfg_mod_test_cases}" \
  bash "${runner}" --changed >/dev/null ||
  fail "仅修改 mod.rs 注册已有测试模块时 --changed 应通过"
printf '%s\n' \
  'LIB features::agent_session::alias_mod:: --list' \
  'LIB features::agent_session::alias_mod::' \
  >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "仅改 mod.rs 注册已有测试时应精确运行 features::agent_session::alias_mod:: 且不跑集成测试"

cat >"${cfg_mod_repo}/src-tauri/src/features/agent_session/mod.rs" <<'RS'
mod service;

mod existing_tests;
RS
reset_logs
CARGO_FILTER_REPO_ROOT="${cfg_mod_repo}" \
  CARGO_ROOT="${cfg_mod_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  FAKE_TEST_CASES="${cfg_mod_test_cases}" \
  bash "${runner}" --changed >/dev/null ||
  fail "删除 #[cfg(test)] 反例 1 --changed 应通过"
printf '%s\n' \
  'LIB features::agent_session:: --list' \
  'LIB features::agent_session::' \
  'TEST:agent_session --list' \
  'TEST:agent_session' \
  >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "从既有测试模块移除 #[cfg(test)] 必须回落全量 features::agent_session:: 与 TEST:agent_session"

cat >"${cfg_mod_repo}/src-tauri/src/features/agent_session/mod.rs" <<'RS'
#[cfg(test)]
mod service;

#[cfg(test)]
mod existing_tests;
RS
reset_logs
CARGO_FILTER_REPO_ROOT="${cfg_mod_repo}" \
  CARGO_ROOT="${cfg_mod_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  FAKE_TEST_CASES="${cfg_mod_test_cases}" \
  bash "${runner}" --changed >/dev/null ||
  fail "给生产模块加 #[cfg(test)] 反例 2 --changed 应通过"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "给生产 mod service 加上 #[cfg(test)] 必须回落全量 features::agent_session:: 与 TEST:agent_session"

cat >"${cfg_mod_repo}/src-tauri/src/features/agent_session/mod.rs" <<'RS'
mod service;

#[cfg(test)]
mod existing_tests;
#[cfg(test)]
mod pre_committed_tests;
pub fn prod_touch() {}
RS
reset_logs
CARGO_FILTER_REPO_ROOT="${cfg_mod_repo}" \
  CARGO_ROOT="${cfg_mod_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  FAKE_TEST_CASES="${cfg_mod_test_cases}" \
  bash "${runner}" --changed >/dev/null ||
  fail "夹带 pub fn 反例 3 --changed 应通过"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "mod.rs 夹带 pub fn prod_touch 必须回落全量 features::agent_session:: 与 TEST:agent_session"
git -C "${cfg_mod_repo}" checkout -q -- src-tauri/src/

printf '#[test] fn cs_ok_v2() {}\n' >"${cfg_mod_repo}/src-tauri/src/features/agent_session/content_search_test.rs"
reset_logs
CARGO_FILTER_REPO_ROOT="${cfg_mod_repo}" \
  CARGO_ROOT="${cfg_mod_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  FAKE_TEST_CASES="${cfg_mod_test_cases}" \
  bash "${runner}" --changed --changed-tests-only >/dev/null ||
  fail "单数 *_test.rs 文件 --changed-tests-only 应通过"
printf '%s\n' \
  'LIB features::agent_session::content_search_test:: --list' \
  'LIB features::agent_session::content_search_test::' \
  >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "单数 *_test.rs 应收敛到 content_search_test:: 且不触发全量或集成测试"
git -C "${cfg_mod_repo}" checkout -q -- src-tauri/src/

printf 'pub fn s() { /* prod v2 */ }\n' >"${cfg_mod_repo}/src-tauri/src/features/agent_session/service.rs"
cat >"${cfg_mod_repo}/src-tauri/src/features/agent_session/mod.rs" <<'RS'
mod service;

#[cfg(test)]
mod existing_tests;
#[cfg(test)]
mod pre_committed_tests;
RS
reset_logs
CARGO_FILTER_REPO_ROOT="${cfg_mod_repo}" \
  CARGO_ROOT="${cfg_mod_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  FAKE_TEST_CASES="${cfg_mod_test_cases}" \
  bash "${runner}" --changed >/dev/null ||
  fail "生产改动叠加 mod.rs 纯 cfg(test) 注册应通过"
printf '%s\n' \
  'LIB features::agent_session:: --list' \
  'LIB features::agent_session::' \
  'TEST:agent_session --list' \
  'TEST:agent_session' \
  >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${bin_calls_file}" ||
  fail "已包含父前缀 features::agent_session:: 时不应重复列出子切片 pre_committed_tests::"

echo "==> 多线程失败打印高负载复跑提示，单线程失败不打印"
fail_hint_cargo="${tmp_dir}/failing-cargo"
cat >"${fail_hint_cargo}" <<'SH'
#!/usr/bin/env bash
exit 101
SH
chmod +x "${fail_hint_cargo}"
hint_err="${tmp_dir}/hint.err"
if env -u GITHUB_ACTIONS \
  REDWHISK_CARGO_TEST_THREADS=2 \
  CARGO_BIN="${fail_hint_cargo}" \
  bash "${runner}" --lib-all >/dev/null 2>"${hint_err}"; then
  fail "多线程 --lib-all 失败应退出非 0"
fi
grep -Fq -- 'REDWHISK_CARGO_TEST_THREADS=1' "${hint_err}" ||
  fail "多线程 --lib-all 失败应打印 REDWHISK_CARGO_TEST_THREADS=1 复跑提示：$(cat "${hint_err}")"

if env -u GITHUB_ACTIONS \
  REDWHISK_CARGO_TEST_THREADS=1 \
  CARGO_BIN="${fail_hint_cargo}" \
  bash "${runner}" --lib-all >/dev/null 2>"${hint_err}"; then
  fail "单线程 --lib-all 失败应退出非 0"
fi
if grep -Fq -- 'REDWHISK_CARGO_TEST_THREADS=1' "${hint_err}"; then
  fail "单线程 --lib-all 失败不应打印复跑提示：$(cat "${hint_err}")"
fi

echo "==> --changed --dry-run（共享层联动、lib-all、changed-tests-only 与空变更）"
dry_run_repo="${tmp_dir}/dry-run-repo"
mkdir -p "${dry_run_repo}/src-tauri/src/agent" "${dry_run_repo}/src-tauri/src/features/project_terminal"
git -C "${dry_run_repo}" init -q
git -C "${dry_run_repo}" config user.name "Test"
git -C "${dry_run_repo}" config user.email "test@example.com"
printf '[package]\nname = "demo"\nversion = "0.1.0"\n' >"${dry_run_repo}/src-tauri/Cargo.toml"
printf 'pub fn keepalive() {}\n' >"${dry_run_repo}/src-tauri/src/agent/pty_keepalive.rs"
printf 'pub fn run() { crate::agent::pty_keepalive::keepalive(); }\n' >"${dry_run_repo}/src-tauri/src/features/project_terminal/service.rs"
printf '#[test] fn smoke() {}\n' >"${dry_run_repo}/src-tauri/src/agent/pty_keepalive_tests.rs"
git -C "${dry_run_repo}" add .
git -C "${dry_run_repo}" commit -q -m "init"

dry_run_out="${tmp_dir}/dry-run.out"
reset_logs
CARGO_FILTER_REPO_ROOT="${dry_run_repo}" \
  CARGO_ROOT="${dry_run_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  bash "${runner}" --changed --dry-run >"${dry_run_out}" ||
  fail "无变更 --changed --dry-run 应退出 0"
printf '%s\n' 'mode: skip' 'reason: no-src-tauri-changes' >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${dry_run_out}" ||
  fail "无变更 --dry-run 输出不符：$(cat "${dry_run_out}")"
[[ ! -s "${calls_file}" && ! -s "${bin_calls_file}" ]] ||
  fail "无变更 --dry-run 不应调用 cargo 或测试二进制"

printf 'pub fn keepalive() { /* changed */ }\n' >"${dry_run_repo}/src-tauri/src/agent/pty_keepalive.rs"
dry_lock_file="${tmp_dir}/dry-run-busy.lock"
dry_lock_ready="${tmp_dir}/dry-run-busy.ready"
dry_lock_stop="${tmp_dir}/dry-run-busy.stop"
python3 - "${dry_lock_file}" "${dry_lock_ready}" "${dry_lock_stop}" <<'PY' &
import fcntl, os, sys, time
lock_path, ready_path, stop_path = sys.argv[1:4]
with open(lock_path, "a+") as fh:
    fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
    open(ready_path, "w").close()
    while not os.path.exists(stop_path):
        time.sleep(0.05)
PY
dry_holder_pid=$!
while [[ ! -f "${dry_lock_ready}" ]]; do sleep 0.02; done
reset_logs
REDWHISK_GATE_LOCK_FILE="${dry_lock_file}" \
  CARGO_FILTER_REPO_ROOT="${dry_run_repo}" \
  CARGO_ROOT="${dry_run_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  bash "${runner}" --changed --dry-run >"${dry_run_out}" || {
    : >"${dry_lock_stop}"
    wait "${dry_holder_pid}" 2>/dev/null || true
    fail "持锁下共享层改动 --changed --dry-run 应立即退出 0"
  }
: >"${dry_lock_stop}"
wait "${dry_holder_pid}" 2>/dev/null || true
grep -Fqx 'mode: filtered' "${dry_run_out}" ||
  fail "共享层改动 --dry-run 应输出 mode: filtered：$(cat "${dry_run_out}")"
grep -Fqx 'lib_filters: agent:: features::project_terminal::' "${dry_run_out}" ||
  fail "共享层改动 --dry-run 应包含下游 features::project_terminal::：$(cat "${dry_run_out}")"
grep -Fqx 'integration_tests: (none)' "${dry_run_out}" ||
  fail "无集成测试目标时 --dry-run 应输出 integration_tests: (none)：$(cat "${dry_run_out}")"
[[ ! -s "${calls_file}" && ! -s "${bin_calls_file}" ]] ||
  fail "共享层改动 --dry-run 不应调用 cargo 或测试二进制"
[[ ! -f "${dry_run_repo}/.git/redwhisk-changed-rust-stamp" ]] ||
  fail "--dry-run 不应写入 changed stamp"

reset_logs
CARGO_FILTER_REPO_ROOT="${dry_run_repo}" \
  CARGO_ROOT="${dry_run_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  bash "${runner}" --changed --direct-only --dry-run >"${dry_run_out}" ||
  fail "共享层改动 --changed --direct-only --dry-run 应退出 0"
grep -Fqx 'mode: filtered' "${dry_run_out}" ||
  fail "--direct-only --dry-run 应输出 mode: filtered：$(cat "${dry_run_out}")"
grep -Fqx 'lib_filters: agent::' "${dry_run_out}" ||
  fail "--direct-only --dry-run 应跳过下游扇出仅保留 agent::：$(cat "${dry_run_out}")"
if bash "${runner}" --lib agent:: --direct-only >/dev/null 2>&1; then
  fail "非 --changed 模式传 --direct-only 应退出非零"
fi
git -C "${dry_run_repo}" checkout -q -- src-tauri/

printf '[package]\nname = "demo"\nversion = "0.2.0"\n' >"${dry_run_repo}/src-tauri/Cargo.toml"
reset_logs
CARGO_FILTER_REPO_ROOT="${dry_run_repo}" \
  CARGO_ROOT="${dry_run_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  bash "${runner}" --changed --dry-run >"${dry_run_out}" ||
  fail "根配置改动 --changed --dry-run 应退出 0"
printf '%s\n' 'mode: lib-all' 'lib_filters: (none)' 'integration_tests: (none)' >"${expected_bin_calls}"
diff -u "${expected_bin_calls}" "${dry_run_out}" ||
  fail "Cargo.toml 改动 --dry-run 输出不符：$(cat "${dry_run_out}")"
[[ ! -s "${calls_file}" && ! -s "${bin_calls_file}" ]] ||
  fail "Cargo.toml 改动 --dry-run 不应调用 cargo 或测试二进制"
git -C "${dry_run_repo}" checkout -q -- src-tauri/

printf '#[test] fn smoke_v2() {}\n' >"${dry_run_repo}/src-tauri/src/agent/pty_keepalive_tests.rs"
reset_logs
CARGO_FILTER_REPO_ROOT="${dry_run_repo}" \
  CARGO_ROOT="${dry_run_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  bash "${runner}" --changed --changed-tests-only --dry-run >"${dry_run_out}" ||
  fail "纯测试改动 --changed --changed-tests-only --dry-run 应退出 0"
grep -Fqx 'mode: filtered' "${dry_run_out}" ||
  fail "纯测试改动 --dry-run 应输出 mode: filtered：$(cat "${dry_run_out}")"
grep -Fqx 'lib_filters: agent::pty_keepalive_tests::' "${dry_run_out}" ||
  fail "纯测试改动 --changed-tests-only --dry-run 应收敛到 pty_keepalive_tests::：$(cat "${dry_run_out}")"
[[ ! -s "${calls_file}" && ! -s "${bin_calls_file}" ]] ||
  fail "纯测试改动 --dry-run 不应调用 cargo 或测试二进制"

echo "==> 聚焦命中 5 项（<=20）：低负载不追加 --test-threads，高负载（load1m>=2*ncpu）自动降至门槛 1 并追加 --test-threads=1"
focus5_cases="features::focus::c1,features::focus::c2,features::focus::c3,features::focus::c4,features::focus::c5"
reset_logs
env -u REDWHISK_CARGO_AUTO_THREAD_THRESHOLD -u REDWHISK_CARGO_TEST_THREADS \
  REDWHISK_GATE_LOAD_1M=1.0 \
  REDWHISK_GATE_CPU_COUNT=10 \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  FAKE_TEST_CASES="${focus5_cases}" \
  bash "${runner}" --lib features::focus:: >/dev/null
[[ "$(tail -n 1 "${bin_calls_file}")" == "LIB features::focus::" ]] ||
  fail "低负载命中 5 项不应追加 --test-threads：$(cat "${bin_calls_file}")"

reset_logs
env -u REDWHISK_CARGO_AUTO_THREAD_THRESHOLD -u REDWHISK_CARGO_TEST_THREADS \
  REDWHISK_GATE_LOAD_1M=30 \
  REDWHISK_GATE_CPU_COUNT=10 \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  FAKE_TEST_CASES="${focus5_cases}" \
  bash "${runner}" --lib features::focus:: >/dev/null
[[ "$(tail -n 1 "${bin_calls_file}")" == "LIB features::focus:: --test-threads=1" ]] ||
  fail "高负载 load=30/ncpu=10 命中 5 项应自动追加 --test-threads=1：$(cat "${bin_calls_file}")"

reset_logs
env -u REDWHISK_CARGO_TEST_THREADS \
  REDWHISK_CARGO_AUTO_THREAD_THRESHOLD=20 \
  REDWHISK_GATE_LOAD_1M=30 \
  REDWHISK_GATE_CPU_COUNT=10 \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  BIN_CALLS="${bin_calls_file}" \
  FAKE_TEST_CASES="${focus5_cases}" \
  bash "${runner}" --lib features::focus:: >/dev/null
[[ "$(tail -n 1 "${bin_calls_file}")" == "LIB features::focus::" ]] ||
  fail "显式 REDWHISK_CARGO_AUTO_THREAD_THRESHOLD=20 时高负载命中 5 项不应追加 --test-threads：$(cat "${bin_calls_file}")"

help_cargo_out="$(bash "${runner}" --help)"
[[ "${help_cargo_out}" == *"默认 300"* ]] ||
  fail "run-cargo-filter.sh --help 缺少默认 300 秒锁超时说明"
[[ "${help_cargo_out}" == *"默认 proceed"* ]] ||
  fail "run-cargo-filter.sh --help 缺少默认 proceed 超时策略说明"

echo "PASS: Rust 测试包装器（单次编译直调二进制、多目标合并与并发信号量）全部通过"
