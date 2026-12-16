import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  AGENT_SESSION_TERMINAL_OUTPUT_EVENT,
  subscribeAgentSessionTerminalOutput,
  type AgentSessionTerminalOutputEvent,
} from "./agent-terminal-events";

const listenMock = vi.fn();

vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => listenMock(...args),
}));

describe("subscribeAgentSessionTerminalOutput", () => {
  beforeEach(() => {
    listenMock.mockReset();
  });

  it("多 session 仅调用 1 次底层 listen 并按 sessionId 精准投递，全部退订后释放", async () => {
    const unlisten = vi.fn();
    const capture: {
      callback:
        | ((event: { payload: AgentSessionTerminalOutputEvent }) => void)
        | null;
    } = { callback: null };
    listenMock.mockImplementationOnce(
      (
        _name: string,
        cb: (event: { payload: AgentSessionTerminalOutputEvent }) => void,
      ) => {
        capture.callback = cb;
        return Promise.resolve(unlisten);
      },
    );

    const handler1 = vi.fn();
    const handler2 = vi.fn();

    const [unsub1, unsub2] = await Promise.all([
      subscribeAgentSessionTerminalOutput(handler1, { sessionId: 101 }),
      subscribeAgentSessionTerminalOutput(handler2, { sessionId: 202 }),
    ]);

    expect(listenMock).toHaveBeenCalledTimes(1);
    expect(listenMock).toHaveBeenCalledWith(
      AGENT_SESSION_TERMINAL_OUTPUT_EVENT,
      expect.any(Function),
    );

    const payload101: AgentSessionTerminalOutputEvent = {
      projectId: 1,
      sessionId: 101,
      sequence: 1,
      data: "YQ==",
    };
    capture.callback?.({ payload: payload101 });
    expect(handler1).toHaveBeenCalledWith(payload101);
    expect(handler2).not.toHaveBeenCalled();

    unsub1();
    expect(unlisten).not.toHaveBeenCalled();
    unsub2();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("省略 options 时作为通配订阅接收来自多个不同 sessionId 的终端输出事件并在退订后释放", async () => {
    const unlisten = vi.fn();
    const capture: {
      callback:
        | ((event: { payload: AgentSessionTerminalOutputEvent }) => void)
        | null;
    } = { callback: null };
    listenMock.mockImplementationOnce(
      (
        _name: string,
        cb: (event: { payload: AgentSessionTerminalOutputEvent }) => void,
      ) => {
        capture.callback = cb;
        return Promise.resolve(unlisten);
      },
    );

    const wildcardHandler = vi.fn();
    const unsub = await subscribeAgentSessionTerminalOutput(wildcardHandler);

    expect(listenMock).toHaveBeenCalledTimes(1);
    expect(listenMock).toHaveBeenCalledWith(
      AGENT_SESSION_TERMINAL_OUTPUT_EVENT,
      expect.any(Function),
    );

    const payload101: AgentSessionTerminalOutputEvent = {
      projectId: 1,
      sessionId: 101,
      sequence: 1,
      data: "YQ==",
    };
    const payload202: AgentSessionTerminalOutputEvent = {
      projectId: 1,
      sessionId: 202,
      sequence: 1,
      data: "Yg==",
    };
    capture.callback?.({ payload: payload101 });
    capture.callback?.({ payload: payload202 });

    expect(wildcardHandler).toHaveBeenCalledTimes(2);
    expect(wildcardHandler).toHaveBeenNthCalledWith(1, payload101);
    expect(wildcardHandler).toHaveBeenNthCalledWith(2, payload202);

    unsub();
    expect(unlisten).toHaveBeenCalledTimes(1);

    capture.callback?.({
      payload: {
        projectId: 1,
        sessionId: 303,
        sequence: 1,
        data: "Yw==",
      },
    });
    expect(wildcardHandler).toHaveBeenCalledTimes(2);
  });

  it("保留底层 listen reject 语义", async () => {
    listenMock.mockRejectedValueOnce(new Error("terminal listen failed"));

    await expect(
      subscribeAgentSessionTerminalOutput(vi.fn(), { sessionId: 101 }),
    ).rejects.toThrow("terminal listen failed");
  });
});
