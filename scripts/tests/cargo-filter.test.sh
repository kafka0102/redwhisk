#!/usr/bin/env bash
# 契约测试：Rust 聚焦测试必须先命中用例，零命中不得被视为红或绿。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
runner="${repo_root}/scripts/run-cargo-filter.sh"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

fake_cargo="${tmp_dir}/cargo"
calls_file="${tmp_dir}/calls.txt"
cat >"${fake_cargo}" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >>"${CARGO_CALLS}"
printf 'SESSION=%s KIND=%s\n' \
  "${REDWHISK_SESSION_ID:-UNSET}" \
  "${REDWHISK_AGENT_KIND:-UNSET}" >>"${CARGO_ENVS:-/dev/null}"
case "${CARGO_RESULT:-match}" in
  zero)
    printf 'running 0 tests\n'
    ;;
  one)
    printf 'module::target: test\n'
    ;;
  many)
    for idx in $(seq 1 21); do
      printf 'module::case_%s: test\n' "${idx}"
    done
    ;;
  *)
    printf 'unknown CARGO_RESULT\n' >&2
    exit 2
    ;;
esac
SH
chmod +x "${fake_cargo}"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

echo "==> 过滤命中时列出后执行"
output="$(
  CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    CARGO_RESULT=one \
    bash "${runner}" --lib module::target 2>&1
)" || fail "命中用例时应通过：${output}"
[[ "$(wc -l <"${calls_file}" | tr -d '[:space:]')" == "2" ]] ||
  fail "应依次执行列清单和真实测试"
grep -Fq -- 'test --lib module::target -- --list' "${calls_file}" ||
  fail "未先执行 --list"
grep -Fq -- 'test --lib module::target' "${calls_file}" ||
  fail "未执行真实测试"

echo "==> 零命中时失败且不执行真实测试"
: >"${calls_file}"
if output="$(
  CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    CARGO_RESULT=zero \
    bash "${runner}" --lib missing::filter 2>&1
)"; then
  fail "零命中也应失败：${output}"
fi
[[ "${output}" == *"未命中任何测试"* ]] ||
  fail "应明确报告零命中：${output}"
[[ "$(wc -l <"${calls_file}" | tr -d '[:space:]')" == "1" ]] ||
  fail "零命中时不应执行真实测试"

echo "==> 集成测试目标支持可选过滤"
: >"${calls_file}"
output="$(
  CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${calls_file}" \
    CARGO_RESULT=one \
    bash "${runner}" --test dto_parity_export parity_case 2>&1
)" || fail "--test 目标应通过：${output}"
grep -Fq -- 'test --test dto_parity_export parity_case -- --list' "${calls_file}" ||
  fail "未列出集成测试过滤"
grep -Fq -- 'test --test dto_parity_export parity_case' "${calls_file}" ||
  fail "未执行集成测试过滤"

echo "==> 非法用法失败"
if output="$(bash "${runner}" --lib 2>&1)"; then
  fail "缺少过滤参数时应失败：${output}"
fi

echo "==> 剥离宿主 REDWHISK_* 环境变量"
envs_file="${tmp_dir}/envs.txt"
: >"${calls_file}"
: >"${envs_file}"
REDWHISK_SESSION_ID="1520" \
  REDWHISK_AGENT_KIND="antigravity" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_ENVS="${envs_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib module::target >/dev/null
grep -Fq -- 'SESSION=UNSET KIND=UNSET' "${envs_file}" ||
  fail "run-cargo-filter.sh 未剥离宿主 REDWHISK_* 环境变量: $(cat "${envs_file}")"

echo "==> --lib-all 剥离宿主 REDWHISK_* 并透传额外参数执行全量库测试"
: >"${calls_file}"
: >"${envs_file}"
REDWHISK_SESSION_ID="1520" \
  REDWHISK_AGENT_KIND="antigravity" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_ENVS="${envs_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all --offline -- --test-threads=4 >/dev/null
[[ "$(wc -l <"${calls_file}" | tr -d '[:space:]')" == "1" ]] ||
  fail "--lib-all 应直接执行一次全量测试"
grep -Fq -- 'test --lib --offline -- --test-threads=4' "${calls_file}" ||
  fail "--lib-all 未透传参数: $(cat "${calls_file}")"
grep -Fq -- 'SESSION=UNSET KIND=UNSET' "${envs_file}" ||
  fail "--lib-all 未剥离宿主 REDWHISK_* 环境变量: $(cat "${envs_file}")"

echo "==> --lib-all 无额外参数时默认追加 -- --test-threads=2"
: >"${calls_file}"
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib -- --test-threads=2" ]] ||
  fail "无参数默认并发限制错误: $(cat "${calls_file}")"

echo "==> --lib-all 仅传 --offline（无 --）时默认追加 -- --test-threads=2"
: >"${calls_file}"
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all --offline >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib --offline -- --test-threads=2" ]] ||
  fail "--offline 默认并发限制错误: $(cat "${calls_file}")"

