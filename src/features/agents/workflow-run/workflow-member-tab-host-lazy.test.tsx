import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { WorkflowMemberTabHost } from "./workflow-member-tab-host";

const tuiHostSpy = vi.hoisted(() => ({
  moduleEvaluations: 0,
  lastProps: null as Record<string, unknown> | null,
}));

vi.mock("../session-pane/agent-session-view", () => ({
  AgentSessionView: (props: Record<string, unknown>) => (
    <div
      data-session-id={String(props.sessionId)}
      data-testid="mock-member-json-view"
    />
  ),
}));

vi.mock("../session-pane/agent-tui-archive-markdown-view", () => ({
  AgentTuiArchiveMarkdownView: (props: Record<string, unknown>) => (
    <div
      data-session-id={String(props.sessionId)}
      data-testid="mock-member-tui-archive-view"
    />
  ),
}));

vi.mock("../session-pane/agent-tui-session-view", () => {
  tuiHostSpy.moduleEvaluations += 1;
  return {
    AgentTuiSessionView: (props: Record<string, unknown>) => {
      tuiHostSpy.lastProps = props;
      return (
        <div
          data-active={String(props.isActive)}
          data-log-path={String(props.logPath)}
          data-project-id={String(props.projectId)}
          data-readonly={String(props.readOnly)}
          data-session-id={String(props.sessionId)}
          data-session-status={String(props.sessionStatus)}
          data-testid="mock-member-tui-live-view"
        />
      );
    },
  };
});

describe("WorkflowMemberTabHost AgentTuiSessionView 懒加载隔离", () => {
  it("null、JSON 与 TUI 归档完成态时不解析也不渲染 AgentTuiSessionView", () => {
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <WorkflowMemberTabHost session={null} />
      </I18nProvider>,
    );
    expect(tuiHostSpy.moduleEvaluations).toBe(0);

    rerender(
      <I18nProvider fixedLocale="zh">
        <WorkflowMemberTabHost
          session={makeAgentSession({
            sessionId: 40,
            displayMode: "json",
            status: "running",
            issueStatus: "running",
          })}
        />
      </I18nProvider>,
    );
    expect(screen.getByTestId("mock-member-json-view")).toBeInTheDocument();
    expect(tuiHostSpy.moduleEvaluations).toBe(0);

    rerender(
      <I18nProvider fixedLocale="zh">
        <WorkflowMemberTabHost
          session={makeAgentSession({
            sessionId: 41,
            displayMode: "tui",
            status: "closed",
            issueStatus: "completed",
            logPath: "/repo/.redwhisk/session-logs/archive/41.log",
          })}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByTestId("mock-member-tui-archive-view"),
    ).toBeInTheDocument();
    expect(tuiHostSpy.moduleEvaluations).toBe(0);
    expect(screen.queryByTestId("mock-member-tui-live-view")).toBeNull();
  });

  it("实时 TUI 成员会话时才经 Suspense 加载 AgentTuiSessionView 并透传 props", async () => {
    expect(tuiHostSpy.moduleEvaluations).toBe(0);

    render(
      <I18nProvider fixedLocale="zh">
        <WorkflowMemberTabHost
          isActive={false}
          session={makeAgentSession({
            sessionId: 52,
            projectId: 9,
            displayMode: "tui",
            status: "running",
            issueStatus: "running",
            isTurnRunning: true,
            logPath: "/tmp/runtime/member-52.log",
          })}
        />
      </I18nProvider>,
    );

    const tuiView = await screen.findByTestId("mock-member-tui-live-view");
    expect(tuiHostSpy.moduleEvaluations).toBe(1);
    expect(tuiView).toHaveAttribute("data-active", "false");
    expect(tuiView).toHaveAttribute("data-project-id", "9");
    expect(tuiView).toHaveAttribute("data-session-id", "52");
    expect(tuiView).toHaveAttribute("data-readonly", "false");
    expect(tuiView).toHaveAttribute("data-session-status", "running");
    expect(tuiView).toHaveAttribute(
      "data-log-path",
      "/tmp/runtime/member-52.log",
    );
    expect(tuiHostSpy.lastProps?.isTurnRunning).toBe(true);
  });
});
