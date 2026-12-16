import { useEffect, useRef } from "react";

import {
  acquireSharedEventSlot,
  createKeyedTauriEventSubscriber,
  subscribeSharedTauriEvent,
} from "./shared-tauri-event-bus";

export { createKeyedTauriEventSubscriber, subscribeSharedTauriEvent };

/**
 * Tauri event 订阅原语：基于按 `name` 索引的模块级引用计数共享池复用底层 `listen`。
 *
 * `listen()` 返回 `Promise<UnlistenFn>`；若所有订阅者在 resolve 前退订（快速切页 /
 * 测试卸载），会在 resolve 回调里立即调用刚拿到的 `unlisten` 并清理 slot。返回同步
 * teardown，供调用方在 `useEffect` cleanup 中直接 `return`。
 */
export function subscribeTauriEvent<T>(
  name: string,
  handler: (payload: T) => void,
): () => void {
  const { setupPromise, release } = acquireSharedEventSlot(name, handler);
  void setupPromise.catch(() => {});
  return release;
}

/**
 * 统一的 Tauri event 订阅 hook：替代各 callsite 手抄的三种 cleanup 范式
 * （isDisposed flag / 无 guard 泄漏 / subscribe helper 消费侧 isMounted 仪式）。
 *
 * handler 经 ref 始终持有最新闭包——重渲染时只更新 ref，不重订阅，故 handler 闭包
 * 内的变量（projectId、issueId、translate 等）无需进依赖、也无需触发 teardown/重连。
 * 仅当 `name` 变化时重新订阅。需要按 `enabled` 等条件门控订阅生命周期的组合 effect，
 * 直接用 {@link subscribeTauriEvent} 原语在自己的 effect 中管理。
 */
export function useTauriEvent<T>(
  name: string,
  handler: (payload: T) => void,
): void {
  // 经 effect 同步最新 handler（不在 render 期写 ref），事件到达时 handlerRef
  // 始终是最近一次提交的闭包；订阅本身只在 name 变化时重连。
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });

  useEffect(
    () =>
      subscribeTauriEvent<T>(name, (payload) => {
        handlerRef.current(payload);
      }),
    [name],
  );
}
