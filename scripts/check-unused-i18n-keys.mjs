#!/usr/bin/env node
// Diff 级静态门禁：
// 1. 检查本次在 src/shared/i18n/locales/{zh,en}.json 中新增的叶键是否在生产源码中被引用；
// 2. 检查本次 diff 修改/删除的生产源码中移除引用的既有 locale 键是否已从 locale JSON 同步清理。
//
// 说明：
// - errors.* 键由 Rust reason 校验（scripts/check-rust-reason-locales.sh），此处豁免。
// - 若生产源码含匹配前缀/后缀的模板字符串（如 `ns.item_${k}` / `${ns}.item`），视为动态消费并放行。
// - 不追溯与本次 diff 无关的历史遗留键。
//
// 用法:
//   node scripts/check-unused-i18n-keys.mjs              检查工作区未提交改动
//   node scripts/check-unused-i18n-keys.mjs --cached     仅检查暂存区改动（pre-commit 用）
//   node scripts/check-unused-i18n-keys.mjs --from <ref> 检查 <ref>..HEAD 改动

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const REPO_ROOT = process.env.UNUSED_I18N_GATE_REPO_ROOT
  ? path.resolve(process.env.UNUSED_I18N_GATE_REPO_ROOT)
  : path.resolve(import.meta.dirname, "..");

const LOCALE_FILES = [
  "src/shared/i18n/locales/zh.json",
  "src/shared/i18n/locales/en.json",
];

function parseArgs(argv) {
  let mode = "worktree";
  let fromRef = "";

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--cached") {
      mode = "cached";
    } else if (arg === "--from") {
      mode = "from";
      fromRef = argv[i + 1] ?? "";
      i += 1;
    } else if (arg.startsWith("--from=")) {
      mode = "from";
      fromRef = arg.slice("--from=".length);
    } else if (arg === "-h" || arg === "--help") {
      console.log("用法: check-unused-i18n-keys.mjs [--cached | --from <ref>]");
      process.exit(0);
    } else {
      console.error(`未知参数: ${arg}`);
      process.exit(2);
    }
  }

  if (mode === "from" && !fromRef) {
    console.error("错误: --from 需要提供 git ref");
    process.exit(2);
  }

  return { mode, fromRef };
}

function runGit(args, { allowFailure = false } = {}) {
  try {
    return execFileSync("git", args, {
      cwd: REPO_ROOT,
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
      stdio: allowFailure ? ["ignore", "pipe", "ignore"] : "pipe",
    });
  } catch (error) {
    if (allowFailure) {
      return null;
    }
    throw error;
  }
}

function readJsonText(refSpec, relPath) {
  if (refSpec === null) {
    const fullPath = path.join(REPO_ROOT, relPath);
    return fs.existsSync(fullPath) ? fs.readFileSync(fullPath, "utf8") : null;
  }
  return runGit(["show", `${refSpec}:${relPath}`], { allowFailure: true });
}

function flattenLeafKeys(rawJson) {
  if (!rawJson) {
    return new Set();
  }
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return new Set();
  }
  const keys = new Set();
  const walk = (node, prefix) => {
    if (node === null || typeof node !== "object" || Array.isArray(node)) {
      if (prefix) {
        keys.add(prefix);
      }
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      const next = prefix ? `${prefix}.${k}` : k;
      walk(v, next);
    }
  };
  walk(parsed, "");
  return keys;
}

function localeChanged(mode, fromRef) {
  const diffArgs =
    mode === "cached"
      ? ["diff", "--cached", "--name-only", "--", ...LOCALE_FILES]
      : mode === "from"
        ? ["diff", "--name-only", `${fromRef}..HEAD`, "--", ...LOCALE_FILES]
        : ["diff", "--name-only", "HEAD", "--", ...LOCALE_FILES];

  const changed = runGit(diffArgs, { allowFailure: true }) ?? "";
  if (changed.trim().length > 0) {
    return true;
  }
  if (mode === "worktree") {
    const untracked =
      runGit(
        ["ls-files", "--others", "--exclude-standard", "--", ...LOCALE_FILES],
        { allowFailure: true },
      ) ?? "";
    return untracked.trim().length > 0;
  }
  return false;
}

