#!/usr/bin/env bash
# 契约测试：check-rust-user-strings.sh 拦截生产源码中文字符串，豁免注释与纯测试文件。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
gate="${repo_root}/scripts/check-rust-user-strings.sh"

tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

init_repo() {
  local dir="$1"
  mkdir -p "${dir}/src-tauri/src/agent/tui_start_tests"
  git -C "${dir}" init -q -b main
  git -C "${dir}" config user.email "redwhisk@example.test"
  git -C "${dir}" config user.name "RedWhisk Test"
  cat >"${dir}/src-tauri/src/latest_output_writer.rs" <<'EOF'
pub fn label() -> &'static str {
    "ok"
}
EOF
  cat >"${dir}/src-tauri/src/agent/foo_tests.rs" <<'EOF'
#[test]
fn base() {}
EOF
  git -C "${dir}" add src-tauri/src
  git -C "${dir}" commit -q -m "base"
}

run_gate() {
  local dir="$1"
  shift
  RUS_ROOT="${dir}" bash "${gate}" "$@" 2>&1
}

echo "==> 含 test 子串的生产文件新增中文字符串字面量必须失败"
sample="${tmp_dir}/repo"
init_repo "${sample}"
printf '\npub fn bad() -> &'\''static str { "生产错误" }\n' >>"${sample}/src-tauri/src/latest_output_writer.rs"
if output="$(run_gate "${sample}")"; then
  fail "生产文件 latest_output_writer.rs 新增中文字符串应失败：${output}"
fi
[[ "${output}" == *"latest_output_writer.rs:"* ]] || fail "失败信息应定位到 latest_output_writer.rs：${output}"

echo "==> 同生产文件仅新增中文注释应通过"
git -C "${sample}" checkout -q -- src-tauri/src/latest_output_writer.rs
printf '\n// 中文注释说明\n/// 文档注释\npub fn ok() -> &'\''static str { "ok_code" }\n' >>"${sample}/src-tauri/src/latest_output_writer.rs"
output="$(run_gate "${sample}")" || fail "仅新增中文注释应通过：${output}"

echo "==> 已跟踪与未跟踪纯测试文件新增中文字符串均豁免通过"
printf '\n#[test]\nfn tracked_cjk() { let _s = "思考过程"; }\n' >>"${sample}/src-tauri/src/agent/foo_tests.rs"
printf '#[test]\nfn unit_a() { let _s = "测试输入"; }\n' >"${sample}/src-tauri/src/agent/bar_test.rs"
printf 'pub fn helper() -> &'\''static str { "夹具" }\n' >"${sample}/src-tauri/src/agent/bar_test_support.rs"
printf '#[test]\nfn mod_tests() { let _s = "模块测试"; }\n' >"${sample}/src-tauri/src/agent/tests.rs"
printf '#[test]\nfn meta() { let _s = "元数据测试"; }\n' >"${sample}/src-tauri/src/agent/tests_metadata.rs"
printf 'pub fn shared() -> &'\''static str { "共享夹具"; }\n' >"${sample}/src-tauri/src/agent/test_support.rs"
printf '#[test]\nfn sub() { let _s = "子目录测试"; }\n' >"${sample}/src-tauri/src/agent/tui_start_tests/case.rs"
output="$(run_gate "${sample}")" || fail "纯测试文件新增中文夹具应通过：${output}"

echo "==> --from HEAD~1 口径：纯测试文件通过、生产文件中文字符串失败"
git -C "${sample}" add src-tauri/src
git -C "${sample}" commit -q -m "tests with cjk"
output="$(run_gate "${sample}" --from HEAD~1)" || fail "--from 下纯测试文件中文夹具应通过：${output}"

base_sha="$(git -C "${sample}" rev-parse HEAD)"
printf '\npub fn err_msg() -> &'\''static str { "用户报错" }\n' >>"${sample}/src-tauri/src/latest_output_writer.rs"
git -C "${sample}" add src-tauri/src/latest_output_writer.rs
git -C "${sample}" commit -q -m "prod cjk"
if output="$(run_gate "${sample}" --from "${base_sha}")"; then
  fail "--from 应拦截生产文件新增中文字符串：${output}"
fi
[[ "${output}" == *"latest_output_writer.rs:"* ]] || fail "--from 失败应点名 latest_output_writer.rs：${output}"

echo "==> 生产文件内嵌 #[cfg(test)] 块新增中文字符串豁免，块外与分号声明后仍拦截"
cfg_sample="${tmp_dir}/cfg-repo"
init_repo "${cfg_sample}"
cat >>"${cfg_sample}/src-tauri/src/latest_output_writer.rs" <<'EOF'

