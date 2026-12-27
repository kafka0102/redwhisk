import { useEffect, useState } from "react";

import { readSessionImagePreview } from "../../../shared/workspace/workspace-commands";
import type { MessageLightboxImage } from "./message-image-lightbox";
import {
  classifyImageSource,
  classifyIssueAttachmentPath,
  extractUserMessageImageAttachments,
  resolveUserMessageAttachments,
  type ImageSourceClassification,
  type ResolvedUserMessageAttachments,
  type SessionImageLinks,
  type UserMessageImageAttachment,
} from "./session-image-source";

export {
  classifyImageSource,
  classifyIssueAttachmentPath,
  extractUserMessageImageAttachments,
  resolveUserMessageAttachments,
  type ImageSourceClassification,
  type ResolvedUserMessageAttachments,
  type SessionImageLinks,
  type UserMessageImageAttachment,
};

export interface SessionImagePreviewState {
  status: "idle" | "loading" | "loaded" | "error";
  url: string | null;
  width: number | null;
  height: number | null;
  displayName: string | null;
}

const MAX_CACHE_ENTRIES = 64;

const previewCache = new Map<string, SessionImagePreviewState>();
const inFlightPreviews = new Map<string, Promise<SessionImagePreviewState>>();

function revokeBlobUrl(url: string | null): void {
  if (
    url !== null &&
    url.startsWith("blob:") &&
    typeof URL !== "undefined" &&
    typeof URL.revokeObjectURL === "function"
  ) {
    URL.revokeObjectURL(url);
  }
}

function setCachedPreview(key: string, value: SessionImagePreviewState): void {
  const existing = previewCache.get(key);
  if (existing !== undefined) {
    if (existing.url !== value.url) {
      revokeBlobUrl(existing.url);
    }
    previewCache.delete(key);
  } else if (previewCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = previewCache.keys().next().value;
    if (oldestKey !== undefined) {
      const oldest = previewCache.get(oldestKey);
      if (oldest !== undefined) {
        revokeBlobUrl(oldest.url);
      }
      previewCache.delete(oldestKey);
    }
  }
  previewCache.set(key, value);
}

function getCachedPreview(key: string): SessionImagePreviewState | undefined {
  const existing = previewCache.get(key);
  if (existing !== undefined) {
    previewCache.delete(key);
    previewCache.set(key, existing);
  }
  return existing;
}

/** 清理内存图片预览缓存；仅供测试使用。 */
export function clearSessionImagePreviewCacheForTests(): void {
  for (const entry of previewCache.values()) {
    revokeBlobUrl(entry.url);
  }
  previewCache.clear();
  inFlightPreviews.clear();
}

