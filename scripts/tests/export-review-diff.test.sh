#!/usr/bin/env bash
# 契约测试：export-review-diff.sh 导出已跟踪修改 + 未跟踪新文件，跳过 .scratch/，支持 --with-callers 且不改 git index。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
script="${repo_root}/scripts/export-review-diff.sh"
tmp_dir="$(mktemp -d)"
cleanup() {
  chmod -R u+w "${tmp_dir}" 2>/dev/null || true
  rm -rf "${tmp_dir}"
}
trap cleanup EXIT

sample="${tmp_dir}/repo"
mkdir -p "${sample}/src/shared/commands/__parity__" "${sample}/src-tauri/src" "${sample}/.scratch/notes"
git -C "${sample}" init -q
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"
printf '%s\n' "export const helper = () => 1;" >"${sample}/src/helper.ts"
printf '%s\n' 'import { helper } from "./helper"; export const useHelper = () => helper();' >"${sample}/src/consumer.ts"
printf '%s\n' "pub fn rust_fn() -> i32 { 1 }" >"${sample}/src-tauri/src/foo_helper.rs"
printf '%s\n' "use super::foo_helper; pub fn call() -> i32 { foo_helper::rust_fn() }" >"${sample}/src-tauri/src/foo_caller.rs"
printf '%s\n' "v1" >"${sample}/src/tracked.txt"
printf '%s\n%s\n' "deleted-line-1" "deleted-line-2" >"${sample}/src/legacy.ts"
printf '%s\n' '{"structs":{}}' >"${sample}/src/shared/commands/__parity__/rust-dto-signatures.json"
git -C "${sample}" add src/helper.ts src/consumer.ts src-tauri/src/foo_helper.rs src-tauri/src/foo_caller.rs src/tracked.txt src/legacy.ts src/shared/commands/__parity__/rust-dto-signatures.json
git -C "${sample}" commit -q -m "init"

printf '%s\n' "export const helper = () => 2;" >"${sample}/src/helper.ts"
printf '%s\n' "pub fn rust_fn() -> i32 { 2 }" >"${sample}/src-tauri/src/foo_helper.rs"
printf '%s\n' "v2" >"${sample}/src/tracked.txt"
rm -f "${sample}/src/legacy.ts"
printf '%s\n' '{"structs":{"Demo":{}}}' >"${sample}/src/shared/commands/__parity__/rust-dto-signatures.json"
printf '%s\n' "new-line" >"${sample}/src/untracked.txt"
printf '%s\n' "secret-scratch" >"${sample}/.scratch/notes/draft.md"

status_before="$(git -C "${sample}" status --short)"
out_file="${tmp_dir}/out/review.diff"
out_callers="${tmp_dir}/out/review-callers.diff"
REVIEW_DIFF_ROOT="${sample}" bash "${script}" "${out_file}"
REVIEW_DIFF_ROOT="${sample}" bash "${script}" --with-callers "${out_callers}"
status_after="$(git -C "${sample}" status --short)"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

[[ "${status_before}" == "${status_after}" ]] ||
  fail "脚本不应改变工作区或暂存区状态"
grep -Fq 'src/tracked.txt' "${out_file}" ||
  fail "缺少已跟踪文件修改"
grep -Fq 'src/untracked.txt' "${out_file}" ||
  fail "缺少未跟踪新文件"
grep -Fq '+new-line' "${out_file}" ||
  fail "缺少未跟踪新文件内容"
if grep -Fq '.scratch/notes/draft.md' "${out_file}"; then
  fail "不应包含 .scratch/ 下未跟踪文件"
fi
if grep -Fq '# Review Index' "${out_file}"; then
  fail "默认模式不应输出 Review Index"
fi

grep -Fq '# Review Index' "${out_callers}" ||
  fail "--with-callers 缺少 Review Index"
grep -Fq '#   - src/helper.ts' "${out_callers}" ||
  fail "--with-callers 缺少改动文件列表"
grep -Fq '# Direct callers:' "${out_callers}" ||
  fail "--with-callers 缺少 Direct callers 小节"
grep -Fq '#   - src/consumer.ts' "${out_callers}" ||
  fail "--with-callers 未列出直接调用方 src/consumer.ts"
