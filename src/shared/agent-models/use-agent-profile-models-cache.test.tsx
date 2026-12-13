import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { listAgentProfileModelsMock } = vi.hoisted(() => ({
  listAgentProfileModelsMock: vi.fn(),
}));

vi.mock("../commands/standalone-agent-session-commands", () => ({
  listAgentProfileModels: listAgentProfileModelsMock,
}));

import { I18nProvider } from "../i18n/i18n";
import { useAgentProfileModelsCache } from "./use-agent-profile-models-cache";

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

const READY_RESULT = {
  models: [
    {
      modelId: "claude-sonnet-4-6",
      wireModel: "claude-sonnet-4-6",
      displayName: "Sonnet 4.6",
      isDefault: true,
    },
  ],
  isReadOnly: false,
};

describe("useAgentProfileModelsCache", () => {
  beforeEach(() => {
    listAgentProfileModelsMock.mockReset();
  });

  it("并发复用同一 profileId 的在途请求并缓存 ready 结果，forceRefresh 可穿透缓存", async () => {
    let resolveFirst!: (val: typeof READY_RESULT) => void;
    listAgentProfileModelsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );

    const { result } = renderHook(() => useAgentProfileModelsCache(), {
      wrapper,
    });

    expect(result.current.getCachedEntry(null)).toBeUndefined();

    let p1!: Promise<unknown>;
    let p2!: Promise<unknown>;
    act(() => {
      p1 = result.current.ensureProfileModels(10);
      p2 = result.current.ensureProfileModels(10);
    });

    expect(listAgentProfileModelsMock).toHaveBeenCalledTimes(1);
    expect(result.current.getCachedEntry(10)?.status).toBe("loading");

    await act(async () => {
      resolveFirst(READY_RESULT);
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1).toEqual(READY_RESULT);
      expect(r2).toEqual(READY_RESULT);
    });

    expect(result.current.getCachedEntry(10)?.status).toBe("ready");

    await act(async () => {
      const cached = await result.current.ensureProfileModels(10);
      expect(cached).toEqual(READY_RESULT);
    });
    expect(listAgentProfileModelsMock).toHaveBeenCalledTimes(1);

    listAgentProfileModelsMock.mockResolvedValueOnce({
      ...READY_RESULT,
      isReadOnly: true,
    });
    await act(async () => {
      const refreshed = await result.current.ensureProfileModels(10, true);
      expect(refreshed?.isReadOnly).toBe(true);
    });
    expect(listAgentProfileModelsMock).toHaveBeenCalledTimes(2);
  });

  it("请求失败写入 error 状态，卸载后 resolve/reject 静默不更新", async () => {
    listAgentProfileModelsMock.mockRejectedValueOnce(new Error("probe failed"));
    const { result } = renderHook(() => useAgentProfileModelsCache(), {
      wrapper,
    });

    await act(async () => {
      const failed = await result.current.ensureProfileModels(11);
      expect(failed).toBeNull();
    });
    expect(result.current.getCachedEntry(11)?.status).toBe("error");
    expect(result.current.getCachedEntry(11)?.errorMessage).toContain(
      "probe failed",
    );

    let resolveLate!: (val: typeof READY_RESULT) => void;
    listAgentProfileModelsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLate = resolve;
        }),
    );
    const lateHook = renderHook(() => useAgentProfileModelsCache(), {
      wrapper,
    });
    let latePromise!: Promise<unknown>;
    act(() => {
      latePromise = lateHook.result.current.ensureProfileModels(12);
    });
    lateHook.unmount();

    await act(async () => {
      resolveLate(READY_RESULT);
      const val = await latePromise;
      expect(val).toEqual(READY_RESULT);
    });
  });
});
