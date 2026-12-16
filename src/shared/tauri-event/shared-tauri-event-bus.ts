import { listen, type UnlistenFn } from "@tauri-apps/api/event";

interface SharedEventSlot {
  handlers: Set<(payload: unknown) => void>;
  unlisten: UnlistenFn | null;
  setupPromise: Promise<void>;
}

const sharedEventSlots = new Map<string, SharedEventSlot>();

/**
 * 在按 `name` 索引的模块级引用计数池中注册订阅者，返回共享的 `setupPromise`
 * 与幂等 `release` 函数；供同步 `subscribeTauriEvent` 与异步 `subscribeSharedTauriEvent` 共用。
 */
export function acquireSharedEventSlot<T>(
  name: string,
  handler: (payload: T) => void,
): {
  setupPromise: Promise<void>;
  release: () => void;
} {
  const subscriber = (payload: unknown) => {
    handler(payload as T);
  };

  let slot = sharedEventSlots.get(name);
  if (!slot) {
    const handlers = new Set<(payload: unknown) => void>([subscriber]);
    const createdSlot: SharedEventSlot = {
      handlers,
      unlisten: null,
      setupPromise: Promise.resolve(),
    };
    sharedEventSlots.set(name, createdSlot);

    createdSlot.setupPromise = listen<unknown>(name, (event) => {
      if (sharedEventSlots.get(name) !== createdSlot) {
        return;
      }
      for (const fn of Array.from(createdSlot.handlers)) {
        if (createdSlot.handlers.has(fn)) {
          fn(event.payload);
        }
      }
    }).then(
      (nextUnlisten) => {
        if (
          createdSlot.handlers.size === 0 ||
          sharedEventSlots.get(name) !== createdSlot
        ) {
          nextUnlisten();
          return;
        }
        createdSlot.unlisten = nextUnlisten;
      },
      (error: unknown) => {
        if (sharedEventSlots.get(name) === createdSlot) {
          sharedEventSlots.delete(name);
        }
        createdSlot.handlers.clear();
        throw error;
      },
    );
    slot = createdSlot;
  } else {
    slot.handlers.add(subscriber);
  }

  let released = false;
  const activeSlot = slot;
  const release = () => {
    if (released) {
      return;
    }
    released = true;
    activeSlot.handlers.delete(subscriber);
    if (activeSlot.handlers.size > 0) {
      return;
    }
    if (sharedEventSlots.get(name) === activeSlot) {
      sharedEventSlots.delete(name);
    }
    const unlisten = activeSlot.unlisten;
    activeSlot.unlisten = null;
    unlisten?.();
  };

  return { setupPromise: activeSlot.setupPromise, release };
}

/**
 * 异步共享 Tauri event 订阅原语：同 `name` 的并发/后续订阅者复用同一条底层 `listen`，
 * 订阅数归 0 时立即释放底层监听；若底层 `listen` reject，向所有等待方传播 reject 并清理 slot。
 */
export function subscribeSharedTauriEvent<T>(
  name: string,
  handler: (payload: T) => void,
): Promise<() => void> {
  const { setupPromise, release } = acquireSharedEventSlot(name, handler);
  return setupPromise.then(
    () => release,
    (error: unknown) => {
      release();
      throw error;
    },
  );
}

/**
 * 在共享事件总线之上构建按 `TKey` 二级索引路由的订阅器：
 * - 传入 `options.key` 时仅向匹配 key 的桶内订阅者投递（O(1) 查找）；
 * - 省略 `options.key` 时归入广播桶接收全部 payload；
 * - 总订阅数归 0 时退订底层 `subscribeSharedTauriEvent`。
 */
export function createKeyedTauriEventSubscriber<TPayload, TKey>(
  eventName: string,
  getKey: (payload: TPayload) => TKey | null | undefined,
): (
  handler: (payload: TPayload) => void,
  options?: { key?: TKey | null },
) => Promise<() => void> {
  const byKey = new Map<TKey, Set<(payload: TPayload) => void>>();
  const wildcardHandlers = new Set<(payload: TPayload) => void>();
  let sharedUnlisten: (() => void) | null = null;
  let pendingSharedSubscribe: Promise<void> | null = null;

  const dispatch = (payload: TPayload) => {
    const key = getKey(payload);
    if (key !== null && key !== undefined) {
      const bucket = byKey.get(key);
      if (bucket) {
        for (const subscriber of Array.from(bucket)) {
          if (bucket.has(subscriber)) {
            subscriber(payload);
          }
        }
      }
    }
    for (const subscriber of Array.from(wildcardHandlers)) {
      if (wildcardHandlers.has(subscriber)) {
        subscriber(payload);
      }
    }
  };

  const ensureSubscribed = (): Promise<void> => {
    if (sharedUnlisten !== null) {
      return Promise.resolve();
    }
    if (pendingSharedSubscribe !== null) {
      return pendingSharedSubscribe;
    }
    const setup = subscribeSharedTauriEvent<TPayload>(eventName, dispatch)
      .then((unlisten) => {
        sharedUnlisten = unlisten;
      })
      .finally(() => {
        if (pendingSharedSubscribe === setup) {
          pendingSharedSubscribe = null;
        }
      });
    pendingSharedSubscribe = setup;
    return setup;
  };

  return (handler, options) => {
    const key = options?.key;
    const subscriber = (payload: TPayload) => {
      handler(payload);
    };
    let bucket: Set<(payload: TPayload) => void>;
    if (key !== null && key !== undefined) {
      let existing = byKey.get(key);
      if (!existing) {
        existing = new Set();
        byKey.set(key, existing);
      }
      bucket = existing;
    } else {
      bucket = wildcardHandlers;
    }
    bucket.add(subscriber);

    let released = false;
    const release = () => {
      if (released) {
        return;
      }
      released = true;
      bucket.delete(subscriber);
      if (
        key !== null &&
        key !== undefined &&
        bucket.size === 0 &&
        byKey.get(key) === bucket
      ) {
        byKey.delete(key);
      }
      if (byKey.size === 0 && wildcardHandlers.size === 0) {
        const unlisten = sharedUnlisten;
        sharedUnlisten = null;
        unlisten?.();
      }
    };

    return ensureSubscribed().then(
      () => release,
      (error: unknown) => {
        release();
        throw error;
      },
    );
  };
}
