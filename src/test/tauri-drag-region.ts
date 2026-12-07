const TAURI_DRAG_REGION_ATTR = "data-tauri-drag-region";

// 源自 Cargo.lock 锁定的 tauri-2.11.2/src/window/scripts/drag.js，
// 用于在单元测试与无头 Chrome 测量中精确复现 Tauri 运行时拖拽命中裁决。
const CLICKABLE_TAGS = new Set([
  "A",
  "BUTTON",
  "INPUT",
  "SELECT",
  "TEXTAREA",
  "LABEL",
  "SUMMARY",
]);

const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "menuitem",
  "tab",
  "checkbox",
  "radio",
  "switch",
  "option",
]);

function isClickableElement(element: HTMLElement): boolean {
  const role = element.getAttribute("role");
  return (
    CLICKABLE_TAGS.has(element.tagName) ||
    (element.hasAttribute("contenteditable") &&
      element.getAttribute("contenteditable") !== "false") ||
    (element.hasAttribute("tabindex") &&
      element.getAttribute("tabindex") !== "-1") ||
    (role !== null && INTERACTIVE_ROLES.has(role))
  );
}

/**
 * 复刻 `tauri-2.11.2/src/window/scripts/drag.js` 的 `isDragRegion(composedPath)` 判定：
 * - 裸 `""` 或 `"true"` 仅命中目标自身时触发拖拽；
 * - `"deep"` 允许子树非交互节点穿透触发；
 * - `"false"` 或未显式声明的交互元素阻断拖拽。
 */
export function isTauriDragRegionPath(
  composedPath: readonly EventTarget[],
): boolean {
  for (const node of composedPath) {
    if (!(node instanceof HTMLElement)) {
      continue;
    }

    const attr = node.getAttribute(TAURI_DRAG_REGION_ATTR);

    if (isClickableElement(node) && attr === null) {
      return false;
    }
    if (attr === null) {
      continue;
    }
    if (attr === "false") {
      return false;
    }
    if (attr === "deep") {
      return true;
    }
    if (attr === "" || attr === "true") {
      return node === composedPath[0];
    }
  }

  return false;
}

/**
 * 构造目标元素沿 DOM 祖先链到文档根的冒泡路径并裁决是否触发 Tauri 窗口拖拽。
 */
export function isTauriDragRegionTarget(target: Element): boolean {
  const path: EventTarget[] = [];
  let current: Element | null = target;
  while (current !== null) {
    path.push(current);
    current = current.parentElement;
  }
  return isTauriDragRegionPath(path);
}

/**
 * 与 `tauri-2.11.2/src/window/scripts/drag.js`（`osName = "macos"`）一致的浏览器注入脚本，
 * 用于在无头 Chrome 中把 `mousedown` 转换为 `window.__TAURI_INTERNALS__.invoke("plugin:window|start_dragging")`。
 */
export const TAURI_DRAG_REGION_BROWSER_SCRIPT = String.raw`
;(function () {
  const TAURI_DRAG_REGION_ATTR = 'data-tauri-drag-region'
  const CLICKABLE_TAGS = new Set([
    'A',
    'BUTTON',
    'INPUT',
    'SELECT',
    'TEXTAREA',
    'LABEL',
    'SUMMARY'
  ])
  const INTERACTIVE_ROLES = new Set([
    'button',
    'link',
    'menuitem',
    'tab',
    'checkbox',
    'radio',
    'switch',
    'option'
  ])

  function isClickableElement(el) {
    return (
      CLICKABLE_TAGS.has(el.tagName)
      || (el.hasAttribute('contenteditable')
        && el.getAttribute('contenteditable') !== 'false')
      || (el.hasAttribute('tabindex') && el.getAttribute('tabindex') !== '-1')
      || INTERACTIVE_ROLES.has(el.getAttribute('role'))
    )
  }

  function isDragRegion(composedPath) {
    for (const el of composedPath) {
      if (!(el instanceof HTMLElement)) continue

      const attr = el.getAttribute(TAURI_DRAG_REGION_ATTR)

      if (isClickableElement(el) && attr === null) return false
      if (attr === null) continue
      if (attr === 'false') return false
      if (attr === 'deep') return true
      if (attr === '' || attr === 'true') return el === composedPath[0]
    }

    return false
  }

  const osName = 'macos'
  let initialX = 0
  let initialY = 0

  document.addEventListener('mousedown', (e) => {
    if (
      e.button === 0
      && (e.detail === 1 || e.detail === 2)
      && isDragRegion(e.composedPath())
    ) {
      if (osName === 'macos' && e.detail === 2) {
        initialX = e.clientX
        initialY = e.clientY
        return
      }

      e.preventDefault()
      e.stopImmediatePropagation()

      const cmd = e.detail === 2 ? 'internal_toggle_maximize' : 'start_dragging'
      window.__TAURI_INTERNALS__.invoke('plugin:window|' + cmd)
    }
  })

  if (osName === 'macos') {
    document.addEventListener('mouseup', (e) => {
      if (
        e.button === 0
        && e.detail === 2
        && e.clientX === initialX
        && e.clientY === initialY
        && isDragRegion(e.composedPath())
      ) {
        window.__TAURI_INTERNALS__.invoke(
          'plugin:window|internal_toggle_maximize'
        )
      }
    })
  }
})()
`;
