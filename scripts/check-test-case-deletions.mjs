#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(
  process.env.TEST_DELETION_ROOT || path.resolve(scriptDir, ".."),
);

const TEST_FILE_PATTERN = /^src\/.*\.(test|spec)\.(ts|tsx|js|jsx)$/;
const MIN_ABSOLUTE_NET_DELETIONS = 3;
const MIN_RATIO_BEFORE_COUNT = 2;
const MAX_DELETION_RATIO = 0.3;

function printUsage() {
  console.log(`用法:
  check-test-case-deletions.mjs                 检查工作区已修改测试文件的净删用例（对比 HEAD）
  check-test-case-deletions.mjs --cached        仅检查 git 暂存区中已修改的测试文件
  check-test-case-deletions.mjs --from <ref>    检查 <ref>..HEAD 范围内已修改的测试文件
  ALLOW_TEST_DELETIONS=1 ...                    本地暂存或工作区显式放行本次净删用例
  提交正文 Allow-Test-Deletions: <test-file> (<reason>)
                                                --from / PR CI 按文件审计放行已知的测试重构删减`);
}

function parseArgs(argv) {
  let mode = "working";
  let fromRef = "";

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "-h" || arg === "--help") {
      printUsage();
      process.exit(0);
    }
    if (arg === "--cached") {
      mode = "cached";
      continue;
    }
    if (arg === "--from") {
      mode = "from";
      fromRef = argv[index + 1] ?? "";
      index += 1;
      if (!fromRef) {
        console.error("缺少 --from 参数值");
        printUsage();
        process.exit(2);
      }
      continue;
    }
    if (arg.startsWith("--from=")) {
      mode = "from";
      fromRef = arg.slice("--from=".length);
      if (!fromRef) {
        console.error("缺少 --from 参数值");
        printUsage();
        process.exit(2);
      }
      continue;
    }
    console.error(`未知参数: ${arg}`);
    printUsage();
    process.exit(2);
  }

  return { mode, fromRef };
}

function runGit(args) {
  return execFileSync("git", ["-C", repoRoot, ...args], {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
}

function listChangedTestFiles(mode, fromRef, diffFilter) {
  const args =
    mode === "cached"
      ? ["diff", "--cached", "--name-only", `--diff-filter=${diffFilter}`]
      : mode === "from"
        ? ["diff", "--name-only", `--diff-filter=${diffFilter}`, `${fromRef}..HEAD`]
        : ["diff", "HEAD", "--name-only", `--diff-filter=${diffFilter}`];

  return runGit(args)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && TEST_FILE_PATTERN.test(line));
}

function readGitObject(spec) {
  try {
    return runGit(["show", spec]);
  } catch {
    return "";
  }
}

function readNewContent(file, mode) {
  if (mode === "cached") {
    return readGitObject(`:${file}`);
  }
  if (mode === "from") {
    return readGitObject(`HEAD:${file}`);
  }
  const fullPath = path.join(repoRoot, file);
  return existsSync(fullPath) ? readFileSync(fullPath, "utf8") : "";
}

function readOldContent(file, mode, fromRef) {
  const baseRef = mode === "from" ? fromRef : "HEAD";
  return readGitObject(`${baseRef}:${file}`);
}

/**
 * 保留字符串内容，将注释替换为空格，防止注释里的示例 `it(...)` 干扰计数。
 */
function stripCommentsPreservingStrings(source) {
  let out = "";
  let quote = null;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1] ?? "";

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        out += "\n";
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i += 1;
      } else if (ch === "\n") {
        out += "\n";
      }
      continue;
    }

    if (quote !== null) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === "/" && next === "/") {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
    }
    out += ch;
  }

  return out;
}

function extractTestTitles(source) {
  if (!source) {
    return [];
  }
  const cleaned = stripCommentsPreservingStrings(source);
  const pattern =
    /(?:^|\n)[ \t]*(?:it|test)(?:\.(?:only|skip|todo|concurrent|sequential|fails|each(?:\([^)]*\)|`[^`]*`)))?\s*\(\s*(?:`([^`]+)`|'([^']+)'|"([^"]+)")/g;
  const titles = [];
  for (const match of cleaned.matchAll(pattern)) {
    const title = match[1] ?? match[2] ?? match[3] ?? "";
    if (title) {
      titles.push(title);
    }
  }
  return titles;
}

function countByTitle(titles) {
  const counts = new Map();
  for (const title of titles) {
    counts.set(title, (counts.get(title) ?? 0) + 1);
  }
  return counts;
}

function collectRemovedTitles(beforeTitles, afterTitles) {
  const remaining = countByTitle(afterTitles);
  const removed = [];
  for (const title of beforeTitles) {
    const left = remaining.get(title) ?? 0;
    if (left > 0) {
      remaining.set(title, left - 1);
    } else {
      removed.push(title);
    }
  }
  return removed;
}

function listUntrackedTestFiles() {
  return runGit(["ls-files", "--others", "--exclude-standard", "--", "src"])
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && TEST_FILE_PATTERN.test(line));
}

