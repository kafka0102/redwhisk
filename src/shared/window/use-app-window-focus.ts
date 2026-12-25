import { useDocumentFocus } from "./use-document-focus";
import { useWindowFocusState } from "./use-window-focus";

/**
 * 统一的应用窗口焦点单一事实源：
 * - 原生 Tauri 窗口焦点 API 可用时，以原生 OS 窗口焦点为准（不受 `document.hasFocus()` 失真阻断）；
 * - 原生 API 不可用时（浏览器预览 / 测试环境 / 调用失败），回退到 `useDocumentFocus()`。
 */
export function useAppWindowFocus(): boolean {
  const { isFocused, isNativeSupported } = useWindowFocusState();
  const documentFocused = useDocumentFocus(!isNativeSupported);
  return isNativeSupported ? isFocused : documentFocused;
}
