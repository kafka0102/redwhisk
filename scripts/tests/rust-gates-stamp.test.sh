#!/usr/bin/env bash
# 契约测试：check-rust-gates.sh 仅在完整通过后落盘 redwhisk-rust-gate-stamp.json，并提供只读 --print-stamp [--json]。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source_script="${repo_root}/scripts/check-rust-gates.sh"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

make_sample_repo() {
  local dir="$1"
  mkdir -p "${dir}/scripts" "${dir}/src-tauri/src"
  cp "${source_script}" "${dir}/scripts/check-rust-gates.sh"
  cp "${repo_root}/scripts/gate-runtime.sh" "${dir}/scripts/gate-runtime.sh"
  chmod +x "${dir}/scripts/check-rust-gates.sh" "${dir}/scripts/gate-runtime.sh"

  for sh_script in \
    check-rustfmt.sh \
    check-rust-file-size.sh \
    check-rust-compile.sh \
    check-rust-user-strings.sh \
    check-rust-warning-allows.sh \
    check-rust-command-failure-tests.sh \
    check-rust-event-emit.sh \
    check-rust-command-reasons.sh \
    check-rust-reason-locales.sh \
    check-rust-command-dto.sh \
    check-rust-session-lease-bypass.sh \
    check-rust-db-query-guards.sh \
    check-rust-prod-safety.sh \
    check-rust-test-env-lock.sh \
    check-rust-test-sleep.sh \
    check-migration-schema.sh \
    check-rust-dto-parity.sh; do
    cat >"${dir}/scripts/${sh_script}" <<'SH'
#!/usr/bin/env bash
if [[ "${FAKE_FAIL_STEP:-}" == "$(basename "$0")" ]]; then
  exit 1
fi
SH
    chmod +x "${dir}/scripts/${sh_script}"
  done

  cat >"${dir}/scripts/check-diff-gate-checklist.mjs" <<'JS'
process.exit(0);
JS
  cat >"${dir}/scripts/check-doc-links.mjs" <<'JS'
process.exit(0);
JS

  git -C "${dir}" init -q -b main
  git -C "${dir}" config user.email "redwhisk@example.test"
  git -C "${dir}" config user.name "RedWhisk Test"
  printf 'pub fn v1() {}\n' >"${dir}/src-tauri/src/lib.rs"
  git -C "${dir}" add .
  git -C "${dir}" commit -q -m "init"
}

assert_json_field() {
  local json_text="$1"
  local expr="$2"
  local expected="$3"
  local label="$4"
  local actual
  actual="$(node -e 'const d = JSON.parse(process.argv[1]); const v = eval(process.argv[2]); process.stdout.write(v === undefined ? "UNDEFINED" : String(v));' "${json_text}" "${expr}")"
  [[ "${actual}" == "${expected}" ]] || fail "${label}: expected=${expected}, actual=${actual}, json=${json_text}"
}

sample="${tmp_dir}/repo"
make_sample_repo "${sample}"

echo "==> 参数冲突检查"
set +e
bash "${sample}/scripts/check-rust-gates.sh" --print-stamp --static-only >/dev/null 2>&1
rc_ps_static=$?
bash "${sample}/scripts/check-rust-gates.sh" --print-stamp --from HEAD >/dev/null 2>&1
rc_ps_from=$?
bash "${sample}/scripts/check-rust-gates.sh" --json >/dev/null 2>&1
rc_json_only=$?
set -e
[[ "${rc_ps_static}" == "2" ]] || fail "--print-stamp --static-only 应退出 2，实际 ${rc_ps_static}"
[[ "${rc_ps_from}" == "2" ]] || fail "--print-stamp --from HEAD 应退出 2，实际 ${rc_ps_from}"
[[ "${rc_json_only}" == "2" ]] || fail "单独 --json 应退出 2，实际 ${rc_json_only}"

