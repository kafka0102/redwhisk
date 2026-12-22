#!/usr/bin/env node
// 基于 scripts/check-diff-gate-checklist.mjs --scope frontend --json 的确定性单点变异自证 CLI。
// 对每条可变异项（compound-gate / optional-default / optional-prop-wiring / fallback-chain）
// 临时就地变异 -> 运行聚焦单测 -> 在 finally（及中断信号）中按原始 Buffer 逐字节还原。
//
// 用法:
//   node scripts/run-diff-mutations.mjs --tests <t1> [t2 ...] [--cached | --from <ref> | --base <ref> | --files f1 ...] [--dry-run] [--json]

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const SCRIPT_DIR = import.meta.dirname;
const CHECKLIST_SCRIPT = path.join(SCRIPT_DIR, "check-diff-gate-checklist.mjs");
const REPO_ROOT = process.env.DIFF_MUTATIONS_REPO_ROOT
  ? path.resolve(process.env.DIFF_MUTATIONS_REPO_ROOT)
  : path.resolve(SCRIPT_DIR, "..");

function printHelp() {
  console.log(
    [
      "用法:",
      "  node scripts/run-diff-mutations.mjs --tests <t1> [t2 ...] [--cached | --from <ref> | --base <ref> | --files f1 ...] [--dry-run] [--json]",
      "",
      "选项:",
      "  --tests <t1> [t2 ...]   聚焦单测文件路径（支持空格或逗号分隔；非 --dry-run 时必填）",
      "  --cached                仅变异暂存区 diff 检出项",
      "  --from / --base <ref>   变异 <ref>..HEAD diff 检出项",
      "  --files <f1> [f2 ...]   变异显式指定的生产文件",
      "  --dry-run               仅列出计划变异项与跳过项，不修改文件也不跑测试",
      "  --json                  以 JSON 格式输出变异汇总结果",
      "  -h, --help              显示帮助信息",
      "",
      "环境变量:",
      "  DIFF_MUTATIONS_REPO_ROOT  覆盖目标仓库根目录（测试用）",
      "  DIFF_MUTATIONS_TEST_CMD   覆盖单测命令（通过 sh -c 执行，测试用）",
    ].join("\n"),
  );
}

function appendSplitItems(target, raw) {
  for (const part of String(raw).split(",")) {
    const trimmed = part.trim();
    if (trimmed) target.push(trimmed);
  }
}

function parseArgs(argv) {
  const tests = [];
  const files = [];
  let mode = "worktree";
  let fromRef = "";
  let dryRun = false;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--tests") {
      for (let j = i + 1; j < argv.length; j += 1) {
        if (argv[j].startsWith("-")) break;
        appendSplitItems(tests, argv[j]);
        i = j;
      }
    } else if (arg.startsWith("--tests=")) {
      appendSplitItems(tests, arg.slice("--tests=".length));
    } else if (arg === "--files") {
      mode = "files";
      for (let j = i + 1; j < argv.length; j += 1) {
        if (argv[j].startsWith("-")) break;
        appendSplitItems(files, argv[j]);
        i = j;
      }
    } else if (arg === "--cached") {
      mode = "cached";
    } else if (arg === "--from" || arg === "--base") {
      mode = "from";
      fromRef = argv[i + 1] ?? "";
      i += 1;
    } else if (arg.startsWith("--from=") || arg.startsWith("--base=")) {
      mode = "from";
      fromRef = arg.slice(arg.indexOf("=") + 1);
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    } else {
      console.error(`未知参数: ${arg}`);
      process.exit(2);
    }
  }

  if (!dryRun && tests.length === 0) {
    console.error("错误: 非 --dry-run 模式下必须通过 --tests 指定聚焦单测文件");
    process.exit(2);
  }
  if (mode === "from" && !fromRef) {
    console.error("错误: --from / --base 需要提供 git ref");
    process.exit(2);
  }
  if (mode === "files" && files.length === 0) {
    console.error("错误: --files 至少需要一个路径");
    process.exit(2);
  }

  return { tests, files, mode, fromRef, dryRun, json };
}

