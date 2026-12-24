// 记录程序化写入 scrollTop 的短期抑制窗口，防止页内滚动监听将自动滚底/恢复误判为用户主动滚动。
const DEFAULT_PROGRAMMATIC_SCROLL_SUPPRESS_MS = 120;
const suppressedUntilByElement = new WeakMap<Element, number>();

export function markProgrammaticScroll(
  element: Element,
  durationMs = DEFAULT_PROGRAMMATIC_SCROLL_SUPPRESS_MS,
): void {
  suppressedUntilByElement.set(element, Date.now() + durationMs);
}

export function isProgrammaticScrollSuppressed(element: Element): boolean {
  const expiresAt = suppressedUntilByElement.get(element);
  if (expiresAt === undefined) {
    return false;
  }
  return Date.now() < expiresAt;
}
