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

echo "==> --lib-all 无额外参数时默认追加 -- --test-threads=4"
: >"${calls_file}"
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib -- --test-threads=4" ]] ||
  fail "无参数默认并发限制错误: $(cat "${calls_file}")"

echo "==> --lib-all 仅传 --offline（无 --）时默认追加 -- --test-threads=4"
: >"${calls_file}"
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all --offline >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib --offline -- --test-threads=4" ]] ||
  fail "--offline 默认并发限制错误: $(cat "${calls_file}")"

echo "==> --lib-all 已有 -- --nocapture 时直接追加 --test-threads=4"
: >"${calls_file}"
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all -- --nocapture >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib -- --nocapture --test-threads=4" ]] ||
  fail "已有 -- 时并发参数拼接错误: $(cat "${calls_file}")"

echo "==> --lib-all 显式传 --test-threads=2 时不覆盖也不重复"
: >"${calls_file}"
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all -- --test-threads=2 >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib -- --test-threads=2" ]] ||
  fail "显式 --test-threads=2 不应被覆盖: $(cat "${calls_file}")"

echo "==> --lib-all 支持 REDWHISK_CARGO_TEST_THREADS 覆盖默认线程数"
: >"${calls_file}"
REDWHISK_CARGO_TEST_THREADS=8 \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib -- --test-threads=8" ]] ||
  fail "REDWHISK_CARGO_TEST_THREADS 未生效: $(cat "${calls_file}")"

echo "PASS: Rust 测试包装器（聚焦与全量）全部通过"
