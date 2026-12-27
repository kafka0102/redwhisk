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

echo "==> 白名单含 HEAD 已跟踪文件时用单次 git ls-tree 批核放行且不触发 N+1 git log"
real_git="$(command -v git)"
spy_bin="${tmp_dir}/git-spy"
git_spy_log="${tmp_dir}/git-spy-calls.txt"
mkdir -p "${spy_bin}"
cat >"${spy_bin}/git" <<SH
#!/usr/bin/env bash
printf '%s\n' "\$*" >>"\${RFS_GIT_SPY_LOG}"
exec "${real_git}" "\$@"
SH
chmod +x "${spy_bin}/git"

allow_repo="${tmp_dir}/rfs-allowlist-batch-repo"
allow_batch_file="${tmp_dir}/rfs-batch-allowlist.txt"
mkdir -p "${allow_repo}/src-tauri/src"
for name in big_a.rs big_b.rs; do
  i=1
  : >"${allow_repo}/src-tauri/src/${name}"
  while [[ "${i}" -le 505 ]]; do
    printf 'pub fn f_%s() {}\n' "${i}" >>"${allow_repo}/src-tauri/src/${name}"
    i=$((i + 1))
  done
done
git -C "${allow_repo}" init -q
git -C "${allow_repo}" config user.email "redwhisk@example.test"
git -C "${allow_repo}" config user.name "RedWhisk Test"
git -C "${allow_repo}" add .
git -C "${allow_repo}" -c commit.gpgsign=false commit -q -m "init"

cat >"${allow_batch_file}" <<'TXT'
src-tauri/src/big_a.rs # 510 lines, baseline 2026-12-17
src-tauri/src/big_b.rs # 510 lines, baseline 2026-12-17
TXT

: >"${git_spy_log}"
out_head_tracked="$(
  RFS_ROOT="${allow_repo}" RFS_ALLOWLIST="${allow_batch_file}" \
    PATH="${spy_bin}:${PATH}" RFS_GIT_SPY_LOG="${git_spy_log}" \
    bash "${gate}" 2>&1
)" || fail "白名单仅含 HEAD 已跟踪文件时应放行：${out_head_tracked}"
grep -Fq -- 'ls-tree -r --name-only HEAD' "${git_spy_log}" ||
  fail "白名单校核应执行一次 git ls-tree -r --name-only HEAD：$(cat "${git_spy_log}")"
if grep -Fq -- 'log -1' "${git_spy_log}"; then
  fail "白名单已跟踪文件命中 HEAD 后不应再回退调用 git log -1：$(cat "${git_spy_log}")"
fi

echo "==> 白名单含未跟踪新文件时拦截且已跟踪文件仍不回退 git log"
i=1
: >"${allow_repo}/src-tauri/src/new_untracked.rs"
while [[ "${i}" -le 505 ]]; do
  printf 'pub fn u_%s() {}\n' "${i}" >>"${allow_repo}/src-tauri/src/new_untracked.rs"
  i=$((i + 1))
done
printf '%s\n' 'src-tauri/src/new_untracked.rs # 510 lines, baseline 2026-12-17' >>"${allow_batch_file}"

: >"${git_spy_log}"
if out_untracked_allow="$(
  RFS_ROOT="${allow_repo}" RFS_ALLOWLIST="${allow_batch_file}" \
    PATH="${spy_bin}:${PATH}" RFS_GIT_SPY_LOG="${git_spy_log}" \
    bash "${gate}" 2>&1
)"; then
  fail "白名单含未跟踪新文件时应拦截：${out_untracked_allow}"
fi
[[ "${out_untracked_allow}" == *"白名单包含新建文件 src-tauri/src/new_untracked.rs"* ]] ||
  fail "缺少未跟踪新文件拦截提示：${out_untracked_allow}"
if grep -Fq -- 'big_a.rs' <(grep 'log -1' "${git_spy_log}" || true) \
   || grep -Fq -- 'big_b.rs' <(grep 'log -1' "${git_spy_log}" || true); then
  fail "已跟踪白名单文件命中 HEAD 后不应进入 git log -1 回退：$(cat "${git_spy_log}")"
fi
grep -Fq -- 'new_untracked.rs' <(grep 'log -1' "${git_spy_log}" || true) ||
  fail "未命中 HEAD 的条目应回退 git log -1 确认：$(cat "${git_spy_log}")"

