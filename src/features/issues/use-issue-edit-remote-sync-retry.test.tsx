import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { CommandError } from "../../shared/commands/command-error";
import { CompletionCancelledError } from "./use-issue-completion-flow";
import {
  extractEditRemoteSyncPromptFromError,
  saveIssueWithRemoteSyncRetry,
  useEditRemoteSyncRetryPrompt,
} from "./use-issue-edit-remote-sync-retry";

const t = ((key: string) => key) as unknown as Parameters<
  typeof extractEditRemoteSyncPromptFromError
>[1];

function makeRemoteUpdateError(
  reason: unknown,
  detail: unknown,
  failedTargets: unknown,
  message = "Failed to update remote issue(s) before saving.",
): CommandError {
  return {
    code: "FORGE_UNAVAILABLE",
    reason: "remoteUpdateFailed",
    message,
    details: [
      {
        "@type": "RemoteUpdate",
        reason,
        detail,
        failedTargets,
      },
    ],
  };
}

describe("extractEditRemoteSyncPromptFromError", () => {
  it("非 CommandError 降级为 unavailable 且 detail 为空", () => {
    expect(extractEditRemoteSyncPromptFromError(new Error("boom"), t)).toEqual({
      reasonMessage: "editRemoteSync.reasons.unavailable",
      detail: "",
      failedTargets: [],
    });
    expect(extractEditRemoteSyncPromptFromError("plain", t)).toEqual({
      reasonMessage: "editRemoteSync.reasons.unavailable",
      detail: "",
      failedTargets: [],
    });
    expect(extractEditRemoteSyncPromptFromError(null, t)).toEqual({
      reasonMessage: "editRemoteSync.reasons.unavailable",
      detail: "",
      failedTargets: [],
    });
  });

  it("缺少 RemoteUpdate detail 时降级为 unavailable 并回填 error.message", () => {
    const withoutDetails: CommandError = {
      code: "FORGE_UNAVAILABLE",
      reason: "remoteUpdateFailed",
      message: "fallback message",
    };
    expect(extractEditRemoteSyncPromptFromError(withoutDetails, t)).toEqual({
      reasonMessage: "editRemoteSync.reasons.unavailable",
      detail: "fallback message",
      failedTargets: [],
    });

    const otherDetail: CommandError = {
      code: "FORGE_UNAVAILABLE",
      reason: "remoteUpdateFailed",
      message: "other detail message",
      details: [{ "@type": "Cause", message: "cause" }],
    };
    expect(extractEditRemoteSyncPromptFromError(otherDetail, t)).toEqual({
      reasonMessage: "editRemoteSync.reasons.unavailable",
      detail: "other detail message",
      failedTargets: [],
    });
  });

  it.each([
    ["unauthenticated", "editRemoteSync.reasons.unauthenticated"],
    ["forbidden", "editRemoteSync.reasons.forbidden"],
    ["offline", "editRemoteSync.reasons.offline"],
    ["rate_limited", "editRemoteSync.reasons.rate_limited"],
    ["cli_missing", "editRemoteSync.reasons.cli_missing"],
    ["not_found", "editRemoteSync.reasons.not_found"],
    ["gone", "editRemoteSync.reasons.gone"],
    ["unavailable", "editRemoteSync.reasons.unavailable"],
  ])("reason %s 精确映射为 %s", (reason, expectedKey) => {
    const error = makeRemoteUpdateError(reason, "GH #1: err", ["GH #1"]);
    expect(extractEditRemoteSyncPromptFromError(error, t)).toEqual({
      reasonMessage: expectedKey,
      detail: "GH #1: err",
      failedTargets: ["GH #1"],
    });
  });

  it("未知 reason、非字符串 reason 与原型链键安全回落 unavailable", () => {
    for (const reason of [
      "something_else",
      "toString",
      "constructor",
      "__proto__",
      { toString: () => "offline" },
      42,
      null,
    ]) {
      const error = makeRemoteUpdateError(reason, "detail text", ["GH #2"]);
      expect(extractEditRemoteSyncPromptFromError(error, t)).toEqual({
        reasonMessage: "editRemoteSync.reasons.unavailable",
        detail: "detail text",
        failedTargets: ["GH #2"],
      });
    }
  });

  it("非字符串 detail 回落空串，非数组或空白/非字符串 failedTargets 被过滤", () => {
    const errorWithBadFields = makeRemoteUpdateError("offline", 123, [
      "GH #10",
      "",
      "   ",
      42,
      null,
      "GL #20",
    ]);
    expect(extractEditRemoteSyncPromptFromError(errorWithBadFields, t)).toEqual(
      {
        reasonMessage: "editRemoteSync.reasons.offline",
        detail: "",
        failedTargets: ["GH #10", "GL #20"],
      },
    );

    const errorWithNonArray = makeRemoteUpdateError(
      "forbidden",
      "denied",
      "GH #10",
    );
    expect(extractEditRemoteSyncPromptFromError(errorWithNonArray, t)).toEqual({
      reasonMessage: "editRemoteSync.reasons.forbidden",
      detail: "denied",
      failedTargets: [],
    });
  });
});

