#!/usr/bin/env bash
# 前端门禁单一入口。顺序以 --help 为准。
#
# 便宜检查在前，全量单测在后。除第 2/3 项（lint 与 typecheck 同轮合并汇报）外任一步失败即停止：
#   1. 格式化（按改动文件增量执行 prettier；无改动或触及工具链配置时回落全仓 pnpm format；随后打印 git status --short）
#   2. Lint（按改动文件增量执行 eslint + check-frontend-feature-boundaries.mjs；无改动或触及 lint/构建配置时回落全仓 pnpm lint；失败时不立即中断，继续跑第 3 项后统一汇报）
#   3. pnpm typecheck
#   4. bash scripts/check-frontend-file-size.sh（format 之后、pnpm test 之前；format 会改行数）
#   4b. node scripts/check-test-case-deletions.mjs（拦截既有测试文件批量净删/覆写）
#   4c. node scripts/check-css-reduced-motion.mjs（含 @keyframes 的 CSS 须声明 prefers-reduced-motion）
#   4c2. node scripts/check-css-tokens.mjs（新增 CSS 引用的设计 token 须已声明）
#   4c2b. node scripts/check-css-shrink-chain.mjs（新增/改动 CSS 可伸展 flex + overflow/ellipsis/flex/grid 须含 min-width: 0）
#   4c3. node scripts/check-frontend-suppressions.mjs（禁止新增 eslint-disable / @ts-ignore / @ts-nocheck / 跳过测试）
#   4c4. node scripts/check-unused-i18n-keys.mjs（新增 locale 键须在生产代码中有引用）
#   4c5. node scripts/check-unused-exports.mjs（本次 diff 新增导出与移除生产引用产生的孤儿导出须在 src/ 中被引用）
#   4c6. node scripts/check-diff-gate-checklist.mjs --scope frontend --fail-on-stacking（输出隔离测试清单并拦截同作用域叠层门控）
#   4c7. node scripts/check-browser-test-contract.mjs（校验 *.browser.test.tsx 夹具与超时常量契约）
#   4c8. node scripts/check-eslint-exemptions.mjs（清理已清零违规或已删除文件的 eslint.config.js 棘轮豁免）
#   4d. 改动 Markdown 文档时运行 node scripts/check-doc-links.mjs
#   5a. bash scripts/check-changed-branch-coverage.sh --allow-unmatched（改动前端生产文件时前置输出分支覆盖率汇总并拦截漏测；--static-only 时跳过）
#   5. pnpm test（全量单测；--static-only 时跳过；--changed-tests-only 且符合纯测试改动或非单元测试指纹命中上次 unit=full 或 unit=related 凭证时只跑变更单元测试并保留对应 unit 等级，否则自动回落全量；--related-only 用于多票系列中间票，仅跑去重后的变更单测与 vitest related 传递受影响测试并标 unit=related，纯 src/shared/i18n/locales/*.json 改动定向运行 src/shared/i18n/ 单测，其他无 src/ 生产与单测改动时回落全量；默认模式存在变更单元测试或改动生产文件时先分别前置快检变更测试与 vitest related 传递受影响测试，第 5a 项已覆盖的变更单测不再在前置快检重复执行）
#   5b. pnpm test:browser（显式 --with-browser 或改动 src/shared/styles/*.css / src/app/app.css / 浏览器测量基础设施 / vitest.browser.config.ts 时跑全量；仅改动 *.browser.test.tsx 时自动增量运行变更文件；可用 --skip-browser 跳过）
#   6. pnpm build（显式 --with-build，或改动依赖 / 构建配置 / 静态资源时自动触发）
#
# 跨 worktree 并发控制与低优先级调度:
#   - 第 5–6 项重型阶段自动获取 `<git-common-dir>/redwhisk-heavy-gate-frontend.lock` 分域多槽并发信号量（槽位 1..N，默认按核数自适应 `min(3, max(1, ncpu / 8))`，与 `run-cargo-filter.sh` 的 `...-rust.lock` 分域并发互不阻塞；设为 `REDWHISK_GATE_LOCK_SCOPE=shared` 可回退跨域共享池），兼顾多 worktree 并发吞吐并防止资源过载；第 5a 项改动分支覆盖率快检在取锁前执行，避免快失败阻塞排队。
#   - 第 5 项全部单元测试调用统一附加 `--reporter=json --outputFile=<tmp.json>` 并校验 JSON 报告（存在、合法、`success === true`、零失败用例且全量文件数不低于 `src/` 实际单元测试文件数），防止 Vitest/Node 异常早退却退出 0 导致静默假绿。
#   - typecheck / Vitest / browser / build 默认以 `nice -n 10` 执行，保持桌面与前台应用响应。
#   - 环境变量开关：REDWHISK_GATE_NO_LOCK=1（跳过排队信号量）、REDWHISK_GATE_LOCK_SCOPE=shared（合并前后端信号量池）、REDWHISK_GATE_MAX_CONCURRENCY（覆盖信号量并发槽位数，设 1 严格串行）、REDWHISK_GATE_LOCK_TIMEOUT_SECS（等锁上限秒数，默认 1800，设 0 无限等待）、REDWHISK_GATE_LOCK_ON_TIMEOUT=fail|proceed（超时退出 124 或降级无锁继续，默认 fail）、REDWHISK_GATE_NO_TYPE_ONLY_FAST_PATH=1（禁用纯类型 TS 改动快车道）、REDWHISK_CARGO_BUILD_JOBS（覆盖 Rust 重型命令本地 CARGO_BUILD_JOBS 上限，0/auto/unlimited 不限）、REDWHISK_GATE_NICE（默认 10，设 0 关闭降权）、REDWHISK_GATE_QOS=background（macOS E-core 后台调度）、REDWHISK_TYPECHECK_NO_INCREMENTAL=1（禁用 tsc 增量缓存）、VITEST_MAX_WORKERS（覆盖默认 worker 上限）。
#
# 用法:
#   bash scripts/check-frontend-gates.sh                      常规前端改动（按改动文件自动补齐 browser / build）
#   bash scripts/check-frontend-gates.sh --static-only        仅静态快检或纯文档收尾复查（跳过 pnpm test/覆盖率/browser/build，不可代替全量门禁）
#   bash scripts/check-frontend-gates.sh --changed-tests-only 纯测试返工（仅当纯单元测试改动或非单元测试指纹命中上次 unit=full 或 unit=related 凭证时只跑变更单元测试，命中 related 时保留 unit=related；否则回落全量）
#   bash scripts/check-frontend-gates.sh --related-only       多票连续系列中间票分级门禁（完整静态 + 分支覆盖率 + 变更单测 + vitest related，unit=related；纯 src/shared/i18n/locales/*.json 改动定向运行 src/shared/i18n/ 单测；其余无 src/ 生产与单测改动时回落全量；收尾票须跑默认全量）
#   bash scripts/check-frontend-gates.sh --resume-browser     同内容树已有 coverage=passed 且 unit=full 凭证时，跳过第 5a/5 项续跑第 5b/6 项并刷新完整凭证（否则回落全量）
#   bash scripts/check-frontend-gates.sh --with-browser       强制追加 pnpm test:browser（真实浏览器测量）
#   bash scripts/check-frontend-gates.sh --skip-browser       跳过自动触发的 pnpm test:browser（仅限 CSS/DOM/浏览器测试未变且已复用同状态浏览器通过证据的纯单测返工）
#   bash scripts/check-frontend-gates.sh --with-build         强制追加 pnpm build（生产类型检查与打包）
#   bash scripts/check-frontend-gates.sh --from <ref>         已提交后用 <ref>..HEAD 口径复查文件大小、测试删减、分支覆盖率、自动触发与文档链接
#   bash scripts/check-frontend-gates.sh --print-stamp        只读查看当前工作区最近一次前端门禁凭证（兼容 linked worktree，不写锁也不跑检查）
#   bash scripts/check-frontend-gates.sh --print-stamp --json 以 JSON 输出只读前端门禁凭证查询结果（与 check-rust-gates.sh 对称）
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${REPO_ROOT}"

if [[ -f "${SCRIPT_DIR}/gate-runtime.sh" ]]; then
  # shellcheck source=scripts/gate-runtime.sh
  source "${SCRIPT_DIR}/gate-runtime.sh"
else
  gate_resolve_repo_git_dir() { :; }
  acquire_heavy_gate_lock() { :; }
  release_heavy_gate_lock() { :; }
  gate_update_lock_step() { :; }
  gate_resolve_vitest_max_workers() { :; }
  gate_resolve_vitest_timeout_ms() { printf '15000\n'; }
  gate_resolve_chrome_timeout_scale() { :; }
  gate_format_loadavg() { printf 'unavailable\n'; }
  run_with_gate_priority() { "$@"; }
  run_with_vitest_gate_priority() { shift; "$@"; }
fi

cbc_ran_tests_file=""
entry_budget_cache_dir=""
vitest_report_dir=""
vitest_report_seq=0
heavy_gate_lock_acquired=0
ensure_heavy_gate_lock() {
  if (( ! heavy_gate_lock_acquired )); then
    acquire_heavy_gate_lock "${REPO_ROOT}" "frontend-gates" "frontend"
    heavy_gate_lock_acquired=1
  fi
}
release_heavy_gate_lock_if_acquired() {
  if (( heavy_gate_lock_acquired )); then
    release_heavy_gate_lock
    heavy_gate_lock_acquired=0
  fi
}
cleanup_frontend_gates() {
  if [[ -n "${cbc_ran_tests_file:-}" ]]; then
    rm -f "${cbc_ran_tests_file}" 2>/dev/null || true
  fi
  if [[ -n "${entry_budget_cache_dir:-}" ]]; then
    rm -rf "${entry_budget_cache_dir}" 2>/dev/null || true
  fi
  if [[ -n "${vitest_report_dir:-}" ]]; then
    rm -rf "${vitest_report_dir}" 2>/dev/null || true
  fi
  release_heavy_gate_lock_if_acquired
}
trap cleanup_frontend_gates EXIT

with_build=0
with_browser=0
skip_browser=0
static_only=0
changed_tests_only=0
related_only=0
resume_browser=0
print_stamp=0
json_output=0
from_ref=""

