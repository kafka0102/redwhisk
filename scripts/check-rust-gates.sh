#!/usr/bin/env bash
# Rust 门禁单一入口。顺序以 --help 为准。
# 任一步失败即停止。编译检查不接受 --from，其余检查在传入 --from 时把范围转给子脚本。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${REPO_ROOT}"

from_ref=""
static_only=0
print_stamp=0
json_output=0

usage() {
  cat <<'USAGE'
用法:
  check-rust-gates.sh                      检查未提交改动（完整通过后写入 <git-dir>/redwhisk-rust-gate-stamp.json）
  check-rust-gates.sh --from <ref>         已提交后按 <ref>..HEAD 复查 diff 类门禁（支持 --base 别名，不覆盖全量凭证）
  check-rust-gates.sh --static-only        仅跑第 1–15 与第 19 项静态/契约检查（跳过第 16–18 项 cargo 编译/迁移/DTO 校验，不覆盖全量凭证；可与 --from <ref> 联用）
  check-rust-gates.sh --print-stamp        只读查询最近一次 Rust 门禁凭证（兼容 linked worktree，不写锁也不跑检查）
  check-rust-gates.sh --print-stamp --json 以 JSON 输出只读门禁凭证查询结果

顺序:
  1. check-rustfmt.sh
  2. check-rust-file-size.sh
  3. check-rust-user-strings.sh
  4. check-rust-warning-allows.sh
  5. check-rust-command-failure-tests.sh
  6. check-rust-event-emit.sh
  7. check-rust-command-reasons.sh
  8. check-rust-reason-locales.sh
  9. check-rust-command-dto.sh
  10. check-rust-session-lease-bypass.sh
  11. check-rust-db-query-guards.sh
  12. check-rust-prod-safety.sh
  13. check-rust-test-env-lock.sh
  14. check-rust-test-sleep.sh
  15. check-diff-gate-checklist.mjs
  16. check-rust-compile.sh
  17. check-migration-schema.sh
  18. check-rust-dto-parity.sh
  19. check-doc-links.mjs（当 src-tauri/ 存在删除/重命名或改动 AGENTS.md / CONTEXT.md / docs/**/*.md 时触发）
  20. 工作区 .redwhisk 残留检查

check-rust-compile.sh 不看 diff，也不接受 --from。其余 cargo test（--lib / 其他集成测试）不在此入口里。
USAGE
}

list_worktree_diff_paths_from_head() {
  {
    git diff --name-only HEAD 2>/dev/null || true
    git diff --cached --name-only 2>/dev/null || true
    git ls-files --others --exclude-standard 2>/dev/null | grep -v '^\.scratch/' || true
  } | sed '/^$/d' | LC_ALL=C sort -u
}

compute_content_tree_fingerprint() {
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

const isBackendDomainPath = (rel) =>
  rel.startsWith("src-tauri/") ||
  rel === "src/shared/commands/__parity__/rust-dto-signatures.json";
const fullHash = crypto.createHash("sha1");
const domainHash = crypto.createHash("sha1");
for (const relPath of sortedPaths) {
  const line = `${relPath}\t${entries.get(relPath)}\n`;
  fullHash.update(line, "utf8");
  if (isBackendDomainPath(relPath)) {
    domainHash.update(line, "utf8");
  }
}
process.stdout.write(`${fullHash.digest("hex")}\n${domainHash.digest("hex")}\n`);
NODE
}

write_rust_gate_stamp() {
  local git_dir stamp_path tmp_stamp head_sha ct_fps ct_fp dom_ct_fp
  git_dir="$(git rev-parse --git-dir 2>/dev/null || true)"
  if [[ -z "${git_dir}" ]]; then
    return 0
  fi
  stamp_path="${git_dir}/redwhisk-rust-gate-stamp.json"
  tmp_stamp="${stamp_path}.tmp.$$"
  head_sha="$(git rev-parse HEAD 2>/dev/null || echo 'NO_HEAD')"
  ct_fps="$(compute_content_tree_fingerprint "$(list_worktree_diff_paths_from_head)")"
  ct_fp="$(printf '%s\n' "${ct_fps}" | sed -n '1p')"
  dom_ct_fp="$(printf '%s\n' "${ct_fps}" | sed -n '2p')"
  mkdir -p "${git_dir}"
  node - "${tmp_stamp}" "${head_sha}" "${ct_fp}" "${dom_ct_fp}" <<'NODE'
import fs from "node:fs";

const [outPath, head, contentTreeFingerprint, domainContentFingerprint] = process.argv.slice(2);
const payload = {
  mode: "full",
  head,
  contentTreeFingerprint,
  domainContentFingerprint,
  createdAt: new Date().toISOString(),
};
fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
NODE
  mv -f "${tmp_stamp}" "${stamp_path}"
}

