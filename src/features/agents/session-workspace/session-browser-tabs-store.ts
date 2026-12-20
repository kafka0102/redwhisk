export const MAX_SESSION_BROWSER_TABS = 5;

export interface SessionBrowserToolTab {
  id: number;
}

let browserTabsBySessionIdStore: Record<number, SessionBrowserToolTab[]> = {};
let nextBrowserTabId = 1;

export function getSessionBrowserTabsState(): Record<
  number,
  SessionBrowserToolTab[]
> {
  return browserTabsBySessionIdStore;
}

export function clearSessionBrowserTabsStoreForTest(): void {
  browserTabsBySessionIdStore = {};
  nextBrowserTabId = 1;
}

/**
 * 同步推进模块级 browser tabs store，避免同帧连续创建突破上限。
 */
export function appendSessionBrowserTab(sessionId: number): {
  nextState: Record<number, SessionBrowserToolTab[]>;
  createdTab: SessionBrowserToolTab;
} | null {
  const existing = browserTabsBySessionIdStore[sessionId] ?? [];
  if (existing.length >= MAX_SESSION_BROWSER_TABS) {
    return null;
  }
  const createdTab: SessionBrowserToolTab = { id: nextBrowserTabId };
  nextBrowserTabId += 1;
  browserTabsBySessionIdStore = {
    ...browserTabsBySessionIdStore,
    [sessionId]: [...existing, createdTab],
  };
  return { nextState: browserTabsBySessionIdStore, createdTab };
}

export function removeSessionBrowserTab(
  sessionId: number,
  browserTabId: number,
): Record<number, SessionBrowserToolTab[]> {
  const remainingTabs = (browserTabsBySessionIdStore[sessionId] ?? []).filter(
    (browserTab) => browserTab.id !== browserTabId,
  );
  if (remainingTabs.length === 0) {
    const { [sessionId]: _removed, ...remaining } = browserTabsBySessionIdStore;
    browserTabsBySessionIdStore = remaining;
    return remaining;
  }
  browserTabsBySessionIdStore = {
    ...browserTabsBySessionIdStore,
    [sessionId]: remainingTabs,
  };
  return browserTabsBySessionIdStore;
}

export function clearSessionBrowserTabs(
  sessionId: number,
): Record<number, SessionBrowserToolTab[]> {
  const { [sessionId]: _removed, ...remaining } = browserTabsBySessionIdStore;
  browserTabsBySessionIdStore = remaining;
  return remaining;
}
