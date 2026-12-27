import type { AgentMessageAttachment } from "../../../shared/commands/standalone-agent-session-commands";
import { safeDecodeURIComponent } from "../../../lib/safe-decode-uri";
import {
  resolveWorkspaceRelativePath,
  type SessionFileLinks,
} from "./session-file-links";

export type SessionImageLinks = Pick<
  SessionFileLinks,
  "projectId" | "sessionId" | "workspacePath" | "homePath" | "issueNumber"
>;

export interface UserMessageImageAttachment {
  path: string;
  displayName: string;
}

export interface ResolvedUserMessageAttachments {
  images: UserMessageImageAttachment[];
  files: AgentMessageAttachment[];
}

export type ImageSourceClassification =
  | { kind: "external"; url: string; displayName: string }
  | { kind: "session-attachment"; path: string; displayName: string }
  | { kind: "workspace"; path: string; displayName: string }
  | { kind: "rejected"; reason: string };

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "ico",
  "avif",
  "svg",
]);

const WINDOWS_ABSOLUTE_PATH_PATTERN = /^[A-Za-z]:[\\/]/;
const URI_SCHEME_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const AGENT_ATTACHMENTS_DIR = "agent-attachments";
const ISSUES_DIR = "issues";
const ISSUE_ATTACHMENTS_DIR = "attachments";
const ATTACHMENT_LINE_PATTERN = /^\[附件\]\s+[^:\n]+:\s*(.+)$/;

function extractExtension(pathWithoutSuffix: string): string | null {
  const normalized = pathWithoutSuffix.replace(/\\/g, "/");
  const lastSlash = normalized.lastIndexOf("/");
  const fileName =
    lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
  const dotIndex = fileName.lastIndexOf(".");
  if (dotIndex <= 0 || dotIndex === fileName.length - 1) {
    return null;
  }
  return fileName.slice(dotIndex + 1).toLowerCase();
}

function extractDisplayName(pathWithoutSuffix: string): string {
  const normalized = pathWithoutSuffix.replace(/\\/g, "/");
  const segments = normalized
    .split("/")
    .filter((segment) => segment.length > 0);
  return segments[segments.length - 1] ?? pathWithoutSuffix;
}

function hasParentTraversal(rawPath: string): boolean {
  return rawPath.split(/[/\\]/).some((segment) => segment === "..");
}

