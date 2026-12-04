#!/usr/bin/env bash
# 契约测试：Rust 门禁只有一个入口，并且 PR 工作流调用它。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
wrapper="${repo_root}/scripts/check-rust-gates.sh"
workflow="${repo_root}/.github/workflows/release.yml"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

help_text="$(bash "${wrapper}" --help)"
expected=(
  check-rustfmt.sh
  check-rust-file-size.sh
  check-rust-compile.sh
  check-rust-user-strings.sh
  check-rust-warning-allows.sh
  check-rust-command-failure-tests.sh
  check-rust-event-emit.sh
  check-rust-command-reasons.sh
  check-rust-reason-locales.sh
  check-rust-command-dto.sh
  check-migration-schema.sh
  check-rust-dto-parity.sh
)

cursor=0
for script in "${expected[@]}"; do
  [[ "${help_text}" == *"${script}"* ]] || fail "--help 缺少 ${script}"
  position="$(printf '%s\n' "${help_text}" | awk -v name="${script}" 'index($0, name) { print NR; exit }')"
  [[ -n "${position}" ]] || fail "找不到 ${script} 的位置"
  if (( position <= cursor )); then
    fail "${script} 的顺序早于前一项"
  fi
  cursor="${position}"
done

echo "==> 未知参数失败"
if bash "${wrapper}" --nope >/dev/null 2>&1; then
  fail "未知参数应失败"
fi

echo "==> 空 --from 失败"
if bash "${wrapper}" --from >/dev/null 2>&1; then
  fail "缺少 ref 的 --from 应失败"
fi

echo "==> PR 工作流调用单一入口"
if ! grep -Fq 'bash scripts/check-rust-gates.sh --from' "${workflow}"; then
  fail "release.yml 未调用 check-rust-gates.sh --from"
fi

echo "PASS: Rust 门禁入口覆盖 12 项且 PR 工作流调用它"
