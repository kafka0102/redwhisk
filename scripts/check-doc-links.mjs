#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(
  process.env.DOC_LINKS_ROOT || path.resolve(scriptDir, ".."),
);

function printUsage() {
  console.log(`用法:
  check-doc-links.mjs              扫描 AGENTS.md、CONTEXT.md 与 docs/**/*.md 的相对链接
  check-doc-links.mjs --cached     仅检查 git 暂存区中的 *.md（跳过 .scratch/）
  check-doc-links.mjs --files ...  仅检查指定相对/绝对路径（测试用）`);
}

function parseArgs(argv) {
  let mode = "all";
  const files = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      printUsage();
      process.exit(0);
    }
    if (arg === "--cached") {
      mode = "cached";
      continue;
    }
    if (arg === "--files") {
      mode = "files";
      files.push(...argv.slice(i + 1));
      break;
    }
    console.error(`未知参数: ${arg}`);
    printUsage();
    process.exit(2);
  }
  return { mode, files };
}

function collectDefaultFiles() {
  const result = [];
  for (const rootFile of ["AGENTS.md", "CONTEXT.md"]) {
    const full = path.join(repoRoot, rootFile);
    if (existsSync(full)) {
      result.push(rootFile);
    }
  }
  const docsDir = path.join(repoRoot, "docs");
  if (existsSync(docsDir)) {
    walkMarkdown(docsDir, result);
  }
  return result.sort();
}

function walkMarkdown(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkMarkdown(full, out);
    } else if (entry.name.endsWith(".md")) {
      out.push(path.relative(repoRoot, full).split(path.sep).join("/"));
    }
  }
}

function collectCachedFiles() {
  const raw = execFileSync(
    "git",
    ["-C", repoRoot, "diff", "--cached", "--name-only", "--diff-filter=ACMR"],
    { encoding: "utf8" },
  );
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        line.endsWith(".md") &&
        !line.startsWith(".scratch/"),
    );
}

function normalizeTarget(rawTarget) {
  let target = rawTarget.trim();
  if (target.startsWith("<") && target.endsWith(">")) {
    target = target.slice(1, -1).trim();
  }
  // 去掉可选标题（例如 `[label](path "title")`）
  const titleMatch = /^(\S+)\s+["']/.exec(target);
  if (titleMatch) {
    target = titleMatch[1];
  }
  return target;
}

function shouldSkipTarget(target) {
  return (
    !target ||
    target.startsWith("#") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)
  );
}

function checkFile(relPath) {
  const absPath = path.isAbsolute(relPath)
    ? relPath
    : path.join(repoRoot, relPath);
  if (!existsSync(absPath) || !statSync(absPath).isFile()) {
    return [];
  }

  const lines = readFileSync(absPath, "utf8").split(/\r?\n/);
  const broken = [];
  let activeFence = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const fenceMatch = /^\s*(```+|~~~+)/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!activeFence) {
        activeFence = marker;
      } else if (activeFence === marker) {
        activeFence = null;
      }
      continue;
    }
    if (activeFence) {
      continue;
    }

    const withoutInlineCode = line.replace(/`[^`]*`/g, "");
    for (const match of withoutInlineCode.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
      const rawTarget = normalizeTarget(match[1]);
      if (shouldSkipTarget(rawTarget)) {
        continue;
      }
      const cleanPath = rawTarget.split("#")[0].split("?")[0];
      if (!cleanPath) {
        continue;
      }
      const resolved = path.resolve(path.dirname(absPath), cleanPath);
      if (!existsSync(resolved)) {
        broken.push(`${relPath}:${index + 1} -> ${rawTarget}`);
      }
    }
  }

  return broken;
}

const { mode, files } = parseArgs(process.argv.slice(2));
const targetFiles =
  mode === "all"
    ? collectDefaultFiles()
    : mode === "cached"
      ? collectCachedFiles()
      : files;

if (targetFiles.length === 0) {
  console.log("  (无待检查的 Markdown 文件，跳过相对链接检查)");
  process.exit(0);
}

const allBroken = targetFiles.flatMap((file) => checkFile(file));
if (allBroken.length > 0) {
  console.error("发现失效 Markdown 相对链接:");
  for (const item of allBroken) {
    console.error(`  ${item}`);
  }
  process.exit(1);
}

console.log(`文档相对链接检查通过（${targetFiles.length} 个文件，0 断链）`);