#[cfg(test)]
mod inline_tests {
    #[test]
    fn cjk_assertion() {
        let _s = "内嵌测试中文断言";
    }
}
EOF
output="$(run_gate "${cfg_sample}")" || fail "工作区模式生产文件内嵌 #[cfg(test)] 中文断言应通过：${output}"
git -C "${cfg_sample}" add src-tauri/src/latest_output_writer.rs
git -C "${cfg_sample}" commit -q -m "inline cfg test cjk"
output="$(run_gate "${cfg_sample}" --from HEAD~1)" || fail "--from 模式生产文件内嵌 #[cfg(test)] 中文断言应通过：${output}"

cat >>"${cfg_sample}/src-tauri/src/latest_output_writer.rs" <<'EOF'

pub fn after_cfg_test() -> &'static str {
    "块外生产中文"
}
EOF
if output="$(run_gate "${cfg_sample}")"; then
  fail "内嵌 #[cfg(test)] 块闭合后的生产中文字符串应被拦截：${output}"
fi
[[ "${output}" == *"latest_output_writer.rs:"* ]] || fail "块外失败应定位到 latest_output_writer.rs：${output}"
git -C "${cfg_sample}" checkout -q -- src-tauri/src/latest_output_writer.rs

cat >>"${cfg_sample}/src-tauri/src/latest_output_writer.rs" <<'EOF'

#[cfg(test)]
mod external_tests;
pub fn after_semicolon_decl() -> &'static str {
    "分号声明后生产中文"
}
EOF
if output="$(run_gate "${cfg_sample}")"; then
  fail "#[cfg(test)] 分号声明后的生产中文字符串应被拦截：${output}"
fi
[[ "${output}" == *"latest_output_writer.rs:"* ]] || fail "分号声明后失败应定位到 latest_output_writer.rs：${output}"

git -C "${cfg_sample}" add src-tauri/src/latest_output_writer.rs
git -C "${cfg_sample}" commit -q -m "after decl prod cjk"
if output="$(run_gate "${cfg_sample}" --from HEAD~1)"; then
  fail "--from 模式分号声明后的生产中文字符串应被拦截：${output}"
fi
[[ "${output}" == *"latest_output_writer.rs:"* ]] || fail "--from 分号声明后失败应定位到 latest_output_writer.rs：${output}"

echo "==> 按 hunk 净增判定：重缩进通过、净增失败、结构体字段 #[cfg(test)] 后生产中文仍拦截"
hunk_sample="${tmp_dir}/hunk-repo"
mkdir -p "${hunk_sample}/src-tauri/src"
git -C "${hunk_sample}" init -q -b main
git -C "${hunk_sample}" config user.email "redwhisk@example.test"
git -C "${hunk_sample}" config user.name "RedWhisk Test"
cat >"${hunk_sample}/src-tauri/src/service.rs" <<'EOF'
pub fn legacy() -> &'static str {
    "存量中文文案"
}
EOF
git -C "${hunk_sample}" add src-tauri/src/service.rs
git -C "${hunk_sample}" commit -q -m "legacy cjk"

# 1) 仅缩进/换行搬移存量中文应放行
cat >"${hunk_sample}/src-tauri/src/service.rs" <<'EOF'
pub fn legacy() -> &'static str {
        "存量中文文案"
}
EOF
output="$(run_gate "${hunk_sample}")" || fail "仅重缩进既有中文字符串应通过：${output}"

# 2) 同 hunk 重缩进同时复制一份（净增 +1）应拦截
cat >"${hunk_sample}/src-tauri/src/service.rs" <<'EOF'
pub fn legacy() -> (&'static str, &'static str) {
        ("存量中文文案", "存量中文文案")
}
EOF
if output="$(run_gate "${hunk_sample}")"; then
  fail "同 hunk 复制存量中文导致净增 +1 应失败：${output}"
fi
[[ "${output}" == *"service.rs:"* ]] || fail "净增失败应定位到 service.rs：${output}"

# 3) 结构体含 #[cfg(test)] 字段后新增生产中文字符串必须拦截
git -C "${hunk_sample}" checkout -q -- src-tauri/src/service.rs
cat >>"${hunk_sample}/src-tauri/src/service.rs" <<'EOF'

pub struct S {
    #[cfg(test)]
    flag: bool,
}

impl S {
    pub fn bad_after_field() -> &'static str {
        "字段属性后生产中文"
    }
}
EOF
if output="$(run_gate "${hunk_sample}")"; then
  fail "结构体字段 #[cfg(test)] 后新增生产中文应失败：${output}"
fi
[[ "${output}" == *"service.rs:"* ]] || fail "结构体字段后失败应定位到 service.rs：${output}"

echo "PASS: rust-user-strings-gate"
