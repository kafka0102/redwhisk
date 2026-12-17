#!/usr/bin/env bash
# 契约测试：Rust 聚焦测试必须先命中用例，零命中不得被视为红或绿。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
runner="${repo_root}/scripts/run-cargo-filter.sh"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT
export REDWHISK_GATE_LOCK_FILE="${tmp_dir}/cargo-filter-test.lock"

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
  huge)
    for idx in $(seq 1 205); do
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

echo "==> --lib-all 无额外参数时默认追加 -- --test-threads=1"
: >"${calls_file}"
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib -- --test-threads=1" ]] ||
  fail "无参数默认并发限制错误: $(cat "${calls_file}")"

echo "==> --lib-all 仅传 --offline（无 --）时默认追加 -- --test-threads=1"
: >"${calls_file}"
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all --offline >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib --offline -- --test-threads=1" ]] ||
  fail "--offline 默认并发限制错误: $(cat "${calls_file}")"

echo "==> --lib-all 已有 -- --nocapture 时直接追加 --test-threads=1"
: >"${calls_file}"
CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all -- --nocapture >/dev/null
[[ "$(cat "${calls_file}")" == "test --lib -- --nocapture --test-threads=1" ]] ||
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

echo "==> --changed 按 src-tauri/ 改动自动串联受影响模块与集成测试"
changed_repo="${tmp_dir}/changed-repo"
changed_calls="${tmp_dir}/changed-calls.txt"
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

: >"${changed_calls}"
printf 'png2\n' >"${changed_repo}/src-tauri/icons/demo.png"
out_no_rust="$(
  CARGO_FILTER_REPO_ROOT="${changed_repo}" \
    CARGO_ROOT="${changed_repo}/src-tauri" \
    CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${changed_calls}" \
    CARGO_RESULT=one \
    bash "${runner}" --changed 2>&1
)" || fail "仅改非 Rust 资产时 --changed 应跳过并退出 0：${out_no_rust}"
[[ ! -s "${changed_calls}" ]] || fail "仅改非 Rust 资产不应调用 cargo：$(cat "${changed_calls}")"
git -C "${changed_repo}" checkout -q -- src-tauri/icons/demo.png

: >"${changed_calls}"
printf 'pub fn a() { /* 1 */ }\n' >"${changed_repo}/src-tauri/src/features/agent_session/a.rs"
printf 'pub fn b() { /* 1 */ }\n' >"${changed_repo}/src-tauri/src/features/issue/b.rs"
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${changed_calls}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed >/dev/null ||
  fail "--changed 多模块未通过"
grep -Fq -- 'test --lib features::agent_session::' "${changed_calls}" ||
  fail "--changed 未运行 features::agent_session::：$(cat "${changed_calls}")"
grep -Fq -- 'test --lib features::issue::' "${changed_calls}" ||
  fail "--changed 未运行 features::issue::：$(cat "${changed_calls}")"
grep -Fq -- 'test --test issue' "${changed_calls}" ||
  fail "--changed 改 features/issue 且存在 tests/issue.rs 时未联动执行 --test issue：$(cat "${changed_calls}")"
if grep -Fq -- 'test --test agent_session' "${changed_calls}"; then
  fail "--changed 在不存在 tests/agent_session.rs 时不应执行 --test agent_session：$(cat "${changed_calls}")"
fi

out_huge_changed="$(
  CARGO_FILTER_REPO_ROOT="${changed_repo}" \
    CARGO_ROOT="${changed_repo}/src-tauri" \
    CARGO_BIN="${fake_cargo}" \
    CARGO_CALLS="${changed_calls}" \
    CARGO_RESULT=huge \
    bash "${runner}" --changed 2>&1
)" || fail "--changed 超大切片应通过：${out_huge_changed}"
grep -Fq '提示：本次 --changed 切片命中 205 项' <<<"${out_huge_changed}" ||
  fail "--changed 命中 >200 项时缺少聚焦提示：${out_huge_changed}"

git -C "${changed_repo}" checkout -q -- src-tauri/src/
: >"${changed_calls}"
printf 'pub fn root() { /* 1 */ }\n' >"${changed_repo}/src-tauri/src/lib.rs"
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${changed_calls}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed >/dev/null ||
  fail "--changed 改 lib.rs 应通过"
[[ "$(wc -l <"${changed_calls}" | tr -d '[:space:]')" == "1" ]] ||
  fail "改 lib.rs 应合并为单次 --lib-all：$(cat "${changed_calls}")"
grep -Fq -- 'test --lib -- --test-threads=1' "${changed_calls}" ||
  fail "改 lib.rs 未执行 --lib-all：$(cat "${changed_calls}")"
git -C "${changed_repo}" checkout -q -- src-tauri/src/

