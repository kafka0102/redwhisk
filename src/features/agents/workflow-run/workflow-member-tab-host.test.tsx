import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { WorkflowMemberTabHost } from "./workflow-member-tab-host";

const agentSessionViewSpy = vi.fn();
const agentTuiSessionViewSpy = vi.fn();
const agentTuiArchiveViewSpy = vi.fn();

vi.mock("../session-pane/agent-session-view", () => ({
  AgentSessionView: (props: Record<string, unknown>) => {
    agentSessionViewSpy(props);
    return (
      <div
        data-active={String(props.isActive)}
        data-readonly={String(props.readOnly)}
        data-testid="mock-json-view"
      />
    );
  },
}));

vi.mock("../session-pane/agent-tui-session-view", () => ({
  AgentTuiSessionView: (props: Record<string, unknown>) => {
    agentTuiSessionViewSpy(props);
    return (
      <div
        data-active={String(props.isActive)}
        data-testid="mock-tui-live-view"
      />
    );
  },
}));

vi.mock("../session-pane/agent-tui-archive-markdown-view", () => ({
  AgentTuiArchiveMarkdownView: (props: Record<string, unknown>) => {
    agentTuiArchiveViewSpy(props);
    return (
      <div
        data-active={String(props.isActive)}
        data-testid="mock-tui-archive-view"
      />
    );
  },
}));

describe("WorkflowMemberTabHost", () => {
  beforeEach(() => {
    agentSessionViewSpy.mockClear();
    agentTuiSessionViewSpy.mockClear();
    agentTuiArchiveViewSpy.mockClear();
  });

  it("session 为 null 时显示未就绪提示", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <WorkflowMemberTabHost session={null} />
      </I18nProvider>,
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      "成员会话尚未就绪或已移除。",
    );
    expect(agentSessionViewSpy).not.toHaveBeenCalled();
    expect(agentTuiSessionViewSpy).not.toHaveBeenCalled();
    expect(agentTuiArchiveViewSpy).not.toHaveBeenCalled();
  });

  it("displayMode=json 时透传 AgentSessionView 并按终态切换只读", () => {
    const onOpenFilePath = vi.fn();
    const onOpenSubagentTab = vi.fn();
    const onSessionSubagentsChange = vi.fn();
    const activeJson = makeAgentSession({
      sessionId: 301,
      projectId: 7,
      agentProfileId: 19,
      agentProfileName: "架构师",
      agentType: "claude",
      displayMode: "json",
      status: "running",
      issueStatus: "running",
      isTurnRunning: true,
      workspacePath: "/repo/wt-301",
    });

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <WorkflowMemberTabHost
          activeSubagentId="sub-9"
          session={activeJson}
          onOpenFilePath={onOpenFilePath}
          onOpenSubagentTab={onOpenSubagentTab}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );

    expect(screen.getByTestId("mock-json-view")).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(agentSessionViewSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 7,
        sessionId: 301,
        agentProfileId: 19,
        agentProfileName: "架构师",
        agentType: "claude",
        attention: "none",
        isActive: true,
        isCompletedSession: false,
        readOnly: false,
        isTurnRunning: true,
        workspacePath: "/repo/wt-301",
        activeSubagentId: "sub-9",
        onOpenFilePath,
        onSessionSubagentsChange,
        onOpenSubagentTab: expect.any(Function),
      }),
    );
    const wrappedOpen = agentSessionViewSpy.mock.calls[0][0]
      .onOpenSubagentTab as (subagentId: string) => void;
    wrappedOpen("sub-9");
    expect(onOpenSubagentTab).toHaveBeenCalledWith(301, "sub-9");
    // JSON 模式不由 WorkflowMemberTabHost 清空 Subagent 花名册（交给 AgentSessionView）
    expect(onSessionSubagentsChange).not.toHaveBeenCalled();

    rerender(
      <I18nProvider fixedLocale="zh">
        <WorkflowMemberTabHost
          isActive
          session={{
            ...activeJson,
            attention: "requested",
          }}
        />
      </I18nProvider>,
    );

    expect(agentSessionViewSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        attention: "requested",
        isActive: true,
        isCompletedSession: false,
        isTurnRunning: true,
        readOnly: false,
        sessionStatus: "running",
        onOpenSubagentTab: undefined,
      }),
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <WorkflowMemberTabHost
          isActive={false}
          session={{
            ...activeJson,
            attention: "none",
            status: "closed",
          }}
        />
      </I18nProvider>,
    );

    expect(agentSessionViewSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        attention: "none",
        isActive: false,
        isCompletedSession: true,
        readOnly: true,
        sessionStatus: "closed",
      }),
    );
  });

  it("displayMode=tui 未终态时渲染 AgentTuiSessionView，已关闭/终态/归档路径时渲染 AgentTuiArchiveMarkdownView", async () => {
    const liveTui = makeAgentSession({
      sessionId: 401,
      projectId: 9,
      agentType: "codex",
      displayMode: "tui",
      status: "running",
      issueStatus: "running",
      isTurnRunning: true,
      logPath: "/tmp/runtime/session-401.log",
    });

    const onSessionSubagentsChange = vi.fn();
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <WorkflowMemberTabHost
          isActive={false}
          session={liveTui}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );

    expect(onSessionSubagentsChange).toHaveBeenCalledTimes(1);
    expect(onSessionSubagentsChange).toHaveBeenCalledWith(401, []);

    expect(await screen.findByTestId("mock-tui-live-view")).toBeInTheDocument();
    expect(agentTuiSessionViewSpy).toHaveBeenCalledWith({
      agentType: "codex",
      attention: "none",
      isActive: false,
      issueStatus: "running",
      isTurnRunning: true,
      logPath: "/tmp/runtime/session-401.log",
      projectId: 9,
      readOnly: false,
      sessionId: 401,
      sessionStatus: "running",
    });

    // 非 JSON 且 sessionId <= 0 时不上报清空
    onSessionSubagentsChange.mockClear();
    rerender(
      <I18nProvider fixedLocale="zh">
        <WorkflowMemberTabHost
          isActive={false}
          session={{ ...liveTui, sessionId: 0 }}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );
    expect(onSessionSubagentsChange).not.toHaveBeenCalled();

    rerender(
      <I18nProvider fixedLocale="zh">
        <WorkflowMemberTabHost
          isActive={false}
          session={{ ...liveTui, attention: "requested" }}
        />
      </I18nProvider>,
    );
    expect(agentTuiSessionViewSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        attention: "requested",
        sessionId: 401,
      }),
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <WorkflowMemberTabHost session={{ ...liveTui, status: "closed" }} />
      </I18nProvider>,
    );
    const surface = screen.getByLabelText("已完成归档");
    expect(surface).toHaveClass("completed-session-review__surface");
    expect(screen.getByTestId("mock-tui-archive-view")).toBeInTheDocument();
    expect(agentTuiArchiveViewSpy).toHaveBeenLastCalledWith({
      isActive: true,
      projectId: 9,
      sessionId: 401,
    });

    rerender(
      <I18nProvider fixedLocale="zh">
        <WorkflowMemberTabHost
          session={{ ...liveTui, status: "stopped", issueStatus: "completed" }}
        />
      </I18nProvider>,
    );
    expect(screen.getByTestId("mock-tui-archive-view")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <WorkflowMemberTabHost
          session={{
            ...liveTui,
            status: "stopped",
            issueStatus: "running",
            logPath: "/tmp/session-logs/archive/session-401.log",
          }}
        />
      </I18nProvider>,
    );
    expect(screen.getByTestId("mock-tui-archive-view")).toBeInTheDocument();
  });
});
