#!/usr/bin/env node
// Diff 级静态门禁：检查本次 diff 新增的前端值导出与移除/删除生产调用方产生的孤儿值导出（src/**/*.{ts,tsx}）
// 是否至少在其他 src/**/*.{ts,tsx} 文件（含单测）中被引用，防止遗留 dead export。
//
// 用法:
//   node scripts/check-unused-exports.mjs              检查工作区未提交/未跟踪改动
//   node scripts/check-unused-exports.mjs --cached     仅检查暂存区改动（pre-commit 用）
//   node scripts/check-unused-exports.mjs --from <ref> 检查 <ref>..HEAD 改动

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const REPO_ROOT = process.env.UNUSED_EXPORTS_GATE_REPO_ROOT
  ? path.resolve(process.env.UNUSED_EXPORTS_GATE_REPO_ROOT)
  : path.resolve(import.meta.dirname, "..");

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx"];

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
      console.log("用法: check-unused-exports.mjs [--cached | --from <ref>]");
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

function readSourceText(refSpec, relPath) {
  if (refSpec === null) {
    const fullPath = path.join(REPO_ROOT, relPath);
    return fs.existsSync(fullPath) ? fs.readFileSync(fullPath, "utf8") : null;
  }
  return runGit(["show", `${refSpec}:${relPath}`], { allowFailure: true });
}

function isCheckedProducerFile(relPath) {
  if (!relPath.startsWith("src/")) return false;
  if (!relPath.endsWith(".ts") && !relPath.endsWith(".tsx")) return false;
  if (relPath.endsWith(".d.ts")) return false;
  if (/\.(?:test|spec)\.(?:ts|tsx)$/.test(relPath)) return false;
  if (relPath.startsWith("src/test/")) return false;
  if (relPath === "src/main.tsx") return false;
  if (relPath.startsWith("src/components/ui/")) return false;
  const base = path.posix.basename(relPath);
  if (base === "index.ts" || base === "index.tsx") return false;
  return true;
}

function isReadableSrcFile(relPath) {
  if (!relPath.startsWith("src/")) return false;
  if (relPath.endsWith(".d.ts")) return false;
  return (
    relPath.endsWith(".ts") ||
    relPath.endsWith(".tsx") ||
    relPath.endsWith(".js") ||
    relPath.endsWith(".jsx")
  );
}

function isProductionSrcFile(relPath) {
  if (!isReadableSrcFile(relPath)) return false;
  if (/\.(?:test|spec)\.(?:ts|tsx|js|jsx)$/.test(relPath)) return false;
  if (relPath.startsWith("src/test/")) return false;
  return true;
}

function getScriptKind(relPath) {
  return relPath.endsWith(".tsx") || relPath.endsWith(".jsx")
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS;
}

function collectBindingNames(nameNode, out) {
  if (!nameNode) return;
  if (ts.isIdentifier(nameNode)) {
    out.add(nameNode.text);
    return;
  }
  if (
    ts.isObjectBindingPattern(nameNode) ||
    ts.isArrayBindingPattern(nameNode)
  ) {
    for (const element of nameNode.elements) {
      if (ts.isBindingElement(element)) {
        collectBindingNames(element.name, out);
      }
    }
  }
}

/**
 * 提取顶层运行时值导出名称（跳过 interface/type/type-only 导出与 export default）。
 */
function extractValueExports(relPath, sourceText) {
  if (!sourceText) return new Set();
  const sourceFile = ts.createSourceFile(
    relPath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(relPath),
  );
  const exports = new Set();

  for (const stmt of sourceFile.statements) {
    if (
      ts.isInterfaceDeclaration(stmt) ||
      ts.isTypeAliasDeclaration(stmt) ||
      ts.isExportAssignment(stmt)
    ) {
      continue;
    }

    if (ts.isExportDeclaration(stmt)) {
      if (stmt.isTypeOnly) continue;
      const clause = stmt.exportClause;
      if (clause && ts.isNamedExports(clause)) {
        for (const spec of clause.elements) {
          if (spec.isTypeOnly) continue;
          exports.add(spec.name.text);
        }
      }
      continue;
    }

    if (!ts.canHaveModifiers(stmt)) continue;
    const mods = ts.getModifiers(stmt);
    const hasExport = mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const hasDefault = mods?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    if (!hasExport || hasDefault) continue;

    if (
      (ts.isFunctionDeclaration(stmt) ||
        ts.isClassDeclaration(stmt) ||
        ts.isEnumDeclaration(stmt)) &&
      stmt.name
    ) {
      exports.add(stmt.name.text);
      continue;
    }

    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        collectBindingNames(decl.name, exports);
      }
    }
  }

  return exports;
}

