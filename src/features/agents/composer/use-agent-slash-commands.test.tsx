import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentType } from "../../../shared/agents/agent-type";
import type {
  ListAgentSlashCommandsResponse,
  AgentSlashCommand,
} from "../agent-slash-commands";
import type { AgentStreamEventEnvelope } from "../agent-stream-types";
import { clearAgentSlashCommandsCacheForTest } from "./agent-slash-commands-cache";
import { useAgentSlashCommands } from "./use-agent-slash-commands";

const mockListAgentSlashCommands = vi.fn();
const mockStreamUnlisten = vi.fn();
let capturedStreamHandler:
  | ((envelope: AgentStreamEventEnvelope) => void)
  | null = null;
const mockSubscribeAgentSessionStream = vi.fn(
  async (handler: (envelope: AgentStreamEventEnvelope) => void) => {
    capturedStreamHandler = handler;
    return () => {
      capturedStreamHandler = null;
      mockStreamUnlisten();
    };
  },
);

vi.mock("../agent-slash-commands", () => ({
  listAgentSlashCommands: (...args: unknown[]) =>
    mockListAgentSlashCommands(...args),
}));

vi.mock("../message-stream/agent-stream-events", () => ({
  subscribeAgentSessionStream: (
    handler: (envelope: AgentStreamEventEnvelope) => void,
  ) => mockSubscribeAgentSessionStream(handler),
}));

function makeCommand(name: string): AgentSlashCommand {
  return {
    name,
    description: `${name} command`,
    inputHint: null,
    source: "built_in",
  };
}

