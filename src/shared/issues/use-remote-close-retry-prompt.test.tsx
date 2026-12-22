import { act, renderHook } from "@testing-library/react";
import type { TFunction } from "i18next";
import { describe, expect, it, vi } from "vitest";

import type { CommandError } from "../commands/command-error";
import {
  advanceIssueStatusWithRemoteCloseRetry,
  extractRemoteCloseRetryPromptFromError,
  extractRemoteCloseRetryPromptFromFlowResult,
  useRemoteCloseRetryPrompt,
} from "./use-remote-close-retry-prompt";

const REASON_LABELS: Record<string, string> = {
  "completionRemoteClose.reasons.unauthenticated": "msg:unauthenticated",
  "completionRemoteClose.reasons.forbidden": "msg:forbidden",
  "completionRemoteClose.reasons.offline": "msg:offline",
  "completionRemoteClose.reasons.rate_limited": "msg:rate_limited",
  "completionRemoteClose.reasons.cli_missing": "msg:cli_missing",
  "completionRemoteClose.reasons.not_found": "msg:not_found",
  "completionRemoteClose.reasons.gone": "msg:gone",
  "completionRemoteClose.reasons.unavailable": "msg:unavailable",
};

const fakeT = ((key: string) =>
  REASON_LABELS[key] ?? key) as unknown as TFunction;

function remoteCloseError(
  reason = "offline",
  detail = "owner/repo#1: offline",
  failedTargets: unknown = ["owner/repo#1"],
): CommandError {
  return {
    code: "FORGE_UNAVAILABLE",
    reason: "remoteCloseFailed",
    message: "Failed to close remote issue(s) before completion.",
    details: [
      {
        "@type": "RemoteClose",
        reason,
        detail,
        failedTargets,
      },
      {
        "@type": "Cause",
        message: detail,
      },
    ],
  };
}

describe("useRemoteCloseRetryPrompt", () => {
  it("递增 attemptId 并按 retry/skip 解析并清空 dialogState", async () => {
    const { result } = renderHook(() => useRemoteCloseRetryPrompt());
    expect(result.current.dialogState).toBeNull();

    let firstPromise!: Promise<"retry" | "skip">;
    act(() => {
      firstPromise = result.current.requestDecision({
        reasonMessage: "msg:offline",
        detail: "d1",
        failedTargets: ["a#1"],
      });
    });

    expect(result.current.dialogState).toEqual({
      attemptId: 1,
      reasonMessage: "msg:offline",
      detail: "d1",
      failedTargets: ["a#1"],
    });

    act(() => {
      result.current.resolveDecision("retry");
    });

    await expect(firstPromise).resolves.toBe("retry");
    expect(result.current.dialogState).toBeNull();

    let secondPromise!: Promise<"retry" | "skip">;
    act(() => {
      secondPromise = result.current.requestDecision({
        reasonMessage: "msg:forbidden",
        detail: "d2",
        failedTargets: ["a#2"],
      });
    });

    expect(result.current.dialogState?.attemptId).toBe(2);

    act(() => {
      result.current.resolveDecision("skip");
    });

    await expect(secondPromise).resolves.toBe("skip");
    expect(result.current.dialogState).toBeNull();
  });

  it("重复调用 requestDecision 时仅保留最新 resolver，卸载后 resolve 不再触发旧 promise", async () => {
    const { result, unmount } = renderHook(() => useRemoteCloseRetryPrompt());
    const onFirstSettled = vi.fn();
    const onSecondSettled = vi.fn();

    act(() => {
      void result.current
        .requestDecision({
          reasonMessage: "r1",
          detail: "d1",
          failedTargets: [],
        })
        .then(onFirstSettled);
      void result.current
        .requestDecision({
          reasonMessage: "r2",
          detail: "d2",
          failedTargets: ["a#2"],
        })
        .then(onSecondSettled);
    });

    expect(result.current.dialogState?.attemptId).toBe(2);
    unmount();

    act(() => {
      result.current.resolveDecision("retry");
    });

    await Promise.resolve();
    expect(onFirstSettled).not.toHaveBeenCalled();
    expect(onSecondSettled).not.toHaveBeenCalled();
  });
});