function collectChangedProducerFiles(mode, fromRef) {
  const diffArgs =
    mode === "cached"
      ? ["diff", "--cached", "--name-only", "--diff-filter=AMCR", "--", "src"]
      : mode === "from"
        ? [
            "diff",
            "--name-only",
            "--diff-filter=AMCR",
            `${fromRef}..HEAD`,
            "--",
            "src",
          ]
        : ["diff", "--name-only", "--diff-filter=AMCR", "HEAD", "--", "src"];

  const tracked = (runGit(diffArgs, { allowFailure: true }) ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const untracked =
    mode === "worktree"
      ? (
          runGit(
            ["ls-files", "--others", "--exclude-standard", "--", "src"],
            { allowFailure: true },
          ) ?? ""
        )
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

  return [...new Set([...tracked, ...untracked])]
    .filter(isCheckedProducerFile)
    .sort();
}

function collectChangedProductionCallerFiles(mode, fromRef) {
  const diffArgs =
    mode === "cached"
      ? [
          "diff",
          "--cached",
          "--no-renames",
          "--name-only",
          "--diff-filter=DM",
          "--",
          "src",
        ]
      : mode === "from"
        ? [
            "diff",
            "--no-renames",
            "--name-only",
            "--diff-filter=DM",
            `${fromRef}..HEAD`,
            "--",
            "src",
          ]
        : [
            "diff",
            "--no-renames",
            "--name-only",
            "--diff-filter=DM",
            "HEAD",
            "--",
            "src",
          ];

  return (runGit(diffArgs, { allowFailure: true }) ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(isProductionSrcFile)
    .sort();
}

function collectSnapshotSrcPaths(mode) {
  if (mode === "cached") {
    return (runGit(["ls-files", "--cached", "--", "src"]) ?? "")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(isReadableSrcFile);
  }

  if (mode === "from") {
    return (runGit(["ls-tree", "-r", "--name-only", "HEAD", "--", "src"]) ?? "")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(isReadableSrcFile);
  }

  const paths = [];
  const walkDir = (absDir) => {
    if (!fs.existsSync(absDir)) return;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const absPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        walkDir(absPath);
      } else if (entry.isFile()) {
        const relPath = path
          .relative(REPO_ROOT, absPath)
          .split(path.sep)
          .join("/");
        if (isReadableSrcFile(relPath)) {
          paths.push(relPath);
        }
      }
    }
  };
  walkDir(path.join(REPO_ROOT, "src"));
  return paths;
}

function readGitObjectsBatch(refPrefix, relPaths) {
  const entries = new Map();
  if (relPaths.length === 0) return entries;
  const input = relPaths.map((relPath) => `${refPrefix}${relPath}\n`).join("");
  const raw = execFileSync("git", ["cat-file", "--batch"], {
    cwd: REPO_ROOT,
    input,
    maxBuffer: 64 * 1024 * 1024,
  });

  let offset = 0;
  for (const relPath of relPaths) {
    const nl = raw.indexOf(10, offset);
    if (nl === -1) break;
    const header = raw.subarray(offset, nl).toString("utf8");
    offset = nl + 1;
    if (header.endsWith(" missing") || header.endsWith(" ambiguous")) {
      continue;
    }
    const parts = header.split(" ");
    const size = Number.parseInt(parts[2] ?? "", 10);
    if (!Number.isFinite(size)) continue;
    if (parts[1] === "blob") {
      entries.set(relPath, raw.subarray(offset, offset + size).toString("utf8"));
    }
    offset += size + 1;
  }
  return entries;
}

function collectSnapshotSrcFiles(mode, knownPaths = null) {
  const files = knownPaths ?? collectSnapshotSrcPaths(mode);
  if (mode === "cached") {
    return readGitObjectsBatch(":", files);
  }

  if (mode === "from") {
    return readGitObjectsBatch("HEAD:", files);
  }

  const entries = new Map();
  for (const relPath of files) {
    const absPath = path.join(REPO_ROOT, relPath);
    if (fs.existsSync(absPath)) {
      entries.set(relPath, fs.readFileSync(absPath, "utf8"));
    }
  }
  return entries;
}

