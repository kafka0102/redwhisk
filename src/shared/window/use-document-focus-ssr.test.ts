// @vitest-environment node
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readDocumentHasFocus, useDocumentFocus } from "./use-document-focus";

function FocusProbe(): string {
  return String(useDocumentFocus());
}

describe("use-document-focus (node 环境)", () => {
  afterEach(() => {
    vi.doUnmock("react");
    vi.resetModules();
  });

  it("document 不可用时 readDocumentHasFocus 回退 true", () => {
    expect(typeof document).toBe("undefined");
    expect(readDocumentHasFocus()).toBe(true);
  });

  it("window 不可用时 useDocumentFocus 跳过注册监听", async () => {
    expect(typeof window).toBe("undefined");
    expect(renderToStaticMarkup(createElement(FocusProbe))).toBe("true");

    type SubscribeFn = (listener: () => void) => () => void;
    type SnapshotFn = () => boolean;
    let capturedSubscribe: SubscribeFn | undefined;
    let capturedGetSnapshot: SnapshotFn | undefined;
    let capturedGetServerSnapshot: SnapshotFn | undefined;

    vi.resetModules();
    vi.doMock("react", async () => {
      const actual = await vi.importActual<typeof import("react")>("react");
      return {
        ...actual,
        useSyncExternalStore: (
          subscribe: SubscribeFn,
          getSnapshot: SnapshotFn,
          getServerSnapshot: SnapshotFn,
        ) => {
          capturedSubscribe = subscribe;
          capturedGetSnapshot = getSnapshot;
          capturedGetServerSnapshot = getServerSnapshot;
          return getServerSnapshot();
        },
      };
    });

    const mod = await import("./use-document-focus");
    expect(mod.useDocumentFocus()).toBe(true);
    expect(capturedSubscribe).toBeTypeOf("function");
    expect(capturedGetSnapshot).toBeTypeOf("function");
    expect(capturedGetServerSnapshot).toBeTypeOf("function");
    expect(capturedGetServerSnapshot?.()).toBe(true);

    const unsub = capturedSubscribe?.(vi.fn());
    expect(capturedGetSnapshot?.()).toBe(true);
    unsub?.();
  });
});
