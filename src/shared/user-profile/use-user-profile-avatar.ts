import { useSyncExternalStore } from "react";

import {
  USER_PROFILE_CHANGED_EVENT,
  getUserProfile,
  type UserProfileChangedEvent,
  type UserProfileRecord,
} from "../commands/user-profile-commands";
import { subscribeTauriEvent } from "../tauri-event/use-tauri-event";

let avatarPath: string | null = null;
let loaded = false;
let latestRequestId = 0;
let inFlightRequestId: number | null = null;
let revision = 0;
let subscriberCount = 0;
let unlistenEvent: (() => void) | null = null;
const listeners = new Set<() => void>();

function normalizeAvatarPath(
  nextPath: string | null | undefined,
): string | null {
  if (typeof nextPath !== "string") {
    return null;
  }
  const trimmed = nextPath.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function applyAvatarPath(nextPath: string | null | undefined): void {
  revision += 1;
  const normalized = normalizeAvatarPath(nextPath);
  if (normalized === avatarPath) {
    return;
  }
  avatarPath = normalized;
  notifyListeners();
}

function loadUserProfileAvatar(): void {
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
      applyAvatarPath(profile?.avatarPath);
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
        applyAvatarPath(payload?.avatarPath);
      },
    );
  }

  loadUserProfileAvatar();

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

function getSnapshot(): string | null {
  return avatarPath;
}

function getServerSnapshot(): string | null {
  return null;
}

/** 订阅当前用户的本地头像路径，无有效头像时返回 `null`。 */
export function useUserProfileAvatar(): string | null {
  return useSyncExternalStore(subscribeStore, getSnapshot, getServerSnapshot);
}

/** 主动同步本地新保存的头像路径到共享 Store（用于保存后立即刷新全部视图）。 */
export function publishUserProfileAvatar(nextAvatarPath: string | null): void {
  applyAvatarPath(nextAvatarPath);
}

/** 仅用于单测重置模块级共享 Store 状态。 */
export function resetUserProfileAvatarStoreForTests(): void {
  unlistenEvent?.();
  unlistenEvent = null;
  subscriberCount = 0;
  listeners.clear();
  avatarPath = null;
  loaded = false;
  latestRequestId = 0;
  inFlightRequestId = null;
  revision = 0;
}
