#!/usr/bin/env bash
# 契约测试：reason 门禁必须覆盖间接返回 reason 的本地 helper。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
locale_gate="${repo_root}/scripts/check-rust-reason-locales.sh"
contract_gate="${repo_root}/scripts/check-rust-command-reasons.sh"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

sample="${tmp_dir}/repo"
source_file="${sample}/src-tauri/src/features/example/reason.rs"
locale_dir="${sample}/src/shared/i18n/locales"
contract_file="${sample}/docs/architecture-design/tauri-contract.md"
mkdir -p "$(dirname "${source_file}")" "${locale_dir}" "$(dirname "${contract_file}")"

cat >"${source_file}" <<'RS'
pub fn validation_error(reason: &'static str) -> CommandError {
    CommandError::new(CommandErrorCode::ProjectValidationFailed, "invalid")
        .with_reason(reason)
}

pub fn update() {
    let _ = validation_error("existingReason");
}
RS
printf '# Contract\n\nexistingReason\n' >"${contract_file}"
cat >"${locale_dir}/zh.json" <<'JSON'
{"errors":{"PROJECT_VALIDATION_FAILED":{"existingReason":"已有原因"}}}
JSON
cat >"${locale_dir}/en.json" <<'JSON'
{"errors":{"PROJECT_VALIDATION_FAILED":{"existingReason":"Existing reason"}}}
JSON

git -C "${sample}" init -q -b main
git -C "${sample}" config user.email test@example.com
git -C "${sample}" config user.name Test
git -C "${sample}" add .
git -C "${sample}" commit -qm baseline

printf '%s\n' \
  '' \
  'pub fn changed() {' \
  '    let _ = validation_error("indirectReason");' \
  '}' \
  >>"${source_file}"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

echo "==> 间接 helper reason 缺契约时失败"
if output="$(RUS_ROOT="${sample}" bash "${contract_gate}" 2>&1)"; then
  fail "间接 helper reason 缺契约时应失败：${output}"
fi
[[ "${output}" == *"indirectReason"* ]] ||
  fail "契约门禁应点名间接 reason：${output}"

echo "==> 间接 helper reason 缺 locale 时失败"
if output="$(RRL_ROOT="${sample}" bash "${locale_gate}" 2>&1)"; then
  fail "间接 helper reason 缺 locale 时应失败：${output}"
fi
[[ "${output}" == *"indirectReason"* ]] ||
  fail "locale 门禁应点名间接 reason：${output}"
[[ "${output}" == *"PROJECT_VALIDATION_FAILED"* ]] ||
  fail "locale 门禁应解析 helper 的错误码：${output}"

echo "==> 补齐契约与 locale 后通过"
printf '%s\n' 'indirectReason' >>"${contract_file}"
cat >"${locale_dir}/zh.json" <<'JSON'
{"errors":{"PROJECT_VALIDATION_FAILED":{"existingReason":"已有原因","indirectReason":"间接原因"}}}
JSON
cat >"${locale_dir}/en.json" <<'JSON'
{"errors":{"PROJECT_VALIDATION_FAILED":{"existingReason":"Existing reason","indirectReason":"Indirect reason"}}}
JSON

RUS_ROOT="${sample}" bash "${contract_gate}" >/dev/null
RRL_ROOT="${sample}" bash "${locale_gate}" >/dev/null

echo "==> 未跟踪 Rust 文件的间接 helper reason 同样受检查"
cat >"${sample}/src-tauri/src/features/example/untracked.rs" <<'RS'
pub fn validation_error(reason: &'static str) -> CommandError {
    CommandError::new(CommandErrorCode::ProjectValidationFailed, "invalid")
        .with_reason(reason)
}

pub fn changed() {
    let _ = validation_error("untrackedReason");
}
RS
if output="$(RUS_ROOT="${sample}" bash "${contract_gate}" 2>&1)"; then
  fail "未跟踪文件的 reason 缺契约时应失败：${output}"
fi
[[ "${output}" == *"untrackedReason"* ]] ||
  fail "契约门禁应检查未跟踪文件：${output}"
if output="$(RRL_ROOT="${sample}" bash "${locale_gate}" 2>&1)"; then
  fail "未跟踪文件的 reason 缺 locale 时应失败：${output}"