function resolveImportTarget(fromRelPath, specifier, existingSet) {
  if (!specifier) return null;
  let base;
  if (specifier.startsWith("@/")) {
    base = path.posix.normalize(`src/${specifier.slice(2)}`);
  } else if (specifier.startsWith("./") || specifier.startsWith("../")) {
    base = path.posix.normalize(
      path.posix.join(path.posix.dirname(fromRelPath), specifier),
    );
  } else {
    return null;
  }

  if (existingSet.has(base)) return base;
  for (const ext of SOURCE_EXTENSIONS) {
    if (existingSet.has(`${base}${ext}`)) return `${base}${ext}`;
  }
  for (const ext of SOURCE_EXTENSIONS) {
    if (existingSet.has(`${base}/index${ext}`)) return `${base}/index${ext}`;
  }
  return null;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function namespaceIdentifierUsed(sourceFile, nsName, exportName) {
  let used = false;
  const visit = (node) => {
    if (used) return;
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      if (node.expression.text === nsName && node.name.text === exportName) {
        used = true;
        return;
      }
    } else if (
      ts.isIdentifier(node) &&
      node.text === nsName &&
      !ts.isNamespaceImport(node.parent) &&
      !ts.isNamespaceExport(node.parent)
    ) {
      // 命名空间被作为完整对象传参/赋值/展开时，无法静态缩小具体属性，视为消费全部导出
      const parent = node.parent;
      if (
        !(
          ts.isPropertyAccessExpression(parent) &&
          parent.expression === node
        )
      ) {
        used = true;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return used;
}

function collectExportUsageForTarget(
  targetRelPath,
  exportNames,
  snapshotFiles,
  existingSet,
) {
  const addedSet = new Set(exportNames);
  const used = new Set();
  const baseName = path.posix.basename(targetRelPath);
  const fileStem = baseName.replace(/\.[^.]+$/, "");

  const markUsed = (name) => {
    if (addedSet.has(name)) {
      used.add(name);
    }
  };

  for (const [consumerPath, content] of snapshotFiles.entries()) {
    if (consumerPath === targetRelPath) continue;
    if (used.size === addedSet.size) break;
    if (!content.includes(fileStem)) continue;

    const sourceFile = ts.createSourceFile(
      consumerPath,
      content,
      ts.ScriptTarget.Latest,
      true,
      getScriptKind(consumerPath),
    );

    const dynamicImportsTarget = [];
    const namespaceNames = [];
    let starReexported = false;

    for (const stmt of sourceFile.statements) {
      if (
        ts.isImportDeclaration(stmt) &&
        ts.isStringLiteral(stmt.moduleSpecifier)
      ) {
        const resolved = resolveImportTarget(
          consumerPath,
          stmt.moduleSpecifier.text,
          existingSet,
        );
        if (resolved !== targetRelPath) continue;
        const clause = stmt.importClause;
        if (!clause) continue;
        if (clause.namedBindings) {
          if (ts.isNamedImports(clause.namedBindings)) {
            for (const el of clause.namedBindings.elements) {
              const importedName = (el.propertyName ?? el.name).text;
              markUsed(importedName);
            }
          } else if (ts.isNamespaceImport(clause.namedBindings)) {
            namespaceNames.push(clause.namedBindings.name.text);
          }
        }
      } else if (
        ts.isExportDeclaration(stmt) &&
        stmt.moduleSpecifier &&
        ts.isStringLiteral(stmt.moduleSpecifier)
      ) {
        const resolved = resolveImportTarget(
          consumerPath,
          stmt.moduleSpecifier.text,
          existingSet,
        );
        if (resolved !== targetRelPath) continue;
        if (!stmt.exportClause) {
          starReexported = true;
        } else if (ts.isNamedExports(stmt.exportClause)) {
          for (const el of stmt.exportClause.elements) {
            const exportedName = (el.propertyName ?? el.name).text;
            markUsed(exportedName);
          }
        } else if (ts.isNamespaceExport(stmt.exportClause)) {
          starReexported = true;
        }
      }
    }

    const scanDynamicImports = (node) => {
      if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments.length >= 1 &&
        ts.isStringLiteral(node.arguments[0])
      ) {
        const resolved = resolveImportTarget(
          consumerPath,
          node.arguments[0].text,
          existingSet,
        );
        if (resolved === targetRelPath) {
          dynamicImportsTarget.push(node);
        }
      }
      ts.forEachChild(node, scanDynamicImports);
    };
    scanDynamicImports(sourceFile);

    if (starReexported) {
      for (const name of exportNames) used.add(name);
      continue;
    }

    for (const nsName of namespaceNames) {
      for (const name of exportNames) {
        if (!used.has(name) && namespaceIdentifierUsed(sourceFile, nsName, name)) {
          used.add(name);
        }
      }
    }

    if (dynamicImportsTarget.length > 0) {
      for (const name of exportNames) {
        if (!used.has(name)) {
          const wordRe = new RegExp(`\\b${escapeRegExp(name)}\\b`);
          if (wordRe.test(content)) {
            used.add(name);
          }
        }
      }
    }
  }

  return used;
}

function extractImportedTargetUsage(relPath, sourceText, existingSet) {
  const targets = new Map();
  if (!sourceText) {
    return { sourceFile: null, sourceText: "", targets };
  }

  const sourceFile = ts.createSourceFile(
    relPath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(relPath),
  );

  const ensureEntry = (targetRelPath) => {
    let entry = targets.get(targetRelPath);
    if (!entry) {
      entry = {
        named: new Set(),
        namespaceNames: [],
        starReexport: false,
        dynamicImport: false,
      };
      targets.set(targetRelPath, entry);
    }
    return entry;
  };

  for (const stmt of sourceFile.statements) {
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const clause = stmt.importClause;
      if (!clause || clause.isTypeOnly) continue;
      const targetRelPath = resolveImportTarget(
        relPath,
        stmt.moduleSpecifier.text,
        existingSet,
      );
      if (!targetRelPath || targetRelPath === relPath) continue;
      const entry = ensureEntry(targetRelPath);
      if (clause.namedBindings) {
        if (ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            if (el.isTypeOnly) continue;
            entry.named.add((el.propertyName ?? el.name).text);
          }
        } else if (ts.isNamespaceImport(clause.namedBindings)) {
          entry.namespaceNames.push(clause.namedBindings.name.text);
        }
      }
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      if (stmt.isTypeOnly) continue;
      const targetRelPath = resolveImportTarget(
        relPath,
        stmt.moduleSpecifier.text,
        existingSet,
      );
      if (!targetRelPath || targetRelPath === relPath) continue;
      const entry = ensureEntry(targetRelPath);
      if (!stmt.exportClause || ts.isNamespaceExport(stmt.exportClause)) {
        entry.starReexport = true;
      } else if (ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          if (el.isTypeOnly) continue;
          entry.named.add((el.propertyName ?? el.name).text);
        }
      }
    }
  }

  const scanDynamicImports = (node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const targetRelPath = resolveImportTarget(
        relPath,
        node.arguments[0].text,
        existingSet,
      );
      if (targetRelPath && targetRelPath !== relPath) {
        ensureEntry(targetRelPath).dynamicImport = true;
      }
    }
    ts.forEachChild(node, scanDynamicImports);
  };
  scanDynamicImports(sourceFile);

  return { sourceFile, sourceText, targets };
}

