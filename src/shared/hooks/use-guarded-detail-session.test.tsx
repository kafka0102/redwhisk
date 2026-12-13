import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/i18n";
import { useGuardedDetailSession } from "./use-guarded-detail-session";

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

describe("useGuardedDetailSession", () => {
  it("同代际未卸载时正常管理 pending 与 errorMessage 状态", async () => {
    const { result } = renderHook(() => useGuardedDetailSession(), { wrapper });
    const startEpoch = result.current.detailSessionEpochRef.current;
    expect(result.current.isCurrentSession(startEpoch)).toBe(true);

    const setPending = vi.fn();
    const setError = vi.fn();

    await act(async () => {
      await result.current.runGuardedPendingAction(
        setPending,
        setError,
        async (epoch) => {
          expect(result.current.isCurrentSession(epoch)).toBe(true);
        },
      );
    });
    expect(setPending.mock.calls).toEqual([[true], [false]]);
    expect(setError.mock.calls).toEqual([[null]]);

    await act(async () => {
      await result.current.runGuardedPendingAction(
        setPending,
        setError,
        async () => {
          throw new Error("save failed");
        },
      );
    });
    expect(setPending.mock.calls.slice(2)).toEqual([[true], [false]]);
    expect(setError.mock.calls[1]).toEqual([null]);
    expect(setError.mock.calls[2]?.[0]).toContain("save failed");
  });

  it("invalidateSession 与卸载会拦截过期异常回写", async () => {
    const { result, unmount } = renderHook(() => useGuardedDetailSession(), {
      wrapper,
    });
    let rejectReq1!: (e: Error) => void;
    let rejectReq2!: (e: Error) => void;

    const setPending = vi.fn();
    const setError = vi.fn();

    let p1!: Promise<void>;
    let p2!: Promise<void>;
    act(() => {
      p1 = result.current.runGuardedPendingAction(
        setPending,
        setError,
        () =>
          new Promise((_, reject) => {
            rejectReq1 = reject;
          }),
      );
      p2 = result.current.runGuardedPendingAction(
        setPending,
        setError,
        () =>
          new Promise((_, reject) => {
            rejectReq2 = reject;
          }),
      );
    });

    const epochBefore = result.current.detailSessionEpochRef.current;
    act(() => {
      result.current.invalidateSession();
    });
    expect(result.current.isCurrentSession(epochBefore)).toBe(false);

    await act(async () => {
      rejectReq1(new Error("stale err"));
      await p1;
    });
    expect(setError.mock.calls).toEqual([[null], [null]]);
    expect(setPending).toHaveBeenLastCalledWith(false);

    const pendingCountBeforeUnmount = setPending.mock.calls.length;
    unmount();
    await act(async () => {
      rejectReq2(new Error("after unmount"));
      await p2;
    });
    expect(setError.mock.calls).toEqual([[null], [null]]);
    expect(setPending.mock.calls).toHaveLength(pendingCountBeforeUnmount);
  });
});
