#!/usr/bin/env bash
# 聚焦改动文件的前端分支覆盖率门禁脚本：对改动到的 src/*.{ts,tsx} 生产文件
# 自动定位关联单测并输出 Vitest v8 text 覆盖率表，校验 diff 新增/改动行无未覆盖分支。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${CBC_ROOT:-$(cd "${SCRIPT_DIR}/.." && pwd)}"

if [[ -f "${SCRIPT_DIR}/gate-runtime.sh" ]]; then
  # shellcheck source=scripts/gate-runtime.sh
  source "${SCRIPT_DIR}/gate-runtime.sh"
else
  run_with_gate_priority() { "$@"; }
fi

usage() {
  printf '%s\n' \
    "用法:" \
    "  check-changed-branch-coverage.sh                         检查工作区未提交/未跟踪改动到的前端生产文件" \
    "  check-changed-branch-coverage.sh --from <ref>            检查 <ref>..HEAD 改动到的前端生产文件" \
    "  check-changed-branch-coverage.sh [--from <ref>] --files f1 [f2 ...] [--tests t1 [t2 ...]]" \
    "  check-changed-branch-coverage.sh --allow-unmatched [...]  未自动匹配到关联单测时打印 --tests 提示并退出 0" \
    "  check-changed-branch-coverage.sh --warn-only [...]        仅输出未覆盖分支提示，不退出非 0" \
    "  ALLOW_UNCOVERED_BRANCHES=1 ...                            显式放行无法测到的兜底未覆盖分支" \
    "  check-changed-branch-coverage.sh -h | --help"
}

mode="worktree"
from_ref=""
allow_unmatched=0
warn_only=0
manual_files=()
manual_tests=()
tests_arg_seen=0
parsing_target="files"

append_csv_items() {
  local raw="$1"
  local target="$2"
  local item
  IFS=',' read -ra _parts <<< "${raw}"
  for item in "${_parts[@]+"${_parts[@]}"}"; do
    [[ -n "${item}" ]] || continue
    if [[ "${target}" == "files" ]]; then
      manual_files+=("${item}")
    else
      manual_tests+=("${item}")
    fi
  done
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --allow-unmatched)
      allow_unmatched=1
      shift
      ;;
    --warn-only)
      warn_only=1
      shift
      ;;
    --from)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "错误：--from 需要提供 git ref" >&2
        exit 2
      fi
      if [[ "${mode}" != "files" ]]; then
        mode="from"
      fi
      from_ref="$2"
      shift 2
      ;;
    --from=*)
      if [[ "${mode}" != "files" ]]; then
        mode="from"
      fi
      from_ref="${1#--from=}"
      [[ -n "${from_ref}" ]] || { echo "错误：--from 需要提供 git ref" >&2; exit 2; }
      shift
      ;;
    --files)
      mode="files"
      parsing_target="files"
      shift
      ;;
    --tests)
      tests_arg_seen=1
      parsing_target="tests"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "未知参数：$1" >&2
      usage >&2
      exit 2
      ;;
    *)
      if [[ "${parsing_target}" == "tests" ]]; then
        append_csv_items "$1" "tests"
      else
        mode="files"
        append_csv_items "$1" "files"
      fi
      shift
      ;;
  esac
done

relpath() {
  local f="$1"
  if [[ "$f" == "${REPO_ROOT}/"* ]]; then
    printf '%s\n' "${f#"${REPO_ROOT}/"}"
  else
    printf '%s\n' "$f"
  fi
}