function stripQueryFragmentAndLineSuffix(rawPath: string): string {
  const withoutQueryOrFragment = rawPath.split(/[?#]/, 1)[0] ?? rawPath;
  const lineAndColumnMatch = /^(.*):(\d+):(\d+)$/.exec(withoutQueryOrFragment);
  if (lineAndColumnMatch) {
    return lineAndColumnMatch[1];
  }
  const lineMatch = /^(.*):(\d+)$/.exec(withoutQueryOrFragment);
  if (lineMatch) {
    return lineMatch[1];
  }
  return withoutQueryOrFragment;
}

function stripFileUrlPrefix(rawPath: string): string | null {
  if (!/^file:\/\//i.test(rawPath)) {
    return rawPath;
  }
  let withoutScheme = rawPath.replace(/^file:\/\//i, "");
  // file://localhost/... -> /...
  if (/^localhost\//i.test(withoutScheme)) {
    withoutScheme = withoutScheme.slice("localhost".length);
  }
  // file:///C:/... -> C:/...
  if (/^\/[A-Za-z]:[\\/]/.test(withoutScheme)) {
    withoutScheme = withoutScheme.slice(1);
  }
  return safeDecodeURIComponent(withoutScheme);
}

function isAbsoluteLocalPath(path: string): boolean {
  return path.startsWith("/") || WINDOWS_ABSOLUTE_PATH_PATTERN.test(path);
}

function classifySessionAttachmentPath(
  cleanedPath: string,
  sessionId: number | string,
): { matched: true; allowed: boolean } | { matched: false } {
  const normalized = cleanedPath.replace(/\\/g, "/");
  const segments = normalized
    .split("/")
    .filter((segment) => segment.length > 0);
  const attachIndex = segments.indexOf(AGENT_ATTACHMENTS_DIR);
  if (attachIndex === -1 || attachIndex + 1 >= segments.length) {
    return { matched: false };
  }
  const targetSessionSegment = segments[attachIndex + 1];
  const hasFileAfterSession = attachIndex + 2 < segments.length;
  if (!hasFileAfterSession) {
    return { matched: true, allowed: false };
  }
  return {
    matched: true,
    allowed:
      isAbsoluteLocalPath(cleanedPath) &&
      targetSessionSegment === String(sessionId),
  };
}

export function classifyIssueAttachmentPath(
  cleanedPath: string,
  issueNumber: number | null | undefined,
): { matched: true; allowed: boolean } | { matched: false } {
  const normalized = cleanedPath.replace(/\\/g, "/");
  const segments = normalized
    .split("/")
    .filter((segment) => segment.length > 0);
  for (let index = 0; index <= segments.length - 3; index += 1) {
    if (
      segments[index] !== ISSUES_DIR ||
      segments[index + 2] !== ISSUE_ATTACHMENTS_DIR
    ) {
      continue;
    }
    const targetIssueSegment = segments[index + 1];
    const hasFileAfterAttachments = index + 3 < segments.length;
    if (!hasFileAfterAttachments) {
      return { matched: true, allowed: false };
    }
    return {
      matched: true,
      allowed:
        issueNumber != null &&
        isAbsoluteLocalPath(cleanedPath) &&
        targetIssueSegment === String(issueNumber),
    };
  }
  return { matched: false };
}

/**
 * 分类消息流中的图片来源：
 * - `http(s)` 图片外链 → `external`
 * - 当前会话 `agent-attachments/{sessionId}/...` 或关联 Issue `issues/{issueNumber}/attachments/...` 图片 → `session-attachment`
 * - 当前工作区内相对/绝对图片 → `workspace`
 * - 非白名单协议、跨会话/跨 Issue 附件、路径穿越、非图片扩展名或缺失会话上下文 → `rejected`
 */
export function classifyImageSource(
  src: string,
  sessionFileLinks?: SessionImageLinks,
): ImageSourceClassification {
  const trimmed = src.trim();
  if (trimmed.length === 0 || trimmed.includes("\0")) {
    return { kind: "rejected", reason: "empty" };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(trimmed);
    } catch {
      return { kind: "rejected", reason: "invalid-url" };
    }
    const decodedPathname =
      safeDecodeURIComponent(parsedUrl.pathname) ?? parsedUrl.pathname;
    const extension = extractExtension(decodedPathname);
    if (extension === null || !IMAGE_EXTENSIONS.has(extension)) {
      return { kind: "rejected", reason: "unsupported" };
    }
    return {
      kind: "external",
      url: trimmed,
      displayName: extractDisplayName(decodedPathname),
    };
  }

  const isFileScheme = /^file:\/\//i.test(trimmed);
  if (
    !isFileScheme &&
    !WINDOWS_ABSOLUTE_PATH_PATTERN.test(trimmed) &&
    URI_SCHEME_PATTERN.test(trimmed)
  ) {
    return { kind: "rejected", reason: "unsafe-protocol" };
  }

  if (
    !isFileScheme &&
    (trimmed.startsWith("//") || trimmed.startsWith("\\\\"))
  ) {
    return { kind: "rejected", reason: "network-share" };
  }

  if (sessionFileLinks === undefined) {
    return { kind: "rejected", reason: "missing-session" };
  }

  const strippedFilePrefix = stripFileUrlPrefix(trimmed);
  if (strippedFilePrefix === null || strippedFilePrefix.length === 0) {
    return { kind: "rejected", reason: "invalid-path" };
  }

  const cleanedLocalPath = stripQueryFragmentAndLineSuffix(strippedFilePrefix);
  const decodedLocalPath =
    safeDecodeURIComponent(cleanedLocalPath) ?? cleanedLocalPath;

  if (
    hasParentTraversal(cleanedLocalPath) ||
    hasParentTraversal(decodedLocalPath)
  ) {
    return { kind: "rejected", reason: "path-traversal" };
  }

  const extension = extractExtension(decodedLocalPath);
  if (extension === null || !IMAGE_EXTENSIONS.has(extension)) {
    return { kind: "rejected", reason: "unsupported" };
  }

  const attachmentMatch = classifySessionAttachmentPath(
    decodedLocalPath,
    sessionFileLinks.sessionId,
  );
  if (attachmentMatch.matched) {
    if (!attachmentMatch.allowed) {
      return { kind: "rejected", reason: "cross-session-attachment" };
    }
    return {
      kind: "session-attachment",
      path: decodedLocalPath,
      displayName: extractDisplayName(decodedLocalPath),
    };
  }

  const issueAttachmentMatch = classifyIssueAttachmentPath(
    decodedLocalPath,
    sessionFileLinks.issueNumber,
  );
  if (issueAttachmentMatch.matched) {
    if (!issueAttachmentMatch.allowed) {
      return { kind: "rejected", reason: "cross-issue-attachment" };
    }
    return {
      kind: "session-attachment",
      path: decodedLocalPath,
      displayName: extractDisplayName(decodedLocalPath),
    };
  }

  const normalizedCandidate = decodedLocalPath.replace(/\\/g, "/");
  const normalizedWorkspace =
    sessionFileLinks.workspacePath?.replace(/\\/g, "/") ?? null;
  const normalizedHome = sessionFileLinks.homePath?.replace(/\\/g, "/") ?? null;

  const relativeWorkspacePath = resolveWorkspaceRelativePath(
    normalizedCandidate,
    normalizedWorkspace,
    normalizedHome,
  );
  if (relativeWorkspacePath === null) {
    return { kind: "rejected", reason: "outside-workspace" };
  }

  return {
    kind: "workspace",
    path: relativeWorkspacePath,
    displayName: extractDisplayName(relativeWorkspacePath),
  };
}

function looksLikeStandaloneImageLine(line: string): boolean {
  if (
    line.startsWith("/") ||
    line.startsWith("~/") ||
    /^file:\/\//i.test(line) ||
    /^https?:\/\//i.test(line) ||
    WINDOWS_ABSOLUTE_PATH_PATTERN.test(line)
  ) {
    return true;
  }
  return !/\s/.test(line);
}

/**
 * 从用户消息文本提取去重后的可预览图片路径（兼容 `[附件] name: path` 与独立图片行）。
 */
export function extractUserMessageImageAttachments(
  text: string,
  sessionFileLinks?: SessionImageLinks,
): string[] {
  if (text.trim().length === 0) {
    return [];
  }

  const extracted: string[] = [];
  const seen = new Set<string>();

  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      continue;
    }

    const attachmentMatch = ATTACHMENT_LINE_PATTERN.exec(trimmed);
    const candidate =
      attachmentMatch !== null
        ? attachmentMatch[1].trim()
        : looksLikeStandaloneImageLine(trimmed)
          ? trimmed
          : null;
    if (candidate === null || candidate.length === 0) {
      continue;
    }

    const classified = classifyImageSource(candidate, sessionFileLinks);
    if (classified.kind === "rejected") {
      continue;
    }

    const resolvedSource =
      classified.kind === "external" ? classified.url : classified.path;
    if (!seen.has(resolvedSource)) {
      seen.add(resolvedSource);
      extracted.push(resolvedSource);
    }
  }

  return extracted;
}