describe("extractRemoteCloseRetryPromptFromError", () => {
  it.each([
    "unauthenticated",
    "forbidden",
    "offline",
    "rate_limited",
    "cli_missing",
    "not_found",
    "gone",
    "unavailable",
  ])("映射规范 reason=%s", (reason) => {
    const payload = extractRemoteCloseRetryPromptFromError(
      remoteCloseError(reason, `detail:${reason}`, ["owner/repo#7"]),
      fakeT,
    );
    expect(payload).toEqual({
      reasonMessage: `msg:${reason}`,
      detail: `detail:${reason}`,
      failedTargets: ["owner/repo#7"],
    });
  });

  it("未知 reason、非字符串 detail 与脏 failedTargets 安全回落", () => {
    const error: CommandError = {
      code: "FORGE_UNAVAILABLE",
      reason: "remoteCloseFailed",
      message: "fallback message",
      details: [
        {
          "@type": "RemoteClose",
          reason: "mystery_code",
          detail: 123,
          failedTargets: ["valid#1", "   ", 42],
        },
      ],
    };

    expect(extractRemoteCloseRetryPromptFromError(error, fakeT)).toEqual({
      reasonMessage: "msg:unavailable",
      detail: "",
      failedTargets: ["valid#1"],
    });

    const nonArrayTargetsError: CommandError = {
      code: "FORGE_UNAVAILABLE",
      reason: "remoteCloseFailed",
      message: "fallback message",
      details: [
        {
          "@type": "RemoteClose",
          reason: 999,
          detail: "err detail",
          failedTargets: "bad",
        },
      ],
    };

    expect(
      extractRemoteCloseRetryPromptFromError(nonArrayTargetsError, fakeT),
    ).toEqual({
      reasonMessage: "msg:unavailable",
      detail: "err detail",
      failedTargets: [],
    });

    expect(
      extractRemoteCloseRetryPromptFromError(
        remoteCloseError("toString", "proto key", ["owner/repo#8"]),
        fakeT,
      ),
    ).toEqual({
      reasonMessage: "msg:unavailable",
      detail: "proto key",
      failedTargets: ["owner/repo#8"],
    });

    const coercibleReasonError: CommandError = {
      code: "FORGE_UNAVAILABLE",
      reason: "remoteCloseFailed",
      message: "fallback message",
      details: [
        {
          "@type": "RemoteClose",
          reason: { toString: () => "offline" },
          detail: "coerced key",
          failedTargets: ["owner/repo#9"],
        },
      ],
    };

    expect(
      extractRemoteCloseRetryPromptFromError(coercibleReasonError, fakeT),
    ).toEqual({
      reasonMessage: "msg:unavailable",
      detail: "coerced key",
      failedTargets: ["owner/repo#9"],
    });
  });

  it("缺失 RemoteClose detail 的 CommandError 与普通 Error 正确回落", () => {
    const commandError: CommandError = {
      code: "FORGE_UNAVAILABLE",
      reason: "remoteCloseFailed",
      message: "cmd message",
      details: [{ "@type": "Cause", message: "cause only" }],
    };
    expect(extractRemoteCloseRetryPromptFromError(commandError, fakeT)).toEqual(
      {
        reasonMessage: "msg:unavailable",
        detail: "cmd message",
        failedTargets: [],
      },
    );

    expect(
      extractRemoteCloseRetryPromptFromError(new Error("boom"), fakeT),
    ).toEqual({
      reasonMessage: "msg:unavailable",
      detail: "",
      failedTargets: [],
    });
  });
});