usage() {
  cat <<'USAGE'
用法:
  check-frontend-gates.sh                      跑增量 format / status / 增量 lint / typecheck / 文件大小门禁 / 测试删减检查 / (按需)文档链接检查 / 改动分支覆盖率前置快检 / vitest related 与变更单测快检 / test（纯类型 TS 改动自动走快车道跳过全量单测；按变更文件自动触发 browser / build；重门禁锁仅在执行全量单测、browser 或 build 时按需申请）
  check-frontend-gates.sh --static-only        仅跑第 1–4d 项静态门禁（跳过 pnpm test/覆盖率/browser/build，不能与 --with-build/--with-browser/--skip-browser/--changed-tests-only 同用）
  check-frontend-gates.sh --changed-tests-only 纯测试返工：仅在纯单元测试/浏览器测试改动或非测试指纹命中上次 unit=full 或 unit=related 凭证时增量运行变更测试或跳过全量单元测试（命中 related 时保持 unit=related 不冒充 full；无浏览器测试改动且 HEAD 与非测试指纹命中同态浏览器凭证时自动复用并跳过重跑 browser；无需全量/browser/build 时不申请重门禁锁；否则自动回落全量）
  check-frontend-gates.sh --related-only       多票系列中间票分级门禁：完整静态 + 改动分支覆盖率 + 去重变更单测 + vitest related（单元测试阶段不申请重门禁锁；若自动触发第 5b 项 browser 或第 6 项 build 仍按需取锁；不写全量指纹，凭证标 unit=related；纯 src/shared/i18n/locales/*.json 改动定向运行 src/shared/i18n/ 单测；其余无 src/ 生产与单测改动时自动回落全量；系列收尾票与独立单票须跑默认全量）
  check-frontend-gates.sh --resume-browser     同内容树（contentTreeFingerprint 一致）已有 coverage=passed 且 unit=full 凭证时，跳过第 5a 项覆盖率与第 5 项全量单测，直接续跑第 5b 项浏览器测试（及按需第 6 项构建）并刷新完整凭证；未命中时自动回落默认全量流程
  check-frontend-gates.sh --with-browser       追加全量 pnpm test:browser（真实浏览器测量；改动 src/shared/styles/*.css、src/app/app.css、src/app/single-window/*.css、session-monitor-surface.css、src/test/{chrome-measurement,browser-stylesheets,chrome-react-harness}.ts 或 vitest.browser.config.ts 时自动全量开启；改动 *.browser.test.tsx、其直接依赖或传递引用含 lazy(/<Suspense 的生产组件时自动增量运行）
  check-frontend-gates.sh --skip-browser       跳过自动触发的 pnpm test:browser（仅限 CSS/DOM/浏览器测试未变且已复用同状态浏览器通过证据的纯单测返工，不能与 --with-browser/--static-only 同用）
  check-frontend-gates.sh --with-build         追加 pnpm build（依赖/构建配置/静态资源变更时自动开启：package.json / pnpm-lock.yaml / vite.config.ts / tsconfig*.json / index.html / src/assets/**）
  check-frontend-gates.sh --from <ref>         文件大小、测试删减、自动触发、文档改动检测与改动分支覆盖率改用 <ref>..HEAD 口径（提交后复查用，支持 --base 别名）
  check-frontend-gates.sh --print-stamp        只读查询当前工作区与最近一次门禁通过凭证（含 coverage/unit/browser 状态、treeMatch 与 domainMatch）
  check-frontend-gates.sh --print-stamp --json 以 JSON 输出只读前端门禁凭证查询结果

子门禁脚本（按执行顺序）:
  - scripts/check-frontend-file-size.sh
  - scripts/check-test-case-deletions.mjs      （本地放行 ALLOW_TEST_DELETIONS=1；提交审计 trailer Allow-Test-Deletions: <test-file> (<reason>)）
  - scripts/check-css-reduced-motion.mjs
  - scripts/check-css-tokens.mjs
  - scripts/check-css-shrink-chain.mjs
  - scripts/check-frontend-suppressions.mjs
  - scripts/check-unused-i18n-keys.mjs
  - scripts/check-unused-exports.mjs
  - scripts/check-diff-gate-checklist.mjs     （输出可选默认值/复合门控清单并拦截同作用域叠层门控）
  - scripts/check-browser-test-contract.mjs
  - scripts/check-eslint-exemptions.mjs       （回收 eslint.config.js 中已清零违规的存量棘轮豁免）
  - scripts/check-doc-links.mjs                （改动 Markdown 文档或存在删除/重命名文件时触发）
  - scripts/check-changed-branch-coverage.sh

并发与调度环境变量:
  - REDWHISK_GATE_NO_LOCK=1                    跳过第 5–6 项跨 worktree 重型门禁多槽并发信号量
  - REDWHISK_GATE_NO_TYPE_ONLY_FAST_PATH=1     禁用纯类型 TS 改动快车道（强制跑全量单测）
  - REDWHISK_GATE_LOCK_SCOPE=shared            合并 frontend 与 rust 重型信号量池为共享池（默认分域互不阻塞）
  - REDWHISK_GATE_MAX_CONCURRENCY=<n>          重型信号量最大并发槽位数（默认按核数自适应 min(3, max(1, ncpu/8))，设 1 严格串行）
  - REDWHISK_GATE_LOCK_TIMEOUT_SECS=<n>        等锁上限秒数（默认 1800，设 0 无限等待）
  - REDWHISK_GATE_LOCK_ON_TIMEOUT=<mode>       等锁超时策略：fail（默认，退出 124）或 proceed（降级无锁继续）
  - REDWHISK_CARGO_BUILD_JOBS=<n|auto>         覆盖 Rust 重型命令本地 CARGO_BUILD_JOBS 上限（0/auto/unlimited 表示不限）
  - REDWHISK_GATE_NICE=<n>                     重型子进程 nice 增量（默认 10，设 0 关闭）
  - REDWHISK_GATE_QOS=background               macOS 下以 taskpolicy -b 调度到后台能效核
  - REDWHISK_TYPECHECK_NO_INCREMENTAL=1        禁用第 3 项 tsc 增量缓存（tsBuildInfoFile）
  - VITEST_MAX_WORKERS=<n>                     覆盖 vitest.config.ts 本地默认 worker 上限
USAGE
}

is_full_format_trigger() {
  local path="$1"
  [[ "${path}" =~ ^(package\.json|pnpm-lock\.yaml|prettier\.config\.mjs|eslint\.config\.js|eslint-rules/|vite\.config\.ts|vitest\.config\.ts|vitest\.browser\.config\.ts|tsconfig(\.node)?\.json|index\.html|src-tauri/capabilities/.*\.json)$ ]]
}

is_full_lint_trigger() {
  local path="$1"
  [[ "${path}" =~ ^(eslint\.config\.js|eslint-rules/|vite\.config\.ts|vitest\.config\.ts|vitest\.browser\.config\.ts|tsconfig(\.node)?\.json|package\.json|pnpm-lock\.yaml)$ ]]
}

is_unit_test_file() {
  local path="$1"
  [[ "${path}" =~ ^src/.*\.(test|spec)\.(ts|tsx)$ ]] || return 1
  [[ "${path}" =~ \.browser\.(test|spec)\.(ts|tsx)$ ]] && return 1
  return 0
}

is_browser_test_file() {
  local path="$1"
  [[ "${path}" =~ ^src/.*\.browser\.(test|spec)\.(ts|tsx)$ ]]
}

is_prod_ts_file() {
  local path="$1"
  [[ "${path}" =~ ^src/.*\.(ts|tsx)$ ]] || return 1
  [[ "${path}" == *.d.ts ]] && return 1
  [[ "${path}" =~ \.(test|spec)\.(ts|tsx)$ ]] && return 1
  [[ "${path}" == src/test/* ]] && return 1
  [[ "${path}" =~ -test-(fixtures|helpers)\.(ts|tsx)$ ]] && return 1
  return 0
}

is_locale_json_file() {
  local path="$1"
  [[ "${path}" =~ ^src/shared/i18n/locales/.*\.json$ ]]
}

is_frontend_domain_path() {
  local path="$1"
  [[ "${path}" == src/* ]] && return 0
  [[ "${path}" =~ ^(package\.json|pnpm-lock\.yaml|vite\.config\.ts|vitest(\.browser)?\.config\.ts|tsconfig(\.[^/]+)?\.json|index\.html|eslint[^/]*|prettier\.config\.mjs)$ ]]
}

compute_non_unit_test_fingerprint() {
  local paths="$1"
  local head_sha
  head_sha="$(git rev-parse HEAD 2>/dev/null || echo 'NO_HEAD')"
  {
    printf 'HEAD:%s\n' "${head_sha}"
    printf 'FROM:%s\n' "${from_ref}"
    while IFS= read -r path; do
      [[ -n "${path}" ]] || continue
      if is_unit_test_file "${path}" || is_browser_test_file "${path}"; then
        continue
      fi
      if [[ -f "${path}" ]]; then
        printf 'F:%s:%s\n' "${path}" "$(git hash-object "${path}")"
      else
        printf 'D:%s\n' "${path}"
      fi
    done <<< "${paths}"
  } | git hash-object --stdin
}

compute_worktree_fingerprint() {
  local paths="$1"
  local head_sha
  head_sha="$(git rev-parse HEAD 2>/dev/null || echo 'NO_HEAD')"
  {
    printf 'HEAD:%s\n' "${head_sha}"
    while IFS= read -r path; do
      [[ -n "${path}" ]] || continue
      if [[ -f "${path}" ]]; then
        printf 'F:%s:%s\n' "${path}" "$(git hash-object "${path}")"
      else
        printf 'D:%s\n' "${path}"
      fi
    done <<< "${paths}"
  } | git hash-object --stdin
}

list_worktree_diff_paths_from_head() {
  {
    git diff --name-only HEAD 2>/dev/null || true
    git diff --cached --name-only 2>/dev/null || true
    git ls-files --others --exclude-standard 2>/dev/null | grep -v '^\.scratch/' || true
  } | sed '/^$/d' | LC_ALL=C sort -u
}

compute_content_tree_fingerprints() {
  local delta_paths="$1"
  node - "${REPO_ROOT}" "${delta_paths}" <<'NODE'
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const repoRoot = process.argv[2];
const deltaRaw = process.argv[3] ?? "";
const deltaPaths = deltaRaw
  .split(/\r?\n/)
  .map((s) => s.trim())
  .filter((s) => s.length > 0 && !s.startsWith(".scratch/"));

const entries = new Map();
try {
  const rawTree = execFileSync("git", ["ls-tree", "-r", "-z", "HEAD"], {
    cwd: repoRoot,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
  for (const record of rawTree.toString("utf8").split("\0")) {
    if (!record) continue;
    const tabIdx = record.indexOf("\t");
    if (tabIdx === -1) continue;
    const meta = record.slice(0, tabIdx).split(" ");
    const filePath = record.slice(tabIdx + 1);
    if (!filePath || filePath.startsWith(".scratch/")) continue;
    const blobSha = meta[2];
    if (blobSha) {
      entries.set(filePath, blobSha);
    }
  }
} catch {
  // 无 HEAD 提交时以空树为起点
}

function hashGitBlob(contentBuf) {
  const header = Buffer.from(`blob ${contentBuf.length}\0`, "utf8");
  return crypto.createHash("sha1").update(header).update(contentBuf).digest("hex");
}

for (const relPath of deltaPaths) {
  const absPath = path.join(repoRoot, relPath);
  let stat;
  try {
    stat = fs.lstatSync(absPath);
  } catch {
    entries.delete(relPath);
    continue;
  }
  if (stat.isSymbolicLink()) {
    entries.set(relPath, hashGitBlob(Buffer.from(fs.readlinkSync(absPath), "utf8")));
  } else if (stat.isFile()) {
    entries.set(relPath, hashGitBlob(fs.readFileSync(absPath)));
  } else {
    entries.delete(relPath);
  }
}

const sortedPaths = [...entries.keys()].sort((a, b) =>
  Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8")),
);

const isTestFile = (rel) => /^src\/.*\.(?:test|spec)\.(?:ts|tsx)$/.test(rel);
const isFrontendDomainPath = (rel) =>
  rel.startsWith("src/") ||
  /^(?:package\.json|pnpm-lock\.yaml|vite\.config\.ts|vitest(?:\.browser)?\.config\.ts|tsconfig(?:\.[^/]+)?\.json|index\.html|eslint[^/]*|prettier\.config\.mjs)$/.test(
    rel,
  );
const fullHash = crypto.createHash("sha1");
const nonTestHash = crypto.createHash("sha1");
const domainHash = crypto.createHash("sha1");
for (const relPath of sortedPaths) {
  const line = `${relPath}\t${entries.get(relPath)}\n`;
  fullHash.update(line, "utf8");
  if (!isTestFile(relPath)) {
    nonTestHash.update(line, "utf8");
  }
  if (isFrontendDomainPath(relPath)) {
    domainHash.update(line, "utf8");
  }
}
process.stdout.write(`${fullHash.digest("hex")}\n${nonTestHash.digest("hex")}\n${domainHash.digest("hex")}\n`);
NODE
}

print_gate_stamp() {
  local git_dir stamp_json legacy_stamp changed_paths head_sha wt_fp nt_fp
  local ct_fps="" ct_fp="" nt_ct_fp="" dom_ct_fp=""
  git_dir="$(git rev-parse --git-dir 2>/dev/null || true)"
  if [[ -z "${git_dir}" ]]; then
    echo "错误：当前不在 Git 仓库中，无法读取门禁凭证" >&2
    return 1
  fi
  stamp_json="${git_dir}/redwhisk-frontend-gate-stamp.json"
  legacy_stamp="${git_dir}/redwhisk-full-frontend-test-stamp"
  changed_paths="$(list_changed_paths)"
  head_sha="$(git rev-parse HEAD 2>/dev/null || echo 'NO_HEAD')"
  wt_fp="$(compute_worktree_fingerprint "${changed_paths}")"
  nt_fp="$(compute_non_unit_test_fingerprint "${changed_paths}")"
  ct_fps="$(compute_content_tree_fingerprints "$(list_worktree_diff_paths_from_head)")"
  ct_fp="$(printf '%s\n' "${ct_fps}" | sed -n '1p')"
  nt_ct_fp="$(printf '%s\n' "${ct_fps}" | sed -n '2p')"
  dom_ct_fp="$(printf '%s\n' "${ct_fps}" | sed -n '3p')"

  GATE_STAMP_PATH="${stamp_json}" \
    GATE_LEGACY_STAMP_PATH="${legacy_stamp}" \
    GATE_CUR_HEAD="${head_sha}" \
    GATE_CUR_WT_FP="${wt_fp}" \
    GATE_CUR_NT_FP="${nt_fp}" \
    GATE_CUR_CT_FP="${ct_fp}" \
    GATE_CUR_NT_CT_FP="${nt_ct_fp}" \
    GATE_CUR_DOM_CT_FP="${dom_ct_fp}" \
    GATE_AS_JSON="${json_output}" \
    node - <<'NODE'
import fs from "node:fs";

const stampPath = process.env.GATE_STAMP_PATH;
const legacyPath = process.env.GATE_LEGACY_STAMP_PATH;
const curHead = process.env.GATE_CUR_HEAD;
const curWt = process.env.GATE_CUR_WT_FP;
const curNt = process.env.GATE_CUR_NT_FP;
const curCt = process.env.GATE_CUR_CT_FP;
const curNtCt = process.env.GATE_CUR_NT_CT_FP;
const curDomCt = process.env.GATE_CUR_DOM_CT_FP;
const asJson = process.env.GATE_AS_JSON === "1";

let found = false;
let data = null;
if (fs.existsSync(stampPath)) {
  try {
    const parsed = JSON.parse(fs.readFileSync(stampPath, "utf8"));
    if (parsed && typeof parsed === "object") {
      data = parsed;
      found = true;
    }
  } catch {
    found = false;
  }
}

if (!found) {
  if (asJson) {
    process.stdout.write(
      `${JSON.stringify({
        found: false,
        treeMatch: false,
        domainMatch: false,
        nonTestMatch: false,
        head: null,
        currentHead: curHead,
        contentTreeFingerprint: null,
        currentContentTreeFingerprint: curCt,
        domainContentFingerprint: null,
        currentDomainContentFingerprint: curDomCt,
        nonTestContentFingerprint: null,
        updatedAt: null,
        coverage: null,
        unit: null,
        browser: null,
        stampPath,
      })}\n`,
    );
  } else {
    process.stdout.write(`尚未生成前端门禁综合凭证：${stampPath}\n`);
    process.stdout.write(`currentHead=${curHead} worktreeFingerprint=${curWt}\n`);
    if (legacyPath && fs.existsSync(legacyPath)) {
      const legacyFp = fs.readFileSync(legacyPath, "utf8").trim();
      process.stdout.write(
        `legacyUnitStampMatch=${legacyFp === curNt ? "true" : "false"} legacyStamp=${legacyPath}\n`,
      );
    }
  }
  process.exit(0);
}

const treeMatch =
  typeof data.contentTreeFingerprint === "string"
    ? data.contentTreeFingerprint === curCt
    : data.worktreeFingerprint === curWt && data.head === curHead;
const domainMatch =
  typeof data.domainContentFingerprint === "string"
    ? data.domainContentFingerprint === curDomCt
    : treeMatch;
const ntMatch =
  typeof data.nonTestContentFingerprint === "string"
    ? data.nonTestContentFingerprint === curNtCt
    : data.nonTestFingerprint === curNt && data.head === curHead;

if (asJson) {
  process.stdout.write(
    `${JSON.stringify({
      found: true,
      treeMatch,
      domainMatch,
      nonTestMatch: ntMatch,
      head: typeof data.head === "string" ? data.head : null,
      currentHead: curHead,
      contentTreeFingerprint:
        typeof data.contentTreeFingerprint === "string" ? data.contentTreeFingerprint : null,
      currentContentTreeFingerprint: curCt,
      domainContentFingerprint:
        typeof data.domainContentFingerprint === "string" ? data.domainContentFingerprint : null,
      currentDomainContentFingerprint: curDomCt,
      nonTestContentFingerprint:
        typeof data.nonTestContentFingerprint === "string" ? data.nonTestContentFingerprint : null,
      updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : null,
      coverage: typeof data.coverage === "string" ? data.coverage : null,
      unit: typeof data.unit === "string" ? data.unit : null,
      browser: typeof data.browser === "string" ? data.browser : null,
      stampPath,
    })}\n`,
  );
} else {
  process.stdout.write(`前端门禁凭证: ${stampPath}\n`);
  process.stdout.write(
    `treeMatch=${treeMatch ? "true" : "false"} domainMatch=${domainMatch ? "true" : "false"} nonTestMatch=${ntMatch ? "true" : "false"} head=${data.head ?? ""} updatedAt=${data.updatedAt ?? ""}\n`,
  );
  process.stdout.write(
    `coverage=${data.coverage ?? "unknown"} unit=${data.unit ?? "unknown"} browser=${data.browser ?? "unknown"}\n`,
  );
}
NODE
}

list_changed_paths() {
  if [[ -n "${from_ref}" ]]; then
    git diff --name-only "${from_ref}..HEAD"
  else
    {
      git diff --name-only HEAD
      git diff --cached --name-only
      git ls-files --others --exclude-standard | grep -v '^\.scratch/' || true
    } | sed '/^$/d' | LC_ALL=C sort -u
  fi
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --with-build) with_build=1; shift;;
    --with-browser) with_browser=1; shift;;
    --skip-browser) skip_browser=1; shift;;
    --static-only) static_only=1; shift;;
    --changed-tests-only) changed_tests_only=1; shift;;
    --related-only) related_only=1; shift;;
    --resume-browser) resume_browser=1; shift;;
    --print-stamp) print_stamp=1; shift;;
    --json) json_output=1; shift;;
    --from|--base)
      from_ref="${2:-}"
      shift
      [[ $# -gt 0 ]] && shift
      ;;
    --from=*|--base=*) from_ref="${1#*=}"; shift;;
    -h|--help) usage; exit 0;;
    *) echo "未知参数：$1" >&2; usage >&2; exit 2;;
  esac
done

if (( print_stamp )) && { (( static_only || with_build || with_browser || skip_browser || changed_tests_only || related_only || resume_browser )) || [[ -n "${from_ref}" ]]; }; then
  echo "参数冲突：--print-stamp 不能与其他门禁执行选项或 --from 同时使用" >&2
  usage >&2
  exit 2
fi
if (( static_only && (with_build || with_browser || skip_browser || changed_tests_only || related_only || resume_browser) )); then
  echo "参数冲突：--static-only 不能与 --with-build、--with-browser、--skip-browser、--changed-tests-only、--related-only 或 --resume-browser 同时使用" >&2
  usage >&2
  exit 2
fi
if (( changed_tests_only && related_only )); then
  echo "参数冲突：--changed-tests-only 不能与 --related-only 同时使用" >&2
  usage >&2
  exit 2
fi
if (( resume_browser && (skip_browser || related_only || changed_tests_only) )); then
  echo "参数冲突：--resume-browser 不能与 --skip-browser、--related-only 或 --changed-tests-only 同时使用" >&2
  usage >&2
  exit 2
fi
if (( with_browser && skip_browser )); then
  echo "参数冲突：--with-browser 不能与 --skip-browser 同时使用" >&2
  usage >&2
  exit 2
fi

if (( json_output && !print_stamp )); then
  echo "参数冲突：--json 仅支持与 --print-stamp 联用" >&2
  usage >&2
  exit 2
fi
if (( print_stamp )); then
  print_gate_stamp
  exit $?
fi

step() {
  printf '\n==> %s\n' "$*"
}

changed_paths="$(list_changed_paths)"
run_full_format=0
run_full_lint=0
prettier_targets=()
eslint_targets=()

if [[ -z "${changed_paths}" ]]; then
  run_full_format=1
  run_full_lint=1
else
  while IFS= read -r changed_path; do
    [[ -n "${changed_path}" ]] || continue
    if is_full_format_trigger "${changed_path}"; then
      run_full_format=1
    fi
    if is_full_lint_trigger "${changed_path}"; then
      run_full_lint=1
    fi
    if [[ -f "${changed_path}" && "${changed_path}" =~ ^src/.*\.(ts|tsx|css)$ ]]; then
      prettier_targets+=("${changed_path}")
    fi
    if [[ -f "${changed_path}" && "${changed_path}" =~ ^src/.*\.(ts|tsx)$ ]]; then
      eslint_targets+=("${changed_path}")
    fi
  done <<< "${changed_paths}"
fi

if (( run_full_format )); then
  step "第 1 项：pnpm format（全仓）"
  pnpm format
elif (( ${#prettier_targets[@]} > 0 )); then
  step "第 1 项：增量 prettier（${#prettier_targets[@]} 个改动文件）"
  pnpm exec prettier --write --log-level warn "${prettier_targets[@]}"
else
  step "第 1 项：增量 prettier（无 src 前端源码或样式改动，跳过）"
fi

step "第 1 项复查：git status --short（带出的文件按 AGENTS.md §8 处理）"
git status --short

lint_rc=0
set +e
if (( run_full_lint )); then
  step "第 2 项：pnpm lint（全仓）"
  pnpm lint
  lint_rc=$?
elif (( ${#eslint_targets[@]} > 0 )); then
  step "第 2 项：增量 eslint（${#eslint_targets[@]} 个改动文件）与跨 feature 边界检查"
  pnpm exec eslint "${eslint_targets[@]}" && node "${SCRIPT_DIR}/check-frontend-feature-boundaries.mjs"
  lint_rc=$?
else
  step "第 2 项：跨 feature 边界检查（无 src TS/TSX 改动，跳过 eslint）"
  node "${SCRIPT_DIR}/check-frontend-feature-boundaries.mjs"
  lint_rc=$?
fi
set -e

step "第 3 项：pnpm typecheck"
typecheck_rc=0
typecheck_git_dir="$(gate_resolve_repo_git_dir "${REPO_ROOT}")"
set +e
if [[ -n "${typecheck_git_dir}" && "${REDWHISK_TYPECHECK_NO_INCREMENTAL:-0}" != "1" ]]; then
  run_with_gate_priority pnpm typecheck --incremental --tsBuildInfoFile "${typecheck_git_dir}/redwhisk-tsc-typecheck.tsbuildinfo"
else
  run_with_gate_priority pnpm typecheck
fi
typecheck_rc=$?
set -e

if (( lint_rc != 0 || typecheck_rc != 0 )); then
  printf '\n静态检查未通过（lint_rc=%s, typecheck_rc=%s）\n' "${lint_rc}" "${typecheck_rc}" >&2
  exit 1
fi

step "第 4 项：前端文件大小门禁"
if [[ -n "${from_ref}" ]]; then
  bash "${SCRIPT_DIR}/check-frontend-file-size.sh" --from "${from_ref}"
else
  bash "${SCRIPT_DIR}/check-frontend-file-size.sh"
fi

step "第 4b 项：测试用例删减门禁"
if [[ -n "${from_ref}" ]]; then
  node "${SCRIPT_DIR}/check-test-case-deletions.mjs" --from "${from_ref}"
else
  node "${SCRIPT_DIR}/check-test-case-deletions.mjs"
fi

step "第 4c 项：CSS 动效降级门禁"
if [[ -n "${from_ref}" ]]; then
  node "${SCRIPT_DIR}/check-css-reduced-motion.mjs" --from "${from_ref}"
else
  node "${SCRIPT_DIR}/check-css-reduced-motion.mjs"
fi

step "第 4c2 项：CSS Token 存在性门禁"
if [[ -n "${from_ref}" ]]; then
  node "${SCRIPT_DIR}/check-css-tokens.mjs" --from "${from_ref}"
else
  node "${SCRIPT_DIR}/check-css-tokens.mjs"
fi

step "第 4c2b 项：CSS flex 收缩链门禁"
if [[ -n "${from_ref}" ]]; then
  node "${SCRIPT_DIR}/check-css-shrink-chain.mjs" --from "${from_ref}"
else
  node "${SCRIPT_DIR}/check-css-shrink-chain.mjs"
fi

step "第 4c3 项：前端抑制注解与跳过测试门禁"
if [[ -n "${from_ref}" ]]; then
  node "${SCRIPT_DIR}/check-frontend-suppressions.mjs" --from "${from_ref}"
else
  node "${SCRIPT_DIR}/check-frontend-suppressions.mjs"
fi

step "第 4c4 项：i18n 未使用新增键门禁"
if [[ -n "${from_ref}" ]]; then
  node "${SCRIPT_DIR}/check-unused-i18n-keys.mjs" --from "${from_ref}"
else
  node "${SCRIPT_DIR}/check-unused-i18n-keys.mjs"
fi

step "第 4c5 项：新增与孤儿导出门禁"
if [[ -n "${from_ref}" ]]; then
  node "${SCRIPT_DIR}/check-unused-exports.mjs" --from "${from_ref}"
else
  node "${SCRIPT_DIR}/check-unused-exports.mjs"
fi

step "第 4c6 项：diff 门控隔离清单与叠层拦截"
fe_checklist_output=""
if [[ -n "${from_ref}" ]]; then
  fe_checklist_output="$(node "${SCRIPT_DIR}/check-diff-gate-checklist.mjs" --scope frontend --fail-on-stacking --from "${from_ref}" 2>&1)" || {
    printf '%s\n' "${fe_checklist_output}" >&2
    exit 1
  }
else
  fe_checklist_output="$(node "${SCRIPT_DIR}/check-diff-gate-checklist.mjs" --scope frontend --fail-on-stacking 2>&1)" || {
    printf '%s\n' "${fe_checklist_output}" >&2
    exit 1
  }
fi
if [[ -n "${fe_checklist_output}" ]]; then
  printf '%s\n' "${fe_checklist_output}"
fi

step "第 4c7 项：浏览器测试静态契约门禁"
if [[ -n "${from_ref}" ]]; then
  node "${SCRIPT_DIR}/check-browser-test-contract.mjs" --from "${from_ref}"
else
  node "${SCRIPT_DIR}/check-browser-test-contract.mjs"
fi

step "第 4c8 项：ESLint 棘轮豁免回收门禁"
if [[ -n "${from_ref}" ]]; then
  node "${SCRIPT_DIR}/check-eslint-exemptions.mjs" --from "${from_ref}"
else
  node "${SCRIPT_DIR}/check-eslint-exemptions.mjs"
fi

has_doc_changes=0
has_deleted_or_renamed=0
if [[ -n "${from_ref}" ]]; then
  if git diff --name-only "${from_ref}..HEAD" | grep -Eq "^(AGENTS\.md|CONTEXT\.md|docs/.*\.md)$"; then
    has_doc_changes=1
  fi
  if [[ -n "$(git diff --name-only --diff-filter=DR "${from_ref}..HEAD")" ]]; then
    has_deleted_or_renamed=1
  fi
else
  if git status --porcelain | cut -c4- | grep -Eq "^(AGENTS\.md|CONTEXT\.md|docs/.*\.md)$"; then
    has_doc_changes=1
  fi
  if [[ -n "$(git diff --name-only --diff-filter=DR HEAD)" ]]; then
    has_deleted_or_renamed=1
  fi
fi

if (( has_doc_changes || has_deleted_or_renamed )); then
  step "第 4d 项：文档相对链接与代码路径检查"
  if [[ -n "${from_ref}" ]]; then
    node "${SCRIPT_DIR}/check-doc-links.mjs" --from "${from_ref}"
  else
    node "${SCRIPT_DIR}/check-doc-links.mjs"
  fi
else
  step "第 4d 项：文档相对链接与代码路径检查（未改 Markdown 文档且无删除/重命名文件，跳过）"
fi

print_pending_gate_summary() {
  local headers items count
  headers="$(printf '%s\n' "${fe_checklist_output:-}" | grep -E '^[[:space:]]*- (src/|index\.html:)' || true)"
  if [[ -n "${headers}" ]]; then
    items="$(printf '%s\n' "${fe_checklist_output:-}" | grep -E '^[[:space:]]*(- (src/|index\.html:)|\[[0-9]+/[0-9]+\] )' || true)"
    count="$(printf '%s\n' "${headers}" | wc -l | tr -d '[:space:]')"
    printf '\n==> 待锁门控摘要（共 %s 项，交审前请逐条核对删掉即红测试）\n%s\n' "${count}" "${items}"
  fi

  local check_mutation_stamp=0
  if (( !static_only )); then
    check_mutation_stamp=1
  else
    local summary_changed_paths summary_path
    summary_changed_paths="$(list_changed_paths)"
    if [[ -n "${summary_changed_paths}" ]]; then
      while IFS= read -r summary_path; do
        [[ -n "${summary_path}" ]] || continue
        if is_prod_ts_file "${summary_path}"; then
          check_mutation_stamp=1
          break
        fi
      done <<< "${summary_changed_paths}"
    fi
  fi
  if (( check_mutation_stamp )); then
    local mutation_git_dir mutation_stamp_file mutation_stamp_json mutation_warn
    mutation_git_dir="$(git rev-parse --git-dir 2>/dev/null || true)"
    mutation_stamp_file="${mutation_git_dir}/redwhisk-mutation-stamp.json"
    if [[ -n "${mutation_git_dir}" && -f "${mutation_stamp_file}" && -f "${SCRIPT_DIR}/run-diff-mutations.mjs" ]]; then
      mutation_stamp_json="$(node "${SCRIPT_DIR}/run-diff-mutations.mjs" --print-stamp --json 2>/dev/null || true)"
      if [[ -n "${mutation_stamp_json}" ]]; then
        mutation_warn="$(
          node - "${mutation_stamp_json}" <<'NODE'
try {
  const data = JSON.parse(process.argv[2] ?? "");
  if (
    data &&
    typeof data === "object" &&
    data.found === true &&
    (data.prodMatch !== true ||
      data.complete !== true ||
      Number(data.survived ?? 0) > 0)
  ) {
    process.stdout.write("1");
  }
} catch {
  // 凭证解析失败不阻断门禁退出码
}
NODE
        )"
        if [[ "${mutation_warn}" == "1" ]]; then
          printf '\n[告警] 变异自证凭证已过期或仍有幸存项，交审前请重跑 run-diff-mutations.mjs\n'
        fi
      fi
    fi
  fi
}

if (( static_only )); then
  changed_paths="$(list_changed_paths)"
  non_snapshot_src="$(
    printf '%s\n' "${changed_paths}" |
      grep -E '^src/' |
      grep -v '^src/shared/commands/__parity__/rust-dto-signatures\.json$' || true
  )"
  if [[ -n "${non_snapshot_src}" ]]; then
    printf '\n注意：检测到前端源码/文案/测试变更（非纯快照），交审前须补跑完整 bash scripts/check-frontend-gates.sh，不可用 --static-only 代替全量 pnpm test。\n'
  fi
  step "第 5 项：pnpm test（已加 --static-only，跳过；不能代替全量前端门禁）"
  print_pending_gate_summary
  step "前端静态门禁通过"
  exit 0
fi

changed_paths="$(list_changed_paths)"
run_full_browser="${with_browser}"
changed_browser_tests=()
if (( !skip_browser )) && [[ -n "${changed_paths}" ]]; then
  while IFS= read -r changed_path; do
    [[ -n "${changed_path}" ]] || continue
    if [[ -f "${changed_path}" && "${changed_path}" =~ ^src/.*\.browser\.test\.tsx$ ]]; then
      changed_browser_tests+=("${changed_path}")
    fi
  done <<< "${changed_paths}"

  if (( !run_full_browser )) && printf '%s\n' "${changed_paths}" | grep -Eq '(^src/test/(chrome-measurement|browser-stylesheets|chrome-react-harness)\.ts$|^src/shared/styles/.*\.css$|^src/app/app\.css$|^src/app/single-window/.*\.css$|^src/features/agents/session-notifications/session-monitor-surface\.css$|^vitest\.browser\.config\.ts$)'; then
    run_full_browser=1
    step "检测到共享样式、浏览器测量基础设施或浏览器测试配置变更，自动追加全量 pnpm test:browser"
  else
    affected_browser_tests="$(
      node - "${REPO_ROOT}" "${from_ref}" "${changed_paths}" <<'NODE'
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const repoRoot = process.argv[2];
const fromRef = process.argv[3] ?? "";
const changedPaths = (process.argv[4] ?? "")
  .split(/\r?\n/)
  .map((s) => s.trim())
  .filter(Boolean);

const isProdTs = (rel) =>
  rel.startsWith("src/") &&
  /\.(?:ts|tsx)$/.test(rel) &&
  !rel.endsWith(".d.ts") &&
  !/\.(?:test|spec)\.(?:ts|tsx)$/.test(rel) &&
  !rel.startsWith("src/test/") &&
  fs.existsSync(path.join(repoRoot, rel));

const changedProd = changedPaths.filter(isProdTs);
if (changedProd.length === 0) process.exit(0);

const LAZY_RE = /\blazy\s*\(|<Suspense\b/;
const runGit = (args) => {
  try {
    return execFileSync("git", ["-C", repoRoot, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return "";
  }
};

const lazyChangedSet = new Set();
for (const rel of changedProd) {
  let diffText = "";
  if (fromRef) {
    diffText = runGit(["diff", "-U0", `${fromRef}..HEAD`, "--", rel]);
  } else {
    const tracked = runGit(["ls-files", "--error-unmatch", "--", rel]).trim();
    if (!tracked) {
      if (LAZY_RE.test(fs.readFileSync(path.join(repoRoot, rel), "utf8"))) {
        lazyChangedSet.add(rel);
      }
      continue;
    }
    diffText = runGit(["diff", "-U0", "HEAD", "--", rel]);
  }
  const hasAddedLazy = diffText
    .split(/\r?\n/)
    .some((line) => line.startsWith("+") && !line.startsWith("+++") && LAZY_RE.test(line));
  if (hasAddedLazy) lazyChangedSet.add(rel);
}

const browserTests = [];
const walkBrowserTests = (dir) => {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkBrowserTests(full);
    else if (entry.name.endsWith(".browser.test.tsx")) {
      browserTests.push(path.relative(repoRoot, full).replace(/\\/g, "/"));
    }
  }
};
walkBrowserTests(path.join(repoRoot, "src"));
if (browserTests.length === 0) process.exit(0);

const EXTS = ["", ".ts", ".tsx", ".js", ".jsx", "/index.ts", "/index.tsx"];
const resolveTarget = (fromRel, spec, fromSrcAlias = false) => {
  const base = fromSrcAlias
    ? path.join(repoRoot, "src", spec)
    : spec.startsWith("@/")
      ? path.join(repoRoot, "src", spec.slice(2))
      : path.resolve(path.dirname(path.join(repoRoot, fromRel)), spec);
  for (const ext of EXTS) {
    const candidate = base + ext;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return path.relative(repoRoot, candidate).replace(/\\/g, "/");
    }
  }
  return null;
};

const extractImports = (rel, includeSrcMacro = false) => {
  const raw = fs.readFileSync(path.join(repoRoot, rel), "utf8");
  const cleaned = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const out = [];
  const esRe = /^\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/gm;
  for (const m of cleaned.matchAll(esRe)) {
    const spec = m[1];
    if (spec.startsWith(".") || spec.startsWith("@/")) {
      const target = resolveTarget(rel, spec);
      if (target) out.push(target);
    }
  }
  if (includeSrcMacro) {
    for (const m of cleaned.matchAll(/\bsrc\(\s*["']([^"']+)["']\s*\)/g)) {
      const target = resolveTarget(rel, m[1], true);
      if (target) out.push(target);
    }
  }
  return out;
};

const changedProdSet = new Set(changedProd);
const graphCache = new Map();
const getStaticDeps = (rel) => {
  if (!graphCache.has(rel)) {
    graphCache.set(rel, /\.(?:ts|tsx|js|jsx)$/.test(rel) ? extractImports(rel, false) : []);
  }
  return graphCache.get(rel);
};

const hits = [];
for (const bt of browserTests.sort()) {
  const directDeps = extractImports(bt, true);
  if (directDeps.some((dep) => changedProdSet.has(dep))) {
    hits.push(bt);
    continue;
  }
  if (lazyChangedSet.size === 0) continue;
  const seen = new Set(directDeps);
  const queue = [...directDeps];
  let matched = false;
  while (queue.length > 0) {
    const cur = queue.shift();
    if (lazyChangedSet.has(cur)) {
      matched = true;
      break;
    }
    for (const next of getStaticDeps(cur)) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  if (matched) hits.push(bt);
}

if (hits.length > 0) {
  process.stdout.write(hits.join("\n") + "\n");
}
NODE
    )"
    if [[ -n "${affected_browser_tests}" ]]; then
      while IFS= read -r affected_bt; do
        [[ -n "${affected_bt}" ]] || continue
        already_queued=0
        for existing_bt in "${changed_browser_tests[@]+"${changed_browser_tests[@]}"}"; do
          if [[ "${existing_bt}" == "${affected_bt}" ]]; then
            already_queued=1
            break
          fi
        done
        if (( !already_queued )); then
          changed_browser_tests+=("${affected_bt}")
        fi
      done <<< "${affected_browser_tests}"
    fi
    if (( !run_full_browser && ${#changed_browser_tests[@]} > 0 )); then
      step "检测到 ${#changed_browser_tests[@]} 个受影响浏览器测试（含直接引用及引入 lazy/Suspense 链），自动增量运行对应 pnpm test:browser"
    fi
  fi
fi
if (( !with_build )) && printf '%s\n' "${changed_paths}" | grep -Eq '(^package\.json$|^pnpm-lock\.yaml$|^vite\.config\.ts$|^tsconfig(\.node)?\.json$|^index\.html$|^src/assets/)'; then
  with_build=1
  step "检测到依赖、构建配置或静态资源变更，自动追加 pnpm build"
fi

git_dir_for_stamp="$(git rev-parse --git-dir)"
stamp_file="${git_dir_for_stamp}/redwhisk-full-frontend-test-stamp"
gate_stamp_json_file="${git_dir_for_stamp}/redwhisk-frontend-gate-stamp.json"

can_resume_after_full_unit_stamp() {
  local ct_fps cur_ct_fp
  [[ -f "${gate_stamp_json_file}" ]] || return 1
  ct_fps="$(compute_content_tree_fingerprints "$(list_worktree_diff_paths_from_head)")"
  cur_ct_fp="$(printf '%s\n' "${ct_fps}" | sed -n '1p')"
  node - "${gate_stamp_json_file}" "${cur_ct_fp}" <<'NODE'
import fs from "node:fs";

const [stampPath, curCtFp] = process.argv.slice(2);
let data;
try {
  data = JSON.parse(fs.readFileSync(stampPath, "utf8"));
} catch {
  process.exit(1);
}
if (
  data?.unit === "full" &&
  data?.coverage === "passed" &&
  typeof data?.contentTreeFingerprint === "string" &&
  data.contentTreeFingerprint === curCtFp
) {
  process.exit(0);
}
process.exit(1);
NODE
}

resumed_from_full_unit_stamp=0
if (( resume_browser )); then
  if can_resume_after_full_unit_stamp; then
    resumed_from_full_unit_stamp=1
  else
    step "提示：未命中同内容树（contentTreeFingerprint）的 coverage=passed + unit=full 凭证，--resume-browser 自动回落默认全量流程"
  fi
fi

cbc_ran_tests_file="$(mktemp)"
entry_budget_cache_dir="$(mktemp -d)"
export REDWHISK_ENTRY_BUDGET_SUMMARY_FILE="${entry_budget_cache_dir}/summary.json"
if (( resumed_from_full_unit_stamp )); then
  step "第 5a 项：改动生产文件分支覆盖率自检（命中 --resume-browser 同内容树全量凭证，跳过）"
else
  step "第 5a 项：改动生产文件分支覆盖率自检（前置快检，取锁前执行）"
  if [[ -n "${from_ref}" ]]; then
    env CBC_RAN_TESTS_FILE="${cbc_ran_tests_file}" \
      bash "${SCRIPT_DIR}/check-changed-branch-coverage.sh" --allow-unmatched --from "${from_ref}"
  else
    env CBC_RAN_TESTS_FILE="${cbc_ran_tests_file}" \
      bash "${SCRIPT_DIR}/check-changed-branch-coverage.sh" --allow-unmatched
  fi
fi

changed_unit_tests=()
changed_prod_files=()
has_non_unit_test_changes=0
has_browser_test_changes=0
has_locale_changes=0
has_other_frontend_changes=0
has_other_non_locale_changes=0
if [[ -n "${changed_paths}" ]]; then
  while IFS= read -r changed_path; do
    [[ -n "${changed_path}" ]] || continue
    if is_unit_test_file "${changed_path}"; then
      if [[ -f "${changed_path}" ]]; then
        changed_unit_tests+=("${changed_path}")
      fi
    elif is_browser_test_file "${changed_path}"; then
      has_browser_test_changes=1
    else
      has_non_unit_test_changes=1
      if is_prod_ts_file "${changed_path}" && [[ -f "${changed_path}" ]]; then
        changed_prod_files+=("${changed_path}")
      elif is_locale_json_file "${changed_path}"; then
        has_locale_changes=1
      else
        if is_frontend_domain_path "${changed_path}"; then
          has_other_frontend_changes=1
        fi
        case "${changed_path}" in
          src-tauri/*|docs/*|AGENTS.md|CONTEXT.md)
            ;;
          *)
            has_other_non_locale_changes=1
            ;;
        esac
      fi
    fi
  done <<< "${changed_paths}"
fi

can_reuse_related_unit_stamp() {
  local cur_head cur_nt_fp ct_fps cur_nt_ct_fp
  [[ -f "${gate_stamp_json_file}" ]] || return 1
  cur_head="$(git rev-parse HEAD 2>/dev/null || echo 'NO_HEAD')"
  cur_nt_fp="$(compute_non_unit_test_fingerprint "${changed_paths}")"
  ct_fps="$(compute_content_tree_fingerprints "$(list_worktree_diff_paths_from_head)")"
  cur_nt_ct_fp="$(printf '%s\n' "${ct_fps}" | sed -n '2p')"
  node - "${gate_stamp_json_file}" "${cur_head}" "${cur_nt_fp}" "${cur_nt_ct_fp}" <<'NODE'
import fs from "node:fs";

const [stampPath, curHead, curNtFp, curNtCtFp] = process.argv.slice(2);
let data;
try {
  data = JSON.parse(fs.readFileSync(stampPath, "utf8"));
} catch {
  process.exit(1);
}
if (data?.coverage !== "passed" || data?.unit !== "related") {
  process.exit(1);
}
const ntMatch =
  typeof data?.nonTestContentFingerprint === "string"
    ? data.nonTestContentFingerprint === curNtCtFp
    : data?.head === curHead && data?.nonTestFingerprint === curNtFp;
process.exit(ntMatch ? 0 : 1);
NODE
}

needs_full_unit_tests=1
reused_unit_tier=""
current_fp=""
if (( changed_tests_only )); then
  if (( ${#changed_unit_tests[@]} == 0 && !has_browser_test_changes )); then
    needs_full_unit_tests=1
  elif (( has_non_unit_test_changes == 0 )); then
    needs_full_unit_tests=0
  else
    current_fp="$(compute_non_unit_test_fingerprint "${changed_paths}")"
    if [[ -f "${stamp_file}" && "$(cat "${stamp_file}")" == "${current_fp}" ]]; then
      needs_full_unit_tests=0
      reused_unit_tier="full"
    elif can_reuse_related_unit_stamp; then
      needs_full_unit_tests=0
      reused_unit_tier="related"
    else
      needs_full_unit_tests=1
    fi
  fi
fi

write_full_test_stamp() {
  local fp
  fp="$(compute_non_unit_test_fingerprint "${changed_paths}")"
  mkdir -p "$(dirname "${stamp_file}")"
  printf '%s\n' "${fp}" >"${stamp_file}"
}

write_gate_stamp_json() {
  local unit_mode="$1"
  local browser_mode="$2"
  local head_sha wt_fp nt_fp updated_at ct_fps ct_fp nt_ct_fp dom_ct_fp
  head_sha="$(git rev-parse HEAD 2>/dev/null || echo 'NO_HEAD')"
  wt_fp="$(compute_worktree_fingerprint "${changed_paths}")"
  nt_fp="$(compute_non_unit_test_fingerprint "${changed_paths}")"
  ct_fps="$(compute_content_tree_fingerprints "$(list_worktree_diff_paths_from_head)")"
  ct_fp="$(printf '%s\n' "${ct_fps}" | sed -n '1p')"
  nt_ct_fp="$(printf '%s\n' "${ct_fps}" | sed -n '2p')"
  dom_ct_fp="$(printf '%s\n' "${ct_fps}" | sed -n '3p')"
  updated_at="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  mkdir -p "$(dirname "${gate_stamp_json_file}")"
  printf '{\n  "head": "%s",\n  "worktreeFingerprint": "%s",\n  "nonTestFingerprint": "%s",\n  "contentTreeFingerprint": "%s",\n  "nonTestContentFingerprint": "%s",\n  "domainContentFingerprint": "%s",\n  "updatedAt": "%s",\n  "coverage": "passed",\n  "unit": "%s",\n  "browser": "%s"\n}\n' \
    "${head_sha}" "${wt_fp}" "${nt_fp}" "${ct_fp}" "${nt_ct_fp}" "${dom_ct_fp}" "${updated_at}" "${unit_mode}" "${browser_mode}" >"${gate_stamp_json_file}"
}

filter_uncovered_unit_tests() {
  local test_path
  for test_path in "$@"; do
    [[ -n "${test_path}" ]] || continue
    if [[ -n "${cbc_ran_tests_file:-}" && -s "${cbc_ran_tests_file}" ]] &&
      grep -Fxq -- "${test_path}" "${cbc_ran_tests_file}"; then
      continue
    fi
    printf '%s\n' "${test_path}"
  done
}

collect_entry_budget_trigger() {
  local budget_test="src/app/main-entry-budget.test.ts"
  [[ -f "${budget_test}" && -n "${changed_paths}" ]] || return 0
  node - "${budget_test}" "${changed_paths}" <<'NODE'
import fs from "node:fs";

const budgetTest = process.argv[2];
const changedPaths = (process.argv[3] ?? "")
  .split(/\r?\n/)
  .map((s) => s.trim())
  .filter(Boolean);

const isBudgetWatchTarget = (rel) =>
  rel === "vite.config.ts" ||
  (rel.startsWith("src/") &&
    /\.(?:ts|tsx)$/.test(rel) &&
    !rel.endsWith(".d.ts") &&
    !/\.(?:test|spec)\.(?:ts|tsx)$/.test(rel));

const watchedChanged = changedPaths.filter(isBudgetWatchTarget);
if (watchedChanged.length === 0) process.exit(0);

const src = fs.readFileSync(budgetTest, "utf8");
const targetBases = new Set(["vite.config.ts"]);
const stripExt = (p) => p.replace(/\.(?:ts|tsx|js|jsx|mts|mjs|cts|cjs)$/, "");

for (const m of src.matchAll(/\bsrc\/[A-Za-z0-9_./-]+\.(?:ts|tsx)\b/g)) {
  targetBases.add(stripExt(m[0]));
}
for (const m of src.matchAll(
  /\b(?:project|issues|agents|settings|changes|code|terminals|app-update)\/[A-Za-z0-9_./-]+(?:\.(?:ts|tsx))?/g,
)) {
  targetBases.add(stripExt(`src/features/${m[0]}`));
}
for (const m of src.matchAll(
  /["'](\.\/app\/app|\.\/single-window\/[A-Za-z0-9_.-]+|\.\.\/features\/[A-Za-z0-9_./-]+|\.\.\/\.\.\/features\/[A-Za-z0-9_./-]+)["']/g,
)) {
  const token = m[1];
  if (token === "./app/app") {
    targetBases.add("src/app/app");
  } else if (token.startsWith("./single-window/")) {
    targetBases.add(`src/app/${token.slice(2)}`);
  } else if (token.startsWith("../features/")) {
    targetBases.add(`src/features/${token.slice("../features/".length)}`);
  } else if (token.startsWith("../../features/")) {
    targetBases.add(`src/features/${token.slice("../../features/".length)}`);
  }
}

for (const rel of watchedChanged) {
  if (targetBases.has(stripExt(rel))) {
    process.stdout.write(`${budgetTest}\n`);
    break;
  }
}
NODE
}

count_repo_unit_test_files() {
  if [[ ! -d "${REPO_ROOT}/src" ]]; then
    printf '0\n'
    return 0
  fi
  find "${REPO_ROOT}/src" -type f \
    \( -name '*.test.ts' -o -name '*.test.tsx' -o -name '*.test.js' -o -name '*.test.jsx' -o -name '*.test.mts' -o -name '*.test.cts' \
       -o -name '*.spec.ts' -o -name '*.spec.tsx' -o -name '*.spec.js' -o -name '*.spec.jsx' -o -name '*.spec.mts' -o -name '*.spec.cts' \) \
    ! -name '*.browser.test.*' ! -name '*.browser.spec.*' 2>/dev/null | wc -l | tr -d '[:space:]'
}

# 用法: run_verified_vitest <label> <mode: full|explicit|related> <cmd-prefix...> [-- <trailing-files...>]
run_verified_vitest() {
  local label="$1"
  local mode="$2"
  shift 2

  local prefix=()
  local trailing=()
  local seen_sep=0
  local arg
  for arg in "$@"; do
    if (( ! seen_sep )) && [[ "${arg}" == "--" ]]; then
      seen_sep=1
      continue
    fi
    if (( seen_sep )); then
      trailing+=("${arg}")
    else
      prefix+=("${arg}")
    fi
  done

  if [[ -z "${vitest_report_dir}" ]]; then
    vitest_report_dir="$(mktemp -d)"
  fi
  vitest_report_seq=$((vitest_report_seq + 1))
  local report_json="${vitest_report_dir}/vitest-${vitest_report_seq}.json"
  rm -f "${report_json}"

  local expected_files=0
  if [[ "${mode}" == "full" ]]; then
    expected_files="$(count_repo_unit_test_files)"
  fi

  local effective_workers=""
  if [[ -n "${VITEST_MAX_WORKERS:-}" ]]; then
    effective_workers="${VITEST_MAX_WORKERS} (env:VITEST_MAX_WORKERS)"
  elif [[ -n "${REDWHISK_VITEST_MAX_WORKERS:-}" ]]; then
    effective_workers="${REDWHISK_VITEST_MAX_WORKERS} (env:REDWHISK_VITEST_MAX_WORKERS)"
  elif [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
    effective_workers="ci-full"
  else
    local auto_workers
    auto_workers="$(gate_resolve_vitest_max_workers "${REPO_ROOT}")"
    if [[ -n "${auto_workers}" ]]; then
      effective_workers="${auto_workers} (auto-pressure)"
    else
      effective_workers="default(vitest.config.ts)"
    fi
  fi
  local load_summary effective_timeout_ms
  load_summary="$(gate_format_loadavg)"
  effective_timeout_ms="$(gate_resolve_vitest_timeout_ms)"
  printf '==> [vitest-runtime] %s：VITEST_MAX_WORKERS=%s | testTimeout=%sms | loadavg=%s\n' \
    "${label}" "${effective_workers}" "${effective_timeout_ms}" "${load_summary}"

  local full_cmd=("${prefix[@]}" "--reporter=dot" "--reporter=json" "--outputFile=${report_json}" "${trailing[@]+"${trailing[@]}"}")
  local rc=0
  set +e
  run_with_vitest_gate_priority "${REPO_ROOT}" env CI=true "${full_cmd[@]}"
  rc=$?
  set -e
  if (( rc != 0 )); then
    return "${rc}"
  fi

  node - "${report_json}" "${label}" "${mode}" "${expected_files}" <<'NODE'
import fs from "node:fs";

const [reportPath, label, mode, expectedFilesRaw] = process.argv.slice(2);
const expectedFiles = Number.parseInt(expectedFilesRaw || "0", 10);

if (!fs.existsSync(reportPath)) {
  console.error(
    `错误：${label} 退出码为 0，但缺少 Vitest JSON 报告（疑似 Vitest/Node 异常早退）：${reportPath}`,
  );
  process.exit(1);
}
const raw = fs.readFileSync(reportPath, "utf8").trim();
if (!raw) {
  console.error(
    `错误：${label} 退出码为 0，但 Vitest JSON 报告为空：${reportPath}`,
  );
  process.exit(1);
}

let data;
try {
  data = JSON.parse(raw);
} catch (err) {
  console.error(
    `错误：${label} 的 Vitest JSON 报告无法解析：${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
}

const results = Array.isArray(data?.testResults) ? data.testResults : null;
if (!results) {
  console.error(`错误：${label} 的 Vitest JSON 报告缺少 testResults 数组`);
  process.exit(1);
}

const nonPassedFiles = results.filter(
  (entry) =>
    !entry || (entry.status !== "passed" && entry.status !== "skipped"),
);
const passedFiles = results.filter(
  (entry) => entry && entry.status === "passed",
).length;
const totalFiles = results.length;
const totalTests = Number(data.numTotalTests ?? 0);
const passedTests = Number(data.numPassedTests ?? 0);
const failedTests = Number(data.numFailedTests ?? 0);
const failedSuites = Number(data.numFailedTestSuites ?? 0);

if (
  data.success !== true ||
  failedSuites !== 0 ||
  failedTests !== 0 ||
  nonPassedFiles.length > 0
) {
  console.error(
    `错误：${label} Vitest JSON 报告校验失败（success=${String(data.success)}, failedSuites=${failedSuites}, failedTests=${failedTests}, nonPassedFiles=${nonPassedFiles.length}）`,
  );
  process.exit(1);
}

if (mode !== "related" && (totalFiles <= 0 || totalTests <= 0)) {
  console.error(
    `错误：${label} Vitest JSON 报告显示未执行任何测试（files=${totalFiles}, tests=${totalTests}）`,
  );
  process.exit(1);
}

if (mode === "full" && expectedFiles > 0 && totalFiles < expectedFiles) {
  console.error(
    `错误：${label} 全量单测执行文件数低于仓库预期（actual=${totalFiles}, expected>=${expectedFiles}，疑似提前退出）`,
  );
  process.exit(1);
}

console.log(
  `==> [vitest-verify] ${label}：files=${passedFiles}/${totalFiles} tests=${passedTests}/${totalTests} failed=${failedTests}`,
);
NODE
}

run_incremental_unit_tests_with_dedup() {
  local mode_label="$1"
  shift
  local remaining=()
  local tf
  while IFS= read -r tf; do
    [[ -n "${tf}" ]] && remaining+=("${tf}")
  done < <(filter_uncovered_unit_tests "$@")

  if (( ${#remaining[@]} > 0 )); then
    gate_update_lock_step "5-changed-unit-test"
    step "${mode_label}（${#remaining[@]} 个变更测试文件）"
    run_verified_vitest "${mode_label}" "explicit" pnpm exec vitest run -- "${remaining[@]}"
  else
    step "${mode_label}（全部 $# 个变更单元测试已在第 5a 项覆盖率校验中通过，跳过重复运行）"
  fi
}

can_reuse_browser_stamp() {
  local need_full="$1"
  local cur_head cur_nt_fp ct_fps cur_nt_ct_fp
  [[ -f "${gate_stamp_json_file}" ]] || return 1
  cur_head="$(git rev-parse HEAD 2>/dev/null || echo 'NO_HEAD')"
  cur_nt_fp="$(compute_non_unit_test_fingerprint "${changed_paths}")"
  ct_fps="$(compute_content_tree_fingerprints "$(list_worktree_diff_paths_from_head)")"
  cur_nt_ct_fp="$(printf '%s\n' "${ct_fps}" | sed -n '2p')"
  node - "${gate_stamp_json_file}" "${cur_head}" "${cur_nt_fp}" "${cur_nt_ct_fp}" "${need_full}" <<'NODE'
import fs from "node:fs";

const [stampPath, curHead, curNtFp, curNtCtFp, needFullRaw] = process.argv.slice(2);
const needFull = needFullRaw === "1";
let data;
try {
  data = JSON.parse(fs.readFileSync(stampPath, "utf8"));
} catch {
  process.exit(1);
}
const ntMatch =
  typeof data?.nonTestContentFingerprint === "string"
    ? data.nonTestContentFingerprint === curNtCtFp
    : data?.head === curHead && data?.nonTestFingerprint === curNtFp;
if (!ntMatch) {
  process.exit(1);
}
const browser = String(data?.browser ?? "");
if (needFull ? browser === "full" : browser === "full" || browser === "incremental") {
  process.stdout.write(browser);
  process.exit(0);
}
process.exit(1);
NODE
}

is_type_only_frontend_change() {
  [[ "${REDWHISK_GATE_NO_TYPE_ONLY_FAST_PATH:-0}" != "1" ]] || return 1
  [[ -n "${changed_paths}" ]] || return 1
  node --input-type=module - "${REPO_ROOT}" "${SCRIPT_DIR}" "${from_ref}" "${changed_paths}" <<'NODE'
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const [repoRoot, scriptDir, fromRef, rawChanged] = process.argv.slice(2);
const changedPaths = rawChanged
  .split(/\r?\n/)
  .map((s) => s.trim())
  .filter(Boolean);

if (changedPaths.length === 0) process.exit(1);

const SNAPSHOT_FILE = "src/shared/commands/__parity__/rust-dto-signatures.json";
const isUnitTest = (p) =>
  /^src\/.*\.(?:test|spec)\.(?:ts|tsx)$/.test(p) &&
  !/\.browser\.(?:test|spec)\.(?:ts|tsx)$/.test(p);
const isBrowserTest = (p) =>
  /^src\/.*\.browser\.(?:test|spec)\.(?:ts|tsx)$/.test(p);
const isConfigFile = (p) =>
  /^(?:package\.json|pnpm-lock\.yaml|vite\.config\.ts|vitest\.config\.ts|vitest\.browser\.config\.ts|tsconfig(?:\.node)?\.json|eslint\.config\.js|eslint-rules\/|prettier\.config\.mjs|index\.html)$/.test(
    p,
  );

let hasTypeTarget = false;
const tsFilesToCheck = [];

for (const rel of changedPaths) {
  if (isConfigFile(rel) || isBrowserTest(rel)) {
    process.exit(1);
  }
  if (rel === SNAPSHOT_FILE) {
    hasTypeTarget = true;
    continue;
  }
  if (isUnitTest(rel)) {
    continue;
  }
  if (rel.startsWith("src/")) {
    if (/\.(?:ts|tsx)$/.test(rel) && !rel.endsWith(".d.ts")) {
      hasTypeTarget = true;
      tsFilesToCheck.push(rel);
      continue;
    }
    if (rel.endsWith(".d.ts")) {
      hasTypeTarget = true;
      continue;
    }
    process.exit(1);
  }
}

if (!hasTypeTarget) process.exit(1);

async function loadTypeScript() {
  const candidates = [];
  if (process.env.REDWHISK_TS_MODULE_PATH) {
    candidates.push(process.env.REDWHISK_TS_MODULE_PATH);
  }
  candidates.push(
    path.join(repoRoot, "node_modules/typescript/lib/typescript.js"),
    path.join(scriptDir, "../node_modules/typescript/lib/typescript.js"),
  );
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      const req = createRequire(import.meta.url);
      const loaded = req(candidate);
      if (loaded?.transpileModule) return loaded;
    }
  }
  try {
    const mod = await import("typescript");
    const tsObj = mod?.default ?? mod;
    if (tsObj?.transpileModule) return tsObj;
  } catch {
    // fallback handled below
  }
  try {
    const mod = await import(pathToFileURL(path.join(repoRoot, "node_modules/typescript/lib/typescript.js")).href);
    return mod?.default ?? mod;
  } catch {
    return null;
  }
}

const ts = tsFilesToCheck.length > 0 ? await loadTypeScript() : null;
if (tsFilesToCheck.length > 0 && !ts) {
  process.exit(1);
}

const runGitShow = (ref, rel) => {
  try {
    return execFileSync("git", ["-C", repoRoot, "show", `${ref}:${rel}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
};

const normalizeEmitted = (code) =>
  code
    .replace(/"use strict";\s*/g, "")
    .replace(/export\s*\{\s*\};?/g, "")
    .replace(/\s+/g, " ")
    .trim();

