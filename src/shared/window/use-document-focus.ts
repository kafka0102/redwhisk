import { useEffect, useState } from "react";

/** 读取指定或全局 document 的焦点状态；环境不可用或传入 null 时回退 true。 */
export function readDocumentHasFocus(
  doc?: Pick<Document, "hasFocus"> | null,
): boolean {
  const target =
    doc !== undefined ? doc : typeof document !== "undefined" ? document : null;
  return target ? target.hasFocus() : true;
}

/** 订阅浏览器窗口 focus / blur 事件，返回当前窗口是否聚焦。 */
export function useDocumentFocus(): boolean {
  const [isFocused, setIsFocused] = useState<boolean>(() =>
    readDocumentHasFocus(),
  );

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const handleFocus = () => setIsFocused(true);
    const handleBlur = () => setIsFocused(false);
    window.addEventListener("focus", handleFocus);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("blur", handleBlur);
    };
  }, []);

  return isFocused;
}