describe("extractRemoteCloseRetryPromptFromFlowResult", () => {
  it("优先读取 remoteCloseError，detail 空白或缺失 remoteCloseError 时回退 result.message", () => {
    expect(
      extractRemoteCloseRetryPromptFromFlowResult(
        {
          message: "flow msg",
          remoteCloseError: {
            reason: "rate_limited",
            detail: "owner/repo#9: rate_limited",
            failedTargets: ["owner/repo#9"],
          },
        },
        fakeT,
      ),
    ).toEqual({
      reasonMessage: "msg:rate_limited",
      detail: "owner/repo#9: rate_limited",
      failedTargets: ["owner/repo#9"],
    });

    expect(
      extractRemoteCloseRetryPromptFromFlowResult(
        {
          message: "flow msg fallback",
          remoteCloseError: {
            reason: "gone",
            detail: "   ",
            failedTargets: ["owner/repo#10"],
          },
        },
        fakeT,
      ),
    ).toEqual({
      reasonMessage: "msg:gone",
      detail: "flow msg fallback",
      failedTargets: ["owner/repo#10"],
    });

    expect(
      extractRemoteCloseRetryPromptFromFlowResult(
        { message: "missing info", remoteCloseError: null },
        fakeT,
      ),
    ).toEqual({
      reasonMessage: "msg:unavailable",
      detail: "missing info",
      failedTargets: [],
    });

    expect(
      extractRemoteCloseRetryPromptFromFlowResult(
        {
          message: "promptRemoteCloseRetry",
          remoteCloseError: {
            reason: "offline",
            detail: "promptRemoteCloseRetry",
            failedTargets: ["owner/repo#11", "  "],
          },
        },
        fakeT,
      ),
    ).toEqual({
      reasonMessage: "msg:offline",
      detail: "",
      failedTargets: ["owner/repo#11"],
    });

    expect(
      extractRemoteCloseRetryPromptFromFlowResult(
        { message: "promptRemoteCloseRetry", remoteCloseError: null },
        fakeT,
      ),
    ).toEqual({
      reasonMessage: "msg:unavailable",
      detail: "",
      failedTargets: [],
    });
  });
});

