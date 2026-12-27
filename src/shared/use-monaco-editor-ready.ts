import { useEffect, useState } from "react";

let monacoConfigured = false;
let configurePromise: Promise<void> | null = null;

function ensureMonacoConfigured(): Promise<void> {
  if (configurePromise === null) {
    configurePromise = import("./monaco-editor-setup")
      .then(({ configureMonacoEditor }) => {
        configureMonacoEditor();
        monacoConfigured = true;
      })
      .catch((error: unknown) => {
        monacoConfigured = false;
        throw error;
      })
      .finally(() => {
        configurePromise = null;
      });
  }
  return configurePromise;
}

export function resetMonacoEditorReadyForTests(): void {
  monacoConfigured = false;
  configurePromise = null;
}

/**
 * 首次渲染 Monaco 前再配置 worker / loader。
 * 避免在 main 入口同步 import monaco-editor（约数 MB），拖慢项目窗口首屏。
 */
export function useMonacoEditorReady(): boolean {
  const [ready, setReady] = useState<boolean>(() => monacoConfigured);

  useEffect(() => {
    if (monacoConfigured) {
      return;
    }
    let isCancelled = false;

    void ensureMonacoConfigured()
      .then(() => {
        if (!isCancelled) {
          setReady(true);
        }
      })
      .catch(() => {
        // 配置失败时仍尝试渲染 Editor；@monaco-editor/react 会走默认 loader。
        if (!isCancelled) {
          setReady(true);
        }
      });

    return () => {
      isCancelled = true;
    };
  }, []);

  return ready;
}
