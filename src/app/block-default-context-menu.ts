/**
 * macOS WKWebView 会在未消费的 contextmenu 事件上弹出原生右键菜单（含 Reload），
 * 容易在代码目录树空白区、终端画布或普通界面空白处误触重载。
 *
 * 在冒泡阶段默认阻止原生右键菜单，仅保留文本输入控件与命中当前非空 DOM 文本选区的
 * 原生编辑/复制菜单；终端区域（.xterm）即使存在辅助 textarea 或选区也统一屏蔽。
 */

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function resolveTargetElement(target: EventTarget | null): Element | null {
  if (!(target instanceof Node)) {
    return null;
  }
  if (target instanceof Element) {
    return target;
  }
  return target.parentElement;
}

function isEditableTextTarget(element: Element): boolean {
  if (element instanceof HTMLTextAreaElement) {
    return true;
  }
  if (element instanceof HTMLInputElement) {
    return !NON_TEXT_INPUT_TYPES.has(element.type);
  }
  // jsdom 中 element.isContentEditable 为 undefined，统一按最近的 contenteditable 宿主判定。
  const editableHost = element.closest("[contenteditable]");
  return (
    editableHost !== null &&
    editableHost.getAttribute("contenteditable") !== "false"
  );
}

function hasTextSelectionAtElement(element: Element): boolean {
  const selection = window.getSelection();
  if (selection === null || selection.toString().trim().length === 0) {
    return false;
  }
  const range = selection.getRangeAt(0);
  const container = range.commonAncestorContainer;
  // jsdom 中 selection.containsNode 存在缺陷，改用 commonAncestorContainer 与 intersectsNode。
  const scope =
    container instanceof HTMLElement ? container : container.parentElement;
  return (
    scope !== null && scope.contains(element) && range.intersectsNode(element)
  );
}

export interface BlockDefaultContextMenuOptions {
  target?: EventTarget;
}

export function installBlockDefaultContextMenu(
  options: BlockDefaultContextMenuOptions = {},
): () => void {
  const target = options.target ?? window;

  const onContextMenu = (event: Event): void => {
    const element = resolveTargetElement(event.target);
    if (element === null || element.closest(".xterm") !== null) {
      event.preventDefault();
      return;
    }
    if (isEditableTextTarget(element) || hasTextSelectionAtElement(element)) {
      return;
    }
    event.preventDefault();
  };

  // 冒泡阶段监听，避免干扰组件自定义 onContextMenu 与 Monaco 编辑器菜单。
  target.addEventListener("contextmenu", onContextMenu, false);
  return () => {
    target.removeEventListener("contextmenu", onContextMenu, false);
  };
}
