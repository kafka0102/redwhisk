#!/usr/bin/env bash
# 契约测试：check-final-tree-gate-evidence.sh 按 <base>..HEAD 改动范围只读核验工作区干净与受影响前/后端全量 gate stamp。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source_script="${repo_root}/scripts/check-final-tree-gate-evidence.sh"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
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
calls_file="${tmp_dir}/calls.txt"
mkdir -p "${sample}/scripts" "${sample}/src" "${sample}/src-tauri/src" "${sample}/docs"
cp "${source_script}" "${sample}/scripts/check-final-tree-gate-evidence.sh"
chmod +x "${sample}/scripts/check-final-tree-gate-evidence.sh"

cat >"${sample}/scripts/check-frontend-gates.sh" <<'SH'
#!/usr/bin/env bash
printf 'frontend %s\n' "$*" >>"${EVIDENCE_CALLS}"
if [[ "${FAKE_FE_RC:-0}" != "0" ]]; then
  exit "${FAKE_FE_RC}"
fi
if [[ -n "${FAKE_FE_OUT+x}" ]]; then
  printf '%s\n' "${FAKE_FE_OUT}"
else
  printf '%s\n' '{"found":true,"treeMatch":true,"domainMatch":true,"unit":"full","coverage":"passed","browser":"skipped"}'
fi
SH
cat >"${sample}/scripts/check-rust-gates.sh" <<'SH'
#!/usr/bin/env bash
printf 'rust %s\n' "$*" >>"${EVIDENCE_CALLS}"
if [[ "${FAKE_RS_RC:-0}" != "0" ]]; then
  exit "${FAKE_RS_RC}"
fi
if [[ -n "${FAKE_RS_OUT+x}" ]]; then
  printf '%s\n' "${FAKE_RS_OUT}"
else
  printf '%s\n' '{"found":true,"mode":"full","treeMatch":true,"domainMatch":true,"currentHead":"abc","stampPath":".git/redwhisk-rust-gate-stamp.json"}'
fi
SH
chmod +x "${sample}/scripts/check-frontend-gates.sh" "${sample}/scripts/check-rust-gates.sh"

git -C "${sample}" init -q -b main
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"
printf '# init\n' >"${sample}/README.md"
git -C "${sample}" add .
git -C "${sample}" commit -q -m "init"
base_sha="$(git -C "${sample}" rev-parse HEAD)"

echo "==> 参数校验"
set +e
bash "${sample}/scripts/check-final-tree-gate-evidence.sh" --unknown >/dev/null 2>&1
rc_unknown=$?
bash "${sample}/scripts/check-final-tree-gate-evidence.sh" --base "" >/dev/null 2>&1
rc_empty_base=$?
bash "${sample}/scripts/check-final-tree-gate-evidence.sh" --base >/dev/null 2>&1
rc_missing_base=$?
set -e
[[ "${rc_unknown}" == "2" ]] || fail "未知参数应退出 2，实际 ${rc_unknown}"
[[ "${rc_empty_base}" == "2" ]] || fail "空 --base 应退出 2，实际 ${rc_empty_base}"
[[ "${rc_missing_base}" == "2" ]] || fail "缺少 ref 的 --base 应退出 2，实际 ${rc_missing_base}"

echo "==> 脏工作区失败（含未跟踪文件）"
printf 'dirty\n' >"${sample}/untracked.txt"
: >"${calls_file}"
set +e
dirty_out="$(EVIDENCE_CALLS="${calls_file}" bash "${sample}/scripts/check-final-tree-gate-evidence.sh" --base "${base_sha}" --json 2>&1)"
dirty_rc=$?
set -e
[[ "${dirty_rc}" != "0" ]] || fail "脏工作区应失败"
assert_json_field "${dirty_out}" "d.ok" "false" "dirty ok"
assert_json_field "${dirty_out}" "d.dirty" "true" "dirty flag"
[[ "${dirty_out}" == *"untracked.txt"* ]] || fail "应列出脏文件: ${dirty_out}"
[[ ! -s "${calls_file}" ]] || fail "脏工作区失败时不应调用 stamp 检查"
rm -f "${sample}/untracked.txt"

echo "==> 非法 --base 失败"
if invalid_out="$(EVIDENCE_CALLS="${calls_file}" bash "${sample}/scripts/check-final-tree-gate-evidence.sh" --base nonexistent-ref --json 2>&1)"; then
  fail "非法 base ref 应失败"
fi
assert_json_field "${invalid_out}" "d.ok" "false" "invalid base ok"

