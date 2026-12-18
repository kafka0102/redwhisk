#!/usr/bin/env node
// Diff/全量静态门禁：校验改动或新增的 src/**/*.browser.test.tsx 遵守浏览器测试夹具契约
// （复用 runChromeMeasurement/runChromeReactMeasurement 与 CHROME_MEASUREMENT_TEST_TIMEOUT_MS，
//  禁止硬编码 20_000、直调 spawnSync 或自定义 function chromeBinary），把全量单测才能发现的违规前置到静态门禁与 pre-commit。
//
// 用法:
//   node scripts/check-browser-test-contract.mjs              检查工作区未提交/未跟踪改动
//   node scripts/check-browser-test-contract.mjs --cached     仅检查暂存区改动（pre-commit 用）
//   node scripts/check-browser-test-contract.mjs --from <ref> 检查 <ref>..HEAD 改动
//   node scripts/check-browser-test-contract.mjs --all        扫描仓库内全部 *.browser.test.tsx

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const REPO_ROOT = process.env.BROWSER_TEST_CONTRACT_REPO_ROOT
  ? path.resolve(process.env.BROWSER_TEST_CONTRACT_REPO_ROOT)
  : path.resolve(import.meta.dirname, "..");

function printHelp() {
  console.log(
    "用法: check-browser-test-contract.mjs [--cached | --from <ref> | --all]",
  );
}

function parseArgs(argv) {
  let mode = "worktree";
  let fromRef = "";

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--cached") {
      mode = "cached";
    } else if (arg === "--all") {
      mode = "all";
    } else if (arg === "--from") {
      mode = "from";
      fromRef = argv[i + 1] ?? "";
      i += 1;
    } else if (arg.startsWith("--from=")) {
      mode = "from";
      fromRef = arg.slice("--from=".length);
    } else if (arg === "-h" || arg === "--help") {
      printHelp();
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
    if (allowFailure) return "";
    throw error;
  }
}

function isBrowserTestRel(relPath) {
  return relPath.startsWith("src/") && relPath.endsWith(".browser.test.tsx");
}

function listAllBrowserTests(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      listAllBrowserTests(full, out);
    } else if (entry.name.endsWith(".browser.test.tsx")) {
      out.push(path.relative(REPO_ROOT, full).replace(/\\/g, "/"));
    }
  }
  return out;
}

function resolveTargets(opts) {
  if (opts.mode === "all") {
    return listAllBrowserTests(path.join(REPO_ROOT, "src")).sort();
  }

  const paths = new Set();
  const addLines = (output) => {
    for (const line of output.split(/\r?\n/)) {
      const rel = line.trim();
      if (rel && isBrowserTestRel(rel)) paths.add(rel);
    }
  };

  if (opts.mode === "from") {
    addLines(
      runGit(
        [
          "diff",
          "--name-only",
          "--diff-filter=ACMR",
          `${opts.fromRef}..HEAD`,
          "--",
          "src",
        ],
        { allowFailure: true },
      ),
    );
    return [...paths].sort();
  }

  if (opts.mode === "cached") {
    addLines(
      runGit(
        ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "--", "src"],
        { allowFailure: true },
      ),
    );
    return [...paths].sort();
  }

  addLines(
    runGit(["diff", "--name-only", "--diff-filter=ACMR", "HEAD", "--", "src"], {
      allowFailure: true,
    }),
  );
  addLines(
    runGit(["ls-files", "--others", "--exclude-standard", "--", "src"], {
      allowFailure: true,
    }),
  );
  return [...paths].sort();
}

function readTargetSource(mode, relPath) {
  if (mode === "cached") {
    return runGit(["show", `:${relPath}`], { allowFailure: true });
  }
  if (mode === "from") {
    return runGit(["show", `HEAD:${relPath}`], { allowFailure: true });
  }
  const fullPath = path.join(REPO_ROOT, relPath);
  return fs.existsSync(fullPath) ? fs.readFileSync(fullPath, "utf8") : "";
}

function parseAddedLineNumbers(diffOut) {
  const added = new Set();
  let curLine = 0;
  for (const raw of diffOut.split(/\r?\n/)) {
    if (raw.startsWith("@@")) {
      const m = raw.match(/\+(\d+)/);
      curLine = m ? Number(m[1]) : 0;
    } else if (raw.startsWith("+") && !raw.startsWith("+++")) {
      added.add(curLine);
      curLine += 1;
    } else if (!raw.startsWith("-")) {
      curLine += 1;
    }
  }
  return added;
}