grep -Fq '#   - src-tauri/src/foo_caller.rs' "${out_callers}" ||
  fail "--with-callers 未列出 Rust 直接调用方 src-tauri/src/foo_caller.rs"

helper_line_info="$(grep -E '^#   - src/helper\.ts \(diff L[0-9]+-L[0-9]+, src L[0-9]+(-L[0-9]+)?, \+[0-9]+/-[0-9]+\)$' "${out_callers}" || true)"
[[ -n "${helper_line_info}" ]] ||
  fail "--with-callers 未输出带 diff 与 src 双行号范围的 Changed files 索引: $(head -n 20 "${out_callers}")"
helper_start_line="$(printf '%s\n' "${helper_line_info}" | sed -E 's/.*\(diff L([0-9]+)-L[0-9]+,.*/\1/')"
actual_header_at_start="$(sed -n "${helper_start_line}p" "${out_callers}")"
[[ "${actual_header_at_start}" == "diff --git a/src/helper.ts b/src/helper.ts" ]] ||
  fail "第 ${helper_start_line} 行应为 diff --git a/src/helper.ts b/src/helper.ts，实际为: ${actual_header_at_start}"

out_index_only="${tmp_dir}/out/review-index-only.txt"
REVIEW_DIFF_ROOT="${sample}" bash "${script}" --index-only "${out_index_only}"
grep -Fq '#   - src/helper.ts (src L1, +1/-1)' "${out_index_only}" ||
  fail "--index-only 应输出精确 src L1 区间与增删计数: $(cat "${out_index_only}")"
if grep -Fq 'diff --git' "${out_index_only}"; then
  fail "--index-only 不应包含 diff --git 正文"
fi

if grep -Fq -- '-deleted-line-1' "${out_callers}"; then
  fail "默认应省略已删除文件正文，避免评审 diff 噪声"
fi
grep -Fq '#   - src/legacy.ts (deleted, -2 lines, body omitted)' "${out_callers}" ||
  fail "--with-callers 应在索引中标注已删除文件摘要"
if grep -Fq '"Demo"' "${out_callers}"; then
  fail "默认应省略纯生成快照 rust-dto-signatures.json 正文"
fi
grep -Fq '#   - src/shared/commands/__parity__/rust-dto-signatures.json (generated snapshot, body omitted)' "${out_callers}" ||
  fail "--with-callers 应在索引中标注生成快照已省略"

out_with_deleted="${tmp_dir}/out/review-with-deleted.diff"
REVIEW_DIFF_ROOT="${sample}" bash "${script}" --include-deleted-body "${out_with_deleted}"
grep -Fq -- '-deleted-line-1' "${out_with_deleted}" ||
  fail "--include-deleted-body 应包含已删除文件正文"

echo "==> --base 支持非 HEAD 基线且不改变工作区状态"
printf '%s\n' "committed-in-second" >"${sample}/src/committed-only.txt"
git -C "${sample}" add src/committed-only.txt
git -C "${sample}" commit -q -m "second"
printf '%s\n' "unstaged-after-second" >"${sample}/src/tracked.txt"

status_before_base="$(git -C "${sample}" status --short)"
out_base_1="${tmp_dir}/out/review-base-1.diff"
out_base_2="${tmp_dir}/out/review-base-2.diff"
REVIEW_DIFF_ROOT="${sample}" bash "${script}" --base HEAD~1 "${out_base_1}"
REVIEW_DIFF_ROOT="${sample}" bash "${script}" --base=HEAD~1 --with-callers "${out_base_2}"
status_after_base="$(git -C "${sample}" status --short)"
[[ "${status_before_base}" == "${status_after_base}" ]] ||
  fail "--base 模式不应改变工作区或暂存区状态"
grep -Fq 'src/committed-only.txt' "${out_base_1}" ||
  fail "--base HEAD~1 应包含第二次提交新增的文件"
grep -Fq 'src/tracked.txt' "${out_base_1}" ||
  fail "--base HEAD~1 应包含工作区未提交修改"
grep -Fq 'src/untracked.txt' "${out_base_1}" ||
  fail "--base HEAD~1 应包含未跟踪新文件"
grep -Fq '#   - src/committed-only.txt' "${out_base_2}" ||
  fail "--base=HEAD~1 --with-callers 索引缺少提交文件"