echo "==> 默认无 --base 且无 REDWHISK_RUN_BASE_SHA 回退 HEAD 并直接通过"
: >"${calls_file}"
empty_out="$(unset REDWHISK_RUN_BASE_SHA; EVIDENCE_CALLS="${calls_file}" bash "${sample}/scripts/check-final-tree-gate-evidence.sh" --json)"
assert_json_field "${empty_out}" "d.ok" "true" "empty diff ok"
assert_json_field "${empty_out}" "d.frontendRequired" "false" "empty frontendRequired"
assert_json_field "${empty_out}" "d.backendRequired" "false" "empty backendRequired"
[[ ! -s "${calls_file}" ]] || fail "无改动不应调用 stamp 检查"

echo "==> 仅改动文档直接通过"
printf '# doc update\n' >"${sample}/docs/note.md"
git -C "${sample}" add docs/note.md
git -C "${sample}" commit -q -m "doc only"
: >"${calls_file}"
doc_out="$(EVIDENCE_CALLS="${calls_file}" REDWHISK_RUN_BASE_SHA="${base_sha}" bash "${sample}/scripts/check-final-tree-gate-evidence.sh" --json)"
assert_json_field "${doc_out}" "d.ok" "true" "doc ok"
assert_json_field "${doc_out}" "d.frontendRequired" "false" "doc frontendRequired"
assert_json_field "${doc_out}" "d.backendRequired" "false" "doc backendRequired"
[[ ! -s "${calls_file}" ]] || fail "仅改文档不应调用 stamp 检查"

echo "==> 触及前端范围仅校验前端 stamp --json，支持 domainMatch 优先与旧凭证回退 treeMatch"
for fe_file in src/a.ts package.json pnpm-lock.yaml vite.config.ts vitest.config.ts tsconfig.json tsconfig.app.json index.html eslint.config.js prettier.config.mjs; do
  fe_base="$(git -C "${sample}" rev-parse HEAD)"
  mkdir -p "$(dirname "${sample}/${fe_file}")"
  printf '// %s\n' "${fe_file}" >"${sample}/${fe_file}"
  git -C "${sample}" add "${fe_file}"
  git -C "${sample}" commit -q -m "touch ${fe_file}"
  : >"${calls_file}"
  fe_out="$(EVIDENCE_CALLS="${calls_file}" bash "${sample}/scripts/check-final-tree-gate-evidence.sh" --base "${fe_base}" --json)"
  assert_json_field "${fe_out}" "d.ok" "true" "${fe_file} ok"
  assert_json_field "${fe_out}" "d.frontendRequired" "true" "${fe_file} frontendRequired"
  assert_json_field "${fe_out}" "d.backendRequired" "false" "${fe_file} backendRequired"
  grep -Fxq "frontend --print-stamp --json" "${calls_file}" || fail "${fe_file} 未调用 frontend --print-stamp --json"
  if grep -Fq "rust " "${calls_file}"; then
    fail "${fe_file} 不应调用 rust stamp"
  fi
done

fe_fail_base="$(git -C "${sample}" rev-parse HEAD~1)"
# 纯文档提交场景：treeMatch=false 但 domainMatch=true 应通过
fe_dom_ok_out="$(EVIDENCE_CALLS="${calls_file}" FAKE_FE_OUT='{"found":true,"treeMatch":false,"domainMatch":true,"unit":"full"}' bash "${sample}/scripts/check-final-tree-gate-evidence.sh" --base "${fe_fail_base}" --json)"
assert_json_field "${fe_dom_ok_out}" "d.ok" "true" "fe domainMatch=true passes even when treeMatch=false"

# 旧格式凭证无 domainMatch 字段时回退 treeMatch
fe_legacy_ok_out="$(EVIDENCE_CALLS="${calls_file}" FAKE_FE_OUT='{"found":true,"treeMatch":true,"unit":"full"}' bash "${sample}/scripts/check-final-tree-gate-evidence.sh" --base "${fe_fail_base}" --json)"
assert_json_field "${fe_legacy_ok_out}" "d.ok" "true" "fe legacy fallback treeMatch=true"

for bad_fe in \
  '{"found":true,"treeMatch":true,"domainMatch":false,"unit":"full"}' \
  '{"found":true,"treeMatch":false,"unit":"full"}' \
  '{"found":true,"treeMatch":true,"domainMatch":true,"unit":"related"}' \
  '{"found":false,"treeMatch":false,"domainMatch":false,"unit":null}' \
  'not-json'; do
  if fe_bad_out="$(EVIDENCE_CALLS="${calls_file}" FAKE_FE_OUT="${bad_fe}" bash "${sample}/scripts/check-final-tree-gate-evidence.sh" --base "${fe_fail_base}" --json 2>&1)"; then
    fail "前端异常 stamp 应失败: ${bad_fe}"
  fi
  assert_json_field "${fe_bad_out}" "d.ok" "false" "bad fe ok"
done

