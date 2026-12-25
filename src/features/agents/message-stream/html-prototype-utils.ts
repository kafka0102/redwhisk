import { isHtmlFile } from "../../../shared/workspace/open-html-in-browser";
import { resolveInlineCodeFilePath } from "./inline-code-kind";
import type { MessageStreamEntry } from "./message-stream-types";
import { outputSourceId } from "./output-source";
import {
  parseFileReference,
  resolveWorkspaceRelativePath,
  type SessionFileLinks,
} from "./session-file-links";

/**
 * 沙箱 iframe 的权限集合。
 *
 * 严禁加入 `allow-same-origin`：沙箱预览禁止访问主应用 DOM、存储与 IPC。
 */
export const HTML_PREVIEW_IFRAME_SANDBOX = "allow-scripts allow-forms";

export const HTML_PREVIEW_DEFAULT_HEIGHT = 280;
export const HTML_PREVIEW_MIN_HEIGHT = 120;
export const HTML_PREVIEW_MAX_HEIGHT = 560;
export const HTML_PREVIEW_HEIGHT_MESSAGE_TYPE = "redwhisk-html-preview-height";

export interface BuildSandboxedHtmlSrcDocOptions {
  html: string;
  theme: "light" | "dark";
  frameId: string;
}

const FENCE_PATTERN = /^\s*(`{3,}|~{3,})/;
const HTML_PREVIEW_FENCE_CLASS = "language-html-preview";
const MARKDOWN_LINK_OR_INLINE_CODE_PATTERN =
  /(!?\[(?:`[^`\n]+`|[^\]\n])*\]\(\s*(?:<([^>\n]+)>|([^)\s\n]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\))|`([^`\n]+)`/g;

function stripFencedCodeBlocks(markdown: string): string {
  const keptLines: string[] = [];
  let isInFence = false;
  for (const line of markdown.split("\n")) {
    if (FENCE_PATTERN.test(line)) {
      isInFence = !isInFence;
      continue;
    }
    if (!isInFence) {
      keptLines.push(line);
    }
  }
  return keptLines.join("\n");
}

function resolveLinkWorkspaceFilePath(
  rawTarget: string,
  sessionFileLinks: SessionFileLinks,
): string | null {
  const reference = parseFileReference(rawTarget);
  if (reference.kind !== "local") {
    return null;
  }
  const withoutFragmentOrQuery = reference.path.replace(/[?#].*$/, "");
  return resolveWorkspaceRelativePath(
    withoutFragmentOrQuery,
    sessionFileLinks.workspacePath,
    sessionFileLinks.homePath,
  );
}

function collectMarkdownFilePaths(
  markdown: string,
  sessionFileLinks: SessionFileLinks | undefined,
  options: { includeInlineCode: boolean; htmlOnly: boolean },
): string[] {
  if (sessionFileLinks === undefined || markdown.length === 0) {
    return [];
  }

  const body = stripFencedCodeBlocks(markdown);
  const seen = new Set<string>();
  const result: string[] = [];

  for (const match of body.matchAll(MARKDOWN_LINK_OR_INLINE_CODE_PATTERN)) {
    const fullLink = match[1];
    const angleTarget = match[2];
    const plainTarget = match[3];
    const inlineCode = match[4];

    let candidate: string | null = null;
    if (fullLink !== undefined) {
      if (fullLink.startsWith("!")) {
        continue;
      }
      const rawTarget = angleTarget ?? plainTarget;
      candidate = resolveLinkWorkspaceFilePath(rawTarget, sessionFileLinks);
    } else if (options.includeInlineCode) {
      candidate = resolveInlineCodeFilePath(
        inlineCode,
        sessionFileLinks.workspacePath,
        sessionFileLinks.homePath,
      );
    }

    if (
      candidate !== null &&
      (!options.htmlOnly || isHtmlFile(candidate)) &&
      !seen.has(candidate)
    ) {
      seen.add(candidate);
      result.push(candidate);
    }
  }

  return result;
}

/**
 * 从 Markdown 文本（不含围栏代码块）提取工作区相对 `.html`/`.htm` 路径，按首次出现去重。
 *
 * `sessionFileLinks` 缺失时不提取任何路径。
 */
export function extractMarkdownHtmlFilePaths(
  markdown: string,
  sessionFileLinks?: SessionFileLinks,
): string[] {
  return collectMarkdownFilePaths(markdown, sessionFileLinks, {
    includeInlineCode: true,
    htmlOnly: true,
  });
}

/**
 * 从 Markdown 文本（不含围栏代码块）提取普通链接里的工作区相对路径，按首次出现去重。
 *
 * 跳过 `!` 开头的图片链接与外部/不可解析目标；`sessionFileLinks` 缺失时不提取任何路径。
 */
export function extractMarkdownLinkFilePaths(
  markdown: string,
  sessionFileLinks?: SessionFileLinks,
): string[] {
  return collectMarkdownFilePaths(markdown, sessionFileLinks, {
    includeInlineCode: false,
    htmlOnly: false,
  });
}

const EMPTY_WORKSPACE_HTML_PREVIEW_MAP: ReadonlyMap<string, readonly string[]> =
  new Map();

function resolveCompletedHtmlMutationPath(
  entry: MessageStreamEntry,
  sessionFileLinks: SessionFileLinks,
): string | null {
  if (entry.item.type !== "tool_call" || entry.item.status !== "completed") {
    return null;
  }
  const { detail } = entry.item;
  if (detail.type !== "write" && detail.type !== "edit") {
    return null;
  }
  const rawPath = detail.path.trim();
  if (rawPath.length === 0) {
    return null;
  }
  const relativePath = resolveWorkspaceRelativePath(
    rawPath,
    sessionFileLinks.workspacePath,
    sessionFileLinks.homePath,
  );
  if (relativePath === null || !isHtmlFile(relativePath)) {
    return null;
  }
  return relativePath;
}

/**
 * 推导每条助理消息允许自动渲染工作区 HTML 预览卡的相对路径集合。
 *
 * 仅当当前 Turn（自最近 `turn_boundary` 或 `user_message` 起）内存在已完成的
 * `write` / `edit` 对工作区内 `.html`/`.htm` 文件做过变更，且同归属流后续的
 * 助理消息引用了该文件时，才返回对应路径；同轮同流按首次引用消费，避免在
 * 开发完结总结或只读检查中突兀弹出前序步骤的产品原型。
 */
export function deriveAssistantWorkspaceHtmlPreviewPaths(
  entries: readonly MessageStreamEntry[],
  sessionFileLinks: SessionFileLinks | undefined,
): ReadonlyMap<string, readonly string[]> {
  if (sessionFileLinks === undefined || entries.length === 0) {
    return EMPTY_WORKSPACE_HTML_PREVIEW_MAP;
  }

  const result = new Map<string, readonly string[]>();
  const mainMutatedPaths = new Set<string>();
  const subagentMutatedPaths = new Map<string, Set<string>>();

  for (const entry of entries) {
    if (entry.kind === "turn_boundary" || entry.item.type === "user_message") {
      mainMutatedPaths.clear();
      subagentMutatedPaths.clear();
      continue;
    }

    const mutatedPath = resolveCompletedHtmlMutationPath(
      entry,
      sessionFileLinks,
    );
    if (mutatedPath !== null) {
      mainMutatedPaths.add(mutatedPath);
      const subagentId = outputSourceId(entry.item);
      if (subagentId !== null) {
        let subagentPaths = subagentMutatedPaths.get(subagentId);
        if (subagentPaths === undefined) {
          subagentPaths = new Set<string>();
          subagentMutatedPaths.set(subagentId, subagentPaths);
        }
        subagentPaths.add(mutatedPath);
      }
      continue;
    }

    if (entry.item.type !== "assistant_message") {
      continue;
    }

    const subagentId = outputSourceId(entry.item);
    const activePaths =
      subagentId === null
        ? mainMutatedPaths
        : subagentMutatedPaths.get(subagentId);
    if (activePaths === undefined || activePaths.size === 0) {
      continue;
    }

    const mentionedPaths = extractMarkdownHtmlFilePaths(
      entry.item.text,
      sessionFileLinks,
    );
    const matched = mentionedPaths.filter((filePath) =>
      activePaths.has(filePath),
    );
    if (matched.length === 0) {
      continue;
    }

    result.set(entry.id, matched);
    for (const filePath of matched) {
      activePaths.delete(filePath);
    }
  }

  return result;
}

/** 仅匹配 `language-html-preview` 围栏语言，严格排除普通 `language-html`。 */
export function isHtmlPreviewFenceLanguage(className?: string): boolean {
  if (typeof className !== "string" || className.length === 0) {
    return false;
  }
  return className.trim().split(/\s+/).includes(HTML_PREVIEW_FENCE_CLASS);
}

/** 非有限或 `<= 0` 回落默认 `280` px，否则夹持在 `[120, 560]` px。 */
export function clampHtmlPreviewHeight(height: number): number {
  if (!Number.isFinite(height) || height <= 0) {
    return HTML_PREVIEW_DEFAULT_HEIGHT;
  }
  return Math.min(
    HTML_PREVIEW_MAX_HEIGHT,
    Math.max(HTML_PREVIEW_MIN_HEIGHT, Math.round(height)),
  );
}

function escapeScriptJsonLiteral(value: string): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function buildInjectedHeadMarkup(
  theme: "light" | "dark",
  frameId: string,
): string {
  const safeFrameIdLiteral = escapeScriptJsonLiteral(frameId);
  const safeThemeLiteral = escapeScriptJsonLiteral(theme);

  const baseStyle = `<style data-redwhisk-preview-base="1">