echo "==> 无 HEAD 仓库（仅 git init 未 commit）下回退 git log -1 仍拦截未提交白名单新文件"
no_head_repo="${tmp_dir}/rfs-no-head-repo"
no_head_allowlist="${tmp_dir}/rfs-no-head-allowlist.txt"
mkdir -p "${no_head_repo}/src-tauri/src"
git -C "${no_head_repo}" init -q
printf 'pub fn unborn() {}\n' >"${no_head_repo}/src-tauri/src/unborn.rs"
printf '%s\n' 'src-tauri/src/unborn.rs # 510 lines, baseline 2026-12-17' >"${no_head_allowlist}"

if out_no_head="$(
  RFS_ROOT="${no_head_repo}" RFS_ALLOWLIST="${no_head_allowlist}" \
    bash "${gate}" 2>&1
)"; then
  fail "无 HEAD 仓库白名单含未提交新文件时应拦截：${out_no_head}"
fi
[[ "${out_no_head}" == *"白名单包含新建文件 src-tauri/src/unborn.rs"* ]] ||
  fail "无 HEAD 仓库缺少白名单新文件拦截提示：${out_no_head}"

echo "==> 达 88% 预警线（常规 440/500）输出 [near-limit] 且退出码 0"
near_limit="${tmp_dir}/near_limit.rs"
{
  i=1
  while [[ "$i" -le 450 ]]; do
    printf 'pub const C_%s: i32 = %s;\n' "$i" "$i"
    i=$((i + 1))
  done
} >"${near_limit}"
write_allowlist ""
out_near="$(run_gate "${near_limit}")" || fail "450 行文件应退出 0：${out_near}"
[[ "${out_near}" == *"[near-limit]"* ]] || fail "450 行文件应输出 [near-limit]：${out_near}"
[[ "${out_near}" == *"距阈值仅剩 50 行"* ]] || fail "缺少剩余行数说明：${out_near}"

echo "==> --cached 按暂存 blob 计行：忽略未暂存/未跟踪超限文件，拦截已暂存超限文件，无暂存 Rust 改动不报空转告警"
cached_repo="${tmp_dir}/rfs-cached-repo"
cached_allowlist="${tmp_dir}/rfs-cached-allowlist.txt"
: >"${cached_allowlist}"
mkdir -p "${cached_repo}/src-tauri/src"
printf 'pub fn base() {}\n' >"${cached_repo}/src-tauri/src/lib.rs"
git -C "${cached_repo}" init -q
git -C "${cached_repo}" config user.email "redwhisk@example.test"
git -C "${cached_repo}" config user.name "RedWhisk Test"
git -C "${cached_repo}" add .
git -C "${cached_repo}" -c commit.gpgsign=false commit -q -m "init"

# 未暂存的 README 改动 + 未跟踪/未暂存的超限 .rs 文件 -> --cached 应安静通过且无 [告警]
printf 'pub fn untracked() {}\n' >"${cached_repo}/src-tauri/src/untracked_big.rs"
i=1
while [[ "${i}" -le 505 ]]; do
  printf 'pub fn u_%s() {}\n' "${i}" >>"${cached_repo}/src-tauri/src/untracked_big.rs"
  printf 'pub fn w_%s() {}\n' "${i}" >>"${cached_repo}/src-tauri/src/lib.rs"
  i=$((i + 1))
done
printf '# note\n' >"${cached_repo}/README.md"
git -C "${cached_repo}" add README.md

out_cached_clean="$(
  RFS_ROOT="${cached_repo}" RFS_ALLOWLIST="${cached_allowlist}" \
    bash "${gate}" --cached 2>&1
)" || fail "--cached 应忽略未暂存/未跟踪超限文件：${out_cached_clean}"
if [[ "${out_cached_clean}" == *"[告警]"* || "${out_cached_clean}" == *"untracked_big.rs"* || "${out_cached_clean}" == *"lib.rs"* ]]; then
  fail "--cached 不应告警或扫描未暂存/未跟踪 Rust 文件：${out_cached_clean}"
fi

# 已暂存超限文件，即使工作区已回改至 1 行，--cached 仍须按暂存 blob 拦截
git -C "${cached_repo}" add src-tauri/src/lib.rs
printf 'pub fn shrunk_unstaged() {}\n' >"${cached_repo}/src-tauri/src/lib.rs"
if out_cached_over="$(
  RFS_ROOT="${cached_repo}" RFS_ALLOWLIST="${cached_allowlist}" \
    bash "${gate}" --cached 2>&1
)"; then
  fail "--cached 应按暂存 blob 拦截超限 lib.rs：${out_cached_over}"
fi
[[ "${out_cached_over}" == *"src-tauri/src/lib.rs"* && "${out_cached_over}" == *"阈值"* ]] ||
  fail "--cached 超限报错缺少路径或阈值：${out_cached_over}"

echo "PASS: Rust 文件大小白名单棘轮行为符合预期"
