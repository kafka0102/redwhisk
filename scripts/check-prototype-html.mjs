#!/usr/bin/env node
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

function printUsage() {
  console.log(`用法:
  check-prototype-html.mjs <html-path> [--allow-native-select]

校验交互原型 HTML：
  1. 文件存在且非空
  2. 所有内联 <script> 通过 JS 语法检查（Node vm.Script，不写临时文件）
  3. 禁止外链 CDN（http://、https:// 或 // 开头的 script[src] / link[href]）
  4. 禁止原生 <select>（遵守 design-guide.md；传 --allow-native-select 可豁免）`);
}

function parseArgs(argv) {
  let filePath = null;
  let allowNativeSelect = false;

  for (const arg of argv) {
    if (arg === "-h" || arg === "--help") {
      printUsage();
      process.exit(0);
    }
    if (arg === "--allow-native-select") {
      allowNativeSelect = true;
      continue;
    }
    if (arg.startsWith("-")) {
      console.error(`未知参数: ${arg}`);
      printUsage();
      process.exit(2);
    }
    if (filePath !== null) {
      console.error(`多余位置参数: ${arg}`);
      printUsage();
      process.exit(2);
    }
    filePath = arg;
  }

  if (!filePath) {
    console.error("缺少待检查的 HTML 文件路径。");
    printUsage();
    process.exit(2);
  }

  return { filePath, allowNativeSelect };
}

function isExternalUrl(value) {
  return /^(?:https?:)?\/\//i.test(value.trim());
}

function extractAttr(attrs, name) {
  const re = new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    "i",
  );
  const match = re.exec(attrs);
  if (!match) {
    return null;
  }
  return match[1] ?? match[2] ?? match[3] ?? "";
}

function isJavaScriptMime(typeAttr) {
  if (!typeAttr) {
    return true;
  }
  const normalized = typeAttr.split(";")[0].trim().toLowerCase();
  return (
    normalized === "" ||
    normalized === "text/javascript" ||
    normalized === "application/javascript" ||
    normalized === "application/ecmascript" ||
    normalized === "text/ecmascript" ||
    normalized === "module"
  );
}

function lineNumberAt(source, offset) {
  let line = 1;
  for (let i = 0; i < offset; i += 1) {
    if (source.charCodeAt(i) === 10) {
      line += 1;
    }
  }
  return line;
}

function stripCommentsPreserveLines(html) {
  return html.replace(/<!--[\s\S]*?-->/g, (block) =>
    block.replace(/[^\n]/g, " "),
  );
}

function validatePrototypeHtml(filePath, allowNativeSelect) {
  const resolved = path.resolve(filePath);
  if (!existsSync(resolved) || !statSync(resolved).isFile()) {
    return { ok: false, errors: [`文件不存在: ${filePath}`], scriptCount: 0 };
  }

  const raw = readFileSync(resolved, "utf8");
  if (raw.trim().length === 0) {
    return { ok: false, errors: [`文件内容为空: ${filePath}`], scriptCount: 0 };
  }

  const withoutComments = stripCommentsPreserveLines(raw);
  const errors = [];
  let scriptCount = 0;

  // 检查外链 <link href="http...">
  const linkRegex = /<link\b([^>]*)>/gi;
  for (const match of withoutComments.matchAll(linkRegex)) {
    const attrs = match[1] ?? "";
    const href = extractAttr(attrs, "href");
    if (href && isExternalUrl(href)) {
      const line = lineNumberAt(withoutComments, match.index ?? 0);
      errors.push(`${filePath}:${line} 检测到外链 CDN <link href="${href}">`);
    }
  }

  // 检查 <script> 外链与内联语法
  const scriptRegex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  for (const match of withoutComments.matchAll(scriptRegex)) {
    const attrs = match[1] ?? "";
    const body = match[2] ?? "";
    const openTagLine = lineNumberAt(withoutComments, match.index ?? 0);
    const src = extractAttr(attrs, "src");
    if (src !== null) {
      if (isExternalUrl(src)) {
        errors.push(
          `${filePath}:${openTagLine} 检测到外链 CDN <script src="${src}">`,
        );
      }
      continue;
    }

    const typeAttr = extractAttr(attrs, "type");
    if (!isJavaScriptMime(typeAttr)) {
      continue;
    }

    scriptCount += 1;
    const bodyStartLine =
      lineNumberAt(
        withoutComments,
        (match.index ?? 0) + match[0].indexOf(">") + 1,
      ) - 1;
    try {
      new vm.Script(body, {
        filename: `${filePath}#script-${scriptCount}`,
        lineOffset: bodyStartLine,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(
        `${filePath}:${openTagLine} 内联脚本 #${scriptCount} 语法错误: ${message}`,
      );
    }
  }

  // 从已去注释 HTML 中剥离 <script> 与 <style> 内容后检查原生 <select>
  if (!allowNativeSelect) {
    const markupOnly = withoutComments
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (block) =>
        block.replace(/[^\n]/g, " "),
      )
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (block) =>
        block.replace(/[^\n]/g, " "),
      );
    const selectRegex = /<select\b[^>]*>/gi;
    for (const match of markupOnly.matchAll(selectRegex)) {
      const line = lineNumberAt(markupOnly, match.index ?? 0);
      errors.push(
        `${filePath}:${line} 检测到原生 <select>，请遵循 design-guide.md 使用自定义选择器（如需豁免请传 --allow-native-select）`,
      );
    }
  }

  return { ok: errors.length === 0, errors, scriptCount };
}

const { filePath, allowNativeSelect } = parseArgs(process.argv.slice(2));
const result = validatePrototypeHtml(filePath, allowNativeSelect);
if (!result.ok) {
  console.error("原型 HTML 静态校验失败:");
  for (const error of result.errors) {
    console.error(`  ${error}`);
  }
  process.exit(1);
}

console.log(
  `原型 HTML 静态校验通过（${result.scriptCount} 个内联脚本，0 外链 CDN，${allowNativeSelect ? "已豁免 <select>" : "0 原生 <select>"}）`,
);
