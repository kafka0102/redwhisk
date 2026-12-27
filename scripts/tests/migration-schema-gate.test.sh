#!/usr/bin/env bash
# 契约测试：migration 变更触发 schema integration tests，普通文件不触发。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
gate="${repo_root}/scripts/check-migration-schema.sh"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

sample="${tmp_dir}/repo"
bin_dir="${tmp_dir}/bin"
calls_file="${tmp_dir}/cargo-calls.txt"
mkdir -p "${sample}/src-tauri/src/db" "${bin_dir}"

cat >"${bin_dir}/cargo" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >>"${CARGO_CALLS}"
printf 'THREADS=%s SESSION=%s KIND=%s\n' \
  "${RUST_TEST_THREADS:-}" \
  "${REDWHISK_SESSION_ID:-UNSET}" \
  "${REDWHISK_AGENT_KIND:-UNSET}" >>"${CARGO_ENVS:-/dev/null}"
SH
chmod +x "${bin_dir}/cargo"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

echo "==> 普通文件不运行 schema tests"
output="$(
  CARGO_BIN="${bin_dir}/cargo" \
    CARGO_CALLS="${calls_file}" \
    MIGRATION_SCHEMA_ROOT="${sample}" \
    bash "${gate}" --files README.md 2>&1
)" || fail "普通文件应跳过：${output}"
[[ "${output}" == *"无 migration 变更"* ]] ||
  fail "未说明跳过原因：${output}"
[[ ! -s "${calls_file}" ]] ||
  fail "普通文件不应调用 cargo"

echo "==> migration SQL 触发 schema tests"
CARGO_BIN="${bin_dir}/cargo" \
  CARGO_CALLS="${calls_file}" \
  MIGRATION_SCHEMA_ROOT="${sample}" \
  bash "${gate}" --files src-tauri/migrations/0067_project_issue_display_mode.sql >/dev/null
grep -Fq -- \
  'test --offline --lib db::' \
  "${calls_file}" ||
  fail "migration SQL 未触发 lib db schema tests"
grep -Fq -- \
  'test --offline --lib migration_' \
  "${calls_file}" ||
  fail "migration SQL 未触发跨模块 lib migration_ tests"
grep -Fq -- \
  'test --offline --test local_data --test project --test issue --test agent_session --test settings' \
  "${calls_file}" ||
  fail "migration SQL 未触发完整 integration schema test 集合"

echo "==> migration 注册文件触发 schema tests"
: >"${calls_file}"
CARGO_BIN="${bin_dir}/cargo" \
  CARGO_CALLS="${calls_file}" \
  MIGRATION_SCHEMA_ROOT="${sample}" \
  bash "${gate}" --files src-tauri/src/db/migration_list_tail.rs >/dev/null
[[ -s "${calls_file}" ]] ||
  fail "migration 注册文件未触发 schema tests"

echo "==> pre-commit cached 模式读取暂存 migration"
: >"${calls_file}"
git -C "${sample}" init -q
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"
printf '%s\n' "ordinary" >"${sample}/README.md"
git -C "${sample}" add README.md
CARGO_BIN="${bin_dir}/cargo" \
  CARGO_CALLS="${calls_file}" \
  MIGRATION_SCHEMA_ROOT="${sample}" \
  bash "${gate}" --cached >/dev/null
[[ ! -s "${calls_file}" ]] ||
  fail "cached 模式不应为普通暂存文件调用 cargo"

mkdir -p "${sample}/src-tauri/migrations"
printf '%s\n' "ALTER TABLE projects ADD COLUMN demo INTEGER;" \
  >"${sample}/src-tauri/migrations/9999_demo.sql"
git -C "${sample}" add src-tauri/migrations/9999_demo.sql
CARGO_BIN="${bin_dir}/cargo" \
  CARGO_CALLS="${calls_file}" \
  MIGRATION_SCHEMA_ROOT="${sample}" \
  bash "${gate}" --cached >/dev/null
[[ -s "${calls_file}" ]] ||
  fail "cached 模式的暂存 migration 未触发 schema tests"

echo "==> working-tree 模式捕获未跟踪 migration SQL"
git -C "${sample}" commit -q -m "seed"
: >"${calls_file}"
CARGO_BIN="${bin_dir}/cargo" \
  CARGO_CALLS="${calls_file}" \
  MIGRATION_SCHEMA_ROOT="${sample}" \
  bash "${gate}" --working-tree >/dev/null
[[ ! -s "${calls_file}" ]] ||
  fail "工作区干净时 working-tree 模式不应调用 cargo"