function collectChangedProductionFiles(mode, fromRef) {
  const diffArgs =
    mode === "cached"
      ? [
          "diff",
          "--cached",
          "--name-only",
          "--no-renames",
          "--diff-filter=DM",
          "--",
          "src",
        ]
      : mode === "from"
        ? [
            "diff",
            "--name-only",
            "--no-renames",
            "--diff-filter=DM",
            `${fromRef}..HEAD`,
            "--",
            "src",
          ]
        : [
            "diff",
            "--name-only",
            "--no-renames",
            "--diff-filter=DM",
            "HEAD",
            "--",
            "src",
          ];

  return (runGit(diffArgs, { allowFailure: true }) ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(isProductionTsFile);
}

function collectLocaleState(mode, fromRef) {
  const baseRef = mode === "from" ? fromRef : "HEAD";
  const targetRef = mode === "cached" ? "" : mode === "from" ? "HEAD" : null;
  const added = new Set();
  const afterAll = new Set();

  for (const relPath of LOCALE_FILES) {
    const beforeKeys = flattenLeafKeys(readJsonText(baseRef, relPath));
    const afterKeys = flattenLeafKeys(readJsonText(targetRef, relPath));
    for (const key of afterKeys) {
      if (key.startsWith("errors.")) {
        continue;
      }
      afterAll.add(key);
      if (!beforeKeys.has(key)) {
        added.add(key);
      }
    }
  }
  return {
    addedKeys: [...added].sort(),
    afterLocaleKeys: [...afterAll].sort(),
  };
}

function readFilesAtRef(refSpec, relPaths) {
  const sources = [];
  for (const relPath of relPaths) {
    const content = readJsonText(refSpec, relPath);
    if (content !== null) {
      sources.push(content);
    }
  }
  return sources;
}

function isProductionTsFile(relPath) {
  if (!relPath.startsWith("src/")) return false;
  if (!relPath.endsWith(".ts") && !relPath.endsWith(".tsx")) return false;
  if (relPath.startsWith("src/shared/i18n/locales/")) return false;
  if (relPath.includes("/__fixtures__/")) return false;
  if (/\.(?:test|spec)\.(?:ts|tsx)$/.test(relPath)) return false;
  return true;
}

function collectProductionSources(mode) {
  const sources = [];
  if (mode === "cached") {
    const files = (runGit(["ls-files", "--cached", "--", "src"]) ?? "")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(isProductionTsFile);
    for (const relPath of files) {
      const content = runGit(["show", `:${relPath}`], { allowFailure: true });
      if (content !== null) {
        sources.push(content);
      }
    }
    return sources;
  }

  if (mode === "from") {
    const files = (runGit(["ls-tree", "-r", "--name-only", "HEAD", "--", "src"]) ?? "")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(isProductionTsFile);
    for (const relPath of files) {
      const content = runGit(["show", `HEAD:${relPath}`], { allowFailure: true });
      if (content !== null) {
        sources.push(content);
      }
    }
    return sources;
  }

  const walkDir = (absDir) => {
    if (!fs.existsSync(absDir)) return;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const absPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        walkDir(absPath);
      } else if (entry.isFile()) {
        const relPath = path.relative(REPO_ROOT, absPath).split(path.sep).join("/");
        if (isProductionTsFile(relPath)) {
          sources.push(fs.readFileSync(absPath, "utf8"));
        }
      }
    }
  };
  walkDir(path.join(REPO_ROOT, "src"));
  return sources;
}

function buildUsageMatchers(sources) {
  const templatePrefixes = [];
  const templateSuffixes = [];
  const joined = sources.join("\n");
  const templatePrefixRe = /`([A-Za-z0-9_.-]+)\$\{/g;
  for (const match of joined.matchAll(templatePrefixRe)) {
    const prefix = match[1];
    if (prefix.includes(".")) {
      templatePrefixes.push(prefix);
    }
  }
  const templateSuffixRe = /`\$\{[^}`\r\n]+\}\.([A-Za-z0-9_.-]+)`/g;
  for (const match of joined.matchAll(templateSuffixRe)) {
    templateSuffixes.push(match[1]);
  }
  return { joined, templatePrefixes, templateSuffixes };
}

function isKeyReferenced(
  key,
  { joined, templatePrefixes, templateSuffixes },
) {
  if (
    joined.includes(`"${key}"`) ||
    joined.includes(`'${key}'`) ||
    joined.includes(`\`${key}\``)
  ) {
    return true;
  }
  if (joined.includes(`messages.${key}`)) {
    return true;
  }
  if (templatePrefixes.some((prefix) => key.startsWith(prefix))) {
    return true;
  }
  return templateSuffixes.some((suffix) => key.endsWith(`.${suffix}`));
}

const { mode, fromRef } = parseArgs(process.argv.slice(2));
const hasLocaleChanges = localeChanged(mode, fromRef);
const changedProdFiles = collectChangedProductionFiles(mode, fromRef);

if (!hasLocaleChanges && changedProdFiles.length === 0) {
  console.log("i18n 未使用键检查通过（未改动 locale 或生产文件）。");
  process.exit(0);
}

const baseRef = mode === "from" ? fromRef : "HEAD";
const { addedKeys, afterLocaleKeys } = collectLocaleState(mode, fromRef);
const afterMatchers = buildUsageMatchers(collectProductionSources(mode));

const unused = hasLocaleChanges
  ? addedKeys.filter((key) => !isKeyReferenced(key, afterMatchers))
  : [];

let orphaned = [];
if (changedProdFiles.length > 0 && afterLocaleKeys.length > 0) {
  const beforeChangedMatchers = buildUsageMatchers(
    readFilesAtRef(baseRef, changedProdFiles),
  );
  orphaned = afterLocaleKeys.filter(
    (key) =>
      isKeyReferenced(key, beforeChangedMatchers) &&
      !isKeyReferenced(key, afterMatchers),
  );
}

if (unused.length > 0 || orphaned.length > 0) {
  if (unused.length > 0) {
    console.error(
      "i18n 未使用键检查失败：以下新增 locale 键在生产源码（src/**/*.{ts,tsx}，不含测试）中未被引用：",
    );
    for (const key of unused) {
      console.error(`  - ${key}`);
    }
  }
  if (orphaned.length > 0) {
    console.error(
      "i18n 孤立旧键检查失败：本次改动从生产源码移除了引用，但以下键仍残留于 locale JSON：",
    );
    for (const key of orphaned) {
      console.error(`  - ${key}`);
    }
  }
  process.exit(1);
}

console.log(
  `i18n 未使用键检查通过（校验 ${addedKeys.length} 个新增键、${changedProdFiles.length} 个改动生产文件，0 未使用，0 孤立旧键）。`,
);