function normalizeAttachmentDedupeKey(rawPath: string): string {
  return rawPath.trim().replace(/\\/g, "/");
}

/**
 * 合并结构化 `item.attachments` 与历史纯文本图片提取：
 * 同一路径只保留一次，并优先保留结构化项的 `displayName` 与 `kind`。
 */
export function resolveUserMessageAttachments(
  item: {
    text: string;
    attachments?: readonly AgentMessageAttachment[];
  },
  sessionFileLinks?: SessionImageLinks,
): ResolvedUserMessageAttachments {
  const images: UserMessageImageAttachment[] = [];
  const files: AgentMessageAttachment[] = [];
  const seenPaths = new Set<string>();

  for (const attachment of item.attachments ?? []) {
    const rawKey = normalizeAttachmentDedupeKey(attachment.path);
    if (rawKey.length === 0) {
      continue;
    }
    const classified = classifyImageSource(attachment.path, sessionFileLinks);
    const resolvedKey =
      classified.kind === "rejected"
        ? null
        : classified.kind === "external"
          ? classified.url
          : normalizeAttachmentDedupeKey(classified.path);
    if (
      seenPaths.has(rawKey) ||
      (resolvedKey !== null && seenPaths.has(resolvedKey))
    ) {
      continue;
    }
    seenPaths.add(rawKey);
    if (resolvedKey !== null) {
      seenPaths.add(resolvedKey);
    }
    if (attachment.kind === "image") {
      images.push({
        path: attachment.path,
        displayName: attachment.displayName,
      });
    } else {
      files.push(attachment);
    }
  }

  const legacyImagePaths = extractUserMessageImageAttachments(
    item.text,
    sessionFileLinks,
  );
  for (const path of legacyImagePaths) {
    const dedupeKey = normalizeAttachmentDedupeKey(path);
    if (seenPaths.has(dedupeKey)) {
      continue;
    }
    seenPaths.add(dedupeKey);
    images.push({
      path,
      displayName: extractDisplayName(path),
    });
  }

  return { images, files };
}