echo "==> 未生成凭证时 --print-stamp 与 --print-stamp --json 返回 found=false"
missing_text="$(bash "${sample}/scripts/check-rust-gates.sh" --print-stamp)"
[[ "${missing_text}" == *"found=false"* && "${missing_text}" == *"treeMatch=false"* ]] || fail "missing text mismatch: ${missing_text}"
missing_json="$(bash "${sample}/scripts/check-rust-gates.sh" --print-stamp --json)"
assert_json_field "${missing_json}" "d.found" "false" "missing found"
assert_json_field "${missing_json}" "d.treeMatch" "false" "missing treeMatch"
assert_json_field "${missing_json}" "d.mode" "null" "missing mode"

echo "==> --static-only 与失败的完整运行不写入凭证"
bash "${sample}/scripts/check-rust-gates.sh" --static-only >/dev/null
[[ ! -f "${sample}/.git/redwhisk-rust-gate-stamp.json" ]] || fail "--static-only 不应写入凭证"
if FAKE_FAIL_STEP=check-rust-compile.sh bash "${sample}/scripts/check-rust-gates.sh" >/dev/null 2>&1; then
  fail "模拟编译失败应退出非 0"
fi
[[ ! -f "${sample}/.git/redwhisk-rust-gate-stamp.json" ]] || fail "失败的完整运行不应写入凭证"

echo "==> 完整通过写入 redwhisk-rust-gate-stamp.json 且包含 mode/head/contentTreeFingerprint/createdAt"
bash "${sample}/scripts/check-rust-gates.sh" >/dev/null
stamp_path="${sample}/.git/redwhisk-rust-gate-stamp.json"
[[ -f "${stamp_path}" ]] || fail "完整通过应写入 ${stamp_path}"
stamp_raw="$(cat "${stamp_path}")"
head_sha="$(git -C "${sample}" rev-parse HEAD)"
assert_json_field "${stamp_raw}" "d.mode" "full" "stamp mode"
assert_json_field "${stamp_raw}" "d.head" "${head_sha}" "stamp head"
assert_json_field "${stamp_raw}" "typeof d.contentTreeFingerprint === 'string' && d.contentTreeFingerprint.length === 40" "true" "stamp fp"
assert_json_field "${stamp_raw}" "typeof d.createdAt === 'string' && d.createdAt.length > 0" "true" "stamp createdAt"

ok_text="$(bash "${sample}/scripts/check-rust-gates.sh" --print-stamp)"
[[ "${ok_text}" == *"found=true"* && "${ok_text}" == *"mode=full"* && "${ok_text}" == *"treeMatch=true"* ]] || fail "ok text mismatch: ${ok_text}"
ok_json="$(bash "${sample}/scripts/check-rust-gates.sh" --print-stamp --json)"
assert_json_field "${ok_json}" "d.found" "true" "ok found"
assert_json_field "${ok_json}" "d.mode" "full" "ok mode"
assert_json_field "${ok_json}" "d.treeMatch" "true" "ok treeMatch"
assert_json_field "${ok_json}" "d.currentHead" "${head_sha}" "ok currentHead"

echo "==> 与 check-frontend-gates.sh 的 contentTreeFingerprint 算法完全一致"
fe_ct_fp="$(
  node - "${sample}" "${repo_root}/scripts/check-frontend-gates.sh" <<'NODE'
import fs from "node:fs";
import { execFileSync } from "node:child_process";

const [sampleDir, feScript] = process.argv.slice(2);
const src = fs.readFileSync(feScript, "utf8");
const m1 = src.match(/list_worktree_diff_paths_from_head\(\) \{[\s\S]*?\n\}/);
const m2 = src.match(/compute_content_tree_fingerprints\(\) \{[\s\S]*?\nNODE\n\}/);
if (!m1 || !m2) {
  throw new Error("failed to extract fingerprint helpers from check-frontend-gates.sh");
}
const snippet = `set -euo pipefail\nREPO_ROOT="$1"\ncd "\${REPO_ROOT}"\n${m1[0]}\n${m2[0]}\ncompute_content_tree_fingerprints "$(list_worktree_diff_paths_from_head)" | sed -n "1p"\n`;
process.stdout.write(execFileSync("bash", ["-c", snippet, "_", sampleDir], { encoding: "utf8" }).trim());
NODE
)"
assert_json_field "${stamp_raw}" "d.contentTreeFingerprint" "${fe_ct_fp}" "fingerprint matches frontend"
rm -f "${sample}/scripts/check-frontend-gates.sh"