const emitJs = (source, fileName) => {
  if (!source) return "";
  const out = ts.transpileModule(source, {
    fileName,
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.Preserve,
      removeComments: true,
      preserveConstEnums: true,
    },
  });
  return normalizeEmitted(out.outputText);
};

const baseRef = fromRef || "HEAD";
for (const rel of tsFilesToCheck) {
  const before = runGitShow(baseRef, rel) ?? "";
  let after = "";
  if (fromRef) {
    after = runGitShow("HEAD", rel) ?? "";
  } else {
    const abs = path.join(repoRoot, rel);
    after = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : "";
  }
  if (emitJs(before, rel) !== emitJs(after, rel)) {
    process.exit(1);
  }
}
process.exit(0);
NODE
}

reused_browser_mode=""
will_run_browser=0
if (( !skip_browser )) && (( run_full_browser || ${#changed_browser_tests[@]} > 0 )); then
  if (( changed_tests_only && !with_browser && !has_browser_test_changes )) && reused_browser_mode="$(can_reuse_browser_stamp "${run_full_browser}")"; then
    will_run_browser=0
  else
    will_run_browser=1
  fi
fi

unit_gate_mode="full"
if (( resumed_from_full_unit_stamp )); then
  step "第 5 项：pnpm test（命中 --resume-browser 同内容树全量凭证，跳过并续跑第 5b/6 项）"
  unit_gate_mode="full"
elif (( changed_tests_only )); then
  if (( !needs_full_unit_tests && !will_run_browser && !with_build )); then
    step "轻量 --changed-tests-only（不触发全量单测、浏览器测量或构建），跳过重型跨 worktree 门禁锁"
  fi
  if (( ${#changed_unit_tests[@]} == 0 && !has_browser_test_changes )); then
    ensure_heavy_gate_lock
    gate_update_lock_step "5-full-unit-test"
    step "第 5 项：pnpm test（未检测到单元测试或浏览器测试文件变更，自动回落全量单测）"
    run_verified_vitest "第 5 项：pnpm test（全量单测）" "full" pnpm test
    write_full_test_stamp
    if (( will_run_browser )); then
      write_gate_stamp_json "full" "pending"
    fi
    unit_gate_mode="full"
  elif (( has_non_unit_test_changes == 0 )); then
    if (( ${#changed_unit_tests[@]} > 0 )); then
      run_incremental_unit_tests_with_dedup \
        "第 5 项：增量单元测试（纯测试改动）" \
        "${changed_unit_tests[@]}"
      unit_gate_mode="incremental"
    else
      step "第 5 项：pnpm test（纯浏览器测试改动，跳过全量单元测试）"
      unit_gate_mode="skipped-pure-browser"
    fi
  else
    if (( ! needs_full_unit_tests )); then
      if [[ "${reused_unit_tier}" == "related" ]]; then
        if (( ${#changed_unit_tests[@]} > 0 )); then
          run_incremental_unit_tests_with_dedup \
            "第 5 项：增量单元测试（非测试指纹与上次 --related-only 凭证一致）" \
            "${changed_unit_tests[@]}"
        else
          step "第 5 项：pnpm test（仅浏览器测试变动且非测试指纹与上次 --related-only 凭证一致，跳过全量单元测试）"
        fi
        unit_gate_mode="related"
      elif (( ${#changed_unit_tests[@]} > 0 )); then
        run_incremental_unit_tests_with_dedup \
          "第 5 项：增量单元测试（非测试指纹与上次全量通过一致）" \
          "${changed_unit_tests[@]}"
        unit_gate_mode="incremental"
      else
        step "第 5 项：pnpm test（仅浏览器测试变动且非测试指纹与上次全量通过一致，跳过全量单元测试）"
        unit_gate_mode="skipped-pure-browser"
      fi
    else
      ensure_heavy_gate_lock
      gate_update_lock_step "5-full-unit-test"
      step "第 5 项：pnpm test（非测试指纹无匹配记录或已变化，自动回落全量单测）"
      run_verified_vitest "第 5 项：pnpm test（全量单测）" "full" pnpm test
      write_full_test_stamp
      if (( will_run_browser )); then
        write_gate_stamp_json "full" "pending"
      fi
      unit_gate_mode="full"
    fi
  fi
elif (( related_only )); then
  if (( ${#changed_unit_tests[@]} == 0 && ${#changed_prod_files[@]} == 0 )); then
    locale_unit_tests=()
    if (( has_locale_changes && !has_other_frontend_changes && !has_other_non_locale_changes )) && [[ -d "${REPO_ROOT}/src/shared/i18n" ]]; then
      while IFS= read -r locale_test; do
        [[ -n "${locale_test}" ]] && locale_unit_tests+=("${locale_test}")
      done < <(find src/shared/i18n -type f \( -name '*.test.ts' -o -name '*.test.tsx' -o -name '*.spec.ts' -o -name '*.spec.tsx' \) ! -name '*.browser.*' 2>/dev/null | LC_ALL=C sort)
    fi
    if (( ${#locale_unit_tests[@]} > 0 )); then
      step "轻量 --related-only（纯 locale JSON 改动：定向运行 src/shared/i18n/ 单测，跳过全量 pnpm test 与重门禁锁）"
      run_incremental_unit_tests_with_dedup \
        "第 5 项：--related-only 纯 locale 改动定向 i18n 单测" \
        "${locale_unit_tests[@]}"
      unit_gate_mode="related"
    else
      ensure_heavy_gate_lock
      gate_update_lock_step "5-full-unit-test"
      step "第 5 项：pnpm test（--related-only 未检测到 src/ 生产或单元测试变更，自动回落全量单测）"
      run_verified_vitest "第 5 项：pnpm test（全量单测）" "full" pnpm test
      write_full_test_stamp
      if (( will_run_browser )); then
        write_gate_stamp_json "full" "pending"
      fi
      unit_gate_mode="full"
    fi
  else
    step "轻量 --related-only（多票系列中间票分级门禁：跳过全量 pnpm test 且不申请单元测试重门禁锁，不写全量指纹）"
    related_candidates=("${changed_unit_tests[@]+"${changed_unit_tests[@]}"}")
    budget_related_test="$(collect_entry_budget_trigger)"
    if [[ -n "${budget_related_test}" ]]; then
      already_in_related=0
      for tf in "${related_candidates[@]+"${related_candidates[@]}"}"; do
        if [[ "${tf}" == "${budget_related_test}" ]]; then
          already_in_related=1
          break
        fi
      done
      if (( !already_in_related )); then
        related_candidates+=("${budget_related_test}")
      fi
    fi
    if (( ${#related_candidates[@]} > 0 )); then
      run_incremental_unit_tests_with_dedup \
        "第 5 项：--related-only 变更单元测试" \
        "${related_candidates[@]}"
    fi
    if (( ${#changed_prod_files[@]} > 0 )); then
      step "第 5 项：--related-only 传递受影响单元测试（vitest related，${#changed_prod_files[@]} 个改动生产文件）"
      run_verified_vitest "第 5 项：--related-only vitest related" "related" pnpm exec vitest related --run --exclude '**/*.browser.test.tsx' --exclude '.scratch/**' --passWithNoTests -- "${changed_prod_files[@]}"
    fi
    unit_gate_mode="related"
  fi
elif (( !with_build && !with_browser && !run_full_browser && ${#changed_browser_tests[@]} == 0 )) && is_type_only_frontend_change; then
  step "第 5 项：纯类型 TS 改动快车道（运行时 JS 输出无变化，跳过全量单测且不申请重门禁锁）"
  type_only_tests=()
  if [[ -f "src/shared/commands/__parity__/dto-parity.test.ts" ]]; then
    type_only_tests+=("src/shared/commands/__parity__/dto-parity.test.ts")
  fi
  for tf in "${changed_unit_tests[@]+"${changed_unit_tests[@]}"}"; do
    [[ -n "${tf}" ]] || continue
    already_in_to=0
    for existing_to in "${type_only_tests[@]+"${type_only_tests[@]}"}"; do
      if [[ "${existing_to}" == "${tf}" ]]; then
        already_in_to=1
        break
      fi
    done
    if (( !already_in_to )); then
      type_only_tests+=("${tf}")
    fi
  done
  if (( ${#type_only_tests[@]} > 0 )); then
    run_incremental_unit_tests_with_dedup \
      "第 5 项：纯类型快车道校验（parity 与变更单测）" \
      "${type_only_tests[@]}"
  else
    step "第 5 项：纯类型快车道校验（无 parity 或变更单元测试，跳过）"
  fi
  unit_gate_mode="type-only"
else
  ensure_heavy_gate_lock
  fast_check_candidates=("${changed_unit_tests[@]+"${changed_unit_tests[@]}"}")
  budget_fast_test="$(collect_entry_budget_trigger)"
  if [[ -n "${budget_fast_test}" ]]; then
    already_in_fast=0
    for tf in "${fast_check_candidates[@]+"${fast_check_candidates[@]}"}"; do
      if [[ "${tf}" == "${budget_fast_test}" ]]; then
        already_in_fast=1
        break
      fi
    done
    if (( !already_in_fast )); then
      fast_check_candidates+=("${budget_fast_test}")
    fi
  fi
  if (( ${#fast_check_candidates[@]} > 0 )); then
    fast_check_unit_tests=()
    while IFS= read -r tf; do
      [[ -n "${tf}" ]] && fast_check_unit_tests+=("${tf}")
    done < <(filter_uncovered_unit_tests "${fast_check_candidates[@]}")
    if (( ${#fast_check_unit_tests[@]} > 0 )); then
      gate_update_lock_step "5-fast-unit"
      step "第 5 前置快检：增量单元测试（${#fast_check_unit_tests[@]} 个快检测试文件，快失败）"
      run_verified_vitest "第 5 前置快检：增量单元测试" "explicit" pnpm exec vitest run -- "${fast_check_unit_tests[@]}"
    else
      step "第 5 前置快检：${#fast_check_candidates[@]} 个变更单元测试已在第 5a 项覆盖率校验中通过，跳过重复运行"
    fi
  fi
  if (( ${#changed_prod_files[@]} > 0 )); then
    gate_update_lock_step "5-vitest-related"
    step "第 5 前置快检：传递受影响单元测试（vitest related，${#changed_prod_files[@]} 个改动生产文件，快失败）"
    run_verified_vitest "第 5 前置快检：vitest related" "related" pnpm exec vitest related --run --exclude '**/*.browser.test.tsx' --exclude '.scratch/**' --passWithNoTests -- "${changed_prod_files[@]}"
  fi
  gate_update_lock_step "5-full-unit-test"
  step "第 5 项：pnpm test（全量单测）"
  run_verified_vitest "第 5 项：pnpm test（全量单测）" "full" pnpm test
  write_full_test_stamp
  if (( will_run_browser )); then
    write_gate_stamp_json "full" "pending"
  fi
  unit_gate_mode="full"
fi

browser_gate_mode="skipped"
if (( skip_browser )); then
  step "第 5b 项：pnpm test:browser（已加 --skip-browser，跳过；仅限 CSS/DOM/浏览器测试未变且已复用同状态浏览器证据）"
  browser_gate_mode="skipped"
elif [[ -n "${reused_browser_mode}" ]]; then
  step "第 5b 项：pnpm test:browser（命中同态浏览器凭证 browser=${reused_browser_mode}，跳过重复运行）"
  browser_gate_mode="${reused_browser_mode}"
elif (( run_full_browser )); then
  ensure_heavy_gate_lock
  gate_update_lock_step "5b-browser-test"
  chrome_timeout_scale="$(gate_resolve_chrome_timeout_scale)"
  browser_env=(env CI=true)
  if [[ -n "${chrome_timeout_scale}" ]]; then
    browser_env+=("CHROME_MEASUREMENT_TIMEOUT_SCALE=${chrome_timeout_scale}")
    printf '==> [browser-runtime] 检测到高负载，自动设置 CHROME_MEASUREMENT_TIMEOUT_SCALE=%s | loadavg=%s\n' \
      "${chrome_timeout_scale}" "$(gate_format_loadavg)"
  fi
  step "第 5b 项：pnpm test:browser（全量真实浏览器测量）"
  run_with_gate_priority "${browser_env[@]}" pnpm test:browser --reporter=dot
  browser_gate_mode="full"
elif (( ${#changed_browser_tests[@]} > 0 )); then
  ensure_heavy_gate_lock
  gate_update_lock_step "5b-browser-test"
  chrome_timeout_scale="$(gate_resolve_chrome_timeout_scale)"
  browser_env=(env CI=true)
  if [[ -n "${chrome_timeout_scale}" ]]; then
    browser_env+=("CHROME_MEASUREMENT_TIMEOUT_SCALE=${chrome_timeout_scale}")
    printf '==> [browser-runtime] 检测到高负载，自动设置 CHROME_MEASUREMENT_TIMEOUT_SCALE=%s | loadavg=%s\n' \
      "${chrome_timeout_scale}" "$(gate_format_loadavg)"
  fi
  step "第 5b 项：pnpm test:browser（增量 ${#changed_browser_tests[@]} 个变更浏览器测试）"
  run_with_gate_priority "${browser_env[@]}" pnpm test:browser --reporter=dot "${changed_browser_tests[@]}"
  browser_gate_mode="incremental"
else
  step "第 5b 项：pnpm test:browser（未命中浏览器测试变更且未加 --with-browser，跳过）"
  browser_gate_mode="skipped"
fi

if (( with_build )); then
  ensure_heavy_gate_lock
  gate_update_lock_step "6-build"
  step "第 6 项：pnpm build"
  run_with_gate_priority pnpm build
else
  step "第 6 项：pnpm build（未命中依赖/构建配置/静态资源变更且未加 --with-build，跳过）"
fi

write_gate_stamp_json "${unit_gate_mode}" "${browser_gate_mode}"
release_heavy_gate_lock_if_acquired

print_pending_gate_summary
step "前端门禁通过"