function isExportReferencedInUsage(name, parsed, usage) {
  if (!usage) return false;
  if (usage.starReexport) return true;
  if (usage.named.has(name)) return true;
  if (
    parsed.sourceFile &&
    usage.namespaceNames.some((nsName) =>
      namespaceIdentifierUsed(parsed.sourceFile, nsName, name),
    )
  ) {
    return true;
  }
  if (usage.dynamicImport) {
    const wordRe = new RegExp(`\\b${escapeRegExp(name)}\\b`);
    if (wordRe.test(parsed.sourceText)) return true;
  }
  return false;
}

const { mode, fromRef } = parseArgs(process.argv.slice(2));
const baseRef = mode === "from" ? fromRef : "HEAD";
const targetRef = mode === "cached" ? "" : mode === "from" ? "HEAD" : null;

const candidateFiles = collectChangedProducerFiles(mode, fromRef);
const changedCallers = collectChangedProductionCallerFiles(mode, fromRef);

if (candidateFiles.length === 0 && changedCallers.length === 0) {
  console.log("新增未使用导出检查通过（无符合条件的前端源码改动）。");
  process.exit(0);
}

const addedExportsByFile = [];
const addedExportsLookup = new Map();
let totalAdded = 0;

for (const relPath of candidateFiles) {
  const afterText = readSourceText(targetRef, relPath);
  if (afterText === null) continue;
  const beforeText = readSourceText(baseRef, relPath);
  const beforeExports = extractValueExports(relPath, beforeText);
  const afterExports = extractValueExports(relPath, afterText);
  const added = [...afterExports].filter((name) => !beforeExports.has(name)).sort();
  if (added.length > 0) {
    addedExportsByFile.push({ relPath, added });
    addedExportsLookup.set(relPath, new Set(added));
    totalAdded += added.length;
  }
}

