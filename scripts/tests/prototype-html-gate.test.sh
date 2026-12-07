#!/usr/bin/env bash
# 契约测试：check-prototype-html.mjs 校验内联脚本语法、禁止外链 CDN 与原生 <select>。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
gate="${repo_root}/scripts/check-prototype-html.mjs"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

cat >"${tmp_dir}/valid.html" <<'HTML'
<!doctype html>
<html>
  <head>
    <style>body { font-size: 13px; }</style>
  </head>
  <body>
    <!-- 注释里的 <select> 与 <script src="https://cdn.example.com/a.js"></script> 应忽略 -->
    <div role="combobox"></div>
    <script>
      const literal = "<select><option>ok</option></select>";
      function greet(name) {
        return `${name}:${literal.length}`;
      }
      greet("redwhisk");
    </script>
    <script type="application/json">{"notJs": "{{{"}</script>
  </body>
</html>
HTML

echo "==> 合法单文件原型通过（忽略注释与字符串中的 <select>）"
node "${gate}" "${tmp_dir}/valid.html" >/dev/null ||
  fail "合法单文件原型不应失败"

cat >"${tmp_dir}/bad-js.html" <<'HTML'
<!doctype html>
<html>
  <body>
    <script>
      const broken = (;
    </script>
  </body>
</html>
HTML

echo "==> 内联脚本语法错误失败"
if node "${gate}" "${tmp_dir}/bad-js.html" >/dev/null 2>&1; then
  fail "内联脚本存在语法错误时应失败"
fi

cat >"${tmp_dir}/cdn-script.html" <<'HTML'
<!doctype html>
<html>
  <body>
    <script src="https://cdn.example.com/app.js"></script>
  </body>
</html>
HTML

echo "==> 外链 script CDN 失败"
if node "${gate}" "${tmp_dir}/cdn-script.html" >/dev/null 2>&1; then
  fail "存在外链 script CDN 时应失败"
fi

cat >"${tmp_dir}/cdn-link.html" <<'HTML'
<!doctype html>
<html>
  <head>
    <link rel="stylesheet" href="//cdn.example.com/style.css" />
  </head>
</html>
HTML

echo "==> 外链 link CDN 失败"
if node "${gate}" "${tmp_dir}/cdn-link.html" >/dev/null 2>&1; then
  fail "存在外链 link CDN 时应失败"
fi

cat >"${tmp_dir}/native-select.html" <<'HTML'
<!doctype html>
<html>
  <body>
    <select name="agent"><option>Codex</option></select>
  </body>
</html>
HTML

echo "==> 正文含原生 <select> 默认失败，传 --allow-native-select 通过"
if node "${gate}" "${tmp_dir}/native-select.html" >/dev/null 2>&1; then
  fail "存在原生 <select> 时默认应失败"
fi
node "${gate}" "${tmp_dir}/native-select.html" --allow-native-select >/dev/null ||
  fail "传入 --allow-native-select 时应允许原生 <select>"

echo "==> 缺失文件失败"
if node "${gate}" "${tmp_dir}/missing.html" >/dev/null 2>&1; then
  fail "文件不存在时应失败"
fi

echo "PASS: prototype html gate"