set +e
REVIEW_DIFF_ROOT="${sample}" bash "${script}" --base >/dev/null 2>&1
rc_missing_base=$?
set -e
[[ "${rc_missing_base}" == "2" ]] || fail "缺少 --base 参数值应退出 2，实际为 ${rc_missing_base}"

echo "==> 只读 TMPDIR 下 --with-callers / --index-only 不依赖临时文件且输出完整"
if grep -Fq 'mktemp' "${script}"; then
  fail "export-review-diff.sh 不应包含 mktemp 调用"
fi
ro_tmp="${tmp_dir}/ro-tmp"
mkdir -p "${ro_tmp}"
chmod 500 "${ro_tmp}"

ro_callers_out="$(TMPDIR="${ro_tmp}" REVIEW_DIFF_ROOT="${sample}" bash "${script}" --with-callers)"
printf '%s\n' "${ro_callers_out}" | grep -Fq '# Review Index' ||
  fail "只读 TMPDIR 下 --with-callers 缺少 Review Index"
printf '%s\n' "${ro_callers_out}" | grep -Fq '# Direct callers:' ||
  fail "只读 TMPDIR 下 --with-callers 缺少 Direct callers"
printf '%s\n' "${ro_callers_out}" | grep -Fq 'diff --git' ||
  fail "只读 TMPDIR 下 --with-callers 缺少 diff 正文"

ro_index_out="$(TMPDIR="${ro_tmp}" REVIEW_DIFF_ROOT="${sample}" bash "${script}" --index-only)"
printf '%s\n' "${ro_index_out}" | grep -Fq '# Review Index' ||
  fail "只读 TMPDIR 下 --index-only 缺少 Review Index"
if printf '%s\n' "${ro_index_out}" | grep -Fq 'diff --git'; then
  fail "只读 TMPDIR 下 --index-only 不应包含 diff --git 正文"
fi

ro_base_out="$(TMPDIR="${ro_tmp}" REVIEW_DIFF_ROOT="${sample}" bash "${script}" --base=HEAD~1 --with-callers)"
printf '%s\n' "${ro_base_out}" | grep -Fq '# Review Index' ||
  fail "只读 TMPDIR 下 --base=HEAD~1 --with-callers 缺少 Review Index"
printf '%s\n' "${ro_base_out}" | grep -Fq '#   - src/consumer.ts' ||
  fail "只读 TMPDIR 下 --base=HEAD~1 --with-callers 缺少直接调用方 src/consumer.ts"
printf '%s\n' "${ro_base_out}" | grep -Fq '#   - src/committed-only.txt' ||
  fail "只读 TMPDIR 下 --base=HEAD~1 --with-callers 缺少提交文件 src/committed-only.txt"
printf '%s\n' "${ro_base_out}" | grep -Fq 'diff --git a/src/tracked.txt b/src/tracked.txt' ||
  fail "只读 TMPDIR 下 --base=HEAD~1 --with-callers 缺少 diff 正文"
echo "==> Rust Direct callers 按模块路径收敛，不误匹配 std::sync 或其他目录同名模块"
rust_scope_repo="${tmp_dir}/rust-scope-repo"
mkdir -p \
  "${rust_scope_repo}/src-tauri/src/features/issue/github_issue_mirror/behavior" \
  "${rust_scope_repo}/src-tauri/src/features/other" \
  "${rust_scope_repo}/src-tauri/src/features/pr" \
  "${rust_scope_repo}/src-tauri/src/types" \
  "${rust_scope_repo}/src-tauri/src/db" \
  "${rust_scope_repo}/src-tauri/src/agent"