echo "==> --lib-all 已有 -- --nocapture 时直接追加 --test-threads=2"
: >"${calls_file}"
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all -- --nocapture >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib -- --nocapture --test-threads=2" ]] ||
  fail "已有 -- 时并发参数拼接错误: $(cat "${calls_file}")"

echo "==> --lib-all 显式传 --test-threads=4 时不覆盖也不重复"
: >"${calls_file}"
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all -- --test-threads=4 >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib -- --test-threads=4" ]] ||
  fail "显式 --test-threads=4 不应被覆盖: $(cat "${calls_file}")"

echo "==> --lib-all 支持 REDWHISK_CARGO_TEST_THREADS 覆盖默认线程数"
: >"${calls_file}"
REDWHISK_CARGO_TEST_THREADS=8 \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib -- --test-threads=8" ]] ||
  fail "REDWHISK_CARGO_TEST_THREADS 未生效: $(cat "${calls_file}")"

echo "==> --lib 命中 21 项（>20）且未传 --test-threads 时自动追加 --test-threads=2 并支持环境变量覆盖"
: >"${calls_file}"
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=many \
  bash "${runner}" --lib module::many >/dev/null
[[ "$(wc -l <"${calls_file}" | tr -d '[:space:]')" == "2" ]] ||
  fail "多用例聚焦应执行 list 与 test 两次: $(cat "${calls_file}")"
[[ "$(tail -n 1 "${calls_file}")" == "test --lib module::many -- --test-threads=2" ]] ||
  fail "多用例聚焦未默认限制 --test-threads=2: $(cat "${calls_file}")"

: >"${calls_file}"
REDWHISK_CARGO_TEST_THREADS=4 \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=many \
  bash "${runner}" --lib module::many >/dev/null
[[ "$(tail -n 1 "${calls_file}")" == "test --lib module::many -- --test-threads=4" ]] ||
  fail "多用例聚焦未响应 REDWHISK_CARGO_TEST_THREADS=4: $(cat "${calls_file}")"

echo "==> --lib 命中 21 项且已传 -- --nocapture 时合并为单 --"
: >"${calls_file}"
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=many \
  bash "${runner}" --lib module::many -- --nocapture >/dev/null
[[ "$(head -n 1 "${calls_file}")" == "test --lib module::many -- --list" ]] ||
  fail "--list 不应带出 --nocapture: $(cat "${calls_file}")"
[[ "$(tail -n 1 "${calls_file}")" == "test --lib module::many -- --nocapture --test-threads=2" ]] ||
  fail "已有 -- 时合并参数错误: $(cat "${calls_file}")"

echo "==> --lib 透传 cargo 与显式 --test-threads=4，--list 保留 cargo 参数但不含 --test-threads"
: >"${calls_file}"
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=many \
  bash "${runner}" --lib module::many --offline -- --test-threads=4 >/dev/null
[[ "$(head -n 1 "${calls_file}")" == "test --lib module::many --offline -- --list" ]] ||
  fail "--list 应保留 --offline 且不含 --test-threads: $(cat "${calls_file}")"
[[ "$(tail -n 1 "${calls_file}")" == "test --lib module::many --offline -- --test-threads=4" ]] ||
  fail "显式 --test-threads=4 不应被覆盖或重复: $(cat "${calls_file}")"

echo "==> --test 支持透传 --test-threads（含带过滤与省略过滤）"
: >"${calls_file}"
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --test dto_parity_export parity_case -- --test-threads=1 >/dev/null
[[ "$(head -n 1 "${calls_file}")" == "test --test dto_parity_export parity_case -- --list" ]] ||
  fail "--test 带过滤的 --list 调用错误: $(cat "${calls_file}")"
[[ "$(tail -n 1 "${calls_file}")" == "test --test dto_parity_export parity_case -- --test-threads=1" ]] ||
  fail "--test 带过滤未透传 --test-threads=1: $(cat "${calls_file}")"

: >"${calls_file}"
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --test dto_parity_export -- --test-threads=1 >/dev/null
[[ "$(head -n 1 "${calls_file}")" == "test --test dto_parity_export -- --list" ]] ||
  fail "--test 省略过滤的 --list 调用错误: $(cat "${calls_file}")"
[[ "$(tail -n 1 "${calls_file}")" == "test --test dto_parity_export -- --test-threads=1" ]] ||
  fail "--test 省略过滤未透传 --test-threads=1: $(cat "${calls_file}")"

echo "==> --lib 缺 filter 或含多余裸位置参数时失败"
if output="$(bash "${runner}" --lib -- --test-threads=2 2>&1)"; then
  fail "--lib 缺 filter 时应失败：${output}"
fi
if output="$(bash "${runner}" --lib foo bar 2>&1)"; then
  fail "--lib 含多余裸位置参数时应失败：${output}"
fi

echo "PASS: Rust 测试包装器（聚焦与全量）全部通过"