printf '%s\n' "ALTER TABLE projects ADD COLUMN demo2 INTEGER;" \
  >"${sample}/src-tauri/migrations/9998_untracked.sql"
CARGO_BIN="${bin_dir}/cargo" \
  CARGO_CALLS="${calls_file}" \
  MIGRATION_SCHEMA_ROOT="${sample}" \
  bash "${gate}" --working-tree >/dev/null
[[ -s "${calls_file}" ]] ||
  fail "working-tree 模式的未跟踪 migration 未触发 schema tests"

rm -f "${sample}/src-tauri/migrations/9998_untracked.sql"
: >"${calls_file}"
printf '%s\n' "// updated" >"${sample}/src-tauri/src/db/migration_list_tail.rs"
git -C "${sample}" add src-tauri/src/db/migration_list_tail.rs
CARGO_BIN="${bin_dir}/cargo" \
  CARGO_CALLS="${calls_file}" \
  MIGRATION_SCHEMA_ROOT="${sample}" \
  bash "${gate}" --working-tree >/dev/null
[[ -s "${calls_file}" ]] ||
  fail "working-tree 模式的 migration 注册文件变更未触发 schema tests"

echo "==> 剥离宿主 REDWHISK_* 环境变量并默认限制 RUST_TEST_THREADS=4（低负载）"
envs_file="${tmp_dir}/cargo-envs.txt"
: >"${calls_file}"
: >"${envs_file}"
REDWHISK_SESSION_ID="999" \
  REDWHISK_AGENT_KIND="antigravity" \
  REDWHISK_GATE_CPU_COUNT=10 \
  REDWHISK_GATE_LOAD_1M=1.0 \
  REDWHISK_GATE_ACTIVE_SLOTS=0 \
  CARGO_BIN="${bin_dir}/cargo" \
  CARGO_CALLS="${calls_file}" \
  CARGO_ENVS="${envs_file}" \
  MIGRATION_SCHEMA_ROOT="${sample}" \
  bash "${gate}" --files src-tauri/migrations/0067_project_issue_display_mode.sql >/dev/null
grep -Fq -- 'THREADS=4 SESSION=UNSET KIND=UNSET' "${envs_file}" ||
  fail "未剥离宿主 REDWHISK_* 或未在低负载默认设置 RUST_TEST_THREADS=4: $(cat "${envs_file}")"

echo "==> 高负载下自动降档 RUST_TEST_THREADS（不再硬编码 4），显式覆写仍保留"
: >"${calls_file}"
: >"${envs_file}"
env -u RUST_TEST_THREADS -u REDWHISK_CARGO_TEST_THREADS \
  REDWHISK_GATE_LOAD_1M=30 \
  REDWHISK_GATE_CPU_COUNT=10 \
  REDWHISK_GATE_ACTIVE_SLOTS=0 \
  CARGO_BIN="${bin_dir}/cargo" \
  CARGO_CALLS="${calls_file}" \
  CARGO_ENVS="${envs_file}" \
  MIGRATION_SCHEMA_ROOT="${sample}" \
  bash "${gate}" --files src-tauri/migrations/0067_project_issue_display_mode.sql >/dev/null
grep -Fq -- 'THREADS=1 ' "${envs_file}" ||
  fail "高负载 load=30/ncpu=10 下应自动降档 RUST_TEST_THREADS=1: $(cat "${envs_file}")"
if grep -Fq -- 'THREADS=4 ' "${envs_file}"; then
  fail "高负载 load=30/ncpu=10 下不应继续使用 RUST_TEST_THREADS=4: $(cat "${envs_file}")"
fi

: >"${calls_file}"
: >"${envs_file}"
RUST_TEST_THREADS=6 \
  REDWHISK_GATE_LOAD_1M=30 \
  REDWHISK_GATE_CPU_COUNT=10 \
  REDWHISK_GATE_ACTIVE_SLOTS=0 \
  CARGO_BIN="${bin_dir}/cargo" \
  CARGO_CALLS="${calls_file}" \
  CARGO_ENVS="${envs_file}" \
  MIGRATION_SCHEMA_ROOT="${sample}" \
  bash "${gate}" --files src-tauri/migrations/0067_project_issue_display_mode.sql >/dev/null
grep -Fq -- 'THREADS=6 ' "${envs_file}" ||
  fail "显式 RUST_TEST_THREADS=6 在高负载下也应保留: $(cat "${envs_file}")"

echo "PASS: migration schema gate"