fi
[[ "${output}" == *"untrackedReason"* ]] ||
  fail "locale 门禁应检查未跟踪文件：${output}"

echo "==> 跨文件 const 常量 reason 与 helper 常量参数同样受契约与 locale 门禁约束"
git_const_file="${sample}/src-tauri/src/git/constants.rs"
mkdir -p "$(dirname "${git_const_file}")"
cat >"${git_const_file}" <<'RS'
pub const PULL_CONFLICT_CONST: &str = "pullConflictConst";
pub const HELPER_CONST_REASON: &'static str = "helperConstReason";
RS
git -C "${sample}" add src-tauri/src/git/constants.rs
git -C "${sample}" commit -qm add-const-defs

cat >>"${source_file}" <<'RS'

pub fn const_error() -> CommandError {
    CommandError::new(CommandErrorCode::AgentSessionValidationFailed, "conflict")
        .with_reason(crate::git::constants::PULL_CONFLICT_CONST)
}

pub fn helper_const_error() -> CommandError {
    validation_error(HELPER_CONST_REASON)
}
RS

if output="$(RUS_ROOT="${sample}" bash "${contract_gate}" 2>&1)"; then
  fail "const 常量 reason 缺契约时应失败：${output}"
fi
[[ "${output}" == *"pullConflictConst"* ]] ||
  fail "契约门禁应点名 pullConflictConst：${output}"
[[ "${output}" == *"helperConstReason"* ]] ||
  fail "契约门禁应点名 helperConstReason：${output}"

if output="$(RRL_ROOT="${sample}" bash "${locale_gate}" 2>&1)"; then
  fail "const 常量 reason 缺 locale 时应失败：${output}"
fi
[[ "${output}" == *"pullConflictConst"* ]] ||
  fail "locale 门禁应点名 pullConflictConst：${output}"
[[ "${output}" == *"AGENT_SESSION_VALIDATION_FAILED"* ]] ||
  fail "locale 门禁应解析 const_error 的错误码：${output}"
[[ "${output}" == *"helperConstReason"* ]] ||
  fail "locale 门禁应点名 helperConstReason：${output}"
[[ "${output}" == *"PROJECT_VALIDATION_FAILED"* ]] ||
  fail "locale 门禁应解析 helper_const_error 的错误码：${output}"

printf '%s\n%s\n%s\n' 'untrackedReason' 'pullConflictConst' 'helperConstReason' >>"${contract_file}"
cat >"${locale_dir}/zh.json" <<'JSON'
{"errors":{"PROJECT_VALIDATION_FAILED":{"existingReason":"已有原因","indirectReason":"间接原因","untrackedReason":"未跟踪原因","helperConstReason":"常量助手原因"},"AGENT_SESSION_VALIDATION_FAILED":{"pullConflictConst":"拉取常量冲突"}}}
JSON
cat >"${locale_dir}/en.json" <<'JSON'
{"errors":{"PROJECT_VALIDATION_FAILED":{"existingReason":"Existing reason","indirectReason":"Indirect reason","untrackedReason":"Untracked reason","helperConstReason":"Helper const reason"},"AGENT_SESSION_VALIDATION_FAILED":{"pullConflictConst":"Pull conflict const"}}}
JSON

RUS_ROOT="${sample}" bash "${contract_gate}" >/dev/null
RRL_ROOT="${sample}" bash "${locale_gate}" >/dev/null

echo "==> 空 diff、非 src-tauri/src 与仅 *_tests.rs 改动早退通过（不触发全仓扫描）"
early_sample="${tmp_dir}/early-repo"
early_source="${early_sample}/src-tauri/src/features/example/ok.rs"
early_tests="${early_sample}/src-tauri/src/features/example/ok_tests.rs"
early_sentinel="${early_sample}/src-tauri/src/features/example/sentinel.rs"
early_locale="${early_sample}/src/shared/i18n/locales"
early_contract="${early_sample}/docs/architecture-design/tauri-contract.md"
mkdir -p "$(dirname "${early_source}")" "${early_locale}" "$(dirname "${early_contract}")"