function makeEnvelope(
  sessionId: number,
  event: AgentStreamEventEnvelope["event"],
): AgentStreamEventEnvelope {
  return {
    projectId: 1,
    sessionId,
    seq: 1,
    epoch: "epoch-1",
    event,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useAgentSlashCommands", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearAgentSlashCommandsCacheForTest();
    capturedStreamHandler = null;
  });

  it("skips IPC and stream subscription when enabled is false or required identifiers are absent", () => {
    const disabled = renderHook(() =>
      useAgentSlashCommands({
        projectId: 1,
        sessionId: 10,
        agentProfileId: 2,
        agentType: "codex",
        workspacePath: "/repo",
        enabled: false,
      }),
    );

    expect(mockListAgentSlashCommands).not.toHaveBeenCalled();
    expect(mockSubscribeAgentSessionStream).not.toHaveBeenCalled();
    expect(disabled.result.current.commands).toEqual([]);
    expect(disabled.result.current.isLoading).toBe(false);

    const missingProject = renderHook(() =>
      useAgentSlashCommands({
        projectId: null,
        sessionId: 10,
        agentType: "codex",
      }),
    );
    expect(mockListAgentSlashCommands).not.toHaveBeenCalled();
    expect(missingProject.result.current.commands).toEqual([]);

    const missingTarget = renderHook(() =>
      useAgentSlashCommands({
        projectId: 1,
        sessionId: null,
        agentProfileId: null,
        agentType: "codex",
      }),
    );
    expect(mockListAgentSlashCommands).not.toHaveBeenCalled();
    expect(missingTarget.result.current.commands).toEqual([]);
  });

  it("loads commands by default when enabled is omitted and replaces commands only for matching sessionId available_commands_updated events", async () => {
    mockListAgentSlashCommands.mockResolvedValueOnce({
      commands: [makeCommand("compact")],
      availability: "pending_connection",
    } satisfies ListAgentSlashCommandsResponse);

    const { result } = renderHook(() =>
      useAgentSlashCommands({
        projectId: 1,
        sessionId: 42,
        agentProfileId: 5,
        agentType: "antigravity",
        workspacePath: "/repo",
      }),
    );

    expect(mockListAgentSlashCommands).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 42,
      agentProfileId: 5,
      workspacePath: "/repo",
    });
    expect(mockSubscribeAgentSessionStream).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      expect(result.current.commands.map((c) => c.name)).toEqual(["compact"]);
      expect(result.current.availability).toBe("pending_connection");
    });

    // Ignore events from other sessions
    await act(async () => {
      capturedStreamHandler?.(
        makeEnvelope(999, {
          type: "available_commands_updated",
          commands: [makeCommand("foreign")],
        }),
      );
    });
    expect(result.current.commands.map((c) => c.name)).toEqual(["compact"]);

    // Ignore unrelated event types on the same session
    await act(async () => {
      capturedStreamHandler?.(
        makeEnvelope(42, {
          type: "turn_started",
          turnId: "t1",
        }),
      );
    });
    expect(result.current.commands.map((c) => c.name)).toEqual(["compact"]);

    // Matching sessionId available_commands_updated replaces commands and marks ready
    await act(async () => {
      capturedStreamHandler?.(
        makeEnvelope(42, {
          type: "available_commands_updated",
          commands: [makeCommand("review"), makeCommand("plan")],
        }),
      );
    });
    expect(result.current.commands.map((c) => c.name)).toEqual([
      "review",
      "plan",
    ]);
    expect(result.current.availability).toBe("ready");
  });

  it("discards stale in-flight requests on session / agentType / draft switch and preserves live stream updates over slower initial fetches", async () => {
    const slowSession1 = createDeferred<ListAgentSlashCommandsResponse>();
    const fastSession2 = createDeferred<ListAgentSlashCommandsResponse>();
    const draftResponse = createDeferred<ListAgentSlashCommandsResponse>();

    mockListAgentSlashCommands
      .mockReturnValueOnce(slowSession1.promise)
      .mockReturnValueOnce(fastSession2.promise)
      .mockReturnValueOnce(draftResponse.promise);

    const { result, rerender, unmount } = renderHook(
      (props: {
        sessionId: number | null;
        agentProfileId: number | null;
        agentType: AgentType;
      }) =>
        useAgentSlashCommands({
          projectId: 1,
          sessionId: props.sessionId,
          agentProfileId: props.agentProfileId,
          agentType: props.agentType,
          workspacePath: "/repo",
        }),
      {
        initialProps: {
          sessionId: 10 as number | null,
          agentProfileId: 1 as number | null,
          agentType: "codex" as AgentType,
        },
      },
    );

    // Switch rapidly to session 20 before session 10 resolves
    rerender({
      sessionId: 20,
      agentProfileId: 1,
      agentType: "claude",
    });

    await act(async () => {
      fastSession2.resolve({
        commands: [makeCommand("session20-cmd")],
        availability: "ready",
      });
    });

    await waitFor(() => {
      expect(result.current.commands.map((c) => c.name)).toEqual([
        "session20-cmd",
      ]);
    });

    // Late resolution from session 10 must be discarded
    await act(async () => {
      slowSession1.resolve({
        commands: [makeCommand("stale-session10-cmd")],
        availability: "ready",
      });
    });
    expect(result.current.commands.map((c) => c.name)).toEqual([
      "session20-cmd",
    ]);

    // Switch back to Draft (sessionId: null) — resets and does not subscribe stream
    mockSubscribeAgentSessionStream.mockClear();
    rerender({
      sessionId: null,
      agentProfileId: 3,
      agentType: "codex",
    });

    expect(result.current.commands).toEqual([]);
    expect(mockSubscribeAgentSessionStream).not.toHaveBeenCalled();

    await act(async () => {
      draftResponse.resolve({
        commands: [makeCommand("review")],
        availability: "ready",
      });
    });
    await waitFor(() => {
      expect(result.current.commands.map((c) => c.name)).toEqual(["review"]);
    });

    // Live stream event arrives before slow initial fetch resolves -> initial fetch must not overwrite live data
    const lateInitial = createDeferred<ListAgentSlashCommandsResponse>();
    mockListAgentSlashCommands.mockReturnValueOnce(lateInitial.promise);
    rerender({
      sessionId: 55,
      agentProfileId: 4,
      agentType: "antigravity",
    });

    await waitFor(() => {
      expect(capturedStreamHandler).not.toBeNull();
    });

    await act(async () => {
      capturedStreamHandler?.(
        makeEnvelope(55, {
          type: "available_commands_updated",
          commands: [makeCommand("live-first")],
        }),
      );
    });
    expect(result.current.commands.map((c) => c.name)).toEqual(["live-first"]);

    await act(async () => {
      lateInitial.resolve({
        commands: [makeCommand("stale-initial")],
        availability: "pending_connection",
      });
    });
    expect(result.current.commands.map((c) => c.name)).toEqual(["live-first"]);
    expect(result.current.availability).toBe("ready");

    unmount();
    expect(mockStreamUnlisten).toHaveBeenCalled();
  });

  it("handles initial fetch rejection and unsubscribes stream even if unmounted before subscribe resolves", async () => {
    const delayedUnlisten = vi.fn();
    const subscribeDeferred = createDeferred<() => void>();
    mockSubscribeAgentSessionStream.mockReturnValueOnce(
      subscribeDeferred.promise,
    );
    mockListAgentSlashCommands.mockRejectedValueOnce(new Error("cmd failed"));

    const { result, unmount } = renderHook(() =>
      useAgentSlashCommands({
        projectId: 1,
        sessionId: 77,
        agentType: "codex",
      }),
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.error).toBe("cmd failed");
    });

    unmount();
    await act(async () => {
      subscribeDeferred.resolve(delayedUnlisten);
    });
    expect(delayedUnlisten).toHaveBeenCalledTimes(1);
  });

  it("supports omitted optional parameters, agentType-only resets, and discards stale rejections or live-superseded rejections", async () => {
    const draftDeferred = createDeferred<ListAgentSlashCommandsResponse>();
    mockListAgentSlashCommands.mockReturnValueOnce(draftDeferred.promise);

    // Omitting sessionId, agentType, workspacePath, and enabled
    const draftHook = renderHook(() =>
      useAgentSlashCommands({
        projectId: 1,
        agentProfileId: 5,
      }),
    );

    expect(mockListAgentSlashCommands).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: null,
      agentProfileId: 5,
      workspacePath: null,
    });
    expect(mockSubscribeAgentSessionStream).not.toHaveBeenCalled();

    await act(async () => {
      draftDeferred.resolve({
        commands: [makeCommand("draft-cmd")],
        availability: "ready",
      });
    });
    await waitFor(() => {
      expect(draftHook.result.current.commands.map((c) => c.name)).toEqual([
        "draft-cmd",
      ]);
    });

    // Changing agentType with the same cache scope resets hook state and shares in-flight dedup;
    // changing sessionId / agentProfileId triggers a distinct fetch and discards stale rejections.
    mockListAgentSlashCommands.mockClear();
    const sharedDeferred = createDeferred<ListAgentSlashCommandsResponse>();
    mockListAgentSlashCommands.mockReturnValueOnce(sharedDeferred.promise);

    const agentTypeHook = renderHook(
      ({ agentType }: { agentType: AgentType }) =>
        useAgentSlashCommands({
          projectId: 1,
          sessionId: 88,
          agentProfileId: 5,
          agentType,
        }),
      { initialProps: { agentType: "codex" as AgentType } },
    );

    agentTypeHook.rerender({ agentType: "claude" });
    expect(agentTypeHook.result.current.commands).toEqual([]);
    expect(mockListAgentSlashCommands).toHaveBeenCalledTimes(1);

    await act(async () => {
      sharedDeferred.resolve({
        commands: [makeCommand("shared-cmd")],
        availability: "ready",
      });
    });
    await waitFor(() => {
      expect(agentTypeHook.result.current.commands.map((c) => c.name)).toEqual([
        "shared-cmd",
      ]);
    });

    // Distinct agentProfileId triggers a fresh fetch; stale rejection from the previous request is ignored
    const staleReject = createDeferred<ListAgentSlashCommandsResponse>();
    const freshSuccess = createDeferred<ListAgentSlashCommandsResponse>();
    mockListAgentSlashCommands
      .mockReturnValueOnce(staleReject.promise)
      .mockReturnValueOnce(freshSuccess.promise);

    const sessionHook = renderHook(
      ({
        agentType,
        agentProfileId,
      }: {
        agentType: AgentType;
        agentProfileId: number;
      }) =>
        useAgentSlashCommands({
          projectId: 1,
          sessionId: 89,
          agentProfileId,
          agentType,
        }),
      { initialProps: { agentType: "codex" as AgentType, agentProfileId: 5 } },
    );

    sessionHook.rerender({ agentType: "claude", agentProfileId: 6 });
    expect(sessionHook.result.current.commands).toEqual([]);

    await act(async () => {
      staleReject.reject(new Error("stale failure"));
    });
    expect(sessionHook.result.current.error).toBeNull();

    await act(async () => {
      freshSuccess.resolve({
        commands: [makeCommand("claude-cmd")],
        availability: "ready",
      });
    });
    await waitFor(() => {
      expect(sessionHook.result.current.commands.map((c) => c.name)).toEqual([
        "claude-cmd",
      ]);
    });

    // Live stream update before initial fetch rejects -> rejection does not overwrite live commands
    const liveSupersededReject =
      createDeferred<ListAgentSlashCommandsResponse>();
    const delayedSubscribe = createDeferred<() => void>();
    const lateUnlisten = vi.fn();
    let capturedRaceHandler:
      | ((envelope: AgentStreamEventEnvelope) => void)
      | null = null;

    mockListAgentSlashCommands.mockReturnValueOnce(
      liveSupersededReject.promise,
    );
    mockSubscribeAgentSessionStream.mockImplementationOnce(async (handler) => {
      capturedRaceHandler = handler;
      return delayedSubscribe.promise.then(() => lateUnlisten);
    });

    const raceHook = renderHook(() =>
      useAgentSlashCommands({
        projectId: 1,
        sessionId: 99,
        agentType: "antigravity",
      }),
    );

    await act(async () => {
      capturedRaceHandler?.(
        makeEnvelope(99, {
          type: "available_commands_updated",
          commands: [makeCommand("live-before-reject")],
        }),
      );
    });

    await act(async () => {
      liveSupersededReject.reject(new Error("late fetch err"));
    });
    expect(raceHook.result.current.commands.map((c) => c.name)).toEqual([
      "live-before-reject",
    ]);
    expect(raceHook.result.current.error).toBeNull();

    // Unmount before subscribe resolves; emitting after unmount is safely ignored
    raceHook.unmount();
    await act(async () => {
      capturedRaceHandler?.(
        makeEnvelope(99, {
          type: "available_commands_updated",
          commands: [makeCommand("after-unmount")],
        }),
      );
      delayedSubscribe.resolve(lateUnlisten);
    });
    expect(lateUnlisten).toHaveBeenCalledTimes(1);
  });
});