: >"${changed_calls}"
printf 'pub fn root() { /* 2 */ }\n' >"${changed_repo}/src-tauri/src/lib.rs"
printf 'pub fn b() { /* 2 */ }\n' >"${changed_repo}/src-tauri/src/features/issue/b.rs"
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${changed_calls}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed >/dev/null ||
  fail "--changed 改 lib.rs + features/issue 应通过"
grep -Fq -- 'test --lib -- --test-threads=1' "${changed_calls}" ||
  fail "改 lib.rs + features/issue 未执行 --lib-all：$(cat "${changed_calls}")"
grep -Fq -- 'test --test issue' "${changed_calls}" ||
  fail "改 lib.rs + features/issue 未联动执行 --test issue：$(cat "${changed_calls}")"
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

: >"${changed_calls}"
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${changed_calls}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed >/dev/null ||
  fail "--changed 纯注册变更应通过"
grep -Fq -- 'test --lib features::workflow::' "${changed_calls}" ||
  fail "纯注册变更未执行受影响 feature 过滤测试：$(cat "${changed_calls}")"
if grep -Fq -- 'test --lib -- --test-threads=1' "${changed_calls}"; then
  fail "lib.rs/features/mod.rs 纯注册与导出变更不应升级为 --lib-all：$(cat "${changed_calls}")"
fi

cat >"${changed_repo}/src-tauri/src/features/mod.rs" <<'RS'
pub mod issue;
pub mod workflow;
pub fn helper_should_escalate() {}
RS
: >"${changed_calls}"
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${changed_calls}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed >/dev/null ||
  fail "--changed features/mod.rs 非纯导出变更应通过"
grep -Fq -- 'test --lib -- --test-threads=1' "${changed_calls}" ||
  fail "features/mod.rs 新增函数时必须回落 --lib-all：$(cat "${changed_calls}")"

rm -rf "${changed_repo}/src-tauri/src/features/workflow"
git -C "${changed_repo}" checkout -q -- src-tauri/src/

: >"${changed_calls}"
printf -- '-- sql 2\n' >"${changed_repo}/src-tauri/migrations/001.sql"
printf '#[test] fn t2() {}\n' >"${changed_repo}/src-tauri/tests/issue.rs"
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${changed_calls}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed --offline -- --test-threads=4 >/dev/null ||
  fail "--changed 改 migration + integration test 应通过"
grep -Fq -- 'test --lib --offline -- --test-threads=4' "${changed_calls}" ||
  fail "改 migration 未升级为 --lib-all：$(cat "${changed_calls}")"
grep -Fq -- 'test --test issue --offline -- --test-threads=4' "${changed_calls}" ||
  fail "改 tests/issue.rs 未执行 --test issue：$(cat "${changed_calls}")"

git -C "${changed_repo}" add -A
git -C "${changed_repo}" -c commit.gpgsign=false commit -q -m "migration and test"
: >"${changed_calls}"
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${changed_calls}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed --from HEAD~1 >/dev/null ||
  fail "--changed --from HEAD~1 应通过"
grep -Fq -- 'test --lib -- --test-threads=1' "${changed_calls}" ||
  fail "--changed --from HEAD~1 未触发 --lib-all"
grep -Fq -- 'test --test issue' "${changed_calls}" ||
  fail "--changed --from HEAD~1 未触发 --test issue"

if out_bad_from="$(bash "${runner}" --changed --from 2>&1)"; then
  fail "--changed 缺少 --from 值应失败：${out_bad_from}"
fi

echo "==> --changed 支持 --base 别名与 --changed-tests-only 指纹复用"
: >"${changed_calls}"
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${changed_calls}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed --base HEAD~1 >/dev/null ||
  fail "--changed --base HEAD~1 应通过"
grep -Fq -- 'test --lib -- --test-threads=1' "${changed_calls}" ||
  fail "--changed --base HEAD~1 应写入并触发 --lib-all"
if grep -Fq -- 'test --lib -- --test-threads=1' "${changed_calls}"; then :; fi

: >"${changed_calls}"
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${changed_calls}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed --base HEAD~1 --changed-tests-only >/dev/null ||
  fail "--changed-tests-only 指纹命中应通过"
if grep -Fq -- 'test --lib -- --test-threads=1' "${changed_calls}"; then
  fail "指纹与上次 --lib-all 一致时 --changed-tests-only 不应重跑全量：$(cat "${changed_calls}")"
fi
grep -Fq -- 'test --test issue' "${changed_calls}" ||
  fail "--changed-tests-only 仍应运行受影响测试切片：$(cat "${changed_calls}")"

