#!/usr/bin/env bash
# 正式构建口径的 Rust 编译检查。
# 对正式构建目标与全部测试目标做 dev profile 编译：不运行测试、不生成机器码、不链接、不打包。
# 同 worktree 内并发由 Cargo 自身 target/.cargo-lock 互斥，不再入跨 worktree 重型门禁锁。
# 规范: docs/architecture-design/agent-development-rules.md「测试与验证规则」
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${RRC_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"

if [[ -f "${SCRIPT_DIR}/gate-runtime.sh" ]]; then
  # shellcheck source=scripts/gate-runtime.sh
  source "${SCRIPT_DIR}/gate-runtime.sh"
else
  run_with_cargo_gate_priority() { "$@"; }
fi

cd "$REPO_ROOT/src-tauri"

# --lib --bins 对应桌面应用会编译的 crate。
# 不要加 --tests / --all-targets：cfg(test) 会把仅测试引用的重导出算作已使用，
# 漏掉正式构建里 warnings=deny 的 unused import。
# 不要加 --release：release 的 lto 与单 codegen-unit 只用于发版。
echo "Rust 正式构建检查: cargo check --offline --lib --bins"
run_with_cargo_gate_priority cargo check --offline --lib --bins

# --all-targets 已覆盖库内 #[cfg(test)] 模块与 src-tauri/tests/** 的编译与借用检查，
# 无需再额外执行 cargo test --offline --lib --no-run 重复做 codegen 与链接。
echo "Rust 全目标编译检查: cargo check --offline --all-targets"
run_with_cargo_gate_priority cargo check --offline --all-targets