print_rust_gate_stamp() {
  local git_dir stamp_path head_sha ct_fps ct_fp dom_ct_fp
  git_dir="$(git rev-parse --git-dir 2>/dev/null || true)"
  if [[ -z "${git_dir}" ]]; then
    echo "错误：当前不在 Git 仓库中，无法读取 Rust 门禁凭证" >&2
    return 1
  fi
  stamp_path="${git_dir}/redwhisk-rust-gate-stamp.json"
  head_sha="$(git rev-parse HEAD 2>/dev/null || echo 'NO_HEAD')"
  ct_fps="$(compute_content_tree_fingerprint "$(list_worktree_diff_paths_from_head)")"
  ct_fp="$(printf '%s\n' "${ct_fps}" | sed -n '1p')"
  dom_ct_fp="$(printf '%s\n' "${ct_fps}" | sed -n '2p')"
  node - "${stamp_path}" "${head_sha}" "${ct_fp}" "${dom_ct_fp}" "${json_output}" <<'NODE'
import fs from "node:fs";

const [stampPath, currentHead, currentCtFp, currentDomCtFp, asJsonRaw] = process.argv.slice(2);
const asJson = asJsonRaw === "1";
let found = false;
let mode = null;
let head = null;
let contentTreeFingerprint = null;
let domainContentFingerprint = null;
let createdAt = null;
let treeMatch = false;
let domainMatch = false;

if (fs.existsSync(stampPath)) {
  try {
    const data = JSON.parse(fs.readFileSync(stampPath, "utf8"));
    if (data && typeof data === "object") {
      found = true;
      mode = typeof data.mode === "string" ? data.mode : null;
      head = typeof data.head === "string" ? data.head : null;
      contentTreeFingerprint =
        typeof data.contentTreeFingerprint === "string"
          ? data.contentTreeFingerprint
          : null;
      domainContentFingerprint =
        typeof data.domainContentFingerprint === "string"
          ? data.domainContentFingerprint
          : null;
      createdAt = typeof data.createdAt === "string" ? data.createdAt : null;
      treeMatch = contentTreeFingerprint !== null && contentTreeFingerprint === currentCtFp;
      domainMatch =
        domainContentFingerprint !== null
          ? domainContentFingerprint === currentDomCtFp
          : treeMatch;
    }
  } catch {
    found = false;
  }
}

if (asJson) {
  process.stdout.write(
    `${JSON.stringify({
      found,
      mode,
      treeMatch,
      domainMatch,
      head,
      currentHead,
      contentTreeFingerprint,
      currentContentTreeFingerprint: currentCtFp,
      domainContentFingerprint,
      currentDomainContentFingerprint: currentDomCtFp,
      createdAt,
      stampPath,
    })}\n`,
  );
} else {
  process.stdout.write(
    `found=${found ? "true" : "false"} mode=${mode ?? "none"} treeMatch=${treeMatch ? "true" : "false"} domainMatch=${domainMatch ? "true" : "false"} currentHead=${currentHead} stampPath=${stampPath}\n`,
  );
}
NODE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --from|--base)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "缺少 --from / --base 的 ref" >&2
        usage >&2
        exit 2
      fi
      from_ref="$2"
      shift 2
      ;;
    --from=*|--base=*)
      from_ref="${1#*=}"
      if [[ -z "${from_ref}" ]]; then
        echo "缺少 --from / --base 的 ref" >&2
        usage >&2
        exit 2
      fi
      shift
      ;;
    --static-only)
      static_only=1
      shift
      ;;
    --print-stamp)
      print_stamp=1
      shift
      ;;
    --json)
      json_output=1
      shift
      ;;
    -h|--help) usage; exit 0;;
    *) echo "未知参数：$1" >&2; usage >&2; exit 2;;
  esac
done

if (( print_stamp )) && { (( static_only )) || [[ -n "${from_ref}" ]]; }; then
  echo "参数冲突：--print-stamp 不能与 --static-only 或 --from / --base 同时使用" >&2
  usage >&2
  exit 2
