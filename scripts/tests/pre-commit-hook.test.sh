#!/usr/bin/env bash
# 契约测试：scripts/hooks/pre-commit 支持同暂存树分域 stamp 复用、始终执行壳/未暂存格式/文档链接检查，以及增量 typecheck。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
hook_script="${repo_root}/scripts/hooks/pre-commit"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

sample="${tmp_dir}/repo"
bin_dir="${tmp_dir}/bin"
calls_file="${tmp_dir}/calls.log"
mkdir -p "${sample}/scripts/hooks" "${sample}/src/shared/styles" "${sample}/src-tauri/src" "${sample}/docs" "${bin_dir}"

cp "${hook_script}" "${sample}/scripts/hooks/pre-commit"
cp "${repo_root}/scripts/rust-static-gates.sh" "${sample}/scripts/rust-static-gates.sh"
chmod +x "${sample}/scripts/hooks/pre-commit" "${sample}/scripts/rust-static-gates.sh"

# shellcheck source=scripts/rust-static-gates.sh
source "${repo_root}/scripts/rust-static-gates.sh"

# 桩化全部下游脚本，记录真实调用
rust_precommit_names=()
for gate_spec in "${RUST_PRECOMMIT_GATE_SPECS[@]}"; do
  rust_precommit_names+=("${gate_spec%%|*}")
done
for sh_name in \
  check-shell-scripts.sh \
  check-unstaged-rustfmt.sh \
  "${rust_precommit_names[@]}" \
  check-frontend-file-size.sh; do
  cat >"${sample}/scripts/${sh_name}" <<SH
#!/usr/bin/env bash
printf '%s %s\n' "${sh_name}" "\$*" >>"${calls_file}"
SH
  chmod +x "${sample}/scripts/${sh_name}"
done

for mjs_name in \
  check-test-case-deletions.mjs \
  check-css-reduced-motion.mjs \
  check-css-tokens.mjs \
  check-css-shrink-chain.mjs \
  check-frontend-suppressions.mjs \
  check-unused-i18n-keys.mjs \
  check-unused-exports.mjs \
  check-diff-gate-checklist.mjs \
  check-browser-test-contract.mjs \
  check-eslint-exemptions.mjs \
  check-doc-links.mjs \
  check-frontend-feature-boundaries.mjs; do
  cat >"${sample}/scripts/${mjs_name}" <<JS
import fs from "node:fs";
fs.appendFileSync("${calls_file}", "${mjs_name} " + process.argv.slice(2).join(" ") + "\\n");
JS
done

cat >"${bin_dir}/pnpm" <<SH
#!/usr/bin/env bash
printf 'pnpm %s\n' "\$*" >>"${calls_file}"
SH
chmod +x "${bin_dir}/pnpm"

git -C "${sample}" init -q -b main
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"
printf 'export const a = 1;\n' >"${sample}/src/a.ts"
printf 'pub fn a() {}\n' >"${sample}/src-tauri/src/lib.rs"
printf '.x { color: red; }\n' >"${sample}/src/shared/styles/a.css"
printf '# doc\n' >"${sample}/docs/note.md"
git -C "${sample}" add src src-tauri docs
git -C "${sample}" -c commit.gpgsign=false commit -q -m "init"

compute_staged_fps() {
  node - "${sample}" <<'NODE'
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const repoRoot = process.argv[2];
const raw = execFileSync("git", ["ls-files", "--stage", "-z"], { cwd: repoRoot });
const entries = new Map();
for (const rec of raw.toString("utf8").split("\0")) {
  if (!rec) continue;
  const tabIdx = rec.indexOf("\t");
  const meta = rec.slice(0, tabIdx).split(/\s+/);
  const rel = rec.slice(tabIdx + 1);
  if (rel && !rel.startsWith(".scratch/")) entries.set(rel, meta[1]);
}
const isFe = (rel) =>
  rel.startsWith("src/") ||
  /^(?:package\.json|pnpm-lock\.yaml|vite\.config\.ts|vitest(?:\.browser)?\.config\.ts|tsconfig(?:\.[^/]+)?\.json|index\.html|eslint[^/]*|prettier\.config\.mjs)$/.test(rel);
const isRs = (rel) =>
  rel.startsWith("src-tauri/") ||
  rel === "src/shared/commands/__parity__/rust-dto-signatures.json";
const fe = crypto.createHash("sha1");
const rs = crypto.createHash("sha1");
for (const rel of [...entries.keys()].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) {
  const line = `${rel}\t${entries.get(rel)}\n`;
  if (isFe(rel)) fe.update(line);
  if (isRs(rel)) rs.update(line);
}
process.stdout.write(`${fe.digest("hex")} ${rs.digest("hex")}\n`);
NODE
}

