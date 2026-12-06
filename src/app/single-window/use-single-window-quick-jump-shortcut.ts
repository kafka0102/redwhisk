import { useEffect, useRef } from "react";

export interface QuickJumpShortcutOptions {
  isMac?: boolean;
}

export interface UseSingleWindowQuickJumpShortcutOptions {
  enabled?: boolean;
  isMac?: boolean;
  onToggle: () => void;
}

function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }

  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
}

function isInsideXterm(target: EventTarget | null): boolean {
  if (typeof Element === "undefined") {
    return false;
  }

  if (target instanceof Element) {
    return target.closest(".xterm") !== null;
  }

  if (typeof Node !== "undefined" && target instanceof Node) {
    return Boolean(target.parentElement?.closest(".xterm"));
  }

  return false;
}

/**
 * 单窗口快速跳转快捷键判定：
 * macOS 使用 Cmd+K，Win/Linux 使用 Ctrl+K（焦点位于 `.xterm` 内时忽略以保留 kill-line）。
 */
export function isQuickJumpShortcut(
  event: KeyboardEvent,
  options?: QuickJumpShortcutOptions,
): boolean {
  if (event.type !== "keydown") {
    return false;
  }

  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) {
    return false;
  }

  if (event.key.toLowerCase() !== "k") {
    return false;
  }

  if (event.altKey || event.shiftKey) {
    return false;
  }

  const mac = options?.isMac ?? isMacPlatform();
  const hasExpectedModifier = mac
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;

  if (!hasExpectedModifier) {
    return false;
  }

  if (
    !mac &&
    (isInsideXterm(event.target) ||
      isInsideXterm(
        typeof document !== "undefined" ? document.activeElement : null,
      ))
  ) {
    return false;
  }

  return true;
}

/**
 * 监听单窗口快速跳转快捷键并触发弹窗开关回调。
 */
export function useSingleWindowQuickJumpShortcut({
  enabled = true,
  isMac,
  onToggle,
}: UseSingleWindowQuickJumpShortcutOptions): void {
  const onToggleRef = useRef(onToggle);

  useEffect(() => {
    onToggleRef.current = onToggle;
  }, [onToggle]);

  useEffect(() => {
    if (!enabled) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      const options = isMac === undefined ? undefined : { isMac };
      if (!isQuickJumpShortcut(event, options)) {
        return;
      }
      event.preventDefault();
      onToggleRef.current();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [enabled, isMac]);
}
