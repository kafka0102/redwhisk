import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { AgentMessageCards } from "./agent-message-cards";
import { AgentMessageStreamView } from "./agent-message-stream";
import { createInitialState } from "./message-stream-reducer";
import type {
  MessageStreamEntry,
  MessageStreamState,
} from "./message-stream-types";
import type { SubagentDisplayItem } from "./subagent-roster";

const focusState = vi.hoisted(() => ({
  windowFocused: true,
}));

vi.mock("../../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => focusState.windowFocused,
  useWindowFocusState: () => ({
    isFocused: focusState.windowFocused,
    isNativeSupported: true,
  }),
}));

function makeSubagentEntry(): MessageStreamEntry {
  return {
    id: "sub-call-1",
    kind: "tool_call",
    item: {
      type: "tool_call",
      callId: "sub-call-1",
      name: "spawn_agent",
      detail: {
        type: "collab_agent",
        receiverThreadIds: ["sub-1"],
      },
      status: "running",
    },
  };
}

function makeSubagent(): SubagentDisplayItem {
  return {
    subagentId: "sub-1",
    title: "透传子代理",
    status: "running",
    isRunning: true,
    latestSummary: null,
    lastActivityOrder: 1,
    endedOrder: null,
    startedAtMs: 50_000,
    endedAtMs: null,
    ordinal: 1,
  };
}

describe("AgentMessageCards & AgentMessageStreamView isActive 透传给 SubagentActivityGroupCard", () => {
  beforeEach(() => {
    focusState.windowFocused = true;
  });

  it("AgentMessageCards 透传 isActive（省略默认推进，false 停止，true 立刻刷新）", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(50_000);
      const entries = [makeSubagentEntry()];
      const subagents = [makeSubagent()];

      const { rerender } = render(
        <I18nProvider initialLocale="zh">
          <AgentMessageCards
            entries={entries}
            sessionFileLinks={undefined}
            subagents={subagents}
          />
        </I18nProvider>,
      );
      expect(screen.getByText("<1s")).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(2_000);
      });
      expect(screen.getByText("2s")).toBeInTheDocument();

      rerender(
        <I18nProvider initialLocale="zh">
          <AgentMessageCards
            entries={entries}
            isActive={false}
            sessionFileLinks={undefined}
            subagents={subagents}
          />
        </I18nProvider>,
      );
      act(() => {
        vi.advanceTimersByTime(4_000);
      });
      expect(screen.getByText("2s")).toBeInTheDocument();

      rerender(
        <I18nProvider initialLocale="zh">
          <AgentMessageCards
            entries={entries}
            isActive={true}
            sessionFileLinks={undefined}
            subagents={subagents}
          />
        </I18nProvider>,
      );
      expect(screen.getByText("6s")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("AgentMessageStreamView 将 isActive 透传至 SubagentActivityGroupCard", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(50_000);
      const state: MessageStreamState = {
        ...createInitialState(),
        isInitialized: true,
        turnStatus: "running",
        entries: [makeSubagentEntry()],
      };
      const subagents = [makeSubagent()];

      const { rerender } = render(
        <I18nProvider initialLocale="zh">
          <AgentMessageStreamView
            isActive={false}
            sessionFileLinks={undefined}
            state={state}
            subagents={subagents}
          />
        </I18nProvider>,
      );
      expect(screen.getByText("<1s")).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(screen.getByText("<1s")).toBeInTheDocument();

      rerender(
        <I18nProvider initialLocale="zh">
          <AgentMessageStreamView
            isActive={true}
            sessionFileLinks={undefined}
            state={state}
            subagents={subagents}
          />
        </I18nProvider>,
      );
      expect(screen.getByText("5s")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
