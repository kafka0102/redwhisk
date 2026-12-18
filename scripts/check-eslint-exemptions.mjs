#!/usr/bin/env node
// 检查 eslint.config.js 中带 `ratchet/` 名称前缀的存量规则豁免条目：
// 当豁免文件清零违规或文件已被删除/移动时，拦截过期豁免，防止规则回退。
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ESLint } from "eslint";

const REPO_ROOT = process.env.ESLINT_EXEMPTIONS_REPO_ROOT
  ? path.resolve(process.env.ESLINT_EXEMPTIONS_REPO_ROOT)
  : path.resolve(import.meta.dirname, "..");

function printHelp() {
  console.log(
    [
      "用法:",
      "  node scripts/check-eslint-exemptions.mjs [--cached | --from <ref> | --base <ref> | --all | --files f1 ...]",
      "",
      "模式:",
      "  默认（无参数）      仅检查工作区改动/未跟踪文件命中的棘轮豁免（改动 eslint.config.js 或 eslint-rules/ 时全量校验）",
      "  --cached           仅检查暂存区改动命中的棘轮豁免（改动 eslint.config.js 或 eslint-rules/ 时全量校验）",
      "  --from / --base    仅检查 <ref>..HEAD 改动命中的棘轮豁免",
      "  --all              全量校验 eslint.config.js 中全部 ratchet/* 豁免条目",
      "  --files f1 ...     仅检查指定文件路径命中的棘轮豁免",
    ].join("\n"),
  );
}

function parseArgs(argv) {
  let mode = "working";
  let fromRef = "";
  const files = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--cached") {
      mode = "cached";
    } else if (arg === "--all") {
      mode = "all";
    } else if (arg === "--from" || arg === "--base") {
      mode = "from";
      fromRef = argv[i + 1] ?? "";
      i += 1;
    } else if (arg.startsWith("--from=") || arg.startsWith("--base=")) {
      mode = "from";
      fromRef = arg.slice(arg.indexOf("=") + 1);
    } else if (arg === "--files") {
      mode = "files";
      for (let j = i + 1; j < argv.length; j += 1) {
        if (argv[j].startsWith("-")) break;
        files.push(argv[j]);
        i = j;
      }
    } else if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    } else {
      console.error(`未知参数: ${arg}`);
      process.exit(2);
    }
  }

  if (mode === "from" && !fromRef) {
    console.error("错误: --from / --base 需要提供 git ref");
    process.exit(2);
  }
  if (mode === "files" && files.length === 0) {
    console.error("错误: --files 至少需要一个路径");
    process.exit(2);
  }
  return { mode, fromRef, files };
}

function runGit(args, { allowFailure = false } = {}) {
  try {
    return execFileSync("git", ["-C", REPO_ROOT, ...args], {
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
      stdio: allowFailure ? ["ignore", "pipe", "ignore"] : "pipe",
    });
  } catch (error) {
    if (allowFailure) return "";
    throw error;
  }
}

function collectChangedPaths(opts) {
  if (opts.mode === "files") {
    return new Set(opts.files.map((p) => p.replace(/^\.\//, "")));
  }
  if (opts.mode === "from") {
    const out = runGit(["diff", "--name-only", `${opts.fromRef}..HEAD`]);
    return new Set(
      out
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }
  if (opts.mode === "cached") {
    const out = runGit(["diff", "--cached", "--name-only"]);
    return new Set(
      out
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }
  const tracked = runGit(["diff", "--name-only", "HEAD"], {
    allowFailure: true,
  });
  const untracked = runGit(["ls-files", "--others", "--exclude-standard"], {
    allowFailure: true,
  });
  return new Set(
    `${tracked}\n${untracked}`
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

function collectRatchetEntries(configEntries) {
  const ratchets = [];
  for (const entry of configEntries) {
    if (
      !entry ||
      typeof entry !== "object" ||
      typeof entry.name !== "string" ||
      !entry.name.startsWith("ratchet/")
    ) {
      continue;
    }
    const rules = entry.rules ?? {};
    const offRules = Object.entries(rules)
      .filter(
        ([, val]) => val === "off" || (Array.isArray(val) && val[0] === "off"),
      )
      .map(([ruleName]) => ruleName);
    if (offRules.length !== 1) {
      throw new Error(
        `${entry.name} 必须恰好关闭 1 条 ESLint 规则，实际: ${offRules.join(", ") || "无"}`,
      );
    }
    const concreteFiles = (entry.files ?? []).filter(
      (f) => typeof f === "string" && !f.includes("*"),
    );
    ratchets.push({
      entryName: entry.name,
      ruleName: offRules[0],
      files: concreteFiles,
    });
  }
  return ratchets;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const configPath = path.join(REPO_ROOT, "eslint.config.js");
  if (!fs.existsSync(configPath)) {
    process.exit(0);
  }

  const configMod = await import(
    `${pathToFileURL(configPath).href}?t=${Date.now()}`
  );
  const configEntries = Array.isArray(configMod.default)
    ? configMod.default
    : [];
  const ratchets = collectRatchetEntries(configEntries);
  if (ratchets.length === 0) {
    process.exit(0);
  }

  let checkAll = opts.mode === "all";
  let changedSet = null;
  if (!checkAll) {
    changedSet = collectChangedPaths(opts);
    if (
      opts.mode !== "files" &&
      (changedSet.has("eslint.config.js") ||
        [...changedSet].some((p) => p.startsWith("eslint-rules/")))
    ) {
      checkAll = true;
    }
  }

  const missingFiles = [];
  const toLintByRule = new Map();

  for (const ratchet of ratchets) {
    for (const relPath of ratchet.files) {
      const normalized = relPath.replace(/^\.\//, "");
      if (!checkAll && !changedSet.has(normalized)) {
        continue;
      }
      const absPath = path.join(REPO_ROOT, normalized);
      if (!fs.existsSync(absPath)) {
        missingFiles.push(
          `${normalized}（登记于 ${ratchet.entryName}，文件不存在，须从 eslint.config.js 移除）`,
        );
        continue;
      }
      let items = toLintByRule.get(ratchet.ruleName);
      if (!items) {
        items = [];
        toLintByRule.set(ratchet.ruleName, items);
      }
      items.push({
        entryName: ratchet.entryName,
        relPath: normalized,
        absPath,
      });
    }
  }

  const staleEntries = [...missingFiles];
  for (const [ruleName, items] of toLintByRule.entries()) {
    const eslint = new ESLint({
      cwd: REPO_ROOT,
      overrideConfigFile: configPath,
      overrideConfig: [
        {
          files: ["**/*.{ts,tsx}"],
          rules: { [ruleName]: "error" },
        },
      ],
    });
    const results = await eslint.lintFiles(items.map((item) => item.absPath));
    const hitsByAbsPath = new Map(
      results.map((res) => [
        path.resolve(res.filePath),
        res.messages.filter((m) => m.ruleId === ruleName).length,
      ]),
    );
    for (const item of items) {
      const hits = hitsByAbsPath.get(path.resolve(item.absPath)) ?? 0;
      if (hits === 0) {
        staleEntries.push(
          `${item.relPath}（在 ${item.entryName} 中已 0 命中 ${ruleName}，请从 eslint.config.js 移除过期豁免）`,
        );
      }
    }
  }

  if (staleEntries.length > 0) {
    console.error(
      "ESLint 棘轮豁免门禁失败：检测到已清零或失效的存量豁免条目：",
    );
    for (const line of staleEntries) {
      console.error(`  - ${line}`);
    }
    process.exit(1);
  }
}

await main();
