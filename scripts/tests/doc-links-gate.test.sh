#!/usr/bin/env bash
# 契约测试：check-doc-links.mjs 拦截失效 Markdown 相对链接，忽略代码块/行内代码/外链，支持 --cached。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
gate="${repo_root}/scripts/check-doc-links.mjs"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

sample="${tmp_dir}/repo"
mkdir -p "${sample}/docs/sub"
git -C "${sample}" init -q
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"

printf '# Exists\n' >"${sample}/docs/sub/target.md"
cat >"${sample}/docs/ok.md" <<'MD'
[valid](./sub/target.md#L1-L2)
[external](https://example.com/nope)
`[inline](./missing-inline.md)`

```markdown
[fenced](./missing-fenced.md)
```
MD

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

echo "==> 有效链接与代码块占位通过"
DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null ||
  fail "合法相对链接不应失败"

cat >"${sample}/docs/bad.md" <<'MD'
[broken](./sub/does-not-exist.md)
MD

echo "==> 失效相对链接失败"
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "存在失效相对链接时应失败"
fi

echo "==> --cached 模式仅检查已暂存 md"
git -C "${sample}" add docs/ok.md
DOC_LINKS_ROOT="${sample}" node "${gate}" --cached >/dev/null ||
  fail "仅暂存 ok.md 时 --cached 不应因未暂存 bad.md 失败"

git -C "${sample}" add docs/bad.md
if DOC_LINKS_ROOT="${sample}" node "${gate}" --cached >/dev/null 2>&1; then
  fail "暂存 bad.md 时 --cached 应失败"
fi

echo "PASS: doc links gate"
