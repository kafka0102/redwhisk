import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentStreamEventEnvelope } from "../agent-stream-types";
import { readAgentTimeline } from "../agent-session-commands";
import {
  clearAgentMessageStreamCacheForTest,
  useAgentMessageStream,
} from "./use-agent-message-stream";

const mocks = vi.hoisted(() => ({
  listeners: new Map<
    string,
    Array<(event: { payload: AgentStreamEventEnvelope }) => void>
  >(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (
      name: string,
      cb: (event: { payload: AgentStreamEventEnvelope }) => void,
    ) => {
      const list = mocks.listeners.get(name) ?? [];
      list.push(cb);
      mocks.listeners.set(name, list);
      return Promise.resolve(() => {
        const next = (mocks.listeners.get(name) ?? []).filter((f) => f !== cb);
        mocks.listeners.set(name, next);
      });
    },
  ),
}));

vi.mock("../agent-session-commands", async (orig) => {
  const actual = await orig<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    readAgentTimeline: vi.fn(),
  };
});

const readAgentTimelineMock = vi.mocked(readAgentTimeline);

describe("useAgentMessageStream projectId 过滤隔离", () => {
  beforeEach(() => {
    clearAgentMessageStreamCacheForTest();
    mocks.listeners.clear();
    readAgentTimelineMock.mockReset().mockResolvedValue({
      items: [],
      effort: null,
      model: null,
      windowEndOffset: 0,
    });
  });

  it("相同 sessionId 但不同 projectId 的流事件被过滤，仅同 projectId 事件进入消息流", async () => {
    const { result, unmount } = renderHook(() =>
      useAgentMessageStream({ projectId: 1, sessionId: 10 }),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const cbs = mocks.listeners.get("agent-session-stream-event") ?? [];
    expect(cbs).toHaveLength(1);

    act(() => {
      cbs[0]?.({
        payload: {
          projectId: 999,
          sessionId: 10,
          seq: 1,
          epoch: "e1",
          event: {
            type: "timeline",
            seq: 1,
            timestamp: 1000,
            item: {
              type: "assistant_message",
              messageId: "wrong-project-msg",
              text: "不应落入",
            },
          },
        },
      });
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(result.current.state.entries).toHaveLength(0);

    act(() => {
      cbs[0]?.({
        payload: {
          projectId: 1,
          sessionId: 10,
          seq: 2,
          epoch: "e1",
          event: {
            type: "timeline",
            seq: 2,
            timestamp: 2000,
            item: {
              type: "assistant_message",
              messageId: "right-project-msg",
              text: "应当落入",
            },
          },
        },
      });
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(result.current.state.entries.map((e) => e.id)).toEqual([
      "right-project-msg",
    ]);

    unmount();
  });
});
