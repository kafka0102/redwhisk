#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../.." && pwd)"
hook="${repo_root}/scripts/hooks/commit-msg"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

run_hook() {
  local name="$1"
  local content="$2"
  local file="${tmp_dir}/${name}.msg"
  printf '%s' "${content}" >"${file}"
  bash "${hook}" "${file}"
}

echo "==> 合法中文标题 + Refs trailer 通过"
run_hook valid $'feat: 补齐小队状态通知\n\n补充说明。\n\nRefs: #660\n' || fail "合法提交应通过"

echo "==> Git 自动 Merge / Revert 标题放行"
run_hook merge $'Merge branch '\''main'\'' into issue-660\n' || fail "Merge 标题应放行"
run_hook revert $'Revert "feat: 某功能"\n\nThis reverts commit abc123.\n' || fail "Revert 标题应放行"

echo "==> 正文行内反引号提及单个 \\n 放行"
run_hook single_escape $'fix: 避免行内转义误伤\n\n说明：将 `\\n` 替换为换行符。\n\nRefs: #660\n' ||
  fail "行内单个 \\n 应放行"

echo "==> 忽略 # 注释行与 scissor 线后的内容"
run_hook comments $'# 注释包含 \\n\\nRefs: #1\nfix: 忽略注释行\n# ------------------------ >8 ------------------------\nfeat(bad): scissor 后忽略\n\\n\\nRefs: #2\n' ||
  fail "注释与 scissor 后内容应被忽略"

echo "==> 带 scope 标题应拒绝"
if run_hook scope $'feat(ui): 不允许 scope\n' >/dev/null 2>&1; then
  fail "带 scope 标题应被拒绝"
fi

echo "==> 非法 type 应拒绝"
if run_hook bad_type $'update: 不允许的 type\n' >/dev/null 2>&1; then
  fail "非法 type 应被拒绝"
fi

echo "==> 冒号后空描述应拒绝"
if run_hook empty_desc $'fix:   \n' >/dev/null 2>&1; then
  fail "冒号后空描述应被拒绝"
fi

echo "==> 空消息应拒绝"
if run_hook empty $'\n# 仅注释\n' >/dev/null 2>&1; then
  fail "空提交信息应被拒绝"
fi

echo "==> 正文含字面 \\n\\n 应拒绝"
if run_hook literal_nn 'feat: 标题'$'\n\n''正文\n\nRefs: #660'$'\n' >/dev/null 2>&1; then
  fail "字面 \\n\\n 应被拒绝"
fi

echo "==> 正文含字面 \\nRefs: 应拒绝"
if run_hook literal_refs 'feat: 标题'$'\n\n''正文\nRefs: #660'$'\n' >/dev/null 2>&1; then
  fail "字面 \\nRefs: 应被拒绝"
fi

echo "commit-msg hook 测试全部通过。"