git -C "${rust_scope_repo}" init -q
git -C "${rust_scope_repo}" config user.email "redwhisk@example.test"
git -C "${rust_scope_repo}" config user.name "RedWhisk Test"
printf '%s\n' "pub fn run() {}" >"${rust_scope_repo}/src-tauri/src/features/issue/github_issue_mirror/sync.rs"
printf '%s\n' "pub mod sync;" >"${rust_scope_repo}/src-tauri/src/features/issue/github_issue_mirror/mod.rs"
printf '%s\n' "use super::sync::run; pub fn f() { run(); }" >"${rust_scope_repo}/src-tauri/src/features/issue/github_issue_mirror/fetch.rs"
printf '%s\n' "use super::super::sync::run; pub fn b() { run(); }" >"${rust_scope_repo}/src-tauri/src/features/issue/github_issue_mirror/behavior/failure.rs"
printf '%s\n' "use crate::features::issue::github_issue_mirror::sync::run; pub fn c() { run(); }" >"${rust_scope_repo}/src-tauri/src/features/issue/commands.rs"
printf '%s\n' "pub fn boot() { features::issue::github_issue_mirror::sync::run(); }" >"${rust_scope_repo}/src-tauri/src/lib.rs"
printf '%s\n' "pub struct Issue;" >"${rust_scope_repo}/src-tauri/src/types/issue.rs"
printf '%s\n' "use crate::types::issue::Issue; pub fn get() -> Issue { Issue }" >"${rust_scope_repo}/src-tauri/src/db/issue_repo.rs"
printf '%s\n' "use std::sync::Mutex; pub fn m() { let _ = Mutex::new(1); }" >"${rust_scope_repo}/src-tauri/src/agent/std_sync_user.rs"
printf '%s\n' "pub mod sync;" >"${rust_scope_repo}/src-tauri/src/features/other/mod.rs"
printf '%s\n' "use super::sync; pub fn a() {} use crate::features::other::sync as _; pub fn b() {}" >"${rust_scope_repo}/src-tauri/src/features/other/consumer.rs"
printf '%s\n' "use crate::features::issue::something; pub fn p() {}" >"${rust_scope_repo}/src-tauri/src/features/pr/pr.rs"
git -C "${rust_scope_repo}" add .
git -C "${rust_scope_repo}" commit -q -m "init"

printf '%s\n' "pub fn run() { /* changed */ }" >"${rust_scope_repo}/src-tauri/src/features/issue/github_issue_mirror/sync.rs"
printf '%s\n' "pub struct Issue { pub id: i64 }" >"${rust_scope_repo}/src-tauri/src/types/issue.rs"

rust_scope_out="${tmp_dir}/out/rust-scope.txt"
REVIEW_DIFF_ROOT="${rust_scope_repo}" bash "${script}" --index-only "${rust_scope_out}"

for expected_caller in \
  "src-tauri/src/features/issue/github_issue_mirror/mod.rs" \
  "src-tauri/src/features/issue/github_issue_mirror/fetch.rs" \
  "src-tauri/src/features/issue/github_issue_mirror/behavior/failure.rs" \
  "src-tauri/src/features/issue/commands.rs" \
  "src-tauri/src/lib.rs" \
  "src-tauri/src/db/issue_repo.rs"
do
  grep -Fq "#   - ${expected_caller}" "${rust_scope_out}" ||
    fail "Direct callers 漏列真实调用方 ${expected_caller}: $(cat "${rust_scope_out}")"
done

for unexpected_caller in \
  "src-tauri/src/agent/std_sync_user.rs" \
  "src-tauri/src/features/other/mod.rs" \
  "src-tauri/src/features/other/consumer.rs" \
  "src-tauri/src/features/pr/pr.rs"
do
  if grep -Fq "#   - ${unexpected_caller}" "${rust_scope_out}"; then
    fail "Direct callers 不应误报无关模块 ${unexpected_caller}: $(cat "${rust_scope_out}")"
  fi
done

echo "==> Rust 与 TS 跨目录同名模块按路径消歧，且支持调用方上限折叠与行号精确"
drepo="${tmp_dir}/disambig-repo"
mkdir -p "${drepo}/src-tauri/src/alpha" "${drepo}/src-tauri/src/beta" \
  "${drepo}/src/mod-a" "${drepo}/src/mod-b" "${drepo}/src/mod-c"
