#!/usr/bin/env bash
# 契约测试：Rust DTO / 快照变更触发 dto_parity_export 校验，普通文件不触发。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
gate="${repo_root}/scripts/check-rust-dto-parity.sh"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

sample="${tmp_dir}/repo"
bin_dir="${tmp_dir}/bin"
calls_file="${tmp_dir}/cargo-calls.txt"
mkdir -p \
  "${sample}/src-tauri/src/types" \
  "${sample}/src-tauri/tests" \
  "${sample}/src/shared/commands/__parity__" \
  "${bin_dir}"

cat >"${bin_dir}/cargo" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >>"${CARGO_CALLS}"
SH
chmod +x "${bin_dir}/cargo"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

echo "==> 普通文件不运行 dto_parity_export"
output="$(
  CARGO_BIN="${bin_dir}/cargo" \
    CARGO_CALLS="${calls_file}" \
    DTO_PARITY_ROOT="${sample}" \
    bash "${gate}" --files README.md 2>&1
)" || fail "普通文件应跳过：${output}"
[[ "${output}" == *"无 Rust DTO 变更"* ]] ||
  fail "未说明跳过原因：${output}"
[[ ! -s "${calls_file}" ]] ||
  fail "普通文件不应调用 cargo"

echo "==> Rust DTO 变更触发 dto_parity_export"
CARGO_BIN="${bin_dir}/cargo" \
  CARGO_CALLS="${calls_file}" \
  DTO_PARITY_ROOT="${sample}" \
  bash "${gate}" --files src-tauri/src/types/agent_session.rs >/dev/null
grep -Fq -- 'test --offline --test dto_parity_export' "${calls_file}" ||
  fail "Rust DTO 变更未触发 dto_parity_export"

echo "==> 快照与 exporter 变更同样触发 dto_parity_export"
for target in \
  src/shared/commands/__parity__/rust-dto-signatures.json \
  src-tauri/tests/dto_parity_export.rs; do
  : >"${calls_file}"
  CARGO_BIN="${bin_dir}/cargo" \
    CARGO_CALLS="${calls_file}" \
    DTO_PARITY_ROOT="${sample}" \
    bash "${gate}" --files "${target}" >/dev/null
  grep -Fq -- 'test --offline --test dto_parity_export' "${calls_file}" ||
    fail "${target} 未触发 dto_parity_export"
done

echo "==> cached / working-tree / --from 模式验证"
: >"${calls_file}"
git -C "${sample}" init -q
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"
printf '%s\n' "ordinary" >"${sample}/README.md"
git -C "${sample}" add README.md
CARGO_BIN="${bin_dir}/cargo" \
  CARGO_CALLS="${calls_file}" \
  DTO_PARITY_ROOT="${sample}" \
  bash "${gate}" --cached >/dev/null
[[ ! -s "${calls_file}" ]] ||
  fail "cached 模式不应为普通暂存文件调用 cargo"

printf '%s\n' "pub struct DemoDto;" >"${sample}/src-tauri/src/types/demo.rs"
git -C "${sample}" add src-tauri/src/types/demo.rs
CARGO_BIN="${bin_dir}/cargo" \
  CARGO_CALLS="${calls_file}" \
  DTO_PARITY_ROOT="${sample}" \
  bash "${gate}" --cached >/dev/null
[[ -s "${calls_file}" ]] ||
  fail "cached 模式暂存 Rust DTO 未触发 dto_parity_export"

git -C "${sample}" commit -q -m "seed"
base_sha="$(git -C "${sample}" rev-parse HEAD)"

: >"${calls_file}"
CARGO_BIN="${bin_dir}/cargo" \
  CARGO_CALLS="${calls_file}" \
  DTO_PARITY_ROOT="${sample}" \
  bash "${gate}" --working-tree >/dev/null
[[ ! -s "${calls_file}" ]] ||
  fail "工作区干净时 working-tree 模式不应调用 cargo"

printf '%s\n' "pub struct ExtraDto;" >"${sample}/src-tauri/src/types/extra.rs"
CARGO_BIN="${bin_dir}/cargo" \
  CARGO_CALLS="${calls_file}" \
  DTO_PARITY_ROOT="${sample}" \
  bash "${gate}" --working-tree >/dev/null
[[ -s "${calls_file}" ]] ||
  fail "working-tree 模式未跟踪 Rust DTO 未触发 dto_parity_export"

git -C "${sample}" add src-tauri/src/types/extra.rs
git -C "${sample}" commit -q -m "add extra dto"
: >"${calls_file}"
CARGO_BIN="${bin_dir}/cargo" \
  CARGO_CALLS="${calls_file}" \
  DTO_PARITY_ROOT="${sample}" \
  bash "${gate}" --from "${base_sha}" >/dev/null
[[ -s "${calls_file}" ]] ||
  fail "--from 模式未检测到历史 DTO 变更"

echo "PASS: rust dto parity gate"