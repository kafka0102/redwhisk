import { useSyncExternalStore } from "react";

import {
  USER_PROFILE_CHANGED_EVENT,
  getUserProfile,
  type UserProfileChangedEvent,
  type UserProfileRecord,
} from "../commands/user-profile-commands";
import { subscribeTauriEvent } from "../tauri-event/use-tauri-event";

export interface UserProfileSnapshot {
  name: string | null;
  avatarPath: string | null;
}

const EMPTY_PROFILE_SNAPSHOT: UserProfileSnapshot = Object.freeze({
  name: null,
  avatarPath: null,
});

let snapshot: UserProfileSnapshot = EMPTY_PROFILE_SNAPSHOT;
let loaded = false;
let latestRequestId = 0;
let inFlightRequestId: number | null = null;
let revision = 0;
let subscriberCount = 0;
let unlistenEvent: (() => void) | null = null;
const listeners = new Set<() => void>();

function normalizeProfileValue(
  nextValue: string | null | undefined,
): string | null {
  if (typeof nextValue !== "string") {
    return null;
  }
  const trimmed = nextValue.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function applyProfile(
  nextName: string | null | undefined,
  nextAvatarPath: string | null | undefined,
): void {
  revision += 1;
  const normalizedName = normalizeProfileValue(nextName);
  const normalizedAvatarPath = normalizeProfileValue(nextAvatarPath);
  if (
    normalizedName === snapshot.name &&
    normalizedAvatarPath === snapshot.avatarPath
  ) {
    return;
  }
  snapshot = {
    name: normalizedName,
    avatarPath: normalizedAvatarPath,
  };
  notifyListeners();
}

function loadUserProfile(): void {
  if (loaded || inFlightRequestId !== null) {
    return;
  }
  const requestId = ++latestRequestId;
  inFlightRequestId = requestId;
  const requestRevision = revision;

  let pending: Promise<UserProfileRecord> | undefined;
  try {
    pending = getUserProfile();
  } catch {
    inFlightRequestId = null;
    loaded = false;
    return;
  }

  if (typeof pending?.then !== "function") {
    inFlightRequestId = null;
    loaded = false;
    return;
  }

  void pending.then(
    (profile) => {
      if (inFlightRequestId !== requestId) {
        return;
      }
      inFlightRequestId = null;
      loaded = true;
      if (requestRevision !== revision) {
        return;
      }
      applyProfile(profile?.name, profile?.avatarPath);
    },
    () => {
      if (inFlightRequestId !== requestId) {
        return;
      }
      inFlightRequestId = null;
      loaded = false;
    },
  );
}

function subscribeStore(listener: () => void): () => void {
  listeners.add(listener);
  subscriberCount += 1;

  if (subscriberCount === 1) {
    unlistenEvent = subscribeTauriEvent<UserProfileChangedEvent>(
      USER_PROFILE_CHANGED_EVENT,
      (payload) => {
        applyProfile(payload?.name, payload?.avatarPath);
      },
    );
  }

  loadUserProfile();

  return () => {
    listeners.delete(listener);
    subscriberCount = Math.max(0, subscriberCount - 1);
    if (subscriberCount === 0) {
      unlistenEvent?.();
      unlistenEvent = null;
      loaded = false;
      revision += 1;
      inFlightRequestId = null;
    }
  };
}

function getProfileSnapshot(): UserProfileSnapshot {
  return snapshot;
}

function getProfileServerSnapshot(): UserProfileSnapshot {
  return EMPTY_PROFILE_SNAPSHOT;
}

function getAvatarSnapshot(): string | null {
  return snapshot.avatarPath;
}

function getAvatarServerSnapshot(): string | null {
  return null;
}

/** 订阅当前用户的实时档案快照（含名称与本地头像路径），引用在值未变时保持稳定。 */
export function useUserProfile(): UserProfileSnapshot {
  return useSyncExternalStore(
    subscribeStore,
    getProfileSnapshot,
    getProfileServerSnapshot,
  );
}

/** 订阅当前用户的本地头像路径，无有效头像时返回 `null`。 */
export function useUserProfileAvatar(): string | null {
  return useSyncExternalStore(
    subscribeStore,
    getAvatarSnapshot,
    getAvatarServerSnapshot,
  );
}

/** 主动同步本地新保存的用户档案到共享 Store，省略的字段保留当前值。 */
export function publishUserProfile(next: {
  name?: string | null;
  avatarPath?: string | null;
}): void {
  applyProfile(
    next.name !== undefined ? next.name : snapshot.name,
    next.avatarPath !== undefined ? next.avatarPath : snapshot.avatarPath,
  );
}

/** 主动同步本地新保存的头像路径到共享 Store（用于保存后立即刷新全部视图）。 */
export function publishUserProfileAvatar(nextAvatarPath: string | null): void {
  applyProfile(snapshot.name, nextAvatarPath);
}

/** 仅用于单测重置模块级共享 Store 状态。 */
export function resetUserProfileAvatarStoreForTests(): void {
  unlistenEvent?.();
  unlistenEvent = null;
  subscriberCount = 0;
  listeners.clear();
  snapshot = EMPTY_PROFILE_SNAPSHOT;
  loaded = false;
  latestRequestId = 0;
  inFlightRequestId = null;
  revision = 0;
}