echo "==> 1. 无 stamp 时执行全量检查且 pnpm typecheck 使用增量缓存"
printf 'export const a = 2;\n' >"${sample}/src/a.ts"
printf 'pub fn a() { let _ = 1; }\n' >"${sample}/src-tauri/src/lib.rs"
printf '\nupdate\n' >>"${sample}/docs/note.md"
git -C "${sample}" add src/a.ts src-tauri/src/lib.rs docs/note.md
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" bash -c 'cd "$1" && bash scripts/hooks/pre-commit' _ "${sample}" >/dev/null ||
  fail "无 stamp pre-commit 应通过"
grep -Fq 'check-shell-scripts.sh --cached' "${calls_file}" || fail "缺少 shell 检查"
grep -Fq 'check-unstaged-rustfmt.sh' "${calls_file}" || fail "缺少 unstaged rustfmt 检查"
grep -Fq 'check-rust-user-strings.sh' "${calls_file}" || fail "缺少 Rust 检查"
grep -Fq 'check-rust-session-lease-bypass.sh --cached' "${calls_file}" || fail "缺少 Rust 会话租约守卫 --cached"
grep -Fq 'check-rust-file-size.sh --cached' "${calls_file}" || fail "缺少 Rust 文件大小检查 --cached"
grep -Fq 'check-rust-db-pool-bypass.sh --cached' "${calls_file}" || fail "缺少 Rust 连接池绕池检查"
grep -Fq 'check-frontend-file-size.sh' "${calls_file}" || fail "缺少前端大小检查"
grep -Fq 'check-doc-links.mjs --cached' "${calls_file}" || fail "缺少文档链接检查"
grep -Fq 'pnpm exec eslint src/a.ts' "${calls_file}" || fail "缺少增量 eslint"
grep -Fq 'pnpm typecheck --incremental --tsBuildInfoFile' "${calls_file}" ||
  fail "pnpm typecheck 应携带增量缓存参数：$(cat "${calls_file}")"

echo "==> 2. 命中同暂存树前后端 stamp 时跳过重复检查，但保留 shell/unstaged-rustfmt/doc-links"
read -r fe_fp rs_fp <<<"$(compute_staged_fps)"
cat >"${sample}/.git/redwhisk-rust-gate-stamp.json" <<JSON
{"mode":"full","domainContentFingerprint":"${rs_fp}"}
JSON
cat >"${sample}/.git/redwhisk-frontend-gate-stamp.json" <<JSON
{"coverage":"passed","unit":"full","browser":"skipped","domainContentFingerprint":"${fe_fp}"}
JSON
: >"${calls_file}"
hit_out="$(PATH="${bin_dir}:${PATH}" bash -c 'cd "$1" && bash scripts/hooks/pre-commit' _ "${sample}" 2>&1)" ||
  fail "命中双端 stamp pre-commit 应通过：${hit_out}"
[[ "${hit_out}" == *"命中同暂存树 Rust 全量门禁凭证"* && "${hit_out}" == *"命中同暂存树前端门禁凭证"* ]] ||
  fail "缺少命中提示：${hit_out}"
