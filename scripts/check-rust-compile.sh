#!/usr/bin/env bash
# 正式构建口径的 Rust 编译检查。
# 对正式构建目标与全部测试目标做 dev profile 编译：不运行测试、不生成机器码、不链接、不打包。
# 规范: docs/architecture-design/agent-development-rules.md「测试与验证规则」
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${RRC_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"

if [[ -f "${SCRIPT_DIR}/gate-runtime.sh" ]]; then
  # shellcheck source=scripts/gate-runtime.sh
  source "${SCRIPT_DIR}/gate-runtime.sh"
else
  acquire_heavy_gate_lock() { :; }
  release_heavy_gate_lock() { :; }
  run_with_gate_priority() { "$@"; }
fi
trap release_heavy_gate_lock EXIT

acquire_heavy_gate_lock "${REPO_ROOT}" "rust-compile" "rust"

cd "$REPO_ROOT/src-tauri"

# --lib --bins 对应桌面应用会编译的 crate。
# 不要加 --tests / --all-targets：cfg(test) 会把仅测试引用的重导出算作已使用，
# 漏掉正式构建里 warnings=deny 的 unused import。
# 不要加 --release：release 的 lto 与单 codegen-unit 只用于发版。
echo "Rust 正式构建检查: cargo check --offline --lib --bins"
run_with_gate_priority cargo check --offline --lib --bins

# 正式构建检查不能带 cfg(test)。库内的 #[cfg(test)] 模块要另编一次，
# 否则缺字段这类错误要等到 cargo test 才出现。--no-run 只编译，不执行用例。
echo "Rust 测试代码编译: cargo test --offline --lib --no-run"
run_with_gate_priority cargo test --offline --lib --no-run

# 上面的 lib 测试编译不覆盖 src-tauri/tests/**。PR CI 使用 --all-targets，
# 本地也必须同口径编译，否则集成测试会静默坏掉。
echo "Rust 全目标编译检查: cargo check --offline --all-targets"
run_with_gate_priority cargo check --offline --all-targets

release_heavy_gate_lock
