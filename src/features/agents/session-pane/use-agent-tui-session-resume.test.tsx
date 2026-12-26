import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { clearAgentModelsCacheForTest } from "../composer/agent-models-cache";
import { useAgentTuiSessionResume } from "./use-agent-tui-session-resume";

const commandMocks = vi.hoisted(() => ({
  listAgentModels: vi.fn(),
  readAgentSessionTerminal: vi.fn(),
  resumeAgentSession: vi.fn(),
}));

const resumeHelperSpies = vi.hoisted(() => ({
  shouldAutoResumeTuiSession: vi.fn(),
}));

vi.mock("../agent-session-commands", () => ({
  listAgentModels: commandMocks.listAgentModels,
  readAgentSessionTerminal: commandMocks.readAgentSessionTerminal,
  resumeAgentSession: commandMocks.resumeAgentSession,
}));

vi.mock("./agent-tui-session-resume", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./agent-tui-session-resume")>();
  return {
    ...actual,
    shouldAutoResumeTuiSession: (
      ...args: Parameters<typeof actual.shouldAutoResumeTuiSession>
    ) => {
      resumeHelperSpies.shouldAutoResumeTuiSession(...args);
      return actual.shouldAutoResumeTuiSession(...args);
    },
  };
});

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

function mockProbeReady() {
  commandMocks.listAgentModels.mockResolvedValue({
    models: [],
    isReadOnly: false,
    capabilities: {
      modelTypeLabel: "Codex",
      canShowModel: false,
      supportsModelSwitching: false,
      supportsReasoningEffort: false,
      supportsModes: false,
      supportsTuiResume: true,
    },
  });
  commandMocks.readAgentSessionTerminal.mockResolvedValue({
    sessionId: 101,
    snapshot: "",
    isActive: false,
  });
}

describe("useAgentTuiSessionResume", () => {
  beforeEach(() => {
    clearAgentModelsCacheForTest();
    commandMocks.listAgentModels.mockReset();
    commandMocks.readAgentSessionTerminal.mockReset();
    commandMocks.resumeAgentSession.mockReset();
    resumeHelperSpies.shouldAutoResumeTuiSession.mockReset();
    mockProbeReady();
    commandMocks.resumeAgentSession.mockResolvedValue({
      sessionId: 101,
      threadId: "thread-101",
    });
  });

  it("省略 isArchived 时默认按 false 透传，在 issueStatus=null 且 sessionStatus=closed 时自动调用 resumeAgentSession", async () => {
    renderHook(
      () =>
        useAgentTuiSessionResume({
          projectId: 1,
          sessionId: 101,
          sessionStatus: "closed",
          issueStatus: null,
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(commandMocks.resumeAgentSession).toHaveBeenCalledTimes(1);
    });
    expect(commandMocks.resumeAgentSession).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 101,
    });
    expect(resumeHelperSpies.shouldAutoResumeTuiSession).toHaveBeenCalledWith(
      expect.objectContaining({
        isActive: true,
        isArchived: false,
        issueStatus: null,
        sessionStatus: "closed",
        supportsTuiResume: true,
        isPtyActive: false,
      }),
    );
  });

  it("传入 isArchived=true 且 issueStatus=null、sessionStatus=closed 时拦截自动续接，不调用 resumeAgentSession", async () => {
    const { result } = renderHook(
      () =>
        useAgentTuiSessionResume({
          projectId: 1,
          sessionId: 102,
          sessionStatus: "closed",
          issueStatus: null,
          isArchived: true,
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(resumeHelperSpies.shouldAutoResumeTuiSession).toHaveBeenCalledWith(
        expect.objectContaining({
          isArchived: true,
          issueStatus: null,
          sessionStatus: "closed",
          supportsTuiResume: true,
          isPtyActive: false,
        }),
      );
    });
    expect(commandMocks.resumeAgentSession).not.toHaveBeenCalled();
    expect(result.current.phase).toBe("idle");
  });

  it("传入 isArchived=true 但为 stopped / crashed 或 issueStatus=running 时仍正常自动调用 resumeAgentSession", async () => {
    const cases = [
      {
        sessionId: 201,
        sessionStatus: "stopped" as const,
        issueStatus: null,
      },
      {
        sessionId: 202,
        sessionStatus: "crashed" as const,
        issueStatus: null,
      },
      {
        sessionId: 203,
        sessionStatus: "closed" as const,
        issueStatus: "running" as const,
      },
    ];

    for (const testCase of cases) {
      commandMocks.resumeAgentSession.mockClear();
      const { unmount } = renderHook(
        () =>
          useAgentTuiSessionResume({
            projectId: 1,
            sessionId: testCase.sessionId,
            sessionStatus: testCase.sessionStatus,
            issueStatus: testCase.issueStatus,
            isArchived: true,
          }),
        { wrapper },
      );

      await waitFor(() => {
        expect(commandMocks.resumeAgentSession).toHaveBeenCalledWith({
          projectId: 1,
          sessionId: testCase.sessionId,
        });
      });
      unmount();
    }
  });
});