describe("advanceIssueStatusWithRemoteCloseRetry", () => {
  it("首轮成功时不传 skipRemoteClose 并按 true -> false 切换 loading", async () => {
    const events: string[] = [];
    const advance = vi.fn(
      async (_input: {
        projectId: number;
        issueId: number;
        targetStatus: "completed";
        skipRemoteClose?: boolean;
      }) => {
        events.push("advance");
        return { id: 1, status: "completed" };
      },
    );
    const requestRemoteCloseRetry = vi.fn();
    const onLoadingChange = vi.fn((loading: boolean) => {
      events.push(`loading:${String(loading)}`);
    });

    const result = await advanceIssueStatusWithRemoteCloseRetry({
      projectId: 10,
      issueId: 20,
      targetStatus: "completed",
      advance,
      requestRemoteCloseRetry,
      t: fakeT,
      onLoadingChange,
    });

    expect(result).toEqual({ id: 1, status: "completed" });
    expect(advance).toHaveBeenCalledTimes(1);
    expect(advance).toHaveBeenCalledWith({
      projectId: 10,
      issueId: 20,
      targetStatus: "completed",
    });
    expect("skipRemoteClose" in advance.mock.calls[0][0]).toBe(false);
    expect(requestRemoteCloseRetry).not.toHaveBeenCalled();
    expect(events).toEqual(["loading:true", "advance", "loading:false"]);
  });

  it("命中 remoteCloseFailed 时先关 loading，retry 继续不传 skipRemoteClose，skip 传 skipRemoteClose=true", async () => {
    const events: string[] = [];
    const advance = vi
      .fn()
      .mockRejectedValueOnce(
        remoteCloseError("offline", "owner/repo#1: offline", ["owner/repo#1"]),
      )
      .mockRejectedValueOnce(
        remoteCloseError("forbidden", "owner/repo#2: forbidden", [
          "owner/repo#2",
        ]),
      )
      .mockResolvedValueOnce({ id: 2, status: "completed" });
    const requestRemoteCloseRetry = vi.fn(async () => {
      events.push(`prompt:${requestRemoteCloseRetry.mock.calls.length}`);
      return requestRemoteCloseRetry.mock.calls.length === 1 ? "retry" : "skip";
    });
    const onLoadingChange = vi.fn((loading: boolean) => {
      events.push(`loading:${String(loading)}`);
    });

    const result = await advanceIssueStatusWithRemoteCloseRetry({
      projectId: 1,
      issueId: 2,
      targetStatus: "completed",
      advance,
      requestRemoteCloseRetry,
      t: fakeT,
      onLoadingChange,
    });

    expect(result).toEqual({ id: 2, status: "completed" });
    expect(advance).toHaveBeenCalledTimes(3);
    expect("skipRemoteClose" in advance.mock.calls[0][0]).toBe(false);
    expect("skipRemoteClose" in advance.mock.calls[1][0]).toBe(false);
    expect(advance.mock.calls[2][0]).toEqual({
      projectId: 1,
      issueId: 2,
      targetStatus: "completed",
      skipRemoteClose: true,
    });
    expect(requestRemoteCloseRetry).toHaveBeenNthCalledWith(1, {
      reasonMessage: "msg:offline",
      detail: "owner/repo#1: offline",
      failedTargets: ["owner/repo#1"],
    });
    expect(requestRemoteCloseRetry).toHaveBeenNthCalledWith(2, {
      reasonMessage: "msg:forbidden",
      detail: "owner/repo#2: forbidden",
      failedTargets: ["owner/repo#2"],
    });
    expect(events).toEqual([
      "loading:true",
      "loading:false",
      "prompt:1",
      "loading:true",
      "loading:false",
      "prompt:2",
      "loading:true",
      "loading:false",
    ]);
  });

  it("非 remoteCloseFailed 错误原样抛出且不弹出重试窗口", async () => {
    const otherCommandError: CommandError = {
      code: "FORGE_UNAVAILABLE",
      reason: "otherReason",
      message: "other error",
    };
    const requestRemoteCloseRetry = vi.fn();
    const onLoadingChange = vi.fn();

    await expect(
      advanceIssueStatusWithRemoteCloseRetry({
        projectId: 1,
        issueId: 2,
        targetStatus: "completed",
        advance: vi.fn().mockRejectedValueOnce(otherCommandError),
        requestRemoteCloseRetry,
        t: fakeT,
        onLoadingChange,
      }),
    ).rejects.toBe(otherCommandError);

    expect(requestRemoteCloseRetry).not.toHaveBeenCalled();
    expect(onLoadingChange).toHaveBeenLastCalledWith(false);

    const plainError = new Error("network boom");
    await expect(
      advanceIssueStatusWithRemoteCloseRetry({
        projectId: 1,
        issueId: 2,
        targetStatus: "completed",
        advance: vi.fn().mockRejectedValueOnce(plainError),
        requestRemoteCloseRetry,
        t: fakeT,
      }),
    ).rejects.toBe(plainError);
    expect(requestRemoteCloseRetry).not.toHaveBeenCalled();

    const fakeReasonError = Object.assign(new Error("fake"), {
      reason: "remoteCloseFailed",
    });
    await expect(
      advanceIssueStatusWithRemoteCloseRetry({
        projectId: 1,
        issueId: 2,
        targetStatus: "completed",
        advance: vi.fn().mockRejectedValueOnce(fakeReasonError),
        requestRemoteCloseRetry,
        t: fakeT,
      }),
    ).rejects.toBe(fakeReasonError);
    expect(requestRemoteCloseRetry).not.toHaveBeenCalled();
  });
});
