#!/usr/bin/env bash
# 契约测试：export-review-diff.sh 导出已跟踪修改 + 未跟踪新文件，跳过 .scratch/，且不改 git index。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
script="${repo_root}/scripts/export-review-diff.sh"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

sample="${tmp_dir}/repo"
mkdir -p "${sample}/src" "${sample}/.scratch/notes"
git -C "${sample}" init -q
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"
printf '%s\n' "v1" >"${sample}/src/tracked.txt"
git -C "${sample}" add src/tracked.txt
git -C "${sample}" commit -q -m "init"

printf '%s\n' "v2" >"${sample}/src/tracked.txt"
printf '%s\n' "new-line" >"${sample}/src/untracked.txt"
printf '%s\n' "secret-scratch" >"${sample}/.scratch/notes/draft.md"

status_before="$(git -C "${sample}" status --short)"
out_file="${tmp_dir}/out/review.diff"
REVIEW_DIFF_ROOT="${sample}" bash "${script}" "${out_file}"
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

echo "PASS: export review diff"