let snapshotPaths = null;
let existingSet = null;
const orphanCandidatesMap = new Map();

if (changedCallers.length > 0) {
  snapshotPaths = collectSnapshotSrcPaths(mode);
  existingSet = new Set(snapshotPaths);
  const targetExportsCache = new Map();

  for (const callerPath of changedCallers) {
    const beforeText = readSourceText(baseRef, callerPath);
    if (beforeText === null) continue;
    const afterText = readSourceText(targetRef, callerPath);
    const beforeParsed = extractImportedTargetUsage(
      callerPath,
      beforeText,
      existingSet,
    );
    if (beforeParsed.targets.size === 0) continue;
    const afterParsed = extractImportedTargetUsage(
      callerPath,
      afterText,
      existingSet,
    );

    for (const [targetRelPath, beforeUsage] of beforeParsed.targets.entries()) {
      if (!isCheckedProducerFile(targetRelPath)) continue;
      const afterUsage = afterParsed.targets.get(targetRelPath);
      if (afterUsage?.starReexport) continue;

      let targetExports = targetExportsCache.get(targetRelPath);
      if (!targetExports) {
        const targetAfterText = readSourceText(targetRef, targetRelPath);
        targetExports = extractValueExports(targetRelPath, targetAfterText);
        targetExportsCache.set(targetRelPath, targetExports);
      }
      if (targetExports.size === 0) continue;

      const alreadyAdded = addedExportsLookup.get(targetRelPath);
      for (const name of targetExports) {
        if (alreadyAdded?.has(name)) continue;
        if (
          isExportReferencedInUsage(name, beforeParsed, beforeUsage) &&
          !isExportReferencedInUsage(name, afterParsed, afterUsage)
        ) {
          let set = orphanCandidatesMap.get(targetRelPath);
          if (!set) {
            set = new Set();
            orphanCandidatesMap.set(targetRelPath, set);
          }
          set.add(name);
        }
      }
    }
  }
}

const orphanExportsByFile = [...orphanCandidatesMap.entries()]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([relPath, names]) => ({ relPath, names: [...names].sort() }));
const totalOrphanCandidates = orphanExportsByFile.reduce(
  (sum, item) => sum + item.names.length,
  0,
);

if (totalAdded === 0 && totalOrphanCandidates === 0) {
  console.log("新增未使用导出检查通过（本次 diff 无新增值导出）。");
  process.exit(0);
}

if (!snapshotPaths) {
  snapshotPaths = collectSnapshotSrcPaths(mode);
  existingSet = new Set(snapshotPaths);
}
const snapshotFiles = collectSnapshotSrcFiles(mode, snapshotPaths);
const unused = [];
const orphaned = [];

for (const { relPath, added } of addedExportsByFile) {
  const used = collectExportUsageForTarget(
    relPath,
    added,
    snapshotFiles,
    existingSet,
  );
  for (const name of added) {
    if (!used.has(name)) {
      unused.push({ relPath, name });
    }
  }
}

for (const { relPath, names } of orphanExportsByFile) {
  const used = collectExportUsageForTarget(
    relPath,
    names,
    snapshotFiles,
    existingSet,
  );
  for (const name of names) {
    if (!used.has(name)) {
      orphaned.push({ relPath, name });
    }
  }
}

if (unused.length > 0 || orphaned.length > 0) {
  if (unused.length > 0) {
    console.error(
      "新增未使用导出检查失败：以下本次 diff 新增导出在 src/**/*.{ts,tsx} 中未被引用：",
    );
    for (const item of unused) {
      console.error(`  - ${item.relPath}: ${item.name}`);
    }
  }
  if (orphaned.length > 0) {
    console.error(
      "孤儿导出检查失败：以下导出因本次 diff 移除或删除生产引用而在 src/**/*.{ts,tsx} 中失去全部引用：",
    );
    for (const item of orphaned) {
      console.error(`  - ${item.relPath}: ${item.name}`);
    }
  }
  process.exit(1);
}

console.log(
  `未使用导出检查通过（校验 ${totalAdded} 个新增导出、${totalOrphanCandidates} 个移除引用候选导出，0 未使用）。`,
);
