const callbacks = new Map<Element, (entryWidth: number) => void>();
let sharedObserver: ResizeObserver | null = null;

export function observeCardLabelResize(
  element: Element,
  onResize: (entryWidth: number) => void,
): (() => void) | null {
  if (typeof ResizeObserver === "undefined") {
    return null;
  }
  if (!sharedObserver) {
    sharedObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        callbacks.get(entry.target)?.(entry.contentRect.width);
      }
    });
  }
  const observer = sharedObserver;
  callbacks.set(element, onResize);
  observer.observe(element);
  return () => {
    callbacks.delete(element);
    observer.unobserve(element);
    if (callbacks.size === 0) {
      observer.disconnect();
      sharedObserver = null;
    }
  };
}
