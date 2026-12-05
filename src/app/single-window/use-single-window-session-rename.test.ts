import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode, type SetStateAction } from "react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  updateAgentSessionTitle,
  type AgentSessionListItem,
} from "../../features/agents/agent-session-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { makeAgentSession } from "../../test/agent-session-fixture";
import { makeStandaloneSession } from "./single-window-test-fixtures";
import { useSingleWindowSessionRename } from "./use-single-window-session-rename";

vi.mock("../../features/agents/agent-session-commands", () => ({
  updateAgentSessionTitle: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
  },
}));

const updateAgentSessionTitleMock = vi.mocked(updateAgentSessionTitle);
const toastErrorMock = vi.mocked(toast.error);

function wrapper({ children }: { children: ReactNode }) {
  return createElement(I18nProvider, { fixedLocale: "zh", children });
}

describe("useSingleWindowSessionRename", () => {
  beforeEach(() => {
    updateAgentSessionTitleMock.mockReset();
    toastErrorMock.mockReset();
  });

  it("独立 Session 改名时去除首尾空白、调用 updateAgentSessionTitle、更新列表并刷新", async () => {
    let sessions: AgentSessionListItem[] = [
      makeStandaloneSession({
        sessionId: 101,
        projectId: 1,
        projectName: "redwhisk",
        title: "旧标题",
        lastActiveAt: 1000,
      }),
      makeStandaloneSession({
        sessionId: 102,
        projectId: 1,
        projectName: "redwhisk",
        title: "其他会话",
        lastActiveAt: 900,
      }),
    ];
    const setAllSessions = vi.fn(
      (updater: SetStateAction<AgentSessionListItem[]>) => {
        sessions = typeof updater === "function" ? updater(sessions) : updater;
      },
    );
    const refreshSessions = vi.fn().mockResolvedValue(sessions);

    updateAgentSessionTitleMock.mockResolvedValueOnce({
      sessionId: 101,
      title: "新独立标题",
    });

    const { result } = renderHook(
      () =>
        useSingleWindowSessionRename({
          allSessions: sessions,
          setAllSessions,
          refreshSessions,
        }),
      { wrapper },
    );

    await act(async () => {
      await result.current(101, "  新独立标题  ");
    });

    expect(updateAgentSessionTitleMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 101,
      title: "新独立标题",
    });
    expect(setAllSessions).toHaveBeenCalledTimes(1);
    expect(sessions[0].title).toBe("新独立标题");
    expect(sessions[0].lastActiveAt).toBe(1001);
    expect(sessions[1].title).toBe("其他会话");
    expect(refreshSessions).toHaveBeenCalledTimes(1);
  });

  it("对不存在的会话、空白标题以及关联 Issue 的会话（issueId !== null）直接返回且不调用更新命令", async () => {
    const sessions: AgentSessionListItem[] = [
      makeStandaloneSession({
        sessionId: 101,
        projectId: 1,
        projectName: "redwhisk",
        title: "独立会话",
      }),
      makeAgentSession({
        sessionId: 202,
        projectId: 2,
        projectName: "acme-api",
        issueId: 18,
        issueTitle: "关联 Issue 会话",
        issueStatus: "running",
        status: "running",
      }),
    ];
    const setAllSessions = vi.fn();
    const refreshSessions = vi.fn().mockResolvedValue(sessions);

    const { result } = renderHook(
      () =>
        useSingleWindowSessionRename({
          allSessions: sessions,
          setAllSessions,
          refreshSessions,
        }),
      { wrapper },
    );

    await act(async () => {
      await result.current(999, "有效标题");
      await result.current(101, "   ");
      await result.current(202, "不可改名的标题");
    });

    expect(updateAgentSessionTitleMock).not.toHaveBeenCalled();
    expect(setAllSessions).not.toHaveBeenCalled();
    expect(refreshSessions).not.toHaveBeenCalled();
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it("updateAgentSessionTitle 失败时通过 toast.error 提示并向上抛出错误", async () => {
    const sessions: AgentSessionListItem[] = [
      makeStandaloneSession({
        sessionId: 101,
        projectId: 1,
        projectName: "redwhisk",
        title: "独立会话",
      }),
    ];
    const setAllSessions = vi.fn();
    const refreshSessions = vi.fn().mockResolvedValue(sessions);
    const error = new Error("保存标题失败");

    updateAgentSessionTitleMock.mockRejectedValueOnce(error);

    const { result } = renderHook(
      () =>
        useSingleWindowSessionRename({
          allSessions: sessions,
          setAllSessions,
          refreshSessions,
        }),
      { wrapper },
    );

    await expect(
      act(async () => {
        await result.current(101, "待保存标题");
      }),
    ).rejects.toThrow("保存标题失败");

    expect(toastErrorMock).toHaveBeenCalledWith("保存标题失败");
    expect(setAllSessions).not.toHaveBeenCalled();
    expect(refreshSessions).not.toHaveBeenCalled();
  });
});