function collectAddedTitlesPool(mode, fromRef, modifiedFiles) {
  const addedFiles = new Set(listChangedTestFiles(mode, fromRef, "A"));
  if (mode === "working") {
    for (const untrackedFile of listUntrackedTestFiles()) {
      addedFiles.add(untrackedFile);
    }
  }
  const addedPool = new Map();

  for (const file of addedFiles) {
    for (const title of extractTestTitles(readNewContent(file, mode))) {
      addedPool.set(title, (addedPool.get(title) ?? 0) + 1);
    }
  }

  for (const file of modifiedFiles) {
    const beforeCounts = countByTitle(
      extractTestTitles(readOldContent(file, mode, fromRef)),
    );
    const afterTitles = extractTestTitles(readNewContent(file, mode));
    for (const title of afterTitles) {
      const prev = beforeCounts.get(title) ?? 0;
      if (prev > 0) {
        beforeCounts.set(title, prev - 1);
      } else {
        addedPool.set(title, (addedPool.get(title) ?? 0) + 1);
      }
    }
  }

  return addedPool;
}

function normalizeTrailerReason(rawReason) {
  let reason = rawReason.trim();
  if (
    (reason.startsWith("(") && reason.endsWith(")")) ||
    (reason.startsWith("（") && reason.endsWith("）"))
  ) {
    reason = reason.slice(1, -1).trim();
  }
  return reason;
}

function collectCommitTrailerAllowances(fromRef) {
  const allowed = new Map();
  let logBody = "";
  try {
    logBody = runGit(["log", "--format=%B", `${fromRef}..HEAD`]);
  } catch {
    return allowed;
  }

  for (const rawLine of logBody.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = line.match(/^Allow-Test-Deletions:\s*(\S+)\s+(.+)$/i);
    if (!match) {
      continue;
    }
    const file = match[1];
    const reason = normalizeTrailerReason(match[2]);
    if (file.includes("*") || !TEST_FILE_PATTERN.test(file) || !reason) {
      continue;
    }
    allowed.set(file, reason);
  }

  return allowed;
}

function main() {
  const { mode, fromRef } = parseArgs(process.argv.slice(2));

  if (process.env.ALLOW_TEST_DELETIONS === "1") {
    console.log("ALLOW_TEST_DELETIONS=1 已设置，放行测试用例净删减检查。");
    process.exit(0);
  }

  const modifiedFiles = listChangedTestFiles(mode, fromRef, "M");
  if (modifiedFiles.length === 0) {
    console.log("  (无已修改的前端测试文件，跳过测试用例删减检查)");
    process.exit(0);
  }

  const crossFileAddedTitles = collectAddedTitlesPool(
    mode,
    fromRef,
    modifiedFiles,
  );
  const violations = [];

  for (const file of modifiedFiles) {
    const beforeTitles = extractTestTitles(readOldContent(file, mode, fromRef));
    const afterTitles = extractTestTitles(readNewContent(file, mode));
    const beforeCount = beforeTitles.length;
    const afterCount = afterTitles.length;
    const rawNetDeleted = Math.max(0, beforeCount - afterCount);
    if (rawNetDeleted === 0) {
      continue;
    }

    const removedTitles = collectRemovedTitles(beforeTitles, afterTitles);
    const unmigratedRemoved = [];
    for (const title of removedTitles) {
      const migrated = crossFileAddedTitles.get(title) ?? 0;
      if (migrated > 0) {
        crossFileAddedTitles.set(title, migrated - 1);
      } else {
        unmigratedRemoved.push(title);
      }
    }

    const effectiveNetDeleted = Math.min(
      rawNetDeleted,
      unmigratedRemoved.length,
    );
    const exceedsCount = effectiveNetDeleted >= MIN_ABSOLUTE_NET_DELETIONS;
    const exceedsRatio =
      beforeCount >= MIN_RATIO_BEFORE_COUNT &&
      effectiveNetDeleted / beforeCount > MAX_DELETION_RATIO;

    if (exceedsCount || exceedsRatio) {
      violations.push({
        file,
        beforeCount,
        afterCount,
        effectiveNetDeleted,
        removedTitles: unmigratedRemoved,
      });
    }
  }

  const trailerAllowances =
    mode === "from" ? collectCommitTrailerAllowances(fromRef) : new Map();
  const allowedViolations = [];
  const blockingViolations = [];

  for (const item of violations) {
    const reason =
      mode === "from" ? trailerAllowances.get(item.file) : undefined;
    if (reason) {
      allowedViolations.push({ ...item, reason });
    } else {
      blockingViolations.push(item);
    }
  }

  for (const item of allowedViolations) {
    console.log(`已由提交 trailer 审计放行：${item.file}（${item.reason}）`);
  }

  if (blockingViolations.length > 0) {
    console.error("发现既有前端测试文件批量删减用例（疑似覆写或误删）:");
    for (const item of blockingViolations) {
      console.error(
        `  - ${item.file}: 旧 ${item.beforeCount} 条 -> 新 ${item.afterCount} 条（净删 ${item.effectiveNetDeleted} 条）`,
      );
      for (const title of item.removedTitles.slice(0, 10)) {
        console.error(`      × ${title}`);
      }
      if (item.removedTitles.length > 10) {
        console.error(
          `      ... 其余 ${item.removedTitles.length - 10} 条省略`,
        );
      }
    }
    console.error(
      "若确为合理删除或重命名，请在核实测试覆盖后设置 ALLOW_TEST_DELETIONS=1（本地暂存/工作区），或在提交正文追加下列逐文件放行 trailer（同步通过 --from / PR CI）：",
    );
    for (const item of blockingViolations) {
      console.error(
        `  Allow-Test-Deletions: ${item.file} <说明删减或迁移原因>`,
      );
    }
    process.exit(1);
  }

  console.log(
    `测试用例删减检查通过（检查 ${modifiedFiles.length} 个已修改测试文件，无未放行批量净删）`,
  );
}

main();