git -C "${drepo}" init -q
git -C "${drepo}" config user.email "redwhisk@example.test"
git -C "${drepo}" config user.name "RedWhisk Test"
printf '%s\n' "pub fn a() -> i32 { 1 }" >"${drepo}/src-tauri/src/alpha/session.rs"
printf '%s\n' "pub mod session;" >"${drepo}/src-tauri/src/alpha/mod.rs"
printf '%s\n' "use crate::alpha::session; pub fn f() -> i32 { session::a() }" >"${drepo}/src-tauri/src/alpha_consumer.rs"
printf '%s\n' "pub fn b() -> i32 { 1 }" >"${drepo}/src-tauri/src/beta/session.rs"
printf '%s\n' "pub mod session;" >"${drepo}/src-tauri/src/beta/mod.rs"
printf '%s\n' "use super::session; pub fn g() -> i32 { session::b() }" >"${drepo}/src-tauri/src/beta/other.rs"
printf '%s\n' "export type A = string;" >"${drepo}/src/mod-a/types.ts"
printf '%s\n' 'import type { A } from "./types"; export const a: A = "1";' >"${drepo}/src/mod-a/use-a.ts"
printf '%s\n' 'import type { A } from "@/mod-a/types"; export const aa: A = "2";' >"${drepo}/src/mod-c/alias-a.ts"
printf '%s\n' "export type B = string;" >"${drepo}/src/mod-b/types.ts"
printf '%s\n' 'import type { B } from "./types"; export const b: B = "1";' >"${drepo}/src/mod-b/use-b.ts"
git -C "${drepo}" add -A
git -C "${drepo}" commit -q -m "init"

printf '%s\n' "pub fn a() -> i32 { 2 }" >"${drepo}/src-tauri/src/alpha/session.rs"
printf '%s\n' "export type A = number;" >"${drepo}/src/mod-a/types.ts"

disambig_index="${tmp_dir}/out/disambig-index.txt"
REVIEW_DIFF_ROOT="${drepo}" bash "${script}" --index-only "${disambig_index}"
for expected in \
  '#   - src-tauri/src/alpha/mod.rs' \
  '#   - src-tauri/src/alpha_consumer.rs' \
  '#   - src/mod-a/use-a.ts' \
  '#   - src/mod-c/alias-a.ts'
do
  grep -Fq "${expected}" "${disambig_index}" ||
    fail "跨目录消歧遗漏直接调用方 ${expected}: $(cat "${disambig_index}")"
done
for unexpected in \
  '#   - src-tauri/src/beta/mod.rs' \
  '#   - src-tauri/src/beta/other.rs' \
  '#   - src/mod-b/use-b.ts'
do
  if grep -Fq "${unexpected}" "${disambig_index}"; then
    fail "跨目录同名假阳性未过滤 ${unexpected}: $(cat "${disambig_index}")"
  fi
done

printf '%s\n' 'import type { A } from "./mod-a/types"; export const t = 1;' >"${drepo}/src/a_first.test.ts"
git -C "${drepo}" add src/a_first.test.ts
git -C "${drepo}" commit -q -m "add test caller"
capped_out="${tmp_dir}/out/capped-callers.diff"
REVIEW_MAX_CALLERS=2 REVIEW_DIFF_ROOT="${drepo}" bash "${script}" --with-callers "${capped_out}"
if grep -Fq '#   - src/a_first.test.ts' "${capped_out}"; then
  fail "上限折叠时应优先保留生产调用方而非 test 调用方: $(head -n 20 "${capped_out}")"
fi
grep -Fq '#   ... (omitted 3 more direct callers: 2 prod, 1 test; set REVIEW_MAX_CALLERS=0 for full list)' "${capped_out}" ||
  fail "上限折叠摘要行不匹配: $(head -n 20 "${capped_out}")"
types_line_info="$(grep -E '^#   - src/mod-a/types\.ts \(diff L[0-9]+-L[0-9]+,' "${capped_out}" || true)"
[[ -n "${types_line_info}" ]] ||
  fail "折叠输出缺少 src/mod-a/types.ts 行号索引"
types_start="$(printf '%s\n' "${types_line_info}" | sed -E 's/.*\(diff L([0-9]+)-L[0-9]+,.*/\1/')"
types_actual="$(sed -n "${types_start}p" "${capped_out}")"
[[ "${types_actual}" == "diff --git a/src/mod-a/types.ts b/src/mod-a/types.ts" ]] ||
  fail "上限折叠后第 ${types_start} 行偏移，实际为: ${types_actual}"

uncapped_out="${tmp_dir}/out/uncapped-callers.txt"
REVIEW_MAX_CALLERS=0 REVIEW_DIFF_ROOT="${drepo}" bash "${script}" --index-only "${uncapped_out}"
grep -Fq '#   - src/a_first.test.ts' "${uncapped_out}" ||
  fail "REVIEW_MAX_CALLERS=0 应输出全量含 test 调用方"
