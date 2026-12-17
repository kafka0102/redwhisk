import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface LoadAppStylesheetsOptions {
  /** 是否在最前置入 `src/app/app.css`（剥离 `@import` 与 `@source` 指令）。 */
  includeAppCss?: boolean;
  /** 仓库根目录路径，默认当前工作目录。 */
  rootDir?: string;
}

const APP_SHARED_STYLE_IMPORT_RE =
  /^\s*@import\s+["']\.\.\/shared\/styles\/([^"']+\.css)["']\s*;\s*$/gm;
const WORKBENCH_SHARED_STYLE_IMPORT_RE =
  /^\s*@import\s+["']\.\.\/\.\.\/shared\/styles\/([^"']+\.css)["']\s*;\s*$/gm;
const APP_CSS_DIRECTIVE_RE = /^\s*@(?:import|source)\b[^;]*;\s*$/gm;
// `app.css` 中的 `@import "tailwindcss"` 在脱离 Vite 构建的浏览器测量 HTML 里被剥离，
// 补齐 Tailwind v4 preflight 的 `[hidden]` 规则以防止作者 `display` 规则意外覆盖 `hidden` 属性。
const TAILWIND_PREFLIGHT_HIDDEN_RULE =
  '[hidden]:where(:not([hidden="until-found"])) { display: none !important; }';

const STYLESHEET_ENTRY_SOURCES = [
  {
    relativePath: "src/app/app.css",
    importPattern: APP_SHARED_STYLE_IMPORT_RE,
  },
  {
    relativePath: "src/app/single-window/single-window-workbench-styles.css",
    importPattern: WORKBENCH_SHARED_STYLE_IMPORT_RE,
  },
] as const;

/**
 * 读取 `src/app/app.css` 与 `src/app/single-window/single-window-workbench-styles.css` 中声明的 `src/shared/styles/*.css` 精确引入顺序。
 */
export function readAppStylesheetOrder(
  rootDir: string = process.cwd(),
): string[] {
  const order: string[] = [];

  for (const source of STYLESHEET_ENTRY_SOURCES) {
    const content = readFileSync(resolve(rootDir, source.relativePath), "utf8");
    for (const match of content.matchAll(source.importPattern)) {
      const file = match[1];
      if (file) {
        order.push(`src/shared/styles/${file}`);
      }
    }
  }

  return order;
}

/**
 * 严格按主入口样式级联顺序读取并拼接指定样式表，避免浏览器测试因手写顺序漂移而掩盖级联缺陷。
 */
export function loadAppStylesheets(
  files: readonly string[],
  options: LoadAppStylesheetsOptions = {},
): string {
  const rootDir = options.rootDir ?? process.cwd();
  const appOrder = readAppStylesheetOrder(rootDir);
  const rankByFile = new Map(appOrder.map((file, index) => [file, index]));

  const unknownFiles = files.filter((file) => !rankByFile.has(file));
  if (unknownFiles.length > 0) {
    throw new Error(
      `Stylesheets not imported by src/app/app.css or src/app/single-window/single-window-workbench-styles.css: ${unknownFiles.join(", ")}`,
    );
  }

  const orderedFiles = Array.from(new Set(files)).sort(
    (left, right) => (rankByFile.get(left) ?? 0) - (rankByFile.get(right) ?? 0),
  );

  const chunks: string[] = [];
  if (options.includeAppCss) {
    chunks.push(TAILWIND_PREFLIGHT_HIDDEN_RULE);
    const appCss = readFileSync(resolve(rootDir, "src/app/app.css"), "utf8")
      .replace(APP_CSS_DIRECTIVE_RE, "")
      .trim();
    if (appCss.length > 0) {
      chunks.push(appCss);
    }
  }

  for (const file of orderedFiles) {
    chunks.push(readFileSync(resolve(rootDir, file), "utf8"));
  }

  return chunks.join("\n");
}