function collectAddedLines(mode, fromRef, relPath, lines) {
  if (mode === "all") {
    return new Set();
  }
  if (mode === "cached") {
    return parseAddedLineNumbers(
      runGit(["diff", "--cached", "-U0", "--", relPath], {
        allowFailure: true,
      }),
    );
  }
  if (mode === "from") {
    return parseAddedLineNumbers(
      runGit(["diff", "-U0", `${fromRef}..HEAD`, "--", relPath], {
        allowFailure: true,
      }),
    );
  }
  const isTracked =
    runGit(["ls-files", "--error-unmatch", "--", relPath], {
      allowFailure: true,
    }).trim().length > 0;
  if (!isTracked) {
    return new Set(lines.map((_, idx) => idx + 1));
  }
  return parseAddedLineNumbers(
    runGit(["diff", "-U0", "HEAD", "--", relPath], { allowFailure: true }),
  );
}

function collectWaitForHelperLines(lines) {
  const exempt = new Set();
  let inHelper = false;
  let sawOpenBrace = false;
  let depth = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!inHelper) {
      if (
        /\b(?:async\s+)?function\s+waitFor\b/.test(line) ||
        /\b(?:const|let)\s+waitFor\s*=/.test(line)
      ) {
        inHelper = true;
        sawOpenBrace = false;
        depth = 0;
      } else {
        continue;
      }
    }

    exempt.add(i + 1);
    const cleaned = line
      .replace(/\/\/.*$/, "")
      .replace(/'(?:\\.|[^'])*'|"(?:\\.|[^"])*"|`(?:\\.|[^`])*`/g, "");
    for (const ch of cleaned) {
      if (ch === "{") {
        depth += 1;
        sawOpenBrace = true;
      } else if (ch === "}") {
        depth -= 1;
      }
    }
    if (sawOpenBrace && depth <= 0) {
      inHelper = false;
      sawOpenBrace = false;
      depth = 0;
    }
  }
  return exempt;
}

function checkBrowserTestSource(relPath, source, addedLines) {
  const issues = [];
  if (!/\brunChrome(?:React)?Measurement\b/.test(source)) {
    issues.push("缺少 runChromeMeasurement 或 runChromeReactMeasurement 调用");
  }
  if (!source.includes("CHROME_MEASUREMENT_TEST_TIMEOUT_MS")) {
    issues.push(
      "缺少 CHROME_MEASUREMENT_TEST_TIMEOUT_MS（禁止使用固定毫秒数）",
    );
  }
  if (/20_000/.test(source)) {
    issues.push("禁止硬编码 20_000，请改用 CHROME_MEASUREMENT_TEST_TIMEOUT_MS");
  }
  if (/\bspawnSync\b/.test(source)) {
    issues.push(
      "禁止直接调用 spawnSync，请复用 runChromeMeasurement / runChromeReactMeasurement",
    );
  }
  if (/function\s+chromeBinary\b/.test(source)) {
    issues.push(
      "禁止自定义 function chromeBinary，请复用 src/test/chrome-measurement.ts",
    );
  }

  if (addedLines.size > 0) {
    const lines = source.split(/\r?\n/);
    const waitForLines = collectWaitForHelperLines(lines);
    for (const lineNo of addedLines) {
      if (lineNo < 1 || lineNo > lines.length) continue;
      if (waitForLines.has(lineNo)) continue;
      const line = lines[lineNo - 1];
      if (/^\s*(?:\/\/|\*|$)/.test(line)) continue;
      if (/\/\/\s*allow-browser-sleep:/.test(line)) continue;
      if (
        /\bawait\s+sleep\s*\(/.test(line) ||
        /\bawait\s+new\s+Promise\b[^\n]*\bsetTimeout\b/.test(line)
      ) {
        issues.push(
          `第 ${lineNo} 行禁止新增固定等待，请改用 waitFor(...) 轮询真实 DOM/状态终态（确需帧等待可加 // allow-browser-sleep: <原因>）`,
        );
      }
    }
  }

  return issues.map((msg) => `${relPath}: ${msg}`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const targets = resolveTargets(opts);
  if (targets.length === 0) {
    process.exit(0);
  }

  const errors = [];
  for (const relPath of targets) {
    const source = readTargetSource(opts.mode, relPath);
    if (!source) continue;
    const addedLines = collectAddedLines(
      opts.mode,
      opts.fromRef,
      relPath,
      source.split(/\r?\n/),
    );
    errors.push(...checkBrowserTestSource(relPath, source, addedLines));
  }

  if (errors.length > 0) {
    console.error("浏览器测试静态契约门禁未通过：");
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(`浏览器测试静态契约通过（${targets.length} 个文件）。`);
}

main();