:where(:root) { color-scheme: light; }
:where(:root[data-theme="dark"]) { color-scheme: dark; }
:where(html, body) {
  margin: 0;
  padding: 12px;
  box-sizing: border-box;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif;
  font-size: 13px;
  line-height: 1.45;
  background: #ffffff;
  color: #17181a;
}
:where(:root[data-theme="dark"]),
:where(:root[data-theme="dark"] body) {
  background: #1f2022;
  color: #f5f5f5;
}
</style>`;

  const heightScript = `<script data-redwhisk-preview-script="1">
(function () {
  var frameId = ${safeFrameIdLiteral};
  var theme = ${safeThemeLiteral};
  if (document.documentElement && !document.documentElement.getAttribute("data-theme")) {
    document.documentElement.setAttribute("data-theme", theme);
  }
  var observer = null;
  var observedBody = false;
  function postHeight() {
    var doc = document.documentElement;
    var body = document.body;
    var height = Math.max(
      doc ? doc.scrollHeight : 0,
      body ? body.scrollHeight : 0,
      body ? Math.ceil(body.getBoundingClientRect().height) : 0
    );
    if (height > 0 && window.parent) {
      window.parent.postMessage(
        { type: "${HTML_PREVIEW_HEIGHT_MESSAGE_TYPE}", frameId: frameId, height: height },
        "*"
      );
    }
  }
  function ensureObserve() {
    if (!observer) return;
    if (document.documentElement) {
      observer.observe(document.documentElement);
    }
    if (!observedBody && document.body) {
      observedBody = true;
      observer.observe(document.body);
    }
  }
  if (typeof ResizeObserver === "function") {
    observer = new ResizeObserver(postHeight);
    ensureObserve();
  }
  window.addEventListener("DOMContentLoaded", function () {
    ensureObserve();
    postHeight();
  });
  window.addEventListener("load", postHeight);
  postHeight();
})();
</script>`;

  return `${baseStyle}\n${heightScript}`;
}

const FNV1A_OFFSET_BASIS_PRIMARY = 0x811c9dc5;
const FNV1A_OFFSET_BASIS_SECONDARY = 0x050c5d1f;
const FNV1A_PRIME = 0x01000193;

/** 生成确定性的内联 HTML 卡片短键（长度 + 双 32 位 FNV-1a）。 */
export function createInlineHtmlCardKey(html: string): string {
  let primary = FNV1A_OFFSET_BASIS_PRIMARY;
  let secondary = FNV1A_OFFSET_BASIS_SECONDARY;
  for (let i = 0; i < html.length; i += 1) {
    const code = html.charCodeAt(i);
    primary ^= code;
    primary = Math.imul(primary, FNV1A_PRIME);
    secondary ^= code ^ (i & 0xff);
    secondary = Math.imul(secondary, FNV1A_PRIME);
  }
  const h1 = (primary >>> 0).toString(16).padStart(8, "0");
  const h2 = (secondary >>> 0).toString(16).padStart(8, "0");
  return `inline:${html.length}:${h1}:${h2}`;
}

/** 构造注入基础主题样式与高度上报脚本的沙箱 `srcdoc`。 */
export function buildSandboxedHtmlSrcDoc({
  html,
  theme,
  frameId,
}: BuildSandboxedHtmlSrcDocOptions): string {
  const safeTheme = theme === "dark" ? "dark" : "light";
  const injectedHead = buildInjectedHeadMarkup(safeTheme, frameId);
  const hasHtmlOrDoctype = /<!doctype\b|<html\b/i.test(html);

  if (!hasHtmlOrDoctype) {
    return `<!doctype html><html data-theme="${safeTheme}"><head><meta charset="utf-8" />\n${injectedHead}</head><body>${html}</body></html>`;
  }

  let output = html;
  const htmlTagMatch = /<html\b([^>]*)>/i.exec(output);
  if (htmlTagMatch !== null) {
    const attrs = htmlTagMatch[1];
    if (!/\bdata-theme\s*=/i.test(attrs)) {
      output = output.replace(
        /<html\b([^>]*)>/i,
        (_match, matchedAttrs: string) =>
          `<html data-theme="${safeTheme}"${matchedAttrs}>`,
      );
    }
  }

  if (/<head\b[^>]*>/i.test(output)) {
    return output.replace(
      /(<head\b[^>]*>)/i,
      (_match, headOpen: string) => `${headOpen}\n${injectedHead}`,
    );
  }
  if (/<html\b[^>]*>/i.test(output)) {
    return output.replace(
      /(<html\b[^>]*>)/i,
      (_match, htmlOpen: string) => `${htmlOpen}\n<head>${injectedHead}</head>`,
    );
  }
  return output.replace(
    /(<!doctype\b[^>]*>)/i,
    (_match, doctype: string) =>
      `${doctype}\n<html data-theme="${safeTheme}"><head>${injectedHead}</head>`,
  );
}