printf -- '-- sql 3\n' >"${changed_repo}/src-tauri/migrations/001.sql"
git -C "${changed_repo}" add -A
git -C "${changed_repo}" -c commit.gpgsign=false commit -q -m "modify sql"
: >"${changed_calls}"
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${changed_calls}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed --from HEAD~2 --changed-tests-only >/dev/null ||
  fail "非测试指纹变化时应安全回落 --lib-all"
grep -Fq -- 'test --lib -- --test-threads=1' "${changed_calls}" ||
  fail "非测试文件变化后 --changed-tests-only 必须回落全量 --lib-all"

echo "==> 独立 --lib-all 写入全量 stamp，聚焦 --lib-all filter 不写 stamp"
git_dir_standalone="$(git -C "${changed_repo}" rev-parse --git-dir)"
[[ "${git_dir_standalone}" == /* ]] || git_dir_standalone="${changed_repo}/${git_dir_standalone}"
rm -f "${git_dir_standalone}/redwhisk-full-rust-lib-stamp" "${git_dir_standalone}/redwhisk-changed-rust-stamp"

printf -- '-- sql 4\n' >"${changed_repo}/src-tauri/migrations/001.sql"
mkdir -p "${changed_repo}/src-tauri/src/features/issue"
printf '#[test] fn flow_ok() {}\n' >"${changed_repo}/src-tauri/src/features/issue/flow_tests.rs"

: >"${changed_calls}"
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${changed_calls}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all 'features::issue::' >/dev/null ||
  fail "带过滤的 --lib-all 应通过"
[[ ! -f "${git_dir_standalone}/redwhisk-full-rust-lib-stamp" ]] ||
  fail "带位置过滤词的 --lib-all 不得写入全量 stamp"

: >"${changed_calls}"
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${changed_calls}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all -- --test-threads=1 >/dev/null ||
  fail "完整独立 --lib-all 应通过"
[[ -f "${git_dir_standalone}/redwhisk-full-rust-lib-stamp" ]] ||
  fail "完整独立 --lib-all 应写入全量 stamp"

: >"${changed_calls}"
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${changed_calls}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed --changed-tests-only >/dev/null ||
  fail "独立 --lib-all 后工作区 --changed --changed-tests-only 应通过"
if grep -Fq -- 'test --lib -- --test-threads=1' "${changed_calls}"; then
  fail "独立 --lib-all 后未改非测试文件时 --changed-tests-only 不应重跑全量：$(cat "${changed_calls}")"
fi
grep -Fq -- 'test --lib features::issue::flow_tests::' "${changed_calls}" ||
  fail "独立 --lib-all 后 --changed-tests-only 应收敛到实际测试文件：$(cat "${changed_calls}")"

echo "==> needs_all_lib == 0 时 --changed-tests-only 仅重跑实际新增编辑的测试文件"
git -C "${changed_repo}" add -A
git -C "${changed_repo}" -c commit.gpgsign=false commit -q -m "commit flow_tests baseline"
mkdir -p "${changed_repo}/src-tauri/src/features/project"
printf 'pub fn p() {}\n' >"${changed_repo}/src-tauri/src/features/project/repo.rs"
printf 'pub fn i() {}\n' >"${changed_repo}/src-tauri/src/features/issue/command.rs"
: >"${changed_calls}"
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${changed_calls}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed >/dev/null ||
  fail "双 feature 首次 --changed 应通过"
grep -Fq -- 'test --lib features::issue::' "${changed_calls}" ||
  fail "双 feature --changed 应包含 issue：$(cat "${changed_calls}")"
grep -Fq -- 'test --lib features::project::' "${changed_calls}" ||
  fail "双 feature --changed 应包含 project：$(cat "${changed_calls}")"

printf '#[test] fn flow_ok_v2() {}\n' >"${changed_repo}/src-tauri/src/features/issue/flow_tests.rs"
: >"${changed_calls}"
CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${changed_calls}" \
  CARGO_RESULT=one \
  bash "${runner}" --changed --changed-tests-only >/dev/null ||
  fail "仅再编辑 flow_tests.rs 后 --changed-tests-only 应通过"
grep -Fq -- 'test --lib features::issue::flow_tests::' "${changed_calls}" ||
  fail "--changed-tests-only 应仅跑 features::issue::flow_tests::：$(cat "${changed_calls}")"
if grep -Fq -- 'features::project::' "${changed_calls}"; then
  fail "--changed-tests-only 不应重跑未改测试的 features::project::：$(cat "${changed_calls}")"
fi
if grep -Fq -- 'test --test issue' "${changed_calls}"; then
  fail "仅改 flow_tests.rs 时不应重跑未改的集成测试 test --test issue：$(cat "${changed_calls}")"
fi

echo "==> 遗留 .redwhisk 或 src-tauri/.redwhisk 时拦截失败"
dirty_cargo="${tmp_dir}/dirty-cargo"
cat >"${dirty_cargo}" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
if [[ "$*" == *"--list"* ]]; then
  printf 'module::target: test\n'
  exit 0
fi
mkdir -p "${LEAK_DIR}"
SH
chmod +x "${dirty_cargo}"

if out_leak_sub="$(
  CARGO_FILTER_REPO_ROOT="${changed_repo}" \
    CARGO_ROOT="${changed_repo}/src-tauri" \
    CARGO_BIN="${dirty_cargo}" \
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
    CARGO_BIN="${dirty_cargo}" \
    LEAK_DIR="${changed_repo}/.redwhisk" \
    bash "${runner}" --lib-all 2>&1
)"; then
  fail "遗留根目录 .redwhisk 时 --lib-all 应失败：${out_leak_root}"
fi
[[ "${out_leak_root}" == *".redwhisk"* ]] || fail "缺少 .redwhisk 残留报错：${out_leak_root}"
rm -rf "${changed_repo}/.redwhisk"

echo "==> 持 rust 重型锁时 --lib 聚焦不阻塞，持 frontend 锁不阻塞 --lib-all，释放 rust 锁后通过"
cargo_lock_ready="${tmp_dir}/cargo-lock.ready"
cargo_lock_stop="${tmp_dir}/cargo-lock.stop"
/usr/bin/env -u REDWHISK_GATE_LOCK_FILE bash -c '
  set -euo pipefail
  source "$1"
  acquire_heavy_gate_lock "$2" "cargo-filter-holder" "rust"
  : >"$3"
  for _ in $(seq 1 100); do
    [[ -f "$4" ]] && break
    sleep 0.05
  done
  release_heavy_gate_lock
' _ "${repo_root}/scripts/gate-runtime.sh" "${changed_repo}" "${cargo_lock_ready}" "${cargo_lock_stop}" &
cargo_holder_pid=$!

for _ in $(seq 1 50); do
  [[ -f "${cargo_lock_ready}" ]] && break
  sleep 0.05
done
[[ -f "${cargo_lock_ready}" ]] || fail "cargo 锁持锁进程未就绪"

cargo_fe_ready="${tmp_dir}/cargo-fe.ready"
cargo_fe_stop="${tmp_dir}/cargo-fe.stop"
/usr/bin/env -u REDWHISK_GATE_LOCK_FILE bash -c '
  set -euo pipefail
  source "$1"
  acquire_heavy_gate_lock "$2" "fe-holder" "frontend"
  : >"$3"
  for _ in $(seq 1 100); do
    [[ -f "$4" ]] && break
    sleep 0.05
  done
  release_heavy_gate_lock
' _ "${repo_root}/scripts/gate-runtime.sh" "${changed_repo}" "${cargo_fe_ready}" "${cargo_fe_stop}" &
cargo_fe_pid=$!

for _ in $(seq 1 50); do
  [[ -f "${cargo_fe_ready}" ]] && break
  sleep 0.05
done
[[ -f "${cargo_fe_ready}" ]] || fail "cargo 测试用 frontend 锁进程未就绪"

/usr/bin/env -u REDWHISK_GATE_LOCK_FILE \
  CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib module::target >/dev/null ||
  fail "持重型锁期间 --lib 聚焦测试不应阻塞"

set +e
/usr/bin/env -u REDWHISK_GATE_LOCK_FILE \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=0.3 \
  CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all >/dev/null 2>&1
lib_all_locked_rc=$?
set -e
: >"${cargo_lock_stop}"
wait "${cargo_holder_pid}"
[[ "${lib_all_locked_rc}" == "124" ]] ||
  fail "持同域 rust 重型锁时 --lib-all 应等待锁（预期超时 124，实际 ${lib_all_locked_rc}）"

: >"${calls_file}"
/usr/bin/env -u REDWHISK_GATE_LOCK_FILE \
  REDWHISK_GATE_LOCK_TIMEOUT_SECS=1 \
  CARGO_FILTER_REPO_ROOT="${changed_repo}" \
  CARGO_ROOT="${changed_repo}/src-tauri" \
  CARGO_BIN="${fake_cargo}" \
  CARGO_CALLS="${calls_file}" \
  CARGO_RESULT=one \
  bash "${runner}" --lib-all >/dev/null ||
  fail "仅持 frontend 锁、释放 rust 锁后 --lib-all 应正常通过"
grep -Fq -- 'test --lib -- --test-threads=1' "${calls_file}" ||
  fail "释放 rust 锁后即使 frontend 仍持锁也应执行 --lib-all"
: >"${cargo_fe_stop}"
wait "${cargo_fe_pid}"

echo "PASS: Rust 测试包装器（聚焦与全量）全部通过"