is_prod_ts_file() {
  local rel="$1"
  [[ "$rel" == src/*.ts || "$rel" == src/*.tsx ]] || return 1
  [[ "$rel" == *.d.ts ]] && return 1
  [[ "$rel" == *.test.ts || "$rel" == *.test.tsx || "$rel" == *.spec.ts || "$rel" == *.spec.tsx ]] && return 1
  [[ "$rel" == *-test-fixtures.ts || "$rel" == *-test-fixtures.tsx || "$rel" == *-test-helpers.ts || "$rel" == *-test-helpers.tsx ]] && return 1
  [[ "$rel" == src/test/* ]] && return 1
  [[ -f "${REPO_ROOT}/${rel}" ]] || return 1
  return 0
}

is_unit_test_file() {
  local rel="$1"
  [[ "$rel" == src/*.test.ts || "$rel" == src/*.test.tsx || "$rel" == src/*.spec.ts || "$rel" == src/*.spec.tsx ]] || return 1
  [[ "$rel" == *.browser.test.ts || "$rel" == *.browser.test.tsx ]] && return 1
  [[ -f "${REPO_ROOT}/${rel}" ]] || return 1
  return 0
}

dedupe_lines() {
  awk '!seen[$0]++'
}

changed_all=()
if [[ "${mode}" == "files" ]]; then
  if (( ${#manual_files[@]} == 0 )); then
    echo "错误：--files 至少需要一个有效的生产文件路径。" >&2
    exit 1
  fi
  for f in "${manual_files[@]}"; do
    rel="$(relpath "$f")"
    if [[ ! -f "${REPO_ROOT}/${rel}" ]]; then
      echo "错误：--files 指定的文件不存在：${rel}" >&2
      exit 1
    fi
    changed_all+=("${rel}")
  done
elif [[ "${mode}" == "from" ]]; then
  while IFS= read -r rel; do
    [[ -n "$rel" ]] && changed_all+=("$rel")
  done < <(git -C "${REPO_ROOT}" diff --name-only "${from_ref}..HEAD" -- src 2>/dev/null || true)
else
  while IFS= read -r rel; do
    [[ -n "$rel" ]] && changed_all+=("$rel")
  done < <(
    {
      git -C "${REPO_ROOT}" diff --name-only HEAD -- src 2>/dev/null || true
      git -C "${REPO_ROOT}" ls-files --others --exclude-standard -- src 2>/dev/null || true
    } | dedupe_lines
  )
fi

prod_files=()
while IFS= read -r rel; do
  [[ -n "$rel" ]] || continue
  if is_prod_ts_file "$rel"; then
    prod_files+=("$rel")
  fi
done < <(printf '%s\n' "${changed_all[@]+"${changed_all[@]}"}" | dedupe_lines)

if (( ${#prod_files[@]} == 0 )); then
  if [[ "${mode}" == "files" ]]; then
    echo "错误：--files 未包含任何可检前端生产文件（src/**/*.{ts,tsx}）。" >&2
    exit 1
  fi
  echo "未检测到改动的前端生产文件（src/**/*.{ts,tsx}），跳过分支覆盖率检查。"
  exit 0
fi

test_files=()
if (( tests_arg_seen )); then
  if (( ${#manual_tests[@]} == 0 )); then
    echo "错误：--tests 至少需要一个有效的测试文件路径。" >&2
    exit 1
  fi
  for tf in "${manual_tests[@]}"; do
    rel="$(relpath "$tf")"
    if [[ ! -f "${REPO_ROOT}/${rel}" ]]; then
      echo "错误：--tests 指定的文件不存在：${rel}" >&2
      exit 1
    fi
    test_files+=("$rel")
  done
else
  for rel in "${prod_files[@]}"; do
    dir="${rel%/*}"
    base="${rel##*/}"
    stem="${base%.*}"
    local_found=0
    for ext in test.ts test.tsx spec.ts spec.tsx; do
      candidate="${dir}/${stem}.${ext}"
      if is_unit_test_file "${candidate}"; then
        test_files+=("${candidate}")
        local_found=1
      fi
    done

    # 同目录中通过相对导入引用 ./<stem> 的单测
    if (( ${#stem} >= 3 )); then
      while IFS= read -r match; do
        [[ -n "${match}" ]] || continue
        if is_unit_test_file "${match}"; then
          test_files+=("${match}")
          local_found=1
        fi
      done < <(
        git -C "${REPO_ROOT}" grep -l -E "(from|import).*['\"]\.\/${stem}(['\"]|\.[a-z]+['\"])" -- "${dir}" 2>/dev/null || true
      )

      # 同目录 ./<stem> 未命中任何单测，或目标位于 src/shared/ 时，在 src 内查找跨目录引用该文件的单测
      if (( ! local_found )) || [[ "${rel}" == src/shared/* ]]; then
        while IFS= read -r match; do
          [[ -n "${match}" ]] || continue
          if is_unit_test_file "${match}"; then
            test_files+=("${match}")
          fi
        done < <(
          git -C "${REPO_ROOT}" grep -l -E "(from|import).*['\"][^'\"]*/${stem}(['\"]|\.[a-z]+['\"])" -- src 2>/dev/null || true
        )
      fi
    fi
  done

  # 同时纳入本次工作区/提交范围内的非浏览器测试文件
  for rel in "${changed_all[@]+"${changed_all[@]}"}"; do
    [[ -n "$rel" ]] || continue
    if is_unit_test_file "$rel"; then
      test_files+=("$rel")
    fi
  done
fi

deduped_tests=()
while IFS= read -r tf; do
  [[ -n "$tf" ]] && deduped_tests+=("$tf")
done < <(printf '%s\n' "${test_files[@]+"${test_files[@]}"}" | dedupe_lines)

if (( ${#deduped_tests[@]} == 0 )); then
  if (( allow_unmatched )); then
    echo "提示：未自动匹配到改动文件对应的单测，跳过分支覆盖率汇总；可手动运行 pnpm test:coverage-changed -- --files ... --tests ... 复核："
    for rel in "${prod_files[@]}"; do
      echo "  - ${rel}"
    done
    exit 0
  fi
  echo "未自动匹配到改动文件对应的单测：" >&2
  for rel in "${prod_files[@]}"; do
    echo "  - ${rel}" >&2
  done
  echo "请通过 --tests <test-file...> 显式指定要运行的测试文件。" >&2
  exit 1
fi

include_args=()
for rel in "${prod_files[@]}"; do
  include_args+=("--coverage.include=${rel}")
done

echo "聚焦覆盖率目标文件 (${#prod_files[@]} 个):"
for rel in "${prod_files[@]}"; do
  echo "  - ${rel}"
done
echo "关联测试文件 (${#deduped_tests[@]} 个):"
for tf in "${deduped_tests[@]}"; do
  echo "  - ${tf}"
done

cov_tmp="$(mktemp -d)"
trap 'rm -rf "${cov_tmp}"' EXIT

cd "${REPO_ROOT}"
run_with_gate_priority env CI=true pnpm exec vitest run \
  --exclude '**/*.browser.test.tsx' \
  --coverage.enabled \
  --coverage.provider=v8 \
  --coverage.reporter=text \
  --coverage.reporter=json \
  --coverage.reportsDirectory="${cov_tmp}" \
  "${include_args[@]}" \
  "${deduped_tests[@]}"

cov_json="${cov_tmp}/coverage-final.json"
if [[ ( "${mode}" == "worktree" || "${mode}" == "from" || "${mode}" == "files" ) && -f "${cov_json}" ]]; then
  CBC_REPO_ROOT="${REPO_ROOT}" \
    CBC_MODE="${mode}" \
    CBC_FROM_REF="${from_ref}" \
    CBC_COV_JSON="${cov_json}" \
    CBC_WARN_ONLY="${warn_only}" \
    CBC_PROD_FILES="$(printf '%s\n' "${prod_files[@]}")" \
    CBC_TEST_FILES="$(printf '%s\n' "${deduped_tests[@]}")" \
    node - <<'NODE'
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";

const repoRoot = process.env.CBC_REPO_ROOT;
const mode = process.env.CBC_MODE;
const fromRef = process.env.CBC_FROM_REF || "";
const covJsonPath = process.env.CBC_COV_JSON;
const warnOnly = process.env.CBC_WARN_ONLY === "1";
const allowEnv = process.env.ALLOW_UNCOVERED_BRANCHES === "1";
const prodFiles = (process.env.CBC_PROD_FILES || "")
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter(Boolean);
const testFiles = (process.env.CBC_TEST_FILES || "")
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter(Boolean);

function runGit(args) {
  try {
    return execFileSync("git", ["-C", repoRoot, ...args], {
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
    });
  } catch {
    return "";
  }
}

const useFromRange = Boolean(fromRef);

function collectAddedFileSet() {
  if (useFromRange) {
    return new Set(
      runGit(["diff", "--name-only", "--diff-filter=A", `${fromRef}..HEAD`, "--", "src"])
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }
  const untracked = runGit(["ls-files", "--others", "--exclude-standard", "--", "src"]);
  const stagedAdded = runGit(["diff", "--cached", "--name-only", "--diff-filter=A", "--", "src"]);
  return new Set(
    `${untracked}\n${stagedAdded}`
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

function collectChangedLines(rel) {
  const diffArgs =
    useFromRange
      ? ["diff", "-U0", `${fromRef}..HEAD`, "--", rel]
      : ["diff", "-U0", "HEAD", "--", rel];
  const diffOut = runGit(diffArgs);
  const lines = new Set();
  for (const rawLine of diffOut.split(/\r?\n/)) {
    const match = rawLine.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
    if (!match) {
      continue;
    }
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    for (let line = start; line < start + count; line += 1) {
      lines.add(line);
    }
  }
  return lines;
}

const realRepoRoot = (() => {
  try {
    return realpathSync(repoRoot);
  } catch {
    return path.resolve(repoRoot);
  }
})();

function toRepoRelative(covKey) {
  const resolved = path.resolve(covKey);
  for (const root of [repoRoot, realRepoRoot]) {
    const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
    if (resolved.startsWith(prefix)) {
      return resolved.slice(prefix.length).replace(/\\/g, "/");
    }
  }
  return covKey.replace(/\\/g, "/");
}

const addedFiles = collectAddedFileSet();
const coverageData = JSON.parse(readFileSync(covJsonPath, "utf8"));
const coverageByRel = new Map();
for (const [key, entry] of Object.entries(coverageData)) {
  coverageByRel.set(toRepoRelative(key), entry);
}

const uncovered = [];
const seen = new Set();
let noDiffChangedFiles = 0;

for (const rel of prodFiles) {
  const entry = coverageByRel.get(rel);
  if (!entry) {
    continue;
  }
  const isAdded = addedFiles.has(rel);
  const changedLines = isAdded ? null : collectChangedLines(rel);
  if (mode === "files" && !isAdded && changedLines.size === 0) {
    noDiffChangedFiles += 1;
  }
  const branchCounts = entry.b || {};
  const branchMap = entry.branchMap || {};

  for (const [bid, counts] of Object.entries(branchCounts)) {
    const meta = branchMap[bid];
    if (!meta || !Array.isArray(counts)) {
      continue;
    }
    counts.forEach((count, armIdx) => {
      if (count !== 0) {
        return;
      }
      const loc = (meta.locations && meta.locations[armIdx]) || meta.loc;
      const line = loc?.start?.line;
      if (typeof line !== "number") {
        return;
      }
      if (!isAdded && !changedLines.has(line)) {
        return;
      }
      const type = meta.type || "branch";
      const key = `${rel}:${line}:${type}`;
      if (!seen.has(key)) {
        seen.add(key);
        uncovered.push({ file: rel, line, type });
      }
    });
  }
}

uncovered.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);

if (uncovered.length === 0) {
  console.log("diff 新增/改动行分支覆盖校验通过（0 条未覆盖分支）");
  if (noDiffChangedFiles > 0) {
    console.log(
      `提示：其中 ${noDiffChangedFiles} 个 --files 目标${useFromRange ? `在 ${fromRef}..HEAD` : "相对 HEAD"} 无新增/改动行，未检出需要校验的 diff 分支（如需按提交范围校验请传 --from <ref>）。`,
    );
  }
  console.log(
    "提示：V8 0 未覆盖分支不验证可选 prop 省略默认值、复合 &&/|| 单子条件隔离或异步 cleanup（如 enabled: true→false→true），交审前请对照 diff 逐项核对删掉即红反例。",
  );
  process.exit(0);
}

console.error("检测到 diff 新增/改动行存在未覆盖分支:");
for (const item of uncovered) {
  console.error(`  - ${item.file}:${item.line} (${item.type})`);
}

if (allowEnv || warnOnly) {
  console.log("ALLOW_UNCOVERED_BRANCHES=1 或 --warn-only 已启用，放行上述未覆盖分支。");
  process.exit(0);
}

const firstFile = uncovered[0].file;
const stem = path.basename(firstFile).replace(/\.[^.]+$/, "");
const suggestedTest =
  testFiles.find((tf) => path.basename(tf).startsWith(`${stem}.test.`)) ||
  testFiles.find((tf) => path.dirname(tf) === path.dirname(firstFile)) ||
  "<matching-test>";
console.error(
  `请为上述新增/改动分支补齐删掉即红的隔离测试或删除不可达死分支（确为不可测环境兜底可设 ALLOW_UNCOVERED_BRANCHES=1 放行）。`,
);
console.error(
  `提示：补测收敛期间可用单文件窄口径快检：bash scripts/check-changed-branch-coverage.sh --files ${firstFile} --tests ${suggestedTest}；确认 0 未覆盖分支后再跑 bash scripts/check-frontend-gates.sh（同生产代码仅补测试可加 --changed-tests-only）。`,
);
process.exit(1);
NODE
  if [[ -f "${SCRIPT_DIR}/check-diff-gate-checklist.mjs" ]]; then
    if [[ "${mode}" == "from" ]]; then
      DIFF_GATE_CHECKLIST_REPO_ROOT="${REPO_ROOT}" node "${SCRIPT_DIR}/check-diff-gate-checklist.mjs" --from "${from_ref}" || true
    elif [[ "${mode}" == "files" ]]; then
      DIFF_GATE_CHECKLIST_REPO_ROOT="${REPO_ROOT}" node "${SCRIPT_DIR}/check-diff-gate-checklist.mjs" --files "${prod_files[@]}" || true
    else
      DIFF_GATE_CHECKLIST_REPO_ROOT="${REPO_ROOT}" node "${SCRIPT_DIR}/check-diff-gate-checklist.mjs" || true
    fi
  fi
fi

if [[ -n "${CBC_RAN_TESTS_FILE:-}" ]]; then
  mkdir -p "$(dirname "${CBC_RAN_TESTS_FILE}")"
  printf '%s\n' "${deduped_tests[@]}" >"${CBC_RAN_TESTS_FILE}"
fi
