import { useEffect, useRef } from "react";

export interface SidebarCollapseShortcutOptions {
  isMac?: boolean;
}

export interface UseSingleWindowSidebarCollapseShortcutOptions {
  enabled?: boolean;
  isMac?: boolean;
}

function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }

  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
}

function resolveElement(target: EventTarget | null): Element | null {
  if (typeof Element !== "undefined" && target instanceof Element) {
    return target;
  }

  if (typeof Node !== "undefined" && target instanceof Node) {
    return target.parentElement;
  }

  return null;
}

function isEditableOrTerminalTarget(target: EventTarget | null): boolean {
  const element = resolveElement(target);
  if (!element) {
    return false;
  }

  if (
    element.closest(
      'input, textarea, select, [contenteditable]:not([contenteditable="false"]), .xterm',
    )
  ) {
    return true;
  }

  return (element as HTMLElement).isContentEditable === true;
}

/**
 * 单窗口左侧栏折叠快捷键判定：
 * macOS 使用 Cmd+B，Win/Linux 使用 Ctrl+B；
 * 含 Alt/Shift、IME 组合态、已阻止默认行为或焦点在输入/终端元素内时不触发。
 */
export function isSidebarCollapseShortcut(
  event: KeyboardEvent,
  options?: SidebarCollapseShortcutOptions,
): boolean {
  if (event.type !== "keydown") {
    return false;
  }

  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) {
    return false;
  }

  if (event.key.toLowerCase() !== "b") {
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
    isEditableOrTerminalTarget(event.target) ||
    isEditableOrTerminalTarget(
      typeof document !== "undefined" ? document.activeElement : null,
    )
  ) {
    return false;
  }

  return true;
}

/**
 * 监听单窗口左侧栏折叠快捷键（Cmd+B / Ctrl+B）并触发回调。
 */
export function useSingleWindowSidebarCollapseShortcut(
  onToggle: () => void,
  options?: UseSingleWindowSidebarCollapseShortcutOptions,
): void {
  const enabled = options?.enabled ?? true;
  const isMac = options?.isMac;
  const onToggleRef = useRef(onToggle);

  useEffect(() => {
    onToggleRef.current = onToggle;
  }, [onToggle]);

  useEffect(() => {
    if (!enabled) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      const matchOptions = isMac === undefined ? undefined : { isMac };
      if (!isSidebarCollapseShortcut(event, matchOptions)) {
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
