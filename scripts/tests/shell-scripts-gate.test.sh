#!/usr/bin/env bash
# 契约测试：check-shell-scripts.sh 必须执行 bash -n 并拦截 bash 4+ 语法，同时豁免注释与非 shell heredoc。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
gate="${repo_root}/scripts/check-shell-scripts.sh"

tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

sample="${tmp_dir}/repo"
mkdir -p "${sample}/scripts/tests" "${sample}/scripts/hooks"
cp "${gate}" "${sample}/scripts/check-shell-scripts.sh"
chmod +x "${sample}/scripts/check-shell-scripts.sh"

cat >"${sample}/scripts/good.sh" <<'SH'
#!/usr/bin/env bash
# 兼容说明：禁止 declare -A、mapfile、readarray 或 exec {fd}>>
set -euo pipefail
arr=()
arr+=("ok")
python3 - <<'PY'
text = "declare -A mapfile readarray"
print(text)
PY
cat <<'USAGE'
示例文本不可出现 mapfile 误报
USAGE
printf '%s\n' "${arr[@]}"
SH

git -C "${sample}" init -q -b main
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"
git -C "${sample}" add .
git -C "${sample}" -c commit.gpgsign=false commit -q -m "init"

echo "==> 合法 bash 3.2 脚本（含注释与非 shell heredoc）通过"
CSS_ROOT="${sample}" bash "${sample}/scripts/check-shell-scripts.sh" --all >/dev/null ||
  fail "合法 bash 3.2 脚本应通过"

echo "==> 语法错误必须拦截"
printf 'if true; then\n' >"${sample}/scripts/bad-syntax.sh"
if out_syn="$(CSS_ROOT="${sample}" bash "${sample}/scripts/check-shell-scripts.sh" 2>&1)"; then
  fail "语法错误脚本应失败：${out_syn}"
fi
rm -f "${sample}/scripts/bad-syntax.sh"

echo "==> 逐项拦截 bash 4+ 语法（declare -A / local -A / exec {fd} / mapfile / readarray / |& / &>>）"
check_banned() {
  local name="$1"
  local line="$2"
  local target="${sample}/scripts/banned-${name}.sh"
  printf '#!/usr/bin/env bash\n%s\n' "${line}" >"${target}"
  if out_ban="$(CSS_ROOT="${sample}" bash "${sample}/scripts/check-shell-scripts.sh" 2>&1)"; then
    rm -f "${target}"
    fail "应拦截 ${name}（${line}）：${out_ban}"
  fi
  rm -f "${target}"
}

check_banned "declare_assoc" 'declare -A my_map=()'
check_banned "local_assoc" 'f() { local -A my_map=(); }'
check_banned "exec_fd_var" 'exec {myfd}>>"/tmp/x"'
check_banned "mapfile" 'mapfile -t lines < /dev/null'
check_banned "readarray" 'readarray -t lines < /dev/null'
check_banned "pipe_amp" 'echo hi |& cat'
check_banned "redir_amp" 'echo hi &>>/dev/null'

echo "==> # allow-bash4: 显式豁免允许放行"
cat >"${sample}/scripts/exempt.sh" <<'SH'
#!/usr/bin/env bash
declare -A intentional # allow-bash4: test
SH
CSS_ROOT="${sample}" bash "${sample}/scripts/check-shell-scripts.sh" >/dev/null ||
  fail "# allow-bash4: 行应允许放行"
rm -f "${sample}/scripts/exempt.sh"

echo "==> --cached 与 --from 模式正常校验"
printf '#!/usr/bin/env bash\nmapfile -t x < /dev/null\n' >"${sample}/scripts/staged-bad.sh"
git -C "${sample}" add scripts/staged-bad.sh
if out_cached="$(CSS_ROOT="${sample}" bash "${sample}/scripts/check-shell-scripts.sh" --cached 2>&1)"; then
  fail "--cached 模式应拦截暂存违规脚本：${out_cached}"
fi
git -C "${sample}" reset -q -- scripts/staged-bad.sh
rm -f "${sample}/scripts/staged-bad.sh"

printf '#!/usr/bin/env bash\necho ok\n' >"${sample}/scripts/hooks/pre-commit"
chmod +x "${sample}/scripts/hooks/pre-commit"
git -C "${sample}" add scripts/hooks/pre-commit
git -C "${sample}" -c commit.gpgsign=false commit -q -m "add hook"
CSS_ROOT="${sample}" bash "${sample}/scripts/check-shell-scripts.sh" --from HEAD~1 >/dev/null ||
  fail "--from HEAD~1 检查 hooks 脚本应通过"

echo "PASS: Shell 脚本语法与 bash 3.2 兼容性门禁测试全部通过"