printf 'pub fn ok() {}\n' >"${early_source}"
printf '#[test]\nfn ok_test() {}\n' >"${early_tests}"
printf '\xff\xfe\n' >"${early_sentinel}"
printf '# readme\n' >"${early_sample}/README.md"
printf '# Contract\n' >"${early_contract}"
printf '{}\n' >"${early_locale}/zh.json"
printf '{}\n' >"${early_locale}/en.json"

git -C "${early_sample}" init -q -b main
git -C "${early_sample}" config user.email test@example.com
git -C "${early_sample}" config user.name Test
git -C "${early_sample}" add .
git -C "${early_sample}" commit -qm baseline

RUS_ROOT="${early_sample}" bash "${contract_gate}" >/dev/null ||
  fail "空工作区时契约门禁应早退通过且不触发全仓扫描"
RRL_ROOT="${early_sample}" bash "${locale_gate}" >/dev/null ||
  fail "空工作区时 locale 门禁应早退通过且不触发全仓扫描"

printf '# readme updated\n' >"${early_sample}/README.md"
printf '# note\n' >"${early_sample}/docs/note.md"
RUS_ROOT="${early_sample}" bash "${contract_gate}" >/dev/null ||
  fail "仅改非 src-tauri/src 时契约门禁应早退通过且不触发全仓扫描"
RRL_ROOT="${early_sample}" bash "${locale_gate}" >/dev/null ||
  fail "仅改非 src-tauri/src 时 locale 门禁应早退通过且不触发全仓扫描"

printf '#[test]\nfn extra_test() {}\n' >>"${early_tests}"
printf '#[test]\nfn untracked_test() {}\n' >"${early_sample}/src-tauri/src/features/example/untracked_tests.rs"
RUS_ROOT="${early_sample}" bash "${contract_gate}" >/dev/null ||
  fail "仅改 *_tests.rs 时契约门禁应早退通过且不触发全仓扫描"
RRL_ROOT="${early_sample}" bash "${locale_gate}" >/dev/null ||
  fail "仅改 *_tests.rs 时 locale 门禁应早退通过且不触发全仓扫描"

git -C "${early_sample}" add README.md "${early_tests}"
git -C "${early_sample}" commit -qm non-prod-only
RUS_ROOT="${early_sample}" bash "${contract_gate}" --from HEAD~1 >/dev/null ||
  fail "--from HEAD~1 仅改非生产源码时契约门禁应早退通过"
RRL_ROOT="${early_sample}" bash "${locale_gate}" --from HEAD~1 >/dev/null ||
  fail "--from HEAD~1 仅改非生产源码时 locale 门禁应早退通过"

echo "==> features/issue/completion/ 仅检查直接 Err/ok_or/ok_or_else 裸 reason，不误报 JSON 或 with_value 键"
completion_file="${sample}/src-tauri/src/features/issue/completion/remote_close.rs"
mkdir -p "$(dirname "${completion_file}")"
cat >"${completion_file}" <<'RS'
pub fn ok_json(err: String) -> Result<(), String> {
    let payload = serde_json::json!({ "targetState": "completed" });
    let _ = payload.with_value("failedTargets", 1);
    Err(err)
}
RS
RRL_ROOT="${sample}" bash "${locale_gate}" >/dev/null ||
  fail "completion 文件中的 JSON/with_value camelCase 键不应误报缺失 locale"

cat >>"${completion_file}" <<'RS'

pub fn bad_bare(opt: Option<String>) -> Result<(), String> {
    let _ = Err("bareCompletionErr".to_string());
    let _ = opt.ok_or_else(|| "bareCompletionOkOrElse".to_string());
    Ok(())
}
RS
if output="$(RRL_ROOT="${sample}" bash "${locale_gate}" 2>&1)"; then
  fail "completion 文件真实裸 Err/ok_or_else reason 缺 locale 时应失败：${output}"
fi
[[ "${output}" == *"bareCompletionErr"* && "${output}" == *"bareCompletionOkOrElse"* ]] ||
  fail "locale 门禁应点名真实裸 reason：${output}"

echo "PASS: 间接 reason helper 与 const 常量引用同时受契约与 locale 门禁约束（含空 diff 早退）"