grep -Fq 'check-shell-scripts.sh --cached' "${calls_file}" || fail "命中时仍应执行 shell 检查"
grep -Fq 'check-unstaged-rustfmt.sh' "${calls_file}" || fail "命中时仍应执行 unstaged rustfmt"
grep -Fq 'check-doc-links.mjs --cached' "${calls_file}" || fail "命中时仍应执行 doc links"
if grep -Eq 'check-rust-user-strings|check-rust-db-pool-bypass|check-rust-dto-parity|check-frontend-file-size|pnpm exec eslint|pnpm typecheck|check-diff-gate-checklist' "${calls_file}"; then
  fail "命中双端 stamp 后不应重复运行已验证检查：$(cat "${calls_file}")"
fi

echo "==> 3. 暂存区修改 1 字节立即失效重跑"
printf 'export const a = 3;\n' >"${sample}/src/a.ts"
git -C "${sample}" add src/a.ts
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" bash -c 'cd "$1" && bash scripts/hooks/pre-commit' _ "${sample}" >/dev/null ||
  fail "前端失效后 pre-commit 应通过"
grep -Fq 'check-frontend-file-size.sh' "${calls_file}" || fail "前端指纹失效后应重跑前端检查"
grep -Fq 'pnpm typecheck --incremental' "${calls_file}" || fail "前端指纹失效后应重跑增量 typecheck"
grep -Fq 'check-diff-gate-checklist.mjs --cached --fail-on-stacking' "${calls_file}" || fail "任一端失效时应重跑 checklist"
if grep -Fq 'check-rust-user-strings.sh' "${calls_file}"; then
  fail "后端暂存未变时仍应复用后端 stamp"
fi

echo "==> 4. REDWHISK_PRECOMMIT_NO_STAMP_SKIP=1 强制全跑"
read -r fe_fp rs_fp <<<"$(compute_staged_fps)"
cat >"${sample}/.git/redwhisk-frontend-gate-stamp.json" <<JSON
{"coverage":"passed","unit":"full","browser":"full","domainContentFingerprint":"${fe_fp}"}
JSON
: >"${calls_file}"
REDWHISK_PRECOMMIT_NO_STAMP_SKIP=1 PATH="${bin_dir}:${PATH}" bash -c 'cd "$1" && bash scripts/hooks/pre-commit' _ "${sample}" >/dev/null ||
  fail "禁用跳过时 pre-commit 应通过"
grep -Fq 'check-rust-user-strings.sh' "${calls_file}" || fail "禁用跳过时应运行 Rust 检查"
grep -Fq 'check-frontend-file-size.sh' "${calls_file}" || fail "禁用跳过时应运行前端检查"

echo "==> 5. 暂存 CSS 且 browser=skipped 时保留 CSS 契约测试，browser=full 时跳过"
printf '.x { color: blue; }\n' >"${sample}/src/shared/styles/a.css"
printf 'it("layout", () => {});\n' >"${sample}/src/a-layout.test.ts"
git -C "${sample}" add src/shared/styles/a.css src/a-layout.test.ts
read -r fe_fp rs_fp <<<"$(compute_staged_fps)"
cat >"${sample}/.git/redwhisk-frontend-gate-stamp.json" <<JSON
{"coverage":"passed","unit":"full","browser":"skipped","domainContentFingerprint":"${fe_fp}"}
JSON
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" bash -c 'cd "$1" && bash scripts/hooks/pre-commit' _ "${sample}" >/dev/null ||
  fail "CSS browser=skipped pre-commit 应通过"
grep -Fq 'pnpm vitest run --reporter=dot src/a-layout.test.ts' "${calls_file}" ||
  fail "browser=skipped 时应保留 CSS 契约测试：$(cat "${calls_file}")"

cat >"${sample}/.git/redwhisk-frontend-gate-stamp.json" <<JSON
{"coverage":"passed","unit":"full","browser":"full","domainContentFingerprint":"${fe_fp}"}
JSON
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" bash -c 'cd "$1" && bash scripts/hooks/pre-commit' _ "${sample}" >/dev/null ||
  fail "CSS browser=full pre-commit 应通过"
if grep -Fq 'pnpm vitest run' "${calls_file}"; then
  fail "browser=full 且命中同暂存树时不应重跑 CSS 契约测试：$(cat "${calls_file}")"
fi

