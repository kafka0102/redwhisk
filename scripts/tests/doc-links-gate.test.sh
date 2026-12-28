#!/usr/bin/env bash
# 契约测试：check-doc-links.mjs 拦截失效 Markdown 相对链接、现行文档反引号代码路径、新增行裸源码文件名、显式路径+符号缺失与新增未导出符号，豁免历史归档中的源码链接，支持 --cached 与 --from。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
gate="${repo_root}/scripts/check-doc-links.mjs"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

sample="${tmp_dir}/repo"
mkdir -p \
  "${sample}/docs/sub" \
  "${sample}/docs/architecture-design" \
  "${sample}/docs/superpowers/plans" \
  "${sample}/src/app" \
  "${sample}/src-tauri/src/features/project"
git -C "${sample}" init -q
git -C "${sample}" config user.email "redwhisk@example.test"
git -C "${sample}" config user.name "RedWhisk Test"

printf 'export const demo = 1;\n' >"${sample}/src/app/demo.tsx"
printf 'pub fn ok() {}\n' >"${sample}/src-tauri/src/features/project/commands.rs"
printf '# Exists\n' >"${sample}/docs/sub/target.md"
cat >"${sample}/docs/ok.md" <<'MD'
[valid](./sub/target.md#L1-L2)
[external](https://example.com/nope)
`[inline](./missing-inline.md)`

```markdown
[fenced](./missing-fenced.md)
```
MD

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

echo "==> 有效链接与代码块占位通过"
DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null ||
  fail "合法相对链接不应失败"

cat >"${sample}/docs/bad.md" <<'MD'
[broken](./sub/does-not-exist.md)
MD

echo "==> 失效相对链接失败"
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "存在失效相对链接时应失败"
fi

echo "==> --cached 模式仅检查已暂存 md"
git -C "${sample}" add docs/ok.md
DOC_LINKS_ROOT="${sample}" node "${gate}" --cached >/dev/null ||
  fail "仅暂存 ok.md 时 --cached 不应因未暂存 bad.md 失败"

git -C "${sample}" add docs/bad.md
if DOC_LINKS_ROOT="${sample}" node "${gate}" --cached >/dev/null 2>&1; then
  fail "暂存 bad.md 时 --cached 应失败"
fi
rm -f "${sample}/docs/bad.md"
git -C "${sample}" reset -q -- docs/bad.md

echo "==> 历史归档 docs/superpowers/plans/** 豁免已删除源码链接，但仍拦截缺失文档互链"
cat >"${sample}/docs/superpowers/plans/old-plan.md" <<'MD'
[deleted source](../../../src/app/removed-old-view.tsx)
[valid md](../../sub/target.md)
MD
DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null ||
  fail "历史归档中的旧源码链接应豁免，实际失败"

cat >"${sample}/docs/superpowers/plans/broken-doc-link.md" <<'MD'
[missing md](../../sub/missing-doc.md)
MD
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "历史归档中的失效文档互链仍应失败"
fi
rm -f "${sample}/docs/superpowers/plans/broken-doc-link.md"

echo "==> 现行文档反引号代码路径全量校验与构建产物忽略"
cat >"${sample}/docs/architecture-design/sample.md" <<'MD'
有效路径 `src/app/demo.tsx#L1` 与产物说明 `src-tauri/target/release/bundle/app`。
白名单 `vitest.config.ts`、`mod.rs` 与链接标签 [`demo.tsx`](../../src/app/demo.tsx)。
```ts
const ignored = `src/does-not-exist.ts` `ignored-bare.tsx`;
```
MD
cat >"${sample}/docs/architecture-design/tauri-contract.md" <<'MD'
| cmd | `features/project/commands.rs` | `app/demo.tsx` |
MD
DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null ||
  fail "现行文档合法反引号路径应通过"

cat >"${sample}/docs/architecture-design/broken-code-path.md" <<'MD'
失效路径 `src/app/not-found.tsx`。
MD
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "现行文档失效 src/ 反引号路径应失败"
fi
rm -f "${sample}/docs/architecture-design/broken-code-path.md"

cat >"${sample}/docs/architecture-design/tauri-contract.md" <<'MD'
| cmd | `features/project/missing.rs` | `app/demo.tsx` |
MD
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "tauri-contract.md 失效缩写路径应失败"
fi
cat >"${sample}/docs/architecture-design/tauri-contract.md" <<'MD'
| cmd | `features/project/commands.rs` | `app/demo.tsx` |
MD

echo "==> 现行文档新增/改动行裸源码文件名棘轮（默认 / --cached / --from）"
cat >"${sample}/docs/architecture-design/legacy.md" <<'MD'
存量基线包含 `legacy-file.tsx` 与 `legacy_mod.rs`。
MD
# 提交基线：存量裸文件名一旦已在基线提交内，默认、--cached 与 --from HEAD 均应放行
git -C "${sample}" add .
git -C "${sample}" commit -q -m "base with legacy doc"
DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null ||
  fail "存量已提交裸文件名不应被误拦"
DOC_LINKS_ROOT="${sample}" node "${gate}" --from HEAD >/dev/null ||
  fail "--from HEAD 无新增改动时不应被存量裸文件名误拦"

printf '新增行违规提及 `new-bare.tsx`。\n' >>"${sample}/docs/architecture-design/legacy.md"
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "默认模式新增裸源码文件名应失败"
fi

git -C "${sample}" add docs/architecture-design/legacy.md
if DOC_LINKS_ROOT="${sample}" node "${gate}" --cached >/dev/null 2>&1; then
  fail "--cached 模式新增裸源码文件名应失败"
fi

git -C "${sample}" commit -q -m "add bare filename"
DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null ||
  fail "无未提交改动时默认模式应通过"
if DOC_LINKS_ROOT="${sample}" node "${gate}" --from HEAD~1 >/dev/null 2>&1; then
  fail "--from HEAD~1 应拦截该段 diff 新增的裸源码文件名"
fi

echo "==> 参数冲突（如 --cached 与 --from HEAD）应退出 2"
set +e
DOC_LINKS_ROOT="${sample}" node "${gate}" --cached --from HEAD >/dev/null 2>&1
rc_conflict=$?
set -e
[[ "${rc_conflict}" == "2" ]] || fail "--cached --from HEAD 冲突应退出 2，实际为 ${rc_conflict}"

echo "==> 现行文档花括号路径与目录缩写展开校验"
mkdir -p "${sample}/src/features/agents/composer" "${sample}/src/features/agents/pane"
printf '# Other\n' >"${sample}/docs/sub/other.md"
printf 'export const extra = 2;\n' >"${sample}/src/app/extra.tsx"
cat >"${sample}/docs/architecture-design/brace-sample.md" <<'MD'
合法文件缩写 `docs/sub/{target,other}.md` 与 `src/app/{demo,extra}.tsx`。
合法目录缩写 `features/agents/{composer,pane}/`。
豁免通配符与单占位符 `scripts/check-*.{sh,mjs}`、`agent-attachments/{session_id}`。
MD
DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null ||
  fail "合法花括号路径与目录缩写应通过"

cat >"${sample}/docs/architecture-design/brace-sample.md" <<'MD'
失效文件缩写 `src/app/{demo,missing}.tsx`。
MD
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "包含不存在文件的花括号路径缩写应失败"
fi

cat >"${sample}/docs/architecture-design/brace-sample.md" <<'MD'
失效目录缩写 `features/agents/{composer,removed-dir}/`。
MD
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "包含不存在目录的花括号路径缩写应失败"
fi
rm -f "${sample}/docs/architecture-design/brace-sample.md"

echo "==> 现行文档显式路径+符号存在性与新增行未导出符号棘轮"
cat >"${sample}/src/app/demo.tsx" <<'TSX'
export const demo = 1;
const internalHelper = () => 2;
TSX
cat >"${sample}/src-tauri/src/features/project/commands.rs" <<'RS'
pub fn ok() {}
fn private_helper() {}
RS
git -C "${sample}" add src/app/demo.tsx src-tauri/src/features/project/commands.rs

cat >"${sample}/docs/architecture-design/symbol-ok.md" <<'MD'
合法导出：`demo`（`src/app/demo.tsx`）与 `src-tauri/src/features/project/commands.rs::ok`。
存量私有反例：`src/app/demo.tsx`（`internalHelper`）与 `private_helper`（`src-tauri/src/features/project/commands.rs`）。
MD
git -C "${sample}" add docs/architecture-design/symbol-ok.md
git -C "${sample}" commit -q -m "base with valid exported and legacy private symbols"

DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null ||
  fail "合法导出符号与基线存量私有符号不应失败"
DOC_LINKS_ROOT="${sample}" node "${gate}" --from HEAD >/dev/null ||
  fail "--from HEAD 无新增改动时不应被存量私有符号误拦"

cat >"${sample}/docs/architecture-design/symbol-missing.md" <<'MD'
缺失符号：`src/app/demo.tsx` 的 `doesNotExist`。
MD
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "现行文档引用不存在符号应失败"
fi
rm -f "${sample}/docs/architecture-design/symbol-missing.md"

cat >"${sample}/docs/architecture-design/symbol-private-new.md" <<'MD'
新增直接引用：`src/app/demo.tsx` 的 `internalHelper`。
MD
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "默认模式新增引用未导出符号（无内部定语）应失败"
fi
git -C "${sample}" add docs/architecture-design/symbol-private-new.md
if DOC_LINKS_ROOT="${sample}" node "${gate}" --cached >/dev/null 2>&1; then
  fail "--cached 模式新增引用未导出符号（无内部定语）应失败"
fi
git -C "${sample}" commit -q -m "add unexported symbol without qualifier"
if DOC_LINKS_ROOT="${sample}" node "${gate}" --from HEAD~1 >/dev/null 2>&1; then
  fail "--from HEAD~1 应拦截新增引用未导出符号"
fi

cat >"${sample}/docs/architecture-design/symbol-private-qualified.md" <<'MD'
带定语说明：`src/app/demo.tsx` 的 `internalHelper`（内部实现）与 `src-tauri/src/features/project/commands.rs::private_helper`（未导出辅助）。
MD
DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null ||
  fail "带内部/未导出定语引用私有符号应通过"

echo "==> docs/domain/ 纳入现行文档检查"
mkdir -p "${sample}/docs/domain"
cat >"${sample}/docs/domain/state-machine.md" <<'MD'
失效路径 `src/app/removed-domain.tsx`
MD
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "docs/domain/ 中的失效代码路径应被拦截"
fi
cat >"${sample}/docs/domain/state-machine.md" <<'MD'
合法路径 `src/app/demo.tsx`
MD
DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null ||
  fail "docs/domain/ 中的合法路径应通过"

echo "==> 触及计划目录时校验 README 与任务元数据状态一致性，不误伤未改动历史计划"
mkdir -p "${sample}/docs/superpowers/plans/legacy-plan" "${sample}/docs/superpowers/plans/active-plan"
cat >"${sample}/docs/superpowers/plans/legacy-plan/README.md" <<'MD'
| 编号 | 任务 | 状态 |
| --- | --- | --- |
| 1 | [历史任务](./task-01-old.md) | 已完成 |
MD
cat >"${sample}/docs/superpowers/plans/legacy-plan/task-01-old.md" <<'MD'
| 项目 | 内容 |
| --- | --- |
| 状态 | 可开始 |
MD
cat >"${sample}/docs/superpowers/plans/active-plan/README.md" <<'MD'
| 编号 | 任务文档 | GitHub Issue | 状态 |
| --- | --- | --- | --- |
| T01 | [任务 1](./task-01-first.md) | #1 | 待开始 |
MD
cat >"${sample}/docs/superpowers/plans/active-plan/task-01-first.md" <<'MD'
| 项目 | 内容 |
| --- | --- |
| 状态 | 待开始 |
MD
git -C "${sample}" add docs/domain docs/superpowers/plans
git -C "${sample}" commit -q -m "add domain and plans baseline"

DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null ||
  fail "未触及不一致历史计划目录时不应误报"

cat >"${sample}/docs/superpowers/plans/active-plan/README.md" <<'MD'
| 编号 | 任务文档 | GitHub Issue | 状态 |
| --- | --- | --- | --- |
| T01 | [任务 1](./task-01-first.md) | #1 | 可开始 |
MD
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "默认模式 README 状态与 task-01 不一致应失败"
fi
git -C "${sample}" add docs/superpowers/plans/active-plan/README.md
if DOC_LINKS_ROOT="${sample}" node "${gate}" --cached >/dev/null 2>&1; then
  fail "--cached 模式 README 状态与 task-01 不一致应失败"
fi
git -C "${sample}" commit -q -m "readme mismatched status"
if DOC_LINKS_ROOT="${sample}" node "${gate}" --from HEAD~1 >/dev/null 2>&1; then
  fail "--from HEAD~1 应拦截 README 与 task-01 状态不一致"
fi

cat >"${sample}/docs/superpowers/plans/active-plan/task-01-first.md" <<'MD'
| 项目 | 内容 |
| --- | --- |
| 状态 | 可开始 |
MD
git -C "${sample}" add docs/superpowers/plans/active-plan/task-01-first.md
git -C "${sample}" commit -q -m "align task-01 status"
DOC_LINKS_ROOT="${sample}" node "${gate}" --from HEAD~2 >/dev/null ||
  fail "README 与 task-01 状态对齐后 --from 应通过"

echo "==> app_preferences 偏好键漂移校验"
mkdir -p "${sample}/src-tauri/src/db"
cat >"${sample}/src-tauri/src/db/app_preferences_repository.rs" <<'RS'
pub const ENABLE_PLANNING_STAGE_PREFERENCE_KEY: &str = "enable_planning_stage";
pub const LAST_USED_AGENT_LAUNCH_PREFERENCE_KEY: &str = "last_used_agent_launch";
RS
cat >"${sample}/docs/domain/data-model.md" <<'MD'
合法键 `app_preferences.enable_planning_stage`、表列 `app_preferences.key`、`app_preferences.last_used_agent_launch` 与退役键 `app_preferences.window_mode`。
MD
DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null ||
  fail "合法与退役 app_preferences 键及表列名应通过"

cat >"${sample}/docs/domain/data-model.md" <<'MD'
错误草案键 `issue_board_enable_planning`。
MD
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "旧草案偏好键 issue_board_enable_planning 应被拦截"
fi

cat >"${sample}/docs/domain/data-model.md" <<'MD'
未知偏好键 `app_preferences.bogus_stage_key`。
MD
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "未定义 app_preferences.bogus_stage_key 应被拦截"
fi
rm -f "${sample}/docs/domain/data-model.md"

echo "==> 改动/新增 Markdown EOF 换行符检查"
printf '# Missing NL' >"${sample}/docs/no-nl.md"
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "默认模式新增缺少 EOF 换行符的 md 应失败"
fi
if DOC_LINKS_ROOT="${sample}" node "${gate}" --files docs/no-nl.md >/dev/null 2>&1; then
  fail "--files 模式缺少 EOF 换行符的 md 应失败"
fi
git -C "${sample}" add docs/no-nl.md
if DOC_LINKS_ROOT="${sample}" node "${gate}" --cached >/dev/null 2>&1; then
  fail "--cached 模式缺少 EOF 换行符的 md 应失败"
fi
git -C "${sample}" commit -q -m "add md without trailing newline"
if DOC_LINKS_ROOT="${sample}" node "${gate}" --from HEAD~1 >/dev/null 2>&1; then
  fail "--from 模式应拦截新增缺少 EOF 换行符的 md"
fi
printf '# Fixed NL\n' >"${sample}/docs/no-nl.md"
git -C "${sample}" add docs/no-nl.md
git -C "${sample}" commit -q -m "fix md trailing newline"
DOC_LINKS_ROOT="${sample}" node "${gate}" --from HEAD~1 >/dev/null ||
  fail "补齐 EOF 换行符后 --from 应通过"

echo "==> 新增 ADR 纳入现行文档路径与符号校验，历史 ADR 不误报"
mkdir -p "${sample}/docs/adr"
cat >"${sample}/docs/adr/0001-legacy.md" <<'MD'
历史归档引用 `src/app/removed-legacy.tsx` 与 `src/app/demo.tsx` 的 `oldDeletedSymbol`。
MD
git -C "${sample}" add docs/adr/0001-legacy.md
git -C "${sample}" commit -q -m "add legacy adr baseline"
DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null ||
  fail "基线已提交历史 ADR 不应触发路径/符号校验"
DOC_LINKS_ROOT="${sample}" node "${gate}" --from HEAD >/dev/null ||
  fail "--from HEAD 不应误报基线历史 ADR"

cat >"${sample}/docs/adr/0099-new.md" <<'MD'
新增 ADR 错误路径 `src/app/not-exist-adr.tsx` 与错误符号 `src/app/demo.tsx` 的 `doesNotExist`。
MD
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "默认模式新增 ADR 含失效路径/符号应失败"
fi
git -C "${sample}" add docs/adr/0099-new.md
if DOC_LINKS_ROOT="${sample}" node "${gate}" --cached >/dev/null 2>&1; then
  fail "--cached 模式新增 ADR 含失效路径/符号应失败"
fi
git -C "${sample}" commit -q -m "add bad new adr"
if DOC_LINKS_ROOT="${sample}" node "${gate}" --from HEAD~1 >/dev/null 2>&1; then
  fail "--from 模式应拦截新增 ADR 失效路径/符号"
fi

cat >"${sample}/docs/adr/0099-new.md" <<'MD'
新增 ADR 正确引用 `src/app/demo.tsx` 的 `demo`。
MD
git -C "${sample}" add docs/adr/0099-new.md
git -C "${sample}" commit -q -m "fix new adr"
DOC_LINKS_ROOT="${sample}" node "${gate}" --from HEAD~2 >/dev/null ||
  fail "新增 ADR 修正为真实路径与导出符号后 --from 应通过"

echo "==> ADR 状态术语与 docs/adr/README.md 索引一致性校验"
cat >"${sample}/docs/adr/README.md" <<'MD'
# ADR 索引

状态术语：`草案（Draft）` / `采纳（待执行）` / `采纳（已执行）`。

[0099 示例](./0099-new.md)（待执行）
MD
cat >"${sample}/docs/adr/0099-new.md" <<'MD'
# 0099. 示例

## 状态

已实施。
MD
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "ADR 0099 使用非统一状态术语「已实施。」应失败"
fi

cat >"${sample}/docs/adr/0099-new.md" <<'MD'
# 0099. 示例

## 状态

采纳（已执行）。
MD
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "README 仍标（待执行）而 ADR 已执行应失败"
fi
git -C "${sample}" add docs/adr/README.md docs/adr/0099-new.md
if DOC_LINKS_ROOT="${sample}" node "${gate}" --cached >/dev/null 2>&1; then
  fail "--cached 模式 README 仍标（待执行）而 ADR 已执行应失败"
fi

cat >"${sample}/docs/adr/README.md" <<'MD'
# ADR 索引

状态术语：`草案（Draft）` / `采纳（待执行）` / `采纳（已执行）`。

[0099 示例](./0099-new.md)
MD
cat >"${sample}/docs/adr/0099-new.md" <<'MD'
# 0099. 示例

## 状态

采纳（待执行）。
MD
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "ADR 为待执行而 README 缺少（待执行）应失败"
fi

cat >"${sample}/docs/adr/0099-new.md" <<'MD'
# 0099. 示例

## 状态

采纳（已执行）。
MD
git -C "${sample}" add docs/adr/README.md docs/adr/0099-new.md
git -C "${sample}" commit -q -m "align adr status and readme"
DOC_LINKS_ROOT="${sample}" node "${gate}" --from HEAD~1 >/dev/null ||
  fail "ADR 0099 与 README 状态对齐后 --from 应通过"

echo "==> --from 模式遇到未跟踪/未提交 md 改动时打印告警，裸跑仍拦出裸文件名"
cat >"${sample}/docs/adr/0100-untracked.md" <<'MD'
# 0100. 未跟踪

## 状态

采纳（已执行）。

引用裸文件名 `demo.tsx`。
MD
from_warn_out="$(DOC_LINKS_ROOT="${sample}" node "${gate}" --from HEAD~1 2>&1)" ||
  fail "--from 遇未跟踪 md 应仅告警并退出 0：${from_warn_out}"
grep -Fq '[告警] --from HEAD~1 仅校验 HEAD~1..HEAD 已提交改动' <<<"${from_warn_out}" ||
  fail "--from 缺少未跟踪 md 跳过告警：${from_warn_out}"
grep -Fq '个未提交/未跟踪 Markdown 改动' <<<"${from_warn_out}" ||
  fail "--from 告警文案不正确：${from_warn_out}"
if DOC_LINKS_ROOT="${sample}" node "${gate}" >/dev/null 2>&1; then
  fail "裸跑 check-doc-links.mjs 应拦出未跟踪 ADR 中的裸文件名"
fi
rm -f "${sample}/docs/adr/0100-untracked.md"

echo "PASS: doc links gate"