describe("useEditRemoteSyncRetryPrompt", () => {
  it("维护递增 attemptId 并依次 resolve retry / skip / cancel", async () => {
    const { result } = renderHook(() => useEditRemoteSyncRetryPrompt());
    expect(result.current.dialogState).toBeNull();

    const prompt = {
      reasonMessage: "editRemoteSync.reasons.offline",
      detail: "GH #1: offline",
      failedTargets: ["GH #1"],
    };

    let firstPromise!: Promise<string>;
    act(() => {
      firstPromise = result.current.requestDecision(prompt);
    });
    expect(result.current.dialogState).toEqual({
      attemptId: 1,
      ...prompt,
    });
    act(() => {
      result.current.resolveDecision("retry");
    });
    expect(await firstPromise).toBe("retry");
    expect(result.current.dialogState).toBeNull();

    let secondPromise!: Promise<string>;
    act(() => {
      secondPromise = result.current.requestDecision(prompt);
    });
    expect(result.current.dialogState?.attemptId).toBe(2);
    act(() => {
      result.current.resolveDecision("skip");
    });
    expect(await secondPromise).toBe("skip");

    let thirdPromise!: Promise<string>;
    act(() => {
      thirdPromise = result.current.requestDecision(prompt);
    });
    expect(result.current.dialogState?.attemptId).toBe(3);
    act(() => {
      result.current.resolveDecision("cancel");
    });
    expect(await thirdPromise).toBe("cancel");
  });

  it("unmount 时若有挂起 resolver 则显式 resolve 为 cancel", async () => {
    const { result, unmount } = renderHook(() =>
      useEditRemoteSyncRetryPrompt(),
    );

    let pendingPromise!: Promise<string>;
    act(() => {
      pendingPromise = result.current.requestDecision({
        reasonMessage: "editRemoteSync.reasons.offline",
        detail: "GH #9: offline",
        failedTargets: ["GH #9"],
      });
    });

    unmount();
    expect(await pendingPromise).toBe("cancel");
  });

  it("无挂起 resolver 时调用 resolveDecision 安全忽略不抛错", () => {
    const { result } = renderHook(() => useEditRemoteSyncRetryPrompt());

    expect(() => {
      act(() => {
        result.current.resolveDecision("cancel");
      });
    }).not.toThrow();
    expect(result.current.dialogState).toBeNull();
  });
});

describe("saveIssueWithRemoteSyncRetry", () => {
  it("首次以 skipRemoteSync=false 调用，成功时直接返回且不弹窗", async () => {
    const save = vi.fn().mockResolvedValue({ id: 7 });
    const requestDecision = vi.fn();

    const result = await saveIssueWithRemoteSyncRetry({
      save,
      requestDecision,
      t,
    });

    expect(result).toEqual({ id: 7 });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(false);
    expect(requestDecision).not.toHaveBeenCalled();
  });

  it("非 remoteUpdateFailed 错误（普通 Error 与其他 reason）原样抛出且不弹窗", async () => {
    const plainError = new Error("network down");
    const requestDecision = vi.fn();

    await expect(
      saveIssueWithRemoteSyncRetry({
        save: vi.fn().mockRejectedValue(plainError),
        requestDecision,
        t,
      }),
    ).rejects.toBe(plainError);

    const otherReasonError: CommandError = {
      code: "FORGE_UNAVAILABLE",
      reason: "remoteCloseFailed",
      message: "close failed",
    };
    await expect(
      saveIssueWithRemoteSyncRetry({
        save: vi.fn().mockRejectedValue(otherReasonError),
        requestDecision,
        t,
      }),
    ).rejects.toBe(otherReasonError);

    const spoofedError = { reason: "remoteUpdateFailed" };
    await expect(
      saveIssueWithRemoteSyncRetry({
        save: vi.fn().mockRejectedValue(spoofedError),
        requestDecision,
        t,
      }),
    ).rejects.toBe(spoofedError);

    expect(requestDecision).not.toHaveBeenCalled();
  });

  it("retry 保持 skipRemoteSync=false 重试，skip 传 skipRemoteSync=true 保存本地", async () => {
    const save = vi
      .fn()
      .mockRejectedValueOnce(
        makeRemoteUpdateError("offline", "GH #1: offline", ["GH #1"]),
      )
      .mockRejectedValueOnce(
        makeRemoteUpdateError("forbidden", "GH #2: forbidden", ["GH #2"]),
      )
      .mockResolvedValueOnce({ id: 42, saved: true });
    const requestDecision = vi
      .fn()
      .mockResolvedValueOnce("retry")
      .mockResolvedValueOnce("skip");

    const result = await saveIssueWithRemoteSyncRetry({
      save,
      requestDecision,
      t,
    });

    expect(result).toEqual({ id: 42, saved: true });
    expect(save).toHaveBeenNthCalledWith(1, false);
    expect(save).toHaveBeenNthCalledWith(2, false);
    expect(save).toHaveBeenNthCalledWith(3, true);
    expect(requestDecision).toHaveBeenNthCalledWith(1, {
      reasonMessage: "editRemoteSync.reasons.offline",
      detail: "GH #1: offline",
      failedTargets: ["GH #1"],
    });
    expect(requestDecision).toHaveBeenNthCalledWith(2, {
      reasonMessage: "editRemoteSync.reasons.forbidden",
      detail: "GH #2: forbidden",
      failedTargets: ["GH #2"],
    });
  });

  it("用户选择 cancel 时抛出 CompletionCancelledError 且不再重试", async () => {
    const save = vi
      .fn()
      .mockRejectedValueOnce(
        makeRemoteUpdateError("rate_limited", "GH #5: limited", ["GH #5"]),
      );
    const requestDecision = vi.fn().mockResolvedValueOnce("cancel");

    await expect(
      saveIssueWithRemoteSyncRetry({
        save,
        requestDecision,
        t,
      }),
    ).rejects.toBeInstanceOf(CompletionCancelledError);

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(false);
    expect(requestDecision).toHaveBeenCalledTimes(1);
  });
});
