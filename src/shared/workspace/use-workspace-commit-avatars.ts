import { useEffect, useSyncExternalStore } from "react";

import { commitAuthorKey } from "./commit-author-avatar-model";
import { evictLruEntries, touchLruEntry } from "./lru-map";
import {
  resolveWorkspaceCommitAuthorAvatars,
  type CommitAuthorAvatarQuery,
  type ProjectWorkspaceInput,
  type WorkspaceCommitRecord,
} from "./workspace-commands";

interface ProjectAvatarStore {
  cache: Map<string, string | null>;
  snapshot: ReadonlyMap<string, string | null>;
  inFlight: Set<string>;
  listeners: Set<() => void>;
}

const MAX_PROJECT_AVATAR_STORES = 24;
const MAX_AUTHORS_PER_PROJECT = 300;
const EMPTY_AUTHOR_AVATARS: ReadonlyMap<string, string | null> = new Map();
const projectStores = new Map<number, ProjectAvatarStore>();

function isProjectStoreProtected(
  _projectId: number,
  store: ProjectAvatarStore,
): boolean {
  return store.listeners.size > 0 || store.inFlight.size > 0;
}

function getOrCreateStore(projectId: number): ProjectAvatarStore {
  let store = projectStores.get(projectId);
  if (!store) {
    store = {
      cache: new Map(),
      snapshot: EMPTY_AUTHOR_AVATARS,
      inFlight: new Set(),
      listeners: new Set(),
    };
  }
  touchLruEntry(projectStores, projectId, store);
  evictLruEntries(
    projectStores,
    MAX_PROJECT_AVATAR_STORES,
    isProjectStoreProtected,
  );
  return store;
}

function finalizeAuthorBatch(
  store: ProjectAvatarStore,
  requestedKeys: readonly string[],
  resolvedEntries: ReadonlyMap<string, string>,
): void {
  for (const key of requestedKeys) {
    store.inFlight.delete(key);
    touchLruEntry(store.cache, key, resolvedEntries.get(key) ?? null);
  }
  for (const [key, url] of resolvedEntries) {
    touchLruEntry(store.cache, key, url);
  }
  evictLruEntries(store.cache, MAX_AUTHORS_PER_PROJECT, (authorKey) =>
    store.inFlight.has(authorKey),
  );
  store.snapshot = new Map(store.cache);
  store.listeners.forEach((listener) => listener());
}

function subscribeProjectAvatars(
  projectId: number | null,
  listener: () => void,
): () => void {
  if (projectId === null) return () => {};
  const store = getOrCreateStore(projectId);
  store.listeners.add(listener);
  return () => {
    store.listeners.delete(listener);
  };
}

/** 仅用于单测重置模块级提交作者头像缓存与在途状态。 */
export function resetWorkspaceCommitAvatarCacheForTests(): void {
  projectStores.clear();
}

/**
 * 按 `projectId` 缓存并异步批量解析已提交记录的作者头像；
 * 已命中缓存或负缓存（`null`）的作者在轮询刷新时不再重复请求。
 */
export function useWorkspaceCommitAvatars(
  workspaceInput: ProjectWorkspaceInput | null,
  commits: readonly WorkspaceCommitRecord[],
  enabled = true,
): ReadonlyMap<string, string | null> {
  const projectId = workspaceInput?.projectId ?? null;
  const sessionId = workspaceInput?.sessionId ?? null;
  const workspacePath = workspaceInput?.workspacePath ?? null;

  const avatars = useSyncExternalStore(
    (listener) => subscribeProjectAvatars(projectId, listener),
    () =>
      projectId === null
        ? EMPTY_AUTHOR_AVATARS
        : (projectStores.get(projectId)?.snapshot ?? EMPTY_AUTHOR_AVATARS),
    () => EMPTY_AUTHOR_AVATARS,
  );

  useEffect(() => {
    if (!enabled || projectId === null || commits.length === 0) return;

    const store = getOrCreateStore(projectId);
    const seen = new Set<string>();
    const missingAuthors: CommitAuthorAvatarQuery[] = [];
    const requestedKeys: string[] = [];

    for (const commit of commits) {
      const key = commitAuthorKey(commit.authorName, commit.authorEmail);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const cachedUrl = store.cache.get(key);
      if (cachedUrl !== undefined) {
        touchLruEntry(store.cache, key, cachedUrl);
        continue;
      }
      if (store.inFlight.has(key)) continue;
      store.inFlight.add(key);
      requestedKeys.push(key);
      missingAuthors.push({
        authorName: commit.authorName,
        authorEmail: commit.authorEmail ?? null,
        commitHash: commit.hash || null,
      });
    }

    if (missingAuthors.length === 0) return;

    const request =
      typeof resolveWorkspaceCommitAuthorAvatars === "function"
        ? resolveWorkspaceCommitAuthorAvatars({
            projectId,
            sessionId,
            workspacePath,
            authors: missingAuthors,
          })
        : undefined;

    if (request == null || typeof request.then !== "function") {
      requestedKeys.forEach((key) => store.inFlight.delete(key));
      return;
    }

    void request
      .then((response) => {
        const resolved = new Map<string, string>();
        for (const entry of response?.avatars ?? []) {
          if (entry.authorKey && entry.avatarUrl) {
            resolved.set(entry.authorKey, entry.avatarUrl);
          }
        }
        finalizeAuthorBatch(store, requestedKeys, resolved);
      })
      .catch(() => {
        finalizeAuthorBatch(store, requestedKeys, new Map());
      });
  }, [enabled, projectId, sessionId, workspacePath, commits]);

  return avatars;
}