if grep -Fq 'omitted ' "${uncapped_out}"; then
  fail "REVIEW_MAX_CALLERS=0 不应出现折叠摘要"
fi
if grep -Fq 'Added optional props / defaults' "${uncapped_out}"; then
  fail "无新增可选 prop 或默认值时不应输出该区块: $(cat "${uncapped_out}")"
fi

echo "==> 新增 TS/TSX 可选 prop 与参数默认值进入清单，且 --with-callers 行号不偏移"
cat >"${drepo}/src/mod-a/widget.tsx" <<'TSX'
export function Widget({
  title,
  subtitle,
  compact = false,
}: {
  title: string;
  subtitle?: string;
  compact?: boolean;
}) {
  return `${title}${subtitle ?? ""}${String(compact)}`;
}
TSX
opt_diff_out="${tmp_dir}/out/opt-props.diff"
REVIEW_DIFF_ROOT="${drepo}" bash "${script}" --with-callers "${opt_diff_out}"
grep -Fq '# Added optional props / defaults (check delete-to-fail tests):' "${opt_diff_out}" ||
  fail "缺少新增可选 prop/默认值索引标题: $(head -n 30 "${opt_diff_out}")"
grep -Fq '#   - src/mod-a/widget.tsx:4: compact = false,' "${opt_diff_out}" ||
  fail "缺少参数默认值 compact = false 条目: $(head -n 30 "${opt_diff_out}")"
grep -Fq '#   - src/mod-a/widget.tsx:7: subtitle?: string;' "${opt_diff_out}" ||
  fail "缺少可选 prop subtitle?: string 条目: $(head -n 30 "${opt_diff_out}")"
widget_line_info="$(grep -E '^#   - src/mod-a/widget\.tsx \(diff L[0-9]+-L[0-9]+,' "${opt_diff_out}" || true)"
[[ -n "${widget_line_info}" ]] ||
  fail "缺少 widget.tsx diff 行号索引: $(head -n 30 "${opt_diff_out}")"
widget_start="$(printf '%s\n' "${widget_line_info}" | sed -E 's/.*\(diff L([0-9]+)-L[0-9]+,.*/\1/')"
widget_actual="$(sed -n "${widget_start}p" "${opt_diff_out}")"
[[ "${widget_actual}" == "diff --git a/src/mod-a/widget.tsx b/src/mod-a/widget.tsx" ]] ||
  fail "新增可选 prop 区块后第 ${widget_start} 行偏移，实际为: ${widget_actual}"

echo "==> 非法 --base 引用报错退出 2，输出当前 40 位 HEAD SHA 与 --base HEAD 提示，且不创建输出文件"
drepo_head="$(git -C "${drepo}" rev-parse HEAD)"
bad_out_file="${tmp_dir}/out/should-not-exist.diff"
set +e
bad_base_idx_err="$(REVIEW_DIFF_ROOT="${drepo}" bash "${script}" --base deadbeef0000 --index-only 2>&1 >/dev/null)"
bad_base_idx_rc=$?
bad_base_file_err="$(REVIEW_DIFF_ROOT="${drepo}" bash "${script}" --base deadbeef0000 "${bad_out_file}" 2>&1 >/dev/null)"
bad_base_file_rc=$?
set -e
[[ "${bad_base_idx_rc}" == "2" && "${bad_base_file_rc}" == "2" ]] ||
  fail "非法 --base 应退出 2（idx=${bad_base_idx_rc}, file=${bad_base_file_rc}）"
[[ "${bad_base_idx_err}" == *"${drepo_head}"* && "${bad_base_idx_err}" == *"审查未提交改动请传 --base HEAD"* ]] ||
  fail "非法 --base --index-only 报错缺少 HEAD SHA 或提示：${bad_base_idx_err}"
[[ "${bad_base_file_err}" == *"${drepo_head}"* && "${bad_base_file_err}" == *"审查未提交改动请传 --base HEAD"* ]] ||
  fail "非法 --base out-path 报错缺少 HEAD SHA 或提示：${bad_base_file_err}"
[[ ! -e "${bad_out_file}" ]] ||
  fail "非法 --base 时不应创建空输出文件 ${bad_out_file}"

echo "PASS: export review diff"
