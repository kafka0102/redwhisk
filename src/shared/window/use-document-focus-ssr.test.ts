// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

import { readDocumentHasFocus } from "./use-document-focus";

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
    let capturedEffect: (() => void | (() => void)) | undefined;
    vi.resetModules();
    vi.doMock("react", async () => {
      const actual = await vi.importActual<typeof import("react")>("react");
      return {
        ...actual,
        useState: (init: boolean | (() => boolean)) => [
          typeof init === "function" ? init() : init,
          vi.fn(),
        ],
        useEffect: (cb: () => void | (() => void)) => {
          capturedEffect = cb;
        },
      };
    });

    const mod = await import("./use-document-focus");
    expect(mod.useDocumentFocus()).toBe(true);
    expect(capturedEffect).toBeTypeOf("function");
    expect(capturedEffect?.()).toBeUndefined();
  });
});
