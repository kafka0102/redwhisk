#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT/scripts/check-rust-lint-allows.sh"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

git -C "$TMP_DIR" init -q
git -C "$TMP_DIR" config user.email "test@example.com"
git -C "$TMP_DIR" config user.name "Test"

mkdir -p "$TMP_DIR/src-tauri/src"
cat >"$TMP_DIR/src-tauri/src/lib.rs" <<'EOF'
// 既有基线 allow(dead_code) 不应阻塞未改动它的提交
#[allow(dead_code)]
fn legacy_unused() {}

pub fn keep() {}
EOF
git -C "$TMP_DIR" add -A
git -C "$TMP_DIR" commit -q -m "baseline"

# 1. 干净改动（含注释、字符串、其他 lint、未触及基线）必须通过
cat >"$TMP_DIR/src-tauri/src/lib.rs" <<'EOF'
// 既有基线 allow(dead_code) 不应阻塞未改动它的提交
#[allow(dead_code)]
fn legacy_unused() {}

// 注释里的 #[allow(dead_code)] 与 #[allow(unused_imports)] 必须忽略
/// 文档注释中的 #[allow(unused_imports)] 必须忽略
#[allow(clippy::too_many_arguments)]
pub fn keep() {
    let _msg = "#[allow(dead_code)] and allow(unused_imports)";
    let _raw = r#"#[allow(dead_code)]"#;
}
EOF
RLA_ROOT="$TMP_DIR" bash "$SCRIPT" >/dev/null
echo "PASS: 干净改动与注释/字符串/基线放行通过"

# 2. 工作区新增 #[allow(dead_code)] 必须失败并输出正向指引
cat >>"$TMP_DIR/src-tauri/src/lib.rs" <<'EOF'

#[allow(dead_code)]
fn added_dead() {}
EOF
if RLA_ROOT="$TMP_DIR" bash "$SCRIPT" >/dev/null 2>"$TMP_DIR/err.log"; then
  echo "FAIL: 新增 #[allow(dead_code)] 应当失败" >&2
  exit 1
fi
grep -q "lib.rs" "$TMP_DIR/err.log"
grep -q "cfg(test)" "$TMP_DIR/err.log"
echo "PASS: 新增 #[allow(dead_code)] 被拦截"

# 3. #![cfg_attr(not(test), allow(dead_code))] 与多行 cfg_attr 必须失败
git -C "$TMP_DIR" checkout -q -- src-tauri/src/lib.rs
cat >>"$TMP_DIR/src-tauri/src/lib.rs" <<'EOF'

#[cfg_attr(not(test), allow(dead_code))]
fn added_cfg_attr_dead() {}
EOF
if RLA_ROOT="$TMP_DIR" bash "$SCRIPT" >/dev/null 2>&1; then
  echo "FAIL: 单行 cfg_attr allow(dead_code) 应当失败" >&2
  exit 1
fi

git -C "$TMP_DIR" checkout -q -- src-tauri/src/lib.rs
cat >>"$TMP_DIR/src-tauri/src/lib.rs" <<'EOF'

#[cfg_attr(
    not(test),
    allow(dead_code)
)]
fn added_multiline_cfg_attr_dead() {}
EOF
if RLA_ROOT="$TMP_DIR" bash "$SCRIPT" >/dev/null 2>&1; then
  echo "FAIL: 多行 cfg_attr allow(dead_code) 应当失败" >&2
  exit 1
fi
echo "PASS: 单行与多行 cfg_attr allow(dead_code) 被拦截"

# 4. 跨行 allow(\n unused_imports \n) 与 --cached 行为验证
git -C "$TMP_DIR" checkout -q -- src-tauri/src/lib.rs
cat >>"$TMP_DIR/src-tauri/src/lib.rs" <<'EOF'

#[allow(
    unused_imports
)]
use std::fmt;
EOF
# 未暂存时 --cached 不应误报
RLA_ROOT="$TMP_DIR" bash "$SCRIPT" --cached >/dev/null
git -C "$TMP_DIR" add src-tauri/src/lib.rs
if RLA_ROOT="$TMP_DIR" bash "$SCRIPT" --cached >/dev/null 2>&1; then
  echo "FAIL: 暂存区新增 #[allow(unused_imports)] 应当失败" >&2
  exit 1
fi
echo "PASS: --cached 仅检查暂存区且拦截跨行 allow(unused_imports)"

# 5. --from <ref> 拦截已提交违规
git -C "$TMP_DIR" commit -q -m "add forbidden allow"
if RLA_ROOT="$TMP_DIR" bash "$SCRIPT" --from HEAD~1 >/dev/null 2>&1; then
  echo "FAIL: --from HEAD~1 应当拦截已提交违规" >&2
  exit 1
fi
echo "PASS: --from HEAD~1 拦截已提交违规"

# 6. 未跟踪 .rs 文件必须被默认模式检查
git -C "$TMP_DIR" reset -q --hard HEAD~1
cat >"$TMP_DIR/src-tauri/src/untracked.rs" <<'EOF'
#[allow(unused_imports)]
use std::io;
EOF
if RLA_ROOT="$TMP_DIR" bash "$SCRIPT" >/dev/null 2>&1; then
  echo "FAIL: 未跟踪文件新增 allow(unused_imports) 应当失败" >&2
  exit 1
fi
echo "PASS: 未跟踪 .rs 文件违规被拦截"
