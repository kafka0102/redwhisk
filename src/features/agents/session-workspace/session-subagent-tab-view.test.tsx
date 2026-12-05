import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { createInitialState } from "../message-stream/message-stream-reducer";
import type { MessageStreamState } from "../message-stream/message-stream-types";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import { SessionSubagentTabView } from "./session-subagent-tab-view";

function makeSubagent(
  overrides: Partial<SubagentDisplayItem> & { subagentId: string },
): SubagentDisplayItem {
  return {
    title: overrides.subagentId,
    status: "running",
    isRunning: overrides.status ? overrides.status === "running" : true,
    latestSummary: null,
    lastActivityOrder: 1,
    endedOrder: null,
    startedAtMs: 1_000,
    endedAtMs: null,
    ordinal: 1,
    ...overrides,
  };
}

function makeStreamState(): MessageStreamState {
  const base = createInitialState();
  return {
    ...base,
    isInitialized: true,
    turnStatus: "idle",
    turnInterrupted: true,
    interruptedStopReason: "max_tokens",
    subagentInterrupted: true,
    entries: [
      {
        id: "main-msg-1",
        kind: "assistant_message",
        item: {
          type: "assistant_message",
          text: "这是主会话消息",
        },
      },
      {
        id: "sub-msg-1",
        kind: "assistant_message",
        item: {
          type: "assistant_message",
          text: "这是 sub-alpha 的消息",
          subagentId: "sub-alpha",
        },
      },
      {
        id: "sub-msg-2",
        kind: "assistant_message",
        item: {
          type: "assistant_message",
          text: "这是 sub-beta 的消息",
          subagentId: "sub-beta",
        },
      },
    ],
  };
}

describe("SessionSubagentTabView", () => {
  it("renders not-found prompt and Back to main session button when subagent is null", () => {
    const onBackToMain = vi.fn();

    render(
      <I18nProvider initialLocale="zh">
        <SessionSubagentTabView
          agentType="codex"
          isActive={true}
          sessionFileLinks={undefined}
          streamState={makeStreamState()}
          subagent={null}
          subagentId="missing-sub"
          onBackToMain={onBackToMain}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("未找到该 Subagent")).toBeInTheDocument();
    const backBtn = screen.getByRole("button", { name: "返回主会话" });
    fireEvent.click(backBtn);
    expect(onBackToMain).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("renders banner metadata, read-only filtered stream for target subagentId without composer, and suppresses main turn interruption banner", () => {
    const onBackToMain = vi.fn();

    render(
      <I18nProvider initialLocale="zh">
        <SessionSubagentTabView
          agentLabel="Codex"
          agentType="codex"
          isActive={true}
          sessionFileLinks={undefined}
          streamState={makeStreamState()}
          subagent={makeSubagent({
            subagentId: "sub-alpha",
            title: "Alpha Explorer",
            status: "completed",
            isRunning: false,
            startedAtMs: 1_000,
            endedAtMs: 13_000,
          })}
          subagentId="sub-alpha"
          onBackToMain={onBackToMain}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("Alpha Explorer")).toBeInTheDocument();
    expect(screen.getByText("Codex")).toBeInTheDocument();
    expect(screen.getByText("已完成")).toBeInTheDocument();
    expect(screen.getByText("12s")).toBeInTheDocument();

    expect(screen.getByText("这是 sub-alpha 的消息")).toBeInTheDocument();
    expect(screen.queryByText("这是主会话消息")).toBeNull();
    expect(screen.queryByText("这是 sub-beta 的消息")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(
      screen.queryByText(
        "后台子智能体被中断，工作流可能已暂停。可重新发送消息继续。",
      ),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "返回主会话" }));
    expect(onBackToMain).toHaveBeenCalledTimes(1);
  });

  it("omits .session-subagent-tab__agent when agentLabel is omitted and shows it when provided", () => {
    const subagent = makeSubagent({
      subagentId: "sub-alpha",
      title: "Alpha Explorer",
      status: "completed",
      isRunning: false,
      startedAtMs: 1_000,
      endedAtMs: 13_000,
    });

    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <SessionSubagentTabView
          agentType="codex"
          isActive={true}
          sessionFileLinks={undefined}
          streamState={makeStreamState()}
          subagent={subagent}
          subagentId="sub-alpha"
          onBackToMain={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      container.querySelector(".session-subagent-tab__banner"),
    ).not.toBeNull();
    expect(container.querySelector(".session-subagent-tab__agent")).toBeNull();
    expect(screen.getByText("Alpha Explorer")).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSubagentTabView
          agentLabel="Codex"
          agentType="codex"
          isActive={true}
          sessionFileLinks={undefined}
          streamState={makeStreamState()}
          subagent={subagent}
          subagentId="sub-alpha"
          onBackToMain={vi.fn()}
        />
      </I18nProvider>,
    );

    const agentBadge = container.querySelector(".session-subagent-tab__agent");
    expect(agentBadge).not.toBeNull();
    expect(agentBadge).toHaveTextContent("Codex");
  });
});