fi
if (( json_output && !print_stamp )); then
  echo "参数冲突：--json 仅支持与 --print-stamp 联用" >&2
  usage >&2
  exit 2
fi
if (( print_stamp )); then
  print_rust_gate_stamp
  exit $?
fi

static_tmp_dir="$(mktemp -d 2>/dev/null || true)"
cleanup_static_tmp() {
  if [[ -n "${static_tmp_dir:-}" ]]; then
    rm -rf "${static_tmp_dir}"
  fi
}
trap cleanup_static_tmp EXIT

static_scripts=(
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
  check-rust-prod-safety.sh
  check-rust-test-env-lock.sh
  check-rust-test-sleep.sh
)

failed_static_checks=()
checklist_output=""

if [[ -n "${static_tmp_dir}" ]]; then
  # 兼容 macOS GNU bash 3.2：使用普通下标数组按 1–14 顺序记录后台 PID、日志路径与脚本名。
  static_names=()
  static_pids=()
  static_logs=()

  idx=0
  for script in "${static_scripts[@]}"; do
    log_file="${static_tmp_dir}/step-${idx}.log"
    if [[ -n "${from_ref}" ]]; then
      bash "${SCRIPT_DIR}/${script}" --from "${from_ref}" >"${log_file}" 2>&1 &
    else
      bash "${SCRIPT_DIR}/${script}" >"${log_file}" 2>&1 &
    fi
    static_names+=("${script}")
    static_pids+=("$!")
    static_logs+=("${log_file}")
    idx=$((idx + 1))
  done

  log_file="${static_tmp_dir}/step-${idx}.log"
  if [[ -n "${from_ref}" ]]; then
    DIFF_GATE_CHECKLIST_REPO_ROOT="${REPO_ROOT}" node "${SCRIPT_DIR}/check-diff-gate-checklist.mjs" \
      --scope rust --fail-on-stacking --from "${from_ref}" >"${log_file}" 2>&1 &
  else
    DIFF_GATE_CHECKLIST_REPO_ROOT="${REPO_ROOT}" node "${SCRIPT_DIR}/check-diff-gate-checklist.mjs" \
      --scope rust --fail-on-stacking >"${log_file}" 2>&1 &
  fi
  static_names+=("check-diff-gate-checklist.mjs")
  static_pids+=("$!")
  static_logs+=("${log_file}")

  static_count="${#static_names[@]}"
  i=0
  while (( i < static_count )); do
    script="${static_names[$i]}"
    pid="${static_pids[$i]}"
    log_file="${static_logs[$i]}"
    rc=0
    wait "${pid}" || rc=$?
    printf '\n==> %s\n' "${script}"
    if [[ "${script}" == "check-diff-gate-checklist.mjs" ]]; then
      if [[ -f "${log_file}" ]]; then
        checklist_output="$(cat "${log_file}")"
        if [[ -n "${checklist_output}" ]]; then
          printf '%s\n' "${checklist_output}"
        fi
      fi
    elif [[ -s "${log_file}" ]]; then
      cat "${log_file}"
    fi
    if (( rc != 0 )); then
      failed_static_checks+=("${script}")
    fi
    i=$((i + 1))
  done
else
  # 只读沙盒下 TMPDIR 不可写时，回退为无落盘串行静态门禁。
  for script in "${static_scripts[@]}"; do
    rc=0
    printf '\n==> %s\n' "${script}"
    if [[ -n "${from_ref}" ]]; then
      bash "${SCRIPT_DIR}/${script}" --from "${from_ref}" || rc=$?
    else
      bash "${SCRIPT_DIR}/${script}" || rc=$?
    fi
    if (( rc != 0 )); then
      failed_static_checks+=("${script}")
    fi
  done

  rc=0
  printf '\n==> %s\n' "check-diff-gate-checklist.mjs"
  if [[ -n "${from_ref}" ]]; then
    checklist_output="$(DIFF_GATE_CHECKLIST_REPO_ROOT="${REPO_ROOT}" node "${SCRIPT_DIR}/check-diff-gate-checklist.mjs" --scope rust --fail-on-stacking --from "${from_ref}" 2>&1)" || rc=$?
  else
    checklist_output="$(DIFF_GATE_CHECKLIST_REPO_ROOT="${REPO_ROOT}" node "${SCRIPT_DIR}/check-diff-gate-checklist.mjs" --scope rust --fail-on-stacking 2>&1)" || rc=$?
  fi
  if [[ -n "${checklist_output}" ]]; then
    printf '%s\n' "${checklist_output}"
  fi
  if (( rc != 0 )); then
    failed_static_checks+=("check-diff-gate-checklist.mjs")
  fi
