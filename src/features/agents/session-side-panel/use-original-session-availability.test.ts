import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AgentSessionListItem,
  OriginalSessionUnavailableReason,
} from "../agent-session-commands";
import {
  getOriginalSessionAvailability,
  type OriginalSessionAvailabilityResponse,
} from "../original-session-commands";
import { useOriginalSessionAvailability } from "./use-original-session-availability";

vi.mock("../original-session-commands", () => ({
  getOriginalSessionAvailability: vi.fn(),
}));

const mockedProbe = vi.mocked(getOriginalSessionAvailability);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSession(
  overrides: Partial<AgentSessionListItem> = {},
): AgentSessionListItem {
  return {
    sessionId: 1,
    number: 1,
    projectId: 10,
    projectName: "Demo",
    issueId: 100,
    issueNumber: 1,
    issueTitle: "Done",
    issueStatus: "completed",
    issueSource: "local",
    issueExternalProvider: null,
    agentProfileId: 1,
    agentProfileName: "Codex",
    canCompleteClean: false,
    canCompleteAgentCommit: false,
    title: "Session",
    agentType: "codex",
    displayMode: "json",
    status: "closed",
    attention: "none",
    isTurnRunning: false,
    workspaceMode: "worktree",
    workingDir: "/tmp/ws",
    workspacePath: "/tmp/ws",
    originBranch: "main",
    targetBranch: "main",
    workspaceBranch: "feat/1",
    worktreeOwner: "redwhisk",
    logPath: "/tmp/log.jsonl",
    runtimeLogPath: null,
    latestOutput: null,
    workflowSkillName: null,
    lastActiveAt: 1,
    startedAt: 1,
    closedAt: 2,
    processingMs: 0,
    lastOutputAt: null,
    startupModel: null,
    tokenInput: null,
    tokenOutput: null,
    tokenCache: null,
    providerSessionId: "provider-1",
    originalSessionUnavailableReason: null,
    sessionKind: "single_execution",
    parentSessionId: null,
    workflowRunNodeId: null,
    ...overrides,
  };
}

describe("useOriginalSessionAvailability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does not invoke IPC when session is null, not completed, or already blocked by DB reason", () => {
    const nullHook = renderHook(() =>
      useOriginalSessionAvailability({
        projectId: 10,
        session: null,
        isCompletedSession: true,
      }),
    );
    expect(nullHook.result.current).toBeNull();

    const activeHook = renderHook(() =>
      useOriginalSessionAvailability({
        projectId: 10,
        session: makeSession({
          issueStatus: "running",
          status: "running",
          originalSessionUnavailableReason: "missing_session_id",
        }),
        isCompletedSession: false,
      }),
    );
    expect(activeHook.result.current).toBeNull();

    const dbBlockedHook = renderHook(() =>
      useOriginalSessionAvailability({
        projectId: 10,
        session: makeSession({
          originalSessionUnavailableReason: "missing_session_id",
        }),
        isCompletedSession: true,
      }),
    );
    expect(dbBlockedHook.result.current).toBe("missing_session_id");
    expect(mockedProbe).not.toHaveBeenCalled();
  });

  it("probes availability when completed and DB reason is null, and degrades errors to null", async () => {
    mockedProbe.mockResolvedValueOnce({
      sessionId: 1,
      unavailableReason: "project_dir_missing",
    });

    const { result, rerender } = renderHook(
      ({ session }: { session: AgentSessionListItem }) =>
        useOriginalSessionAvailability({
          projectId: 10,
          session,
          isCompletedSession: true,
        }),
      { initialProps: { session: makeSession({ sessionId: 1 }) } },
    );

    expect(mockedProbe).toHaveBeenCalledWith({ projectId: 10, sessionId: 1 });
    await waitFor(() => {
      expect(result.current).toBe("project_dir_missing");
    });

    mockedProbe.mockRejectedValueOnce(new Error("boom"));
    rerender({ session: makeSession({ sessionId: 2 }) });

    await waitFor(() => {
      expect(mockedProbe).toHaveBeenCalledWith({ projectId: 10, sessionId: 2 });
      expect(result.current).toBeNull();
    });
  });

  it("handles A -> B -> A and A -> B(pending) -> A races for both resolve and reject", async () => {
    const a1 = deferred<OriginalSessionAvailabilityResponse>();
    const b1 = deferred<OriginalSessionAvailabilityResponse>();
    const a2 = deferred<OriginalSessionAvailabilityResponse>();
    mockedProbe
      .mockReturnValueOnce(a1.promise)
      .mockReturnValueOnce(b1.promise)
      .mockReturnValueOnce(a2.promise);

    const sessionA = makeSession({ sessionId: 1 });
    const sessionB = makeSession({ sessionId: 2 });

    const { result, rerender } = renderHook(
      ({ session }: { session: AgentSessionListItem }) =>
        useOriginalSessionAvailability({
          projectId: 10,
          session,
          isCompletedSession: true,
        }),
      { initialProps: { session: sessionA } },
    );

    rerender({ session: sessionB });
    rerender({ session: sessionA });

    await act(async () => {
      b1.resolve({
        sessionId: 2,
        unavailableReason:
          "workspace_missing_unsupported_agent" as OriginalSessionUnavailableReason,
      });
      a1.resolve({
        sessionId: 1,
        unavailableReason: "project_dir_missing",
      });
      await Promise.resolve();
    });
    expect(result.current).toBeNull();

    await act(async () => {
      a2.resolve({
        sessionId: 1,
        unavailableReason: "project_dir_missing",
      });
      await Promise.resolve();
    });
    expect(result.current).toBe("project_dir_missing");

    // Verify stale rejection does not overwrite current session state.
    const c1 = deferred<OriginalSessionAvailabilityResponse>();
    const d1 = deferred<OriginalSessionAvailabilityResponse>();
    mockedProbe.mockReturnValueOnce(c1.promise).mockReturnValueOnce(d1.promise);
    rerender({ session: makeSession({ sessionId: 3 }) });
    rerender({ session: makeSession({ sessionId: 4 }) });

    await act(async () => {
      d1.resolve({
        sessionId: 4,
        unavailableReason: "project_dir_missing",
      });
      await Promise.resolve();
    });
    expect(result.current).toBe("project_dir_missing");

    await act(async () => {
      c1.reject(new Error("stale error"));
      await Promise.resolve();
    });
    expect(result.current).toBe("project_dir_missing");
  });

  it("ignores late resolution and rejection after unmount", async () => {
    const pendingResolve = deferred<OriginalSessionAvailabilityResponse>();
    mockedProbe.mockReturnValueOnce(pendingResolve.promise);

    const first = renderHook(() =>
      useOriginalSessionAvailability({
        projectId: 10,
        session: makeSession({ sessionId: 9 }),
        isCompletedSession: true,
      }),
    );
    first.unmount();
    await act(async () => {
      pendingResolve.resolve({
        sessionId: 9,
        unavailableReason: "project_dir_missing",
      });
      await Promise.resolve();
    });

    const pendingReject = deferred<OriginalSessionAvailabilityResponse>();
    mockedProbe.mockReturnValueOnce(pendingReject.promise);
    const second = renderHook(() =>
      useOriginalSessionAvailability({
        projectId: 10,
        session: makeSession({ sessionId: 10 }),
        isCompletedSession: true,
      }),
    );
    second.unmount();
    await act(async () => {
      pendingReject.reject(new Error("after unmount"));
      await Promise.resolve();
    });
    expect(mockedProbe).toHaveBeenCalledTimes(2);
  });
});