echo "==> .scratch 变更不影响 treeMatch"
mkdir -p "${sample}/.scratch/ticket"
printf 'note\n' >"${sample}/.scratch/ticket/a.md"
scratch_json="$(bash "${sample}/scripts/check-rust-gates.sh" --print-stamp --json)"
assert_json_field "${scratch_json}" "d.treeMatch" "true" ".scratch ignored"
rm -rf "${sample}/.scratch"

echo "==> 内容不变的提交前后 treeMatch 保持为 true，--from 与 --static-only 不覆盖凭证"
git -C "${sample}" commit -q --allow-empty -m "empty commit same tree"
new_head="$(git -C "${sample}" rev-parse HEAD)"
same_tree_json="$(bash "${sample}/scripts/check-rust-gates.sh" --print-stamp --json)"
assert_json_field "${same_tree_json}" "d.treeMatch" "true" "same tree after empty commit"
assert_json_field "${same_tree_json}" "d.currentHead" "${new_head}" "currentHead updated"

bash "${sample}/scripts/check-rust-gates.sh" --from HEAD~1 >/dev/null
bash "${sample}/scripts/check-rust-gates.sh" --static-only >/dev/null
after_non_full="$(cat "${stamp_path}")"
assert_json_field "${after_non_full}" "d.head" "${head_sha}" "--from/--static-only must not overwrite stamp"

echo "==> 纯文档变更后 treeMatch=false 但 domainMatch=true；Rust 内容变更后 domainMatch=false"
mkdir -p "${sample}/docs"
printf '# doc note\n' >"${sample}/docs/note.md"
doc_json="$(bash "${sample}/scripts/check-rust-gates.sh" --print-stamp --json)"
assert_json_field "${doc_json}" "d.treeMatch" "false" "doc edit invalidates full treeMatch"
assert_json_field "${doc_json}" "d.domainMatch" "true" "doc edit keeps backend domainMatch"
doc_text="$(bash "${sample}/scripts/check-rust-gates.sh" --print-stamp)"
[[ "${doc_text}" == *"treeMatch=false"* && "${doc_text}" == *"domainMatch=true"* ]] ||
  fail "doc edit text output mismatch: ${doc_text}"
rm -rf "${sample}/docs"

echo "==> 内容变更后 treeMatch 与 domainMatch 均变为 false"
printf 'pub fn v2() {}\n' >"${sample}/src-tauri/src/lib.rs"
dirty_json="$(bash "${sample}/scripts/check-rust-gates.sh" --print-stamp --json)"
assert_json_field "${dirty_json}" "d.treeMatch" "false" "modified file invalidates stamp"
assert_json_field "${dirty_json}" "d.domainMatch" "false" "modified rust file invalidates domainMatch"

echo "==> linked worktree 使用各自 git-dir 独立存取凭证"
wt_dir="${tmp_dir}/wt"
git -C "${sample}" checkout -- src-tauri/src/lib.rs
git -C "${sample}" worktree add -q -b feat/stamp-wt "${wt_dir}"
cp "${source_script}" "${wt_dir}/scripts/check-rust-gates.sh"
chmod +x "${wt_dir}/scripts/check-rust-gates.sh"
wt_missing="$(bash "${wt_dir}/scripts/check-rust-gates.sh" --print-stamp --json)"
assert_json_field "${wt_missing}" "d.found" "false" "linked worktree starts without stamp"
bash "${wt_dir}/scripts/check-rust-gates.sh" >/dev/null
wt_ok="$(bash "${wt_dir}/scripts/check-rust-gates.sh" --print-stamp --json)"
assert_json_field "${wt_ok}" "d.found" "true" "linked worktree stamp created"
assert_json_field "${wt_ok}" "d.treeMatch" "true" "linked worktree stamp matches"
wt_git_dir="$(git -C "${wt_dir}" rev-parse --git-dir)"
assert_json_field "${wt_ok}" "d.stampPath" "${wt_git_dir}/redwhisk-rust-gate-stamp.json" "linked worktree stampPath"

echo "PASS: check-rust-gates.sh stamp 落盘、指纹匹配与 --print-stamp 校验通过"