mkdir -p "${sample}/src/app"
printf 'body { margin: 0; }\n' >"${sample}/src/app/app.css"
git -C "${sample}" add src/app/app.css
read -r fe_fp rs_fp <<<"$(compute_staged_fps)"
cat >"${sample}/.git/redwhisk-frontend-gate-stamp.json" <<JSON
{"coverage":"passed","unit":"full","browser":"skipped","domainContentFingerprint":"${fe_fp}"}
JSON
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" bash -c 'cd "$1" && bash scripts/hooks/pre-commit' _ "${sample}" >/dev/null ||
  fail "app.css browser=skipped pre-commit 应通过"
grep -Fq 'pnpm vitest run --reporter=dot src/a-layout.test.ts' "${calls_file}" ||
  fail "仅暂存 src/app/app.css 且 browser=skipped 时应触发 CSS 契约测试：$(cat "${calls_file}")"

cat >"${sample}/.git/redwhisk-frontend-gate-stamp.json" <<JSON
{"coverage":"passed","unit":"full","browser":"full","domainContentFingerprint":"${fe_fp}"}
JSON
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" bash -c 'cd "$1" && bash scripts/hooks/pre-commit' _ "${sample}" >/dev/null ||
  fail "app.css browser=full pre-commit 应通过"
if grep -Fq 'pnpm vitest run' "${calls_file}"; then
  fail "app.css browser=full 且命中同暂存树时不应重跑 CSS 契约测试：$(cat "${calls_file}")"
fi

echo "==> 6. 单提交前端文件时 pre-commit 传 --cached 给大小/租约守卫，且真实守卫不误扫未暂存违规 Rust 文件"
rm -f "${sample}/.git/redwhisk-rust-gate-stamp.json" "${sample}/.git/redwhisk-frontend-gate-stamp.json"
printf 'export const a = 4;\n' >"${sample}/src/a.ts"
git -C "${sample}" add src/a.ts
cat >"${sample}/src-tauri/src/unstaged_violation.rs" <<'RS'
pub fn leak() {
    let _sql = "UPDATE agent_sessions SET del = 1 WHERE id = ?1";
}
RS
i=1
while [[ "${i}" -le 505 ]]; do
  printf 'pub fn pad_%s() {}\n' "${i}" >>"${sample}/src-tauri/src/unstaged_violation.rs"
  i=$((i + 1))
done
: >"${calls_file}"
PATH="${bin_dir}:${PATH}" bash -c 'cd "$1" && bash scripts/hooks/pre-commit' _ "${sample}" >/dev/null ||
  fail "单提交前端文件 pre-commit 应通过"
grep -Fqx 'check-rust-session-lease-bypass.sh --cached' "${calls_file}" ||
  fail "pre-commit 应调用 check-rust-session-lease-bypass.sh --cached：$(cat "${calls_file}")"
grep -Fqx 'check-rust-file-size.sh --cached' "${calls_file}" ||
  fail "pre-commit 应调用 check-rust-file-size.sh --cached：$(cat "${calls_file}")"

empty_allowlist="${tmp_dir}/empty-rfs-allowlist.txt"
: >"${empty_allowlist}"
real_size_out="$(RFS_ROOT="${sample}" RFS_ALLOWLIST="${empty_allowlist}" bash "${repo_root}/scripts/check-rust-file-size.sh" --cached 2>&1)" ||
  fail "真实 check-rust-file-size.sh --cached 不应误扫未暂存超限 Rust 文件：${real_size_out}"
if [[ "${real_size_out}" == *"[告警]"* || "${real_size_out}" == *"unstaged_violation.rs"* ]]; then
  fail "真实 check-rust-file-size.sh --cached 不应输出告警或未暂存文件名：${real_size_out}"
fi
real_lease_out="$(RSL_ROOT="${sample}" bash "${repo_root}/scripts/check-rust-session-lease-bypass.sh" --cached 2>&1)" ||
  fail "真实 check-rust-session-lease-bypass.sh --cached 不应误扫未暂存违规 Rust 文件：${real_lease_out}"
rm -f "${sample}/src-tauri/src/unstaged_violation.rs"

echo "PASS: pre-commit 同暂存树 stamp 复用与增量 typecheck 契约测试通过"