if fe_rc_out="$(EVIDENCE_CALLS="${calls_file}" FAKE_FE_RC=1 bash "${sample}/scripts/check-final-tree-gate-evidence.sh" --base "${fe_fail_base}" --json 2>&1)"; then
  fail "前端 --print-stamp --json 非 0 应失败"
fi
assert_json_field "${fe_rc_out}" "d.ok" "false" "fe rc=1 ok"

echo "==> 触及后端范围仅校验后端 stamp，支持 domainMatch 优先与旧凭证回退 treeMatch"
rs_base="$(git -C "${sample}" rev-parse HEAD)"
printf 'pub fn a() {}\n' >"${sample}/src-tauri/src/lib.rs"
git -C "${sample}" add src-tauri/src/lib.rs
git -C "${sample}" commit -q -m "touch rust"
: >"${calls_file}"
rs_out="$(EVIDENCE_CALLS="${calls_file}" REDWHISK_RUN_BASE_SHA="${rs_base}" bash "${sample}/scripts/check-final-tree-gate-evidence.sh" --json)"
assert_json_field "${rs_out}" "d.ok" "true" "rs ok"
assert_json_field "${rs_out}" "d.frontendRequired" "false" "rs frontendRequired"
assert_json_field "${rs_out}" "d.backendRequired" "true" "rs backendRequired"
grep -Fxq "rust --print-stamp --json" "${calls_file}" || fail "未调用 rust --print-stamp --json"
if grep -Fq "frontend " "${calls_file}"; then
  fail "仅后端改动不应调用 frontend stamp"
fi

rs_dom_ok_out="$(EVIDENCE_CALLS="${calls_file}" FAKE_RS_OUT='{"found":true,"mode":"full","treeMatch":false,"domainMatch":true}' bash "${sample}/scripts/check-final-tree-gate-evidence.sh" --base "${rs_base}" --json)"
assert_json_field "${rs_dom_ok_out}" "d.ok" "true" "rs domainMatch=true passes even when treeMatch=false"

rs_legacy_ok_out="$(EVIDENCE_CALLS="${calls_file}" FAKE_RS_OUT='{"found":true,"mode":"full","treeMatch":true}' bash "${sample}/scripts/check-final-tree-gate-evidence.sh" --base "${rs_base}" --json)"
assert_json_field "${rs_legacy_ok_out}" "d.ok" "true" "rs legacy fallback treeMatch=true"

for bad_rs in \
  '{"found":false,"mode":null,"treeMatch":false,"domainMatch":false}' \
  '{"found":true,"mode":"static","treeMatch":true,"domainMatch":true}' \
  '{"found":true,"mode":"full","treeMatch":true,"domainMatch":false}' \
  '{"found":true,"mode":"full","treeMatch":false}' \
  'not-json'; do
  if bad_out="$(EVIDENCE_CALLS="${calls_file}" FAKE_RS_OUT="${bad_rs}" bash "${sample}/scripts/check-final-tree-gate-evidence.sh" --base "${rs_base}" --json 2>&1)"; then
    fail "后端异常 stamp 应失败: ${bad_rs}"
  fi
  assert_json_field "${bad_out}" "d.ok" "false" "bad rs ok"
done

echo "==> 同时触及前后端且 --base 覆盖 REDWHISK_RUN_BASE_SHA"
: >"${calls_file}"
both_out="$(EVIDENCE_CALLS="${calls_file}" REDWHISK_RUN_BASE_SHA="HEAD" bash "${sample}/scripts/check-final-tree-gate-evidence.sh" --base "${base_sha}" --json)"
assert_json_field "${both_out}" "d.ok" "true" "both ok"
assert_json_field "${both_out}" "d.frontendRequired" "true" "both frontendRequired"
assert_json_field "${both_out}" "d.backendRequired" "true" "both backendRequired"
grep -Fxq "frontend --print-stamp --json" "${calls_file}" || fail "both 缺少 frontend 调用"
grep -Fxq "rust --print-stamp --json" "${calls_file}" || fail "both 缺少 rust 调用"

if both_fail_out="$(EVIDENCE_CALLS="${calls_file}" FAKE_RS_RC=1 bash "${sample}/scripts/check-final-tree-gate-evidence.sh" --base "${base_sha}" --json 2>&1)"; then
  fail "both 后端失败应退出非 0"
fi
assert_json_field "${both_fail_out}" "d.ok" "false" "both fail ok"

plain_out="$(EVIDENCE_CALLS="${calls_file}" bash "${sample}/scripts/check-final-tree-gate-evidence.sh" --base "${base_sha}")"
[[ "${plain_out}" == *"PASS"* ]] || fail "纯文本通过输出应含 PASS: ${plain_out}"

echo "PASS: check-final-tree-gate-evidence.sh 范围判定与只读 stamp 核验通过"