function loadChecklist(opts) {
  const args = [CHECKLIST_SCRIPT, "--scope", "frontend", "--json"];
  if (opts.mode === "cached") {
    args.push("--cached");
  } else if (opts.mode === "from") {
    args.push("--from", opts.fromRef);
  } else if (opts.mode === "files") {
    args.push("--files", ...opts.files);
  }

  const proc = spawnSync(process.execPath, args, {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      DIFF_GATE_CHECKLIST_REPO_ROOT: REPO_ROOT,
    },
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });

  if (proc.error) {
    console.error(`错误: 执行 check-diff-gate-checklist.mjs 失败: ${proc.error.message}`);
    process.exit(2);
  }
  if (proc.status !== 0) {
    if (proc.stderr) process.stderr.write(proc.stderr);
    console.error(`错误: check-diff-gate-checklist.mjs 退出码 ${proc.status}`);
    process.exit(proc.status ?? 2);
  }

  try {
    return JSON.parse(proc.stdout);
  } catch (err) {
    console.error(
      `错误: 无法解析 check-diff-gate-checklist.mjs JSON 输出: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(2);
  }
}

function isValidRange(start, end, length) {
  return (
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 0 &&
    end >= start &&
    end <= length
  );
}

function buildMutationPlan(checklist) {
  const mutations = [];
  const skipped = [];
  const sourceCache = new Map();

  const readSource = (relPath) => {
    if (!sourceCache.has(relPath)) {
      const absPath = path.join(REPO_ROOT, relPath);
      const buf = fs.readFileSync(absPath);
      sourceCache.set(relPath, { absPath, buf, text: buf.toString("utf8") });
    }
    return sourceCache.get(relPath);
  };

  for (const fileEntry of checklist.files ?? []) {
    const relPath = fileEntry.relPath;
    if (!relPath || !fs.existsSync(path.join(REPO_ROOT, relPath))) {
      for (const item of fileEntry.findings ?? []) {
        skipped.push({
          file: relPath,
          line: item.line,
          kind: item.kind,
          reason: "target-file-missing",
        });
      }
      continue;
    }
    const { text } = readSource(relPath);

    for (const item of fileEntry.findings ?? []) {
      const meta = item.meta ?? null;
      if (item.kind === "compound-gate" && meta && Array.isArray(meta.clauses)) {
        const replacement = meta.operator === "&&" ? "(true)" : "(false)";
        for (const clause of meta.clauses) {
          if (!isValidRange(clause.start, clause.end, text.length)) {
            skipped.push({
              file: relPath,
              line: item.line,
              kind: item.kind,
              reason: "invalid-clause-range",
            });
            continue;
          }
          mutations.push({
            file: relPath,
            line: item.line,
            kind: item.kind,
            label: `compound-gate [${clause.index}/${meta.clauses.length}] (${meta.operator}) "${clause.text}" -> ${replacement}`,
            start: clause.start,
            end: clause.end,
            replacement,
          });
        }
        continue;
      }

      if (item.kind === "optional-default" && meta) {
        if (
          !isValidRange(meta.initializerStart, meta.initializerEnd, text.length)
        ) {
          skipped.push({
            file: relPath,
            line: item.line,
            kind: item.kind,
            reason: "invalid-initializer-range",
          });
          continue;
        }
        const trimmed = String(meta.defaultText ?? "").trim();
        if (trimmed === "undefined") {
          skipped.push({
            file: relPath,
            line: item.line,
            kind: item.kind,
            reason: "default-already-undefined",
          });
          continue;
        }
        const replacement =
          trimmed === "true" ? "false" : trimmed === "false" ? "true" : "undefined";
        mutations.push({
          file: relPath,
          line: item.line,
          kind: item.kind,
          label: `optional-default "${trimmed}" -> "${replacement}"`,
          start: meta.initializerStart,
          end: meta.initializerEnd,
          replacement,
        });
        continue;
      }

      if (item.kind === "optional-prop-wiring" && meta) {
        if (!isValidRange(meta.start, meta.end, text.length)) {
          skipped.push({
            file: relPath,
            line: item.line,
            kind: item.kind,
            reason: "invalid-wiring-range",
          });
          continue;
        }
        mutations.push({
          file: relPath,
          line: item.line,
          kind: item.kind,
          label: `optional-prop-wiring remove <${meta.tagName} ${meta.propName}={...}>`,
          start: meta.start,
          end: meta.end,
          replacement: "",
        });
        continue;
      }

      if (
        item.kind === "fallback-chain" &&
        meta &&
        meta.operator === "??" &&
        Array.isArray(meta.clauses)
      ) {
        for (const clause of meta.clauses) {
          if (!isValidRange(clause.start, clause.end, text.length)) {
            skipped.push({
              file: relPath,
              line: item.line,
              kind: item.kind,
              reason: "invalid-fallback-range",
            });
            continue;
          }
          mutations.push({
            file: relPath,
            line: item.line,
            kind: item.kind,
            label: `fallback-chain [${clause.index}/${meta.clauses.length}] (??) "${clause.text}" -> (undefined)`,
            start: clause.start,
            end: clause.end,
            replacement: "(undefined)",
          });
        }
        continue;
      }

      skipped.push({
        file: relPath,
        line: item.line,
        kind: item.kind,
        reason: meta ? "unsupported-kind" : "no-mutation-meta",
      });
    }
  }

  return { mutations, skipped, sourceCache };
}

function runFocusedTests(tests) {
  const customCmd = process.env.DIFF_MUTATIONS_TEST_CMD?.trim() ?? "";
  if (customCmd) {
    const proc = spawnSync("sh", ["-c", customCmd], {
      cwd: REPO_ROOT,
      env: process.env,
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
    });
    return { status: proc.status ?? 1, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
  }
  const proc = spawnSync(
    "pnpm",
    ["exec", "vitest", "run", "--bail=1", ...tests],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, CI: "true" },
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
    },
  );
  return { status: proc.status ?? 1, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const checklist = loadChecklist(opts);
  const { mutations, skipped, sourceCache } = buildMutationPlan(checklist);

  if (opts.dryRun) {
    const payload = {
      dryRun: true,
      total: mutations.length,
      killed: 0,
      survived: 0,
      skipped,
      mutations: mutations.map((m) => ({
        file: m.file,
        line: m.line,
        kind: m.kind,
        label: m.label,
        replacement: m.replacement,
      })),
    };
    if (opts.json) {
      console.log(JSON.stringify(payload, null, 2));
    } else {
      console.log(
        `变异计划（dry-run，共 ${mutations.length} 项待击杀，跳过 ${skipped.length} 项）:`,
      );
      for (const m of mutations) {
        console.log(`  - ${m.file}:${m.line} ${m.label}`);
      }
      for (const s of skipped) {
        console.log(`  [SKIPPED] ${s.file}:${s.line} [${s.kind}] (${s.reason})`);
      }
    }
    process.exit(0);
  }

  if (mutations.length === 0) {
    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            dryRun: false,
            total: 0,
            killed: 0,
            survived: 0,
            skipped,
            results: [],
          },
          null,
          2,
        ),
      );
    } else {
      console.log(
        `变异自证汇总：0/0 KILLED（SURVIVED=0, SKIPPED=${skipped.length}）`,
      );
    }
    process.exit(0);
  }

  const baseline = runFocusedTests(opts.tests);
  if (baseline.status !== 0) {
    if (baseline.stdout) process.stderr.write(baseline.stdout);
    if (baseline.stderr) process.stderr.write(baseline.stderr);
    console.error("错误: 基线单测未通过，中止变异自证以避免假击杀。");
    process.exit(2);
  }

  let activeBackup = null;
  const restoreActive = () => {
    if (activeBackup) {
      fs.writeFileSync(activeBackup.absPath, activeBackup.buf);
      activeBackup = null;
    }
  };
  const onSignal = (sig) => {
    restoreActive();
    const exitCode = sig === "SIGINT" ? 130 : sig === "SIGTERM" ? 143 : 129;
    process.exit(exitCode);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  process.on("SIGHUP", onSignal);

  const results = [];
  let killed = 0;
  let survived = 0;

  try {
    for (const m of mutations) {
      const entry = sourceCache.get(m.file);
      const mutatedText =
        entry.text.slice(0, m.start) + m.replacement + entry.text.slice(m.end);
      activeBackup = { absPath: entry.absPath, buf: entry.buf };
      let status = "SURVIVED";
      try {
        fs.writeFileSync(entry.absPath, mutatedText, "utf8");
        const run = runFocusedTests(opts.tests);
        if (run.status !== 0) {
          status = "KILLED";
          killed += 1;
        } else {
          survived += 1;
        }
      } finally {
        restoreActive();
      }
      results.push({
        file: m.file,
        line: m.line,
        kind: m.kind,
        label: m.label,
        status,
      });
    }
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    process.off("SIGHUP", onSignal);
  }

  for (const [relPath, entry] of sourceCache.entries()) {
    const currentBuf = fs.readFileSync(entry.absPath);
    if (Buffer.compare(currentBuf, entry.buf) !== 0) {
      fs.writeFileSync(entry.absPath, entry.buf);
      console.error(`错误: 文件 ${relPath} 还原校验失败，已强制重写原始字节。`);
      process.exit(2);
    }
  }

  const survivors = results.filter((r) => r.status === "SURVIVED");
  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          dryRun: false,
          total: mutations.length,
          killed,
          survived,
          skipped,
          results,
        },
        null,
        2,
      ),
    );
  } else {
    for (const r of results) {
      console.log(`[${r.status}] ${r.file}:${r.line} ${r.label}`);
    }
    for (const s of skipped) {
      console.log(`[SKIPPED] ${s.file}:${s.line} [${s.kind}] (${s.reason})`);
    }
    console.log(
      `变异自证汇总：${killed}/${mutations.length} KILLED（SURVIVED=${survived}, SKIPPED=${skipped.length}）`,
    );
    if (survivors.length > 0) {
      console.error("幸存项（需补齐删掉即红隔离测试）：");
      for (const s of survivors) {
        console.error(`  - ${s.file}:${s.line} ${s.label}`);
      }
    }
  }

  process.exit(survivors.length > 0 ? 1 : 0);
}

main();
