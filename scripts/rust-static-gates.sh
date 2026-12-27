#!/usr/bin/env bash
# Rust 静态门禁单一事实源：供 check-rust-gates.sh、pre-commit 与相关契约测试共同 source。
# 兼容 macOS GNU bash 3.2（仅使用普通下标数组）。

# shellcheck disable=SC2034
RUST_STATIC_GATE_SCRIPTS=(
  check-rustfmt.sh
  check-rust-file-size.sh
  check-rust-user-strings.sh
  check-rust-warning-allows.sh
  check-rust-command-failure-tests.sh
  check-rust-event-emit.sh
  check-rust-command-reasons.sh
  check-rust-reason-locales.sh
  check-rust-command-dto.sh
  check-rust-session-lease-bypass.sh
  check-rust-db-query-guards.sh
  check-rust-db-pool-bypass.sh
  check-rust-prod-safety.sh
  check-rust-test-env-lock.sh
  check-rust-test-sleep.sh
)

# pre-commit 未命中 Rust stamp 时执行的静态检查序列（格式为 "脚本名|可选参数"）。
# shellcheck disable=SC2034
RUST_PRECOMMIT_GATE_SPECS=(
  "check-rustfmt.sh|--cached"
  "check-rust-user-strings.sh|"
  "check-rust-warning-allows.sh|--cached"
  "check-rust-command-failure-tests.sh|"
  "check-rust-command-reasons.sh|"
  "check-rust-reason-locales.sh|"
  "check-rust-command-dto.sh|"
  "check-rust-event-emit.sh|--cached"
  "check-migration-schema.sh|--cached"
  "check-rust-dto-parity.sh|--cached"
  "check-rust-session-lease-bypass.sh|--cached"
  "check-rust-db-query-guards.sh|--cached"
  "check-rust-db-pool-bypass.sh|--cached"
  "check-rust-prod-safety.sh|--cached"
  "check-rust-test-env-lock.sh|--cached"
  "check-rust-test-sleep.sh|--cached"
  "check-rust-file-size.sh|--cached"
)
