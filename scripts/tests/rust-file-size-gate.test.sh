#!/usr/bin/env bash
# 契约测试：Rust 文件大小白名单棘轮。
#
# 直接调用真实脚本，用临时白名单（RFS_ALLOWLIST）+ 真实源码文件断言四种判定：
# 登记值足够 → 通过；文件长过登记值 → 失败；已登记文件回到阈值内 → 要求删除条目；
# 条目缺少可解析行数 → 失败（避免格式漂移让棘轮静默失效）。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "${repo_root}"

gate="scripts/check-rust-file-size.sh"
allowlisted_file="src-tauri/src/features/issue/completion/state_machine.rs"
small_file="src-tauri/src/agent/claude_streaming/transport.rs"

tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

write_allowlist() {
  printf '%s\n' "$1" >"${tmp_dir}/allowlist.txt"
}

run_gate() {
  RFS_ALLOWLIST="${tmp_dir}/allowlist.txt" bash "${gate}" --files "$1" 2>&1
}

listed_lines="$(wc -l <"${allowlisted_file}" | tr -d '[:space:]')"
small_lines="$(wc -l <"${small_file}" | tr -d '[:space:]')"

echo "==> 登记值高于实际行数时通过"
write_allowlist "${allowlisted_file} # $((listed_lines + 5)) lines, baseline 2026-10-28"
output="$(run_gate "${allowlisted_file}")" || fail "登记值足够时应通过，实际失败：${output}"
[[ "${output}" == *"[allowlisted]"* ]] || fail "缺少 [allowlisted] 输出：${output}"

echo "==> 实际行数涨过登记值时失败"
write_allowlist "${allowlisted_file} # $((listed_lines - 1)) lines, baseline 2026-10-28"
if output="$(run_gate "${allowlisted_file}")"; then
  fail "实际行数超过登记值时应失败：${output}"
fi
[[ "${output}" == *"登记行数"* ]] || fail "缺少棘轮违规提示：${output}"

echo "==> 已回到阈值以内的文件必须删除登记"
write_allowlist "${small_file} # ${small_lines} lines, baseline 2026-10-28"
if output="$(run_gate "${small_file}")"; then
  fail "低于阈值的登记应失败：${output}"
fi
[[ "${output}" == *"删除白名单条目"* ]] || fail "缺少删除条目提示：${output}"

echo "==> 登记行数无法解析时失败"
write_allowlist "${allowlisted_file}"
if output="$(run_gate "${allowlisted_file}")"; then
  fail "缺少登记行数时应失败：${output}"
fi
[[ "${output}" == *"缺少可解析的登记行数"* ]] || fail "缺少格式违规提示：${output}"

echo "==> 挤在一行、格式化后超过 500 行时失败"
squeezed="${tmp_dir}/squeezed.rs"
{
  printf 'struct Squeezed {'
  i=1
  while [[ "$i" -le 520 ]]; do
    printf ' f%s: i32,' "$i"
    i=$((i + 1))
  done
  printf '}\n'
} >"${squeezed}"
raw_lines="$(wc -l <"${squeezed}" | tr -d '[:space:]')"
[[ "${raw_lines}" -lt 500 ]] || fail "夹具原文应低于 500 行，实际 ${raw_lines}"
write_allowlist ""
if output="$(run_gate "${squeezed}")"; then
  fail "格式化后超阈值时应失败：${output}"
fi
[[ "${output}" == *"rustfmt 后"* ]] || fail "应报告 rustfmt 后的行数：${output}"
[[ "${output}" == *"阈值"* ]] || fail "应指出超过阈值：${output}"

echo "==> 零写盘计行在不可写 TMPDIR 下仍通过"
write_allowlist ""
output="$(TMPDIR="${tmp_dir}/nonexistent-readonly-tmp" run_gate "${small_file}")" || fail "不可写 TMPDIR 下应通过：${output}"
[[ "${output}" == *"[ok]"* ]] || fail "--files 通过时应输出 [ok] 逐文件行数：${output}"
[[ "${output}" == *"${small_file}"* ]] || fail "--files 输出缺少文件路径：${output}"
[[ "${output}" == *"/ 500 lines"* ]] || fail "--files 输出缺少阈值说明：${output}"

echo "==> 语法错误导致 rustfmt 失败时不静默退回原文行数"
broken="${tmp_dir}/broken.rs"
printf 'fn broken(\n' >"${broken}"
if output="$(run_gate "${broken}")"; then
  fail "rustfmt 失败时不应退回原文行数并放行：${output}"
fi

echo "==> --from HEAD 遇工作区未提交 Rust 源码改动时输出空转告警，干净或非受管改动不告警"
rfs_git_repo="${tmp_dir}/rfs-git-repo"
empty_allowlist="${tmp_dir}/rfs-empty-allowlist.txt"
: >"${empty_allowlist}"
mkdir -p "${rfs_git_repo}/src-tauri/src"
printf 'pub fn init() {}\n' >"${rfs_git_repo}/src-tauri/src/lib.rs"
git -C "${rfs_git_repo}" init -q
git -C "${rfs_git_repo}" config user.email "redwhisk@example.test"
git -C "${rfs_git_repo}" config user.name "RedWhisk Test"
git -C "${rfs_git_repo}" add .
git -C "${rfs_git_repo}" -c commit.gpgsign=false commit -q -m "init"

out_clean="$(
  RFS_ROOT="${rfs_git_repo}" RFS_ALLOWLIST="${empty_allowlist}" \
    bash "${gate}" --from HEAD 2>&1
)" || fail "工作区干净时 --from HEAD 应退出 0：${out_clean}"
if [[ "${out_clean}" == *"[告警]"* ]]; then
  fail "工作区干净时 --from HEAD 不应告警：${out_clean}"
fi
if [[ "${out_clean}" == *"[ok]"* ]]; then
  fail "非 --files 模式无违规时不应刷屏输出 [ok]：${out_clean}"
fi

printf '# readme\n' >"${rfs_git_repo}/README.md"
out_non_rs="$(
  RFS_ROOT="${rfs_git_repo}" RFS_ALLOWLIST="${empty_allowlist}" \
    bash "${gate}" --from HEAD 2>&1
)" || fail "仅有非受管文件改动时 --from HEAD 应退出 0：${out_non_rs}"
if [[ "${out_non_rs}" == *"[告警]"* ]]; then
  fail "仅有非受管文件改动时 --from HEAD 不应告警：${out_non_rs}"
fi

printf 'pub fn extra() {}\n' >"${rfs_git_repo}/src-tauri/src/extra.rs"
out_dirty="$(
  RFS_ROOT="${rfs_git_repo}" RFS_ALLOWLIST="${empty_allowlist}" \
    bash "${gate}" --from HEAD 2>&1
)" || fail "工作区有未提交 Rust 改动时 --from HEAD 仍应退出 0 并告警：${out_dirty}"
[[ "${out_dirty}" == *"[告警]"* ]] || fail "未提交 Rust 改动跑 --from HEAD 应输出 [告警]：${out_dirty}"
[[ "${out_dirty}" == *"未检查未提交改动"* ]] || fail "缺少空转说明：${out_dirty}"
[[ "${out_dirty}" == *"bash scripts/check-rust-file-size.sh"* ]] || fail "缺少无 --from 指引：${out_dirty}"

echo "PASS: Rust 文件大小白名单棘轮行为符合预期"