fi

if (( ${#failed_static_checks[@]} > 0 )); then
  printf '\nRust 静态门禁失败（共 %d 项）：%s\n' "${#failed_static_checks[@]}" "${failed_static_checks[*]}" >&2
  exit 1
fi

if (( static_only )); then
  printf '\n==> 跳过第 16–18 项（--static-only：不运行 check-rust-compile.sh / check-migration-schema.sh / check-rust-dto-parity.sh）\n'
else
  printf '\n==> %s\n' "check-rust-compile.sh"
  bash "${SCRIPT_DIR}/check-rust-compile.sh"

  printf '\n==> %s\n' "check-migration-schema.sh"
  if [[ -n "${from_ref}" ]]; then
    bash "${SCRIPT_DIR}/check-migration-schema.sh" --from "${from_ref}"
  else
    bash "${SCRIPT_DIR}/check-migration-schema.sh" --working-tree
  fi

  printf '\n==> %s\n' "check-rust-dto-parity.sh"
  if [[ -n "${from_ref}" ]]; then
    bash "${SCRIPT_DIR}/check-rust-dto-parity.sh" --from "${from_ref}"
  else
    bash "${SCRIPT_DIR}/check-rust-dto-parity.sh" --working-tree
  fi
fi

deleted_or_renamed_rust=""
changed_doc_files=""
if [[ -n "${from_ref}" ]]; then
  deleted_or_renamed_rust="$(git diff --name-only --diff-filter=DR "${from_ref}..HEAD" -- src-tauri)"
  changed_doc_files="$(git diff --name-only --diff-filter=ACMR "${from_ref}..HEAD" | grep -E '^(AGENTS\.md|CONTEXT\.md|docs/.*\.md)$' || true)"
elif git rev-parse --verify HEAD >/dev/null 2>&1; then
  deleted_or_renamed_rust="$(git diff --name-only --diff-filter=DR HEAD -- src-tauri)"
  changed_doc_files="$({
    git diff --name-only --diff-filter=ACMR HEAD
    git ls-files --others --exclude-standard
  } | grep -E '^(AGENTS\.md|CONTEXT\.md|docs/.*\.md)$' || true)"
fi

if [[ -n "${deleted_or_renamed_rust}" || -n "${changed_doc_files}" ]]; then
  printf '\n==> %s\n' "check-doc-links.mjs"
  if [[ -n "${from_ref}" ]]; then
    node "${SCRIPT_DIR}/check-doc-links.mjs" --from "${from_ref}"
  else
    node "${SCRIPT_DIR}/check-doc-links.mjs"
  fi
else
  printf '\n==> %s\n' "check-doc-links.mjs（src-tauri/ 无删除或重命名文件且无文档改动，跳过）"
fi

printf '\n==> %s\n' "工作区 .redwhisk 残留检查"
redwhisk_residue=0
if [[ -e "${REPO_ROOT}/.redwhisk" ]]; then
  printf '错误：Rust 门禁检测到工作区遗留 %s\n' "${REPO_ROOT}/.redwhisk" >&2
  redwhisk_residue=1
fi
if [[ -e "${REPO_ROOT}/src-tauri/.redwhisk" ]]; then
  printf '错误：Rust 门禁检测到工作区遗留 %s\n' "${REPO_ROOT}/src-tauri/.redwhisk" >&2
  redwhisk_residue=1
fi
if (( redwhisk_residue )); then
  exit 1
fi

pending_gate_items="$(
  printf '%s\n' "${checklist_output}" | grep -E '^[[:space:]]*- src-tauri/' || true
)"
if [[ -n "${pending_gate_items}" ]]; then
  pending_gate_count="$(printf '%s\n' "${pending_gate_items}" | wc -l | tr -d '[:space:]')"
  printf '\n==> 待锁门控摘要（共 %s 项，交审前请逐条核对删掉即红测试）\n%s\n' \
    "${pending_gate_count}" "${pending_gate_items}"
fi

if (( static_only )); then
  printf '\nRust 静态门禁通过（已加 --static-only，跳过 cargo 编译/迁移/DTO 快照门禁）\n'
else
  if [[ -z "${from_ref}" ]]; then
    write_rust_gate_stamp
  fi
  printf '\nRust 门禁通过\n'
fi