function buildImagePreviewUrl(mimeType: string, bytesBase64: string): string {
  if (
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function" &&
    typeof atob === "function"
  ) {
    const binary = atob(bytesBase64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    const blob = new Blob([bytes], { type: mimeType });
    return URL.createObjectURL(blob);
  }
  return `data:${mimeType};base64,${bytesBase64}`;
}

function loadSessionImagePreview(
  projectId: number,
  sessionId: number,
  path: string,
  fallbackDisplayName: string,
): Promise<SessionImagePreviewState> {
  const key = `${projectId}:${sessionId}:${path}`;
  const cached = getCachedPreview(key);
  if (cached !== undefined) {
    return Promise.resolve(cached);
  }
  const inFlight = inFlightPreviews.get(key);
  if (inFlight !== undefined) {
    return inFlight;
  }

  const request = readSessionImagePreview({ projectId, sessionId, path })
    .then((response): SessionImagePreviewState => {
      const url = buildImagePreviewUrl(response.mimeType, response.bytesBase64);
      const loaded: SessionImagePreviewState = {
        status: "loaded",
        url,
        width: response.width,
        height: response.height,
        displayName: response.displayName,
      };
      setCachedPreview(key, loaded);
      return loaded;
    })
    .catch((): SessionImagePreviewState => {
      const failed: SessionImagePreviewState = {
        status: "error",
        url: null,
        width: null,
        height: null,
        displayName: fallbackDisplayName,
      };
      setCachedPreview(key, failed);
      return failed;
    })
    .finally(() => {
      inFlightPreviews.delete(key);
    });

  inFlightPreviews.set(key, request);
  return request;
}

const IDLE_PREVIEW_STATE: SessionImagePreviewState = {
  status: "idle",
  url: null,
  width: null,
  height: null,
  displayName: null,
};

const REJECTED_PREVIEW_STATE: SessionImagePreviewState = {
  status: "error",
  url: null,
  width: null,
  height: null,
  displayName: null,
};

/**
 * 同步读取已解析的图片预览（外部 URL 或内存缓存中已加载的本地图片）。
 * 用于点击缩略图条时一次性组装同组多图 Lightbox 列表，不触发额外 IPC。
 */
export function getResolvedSessionImagePreview(
  source: string,
  sessionFileLinks?: SessionImageLinks,
): SessionImagePreviewState | null {
  const trimmed = source.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const classification = classifyImageSource(trimmed, sessionFileLinks);
  if (classification.kind === "rejected") {
    return null;
  }
  if (classification.kind === "external") {
    return {
      status: "loaded",
      url: classification.url,
      width: null,
      height: null,
      displayName: classification.displayName,
    };
  }
  if (sessionFileLinks === undefined) {
    return null;
  }
  const key = `${sessionFileLinks.projectId}:${sessionFileLinks.sessionId}:${classification.path}`;
  const cached = getCachedPreview(key);
  if (
    cached !== undefined &&
    cached.status === "loaded" &&
    cached.url !== null
  ) {
    return cached;
  }
  return null;
}

/**
 * 加载会话消息内图片：外部 `http(s)` 图片直接返回，本地工作区/附件图片经受控 IPC 读取并做 LRU 缓存。
 */
export function useSessionImagePreview(
  source: string | null | undefined,
  sessionFileLinks?: SessionImageLinks,
): SessionImagePreviewState {
  const trimmedSource = source?.trim() ?? "";
  const classification =
    trimmedSource.length === 0
      ? null
      : classifyImageSource(trimmedSource, sessionFileLinks);

  const isLocalTarget =
    classification !== null &&
    (classification.kind === "workspace" ||
      classification.kind === "session-attachment") &&
    sessionFileLinks !== undefined;

  const localProjectId = isLocalTarget ? sessionFileLinks.projectId : null;
  const localSessionId = isLocalTarget ? sessionFileLinks.sessionId : null;
  const localPath = isLocalTarget ? classification.path : null;
  const localDisplayName = isLocalTarget ? classification.displayName : null;
  const localKey =
    localProjectId !== null && localSessionId !== null && localPath !== null
      ? `${localProjectId}:${localSessionId}:${localPath}`
      : null;

  const [asyncResult, setAsyncResult] = useState<{
    key: string;
    state: SessionImagePreviewState;
  } | null>(null);

  const cachedLocal =
    localKey === null ? undefined : getCachedPreview(localKey);

  useEffect(() => {
    if (
      localKey === null ||
      localProjectId === null ||
      localSessionId === null ||
      localPath === null ||
      localDisplayName === null ||
      cachedLocal !== undefined
    ) {
      return;
    }

    let cancelled = false;
    void loadSessionImagePreview(
      localProjectId,
      localSessionId,
      localPath,
      localDisplayName,
    ).then((state) => {
      if (!cancelled) {
        setAsyncResult({ key: localKey, state });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    cachedLocal,
    localDisplayName,
    localKey,
    localPath,
    localProjectId,
    localSessionId,
  ]);

  if (classification === null) {
    return IDLE_PREVIEW_STATE;
  }

  if (classification.kind === "rejected") {
    return REJECTED_PREVIEW_STATE;
  }

  if (classification.kind === "external") {
    return {
      status: "loaded",
      url: classification.url,
      width: null,
      height: null,
      displayName: classification.displayName,
    };
  }

  if (cachedLocal !== undefined) {
    return cachedLocal;
  }

  if (
    asyncResult !== null &&
    localKey !== null &&
    asyncResult.key === localKey
  ) {
    return asyncResult.state;
  }

  return {
    status: "loading",
    url: null,
    width: null,
    height: null,
    displayName: classification.displayName,
  };
}

/**
 * 组装同一组缩略图里所有已加载图片的 Lightbox 列表与当前点击下标。
 */
export function buildLoadedImageGallery(
  paths: readonly string[],
  clickedPath: string,
  sessionFileLinks: SessionImageLinks | undefined,
): { images: MessageLightboxImage[]; index: number } | null {
  const images: MessageLightboxImage[] = [];
  let clickedIndex = -1;

  for (const path of paths) {
    const resolved = getResolvedSessionImagePreview(path, sessionFileLinks);
    if (resolved === null || resolved.url === null) {
      continue;
    }
    const label = resolved.displayName ?? path;
    if (path === clickedPath) {
      clickedIndex = images.length;
    }
    images.push({
      id: path,
      src: resolved.url,
      alt: label,
      title: label,
      width: resolved.width,
      height: resolved.height,
    });
  }

  if (images.length === 0 || clickedIndex < 0) {
    return null;
  }
  return { images, index: clickedIndex };
}
