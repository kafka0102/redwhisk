import { render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { useWorkflowBridgeActions } from "./use-workflow-bridge-actions";

const lazyModuleSpies = vi.hoisted(() => ({
  teamCollabFactoryCount: 0,
  memberHostFactoryCount: 0,
  lastTeamCollabProps: null as Record<string, unknown> | null,
  lastMemberHostProps: null as Record<string, unknown> | null,
}));

vi.mock("./team-collab-overview-panel", () => {
  lazyModuleSpies.teamCollabFactoryCount += 1;
  return {
    TeamCollabOverviewPanel: (props: Record<string, unknown>) => {
      lazyModuleSpies.lastTeamCollabProps = props;
      const detail = props.detail as WorkflowRunDetail;
      return (
        <div
          data-is-active={String(props.isActive)}
          data-run-id={String(detail.run.id)}
          data-testid="mock-team-collab-panel"
        >
          <button
            type="button"
            onClick={() =>
              (
                props.onOpenFilePath as
                  | ((
                      filePath: string,
                      sourceSessionId?: number | null,
                    ) => void)
                  | undefined
              )?.("README.md", 501)
            }
          >
            open-collab-file
          </button>
        </div>
      );
    },
  };
});

vi.mock("./workflow-member-tab-host", () => {
  lazyModuleSpies.memberHostFactoryCount += 1;
  return {
    WorkflowMemberTabHost: (props: Record<string, unknown>) => {
      lazyModuleSpies.lastMemberHostProps = props;
      const session = props.session as { sessionId: number } | null;
      return (
        <div
          data-is-active={String(props.isActive ?? "unset")}
          data-session-id={session ? String(session.sessionId) : "null"}
          data-testid="mock-member-tab-host"
        >
          <button
            type="button"
            onClick={() =>
              (
                props.onOpenFilePath as
                  | ((sessionId: number, filePath: string) => void)
                  | undefined
              )?.(session?.sessionId ?? 0, "src/index.ts")
            }
          >
            open-member-file
          </button>
        </div>
      );
    },
  };
});

function makeWorkflowDetail(): WorkflowRunDetail {
  const memberNode = {
    id: 2,
    runId: 12,
    nodeId: "n-agent",
    nodeOrder: 1,
    name: "编码实施",
    nodeType: "agent",
    status: "running",
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    teamMemberId: 71,
    memberNameSnapshot: "架构师",
    agentTypeSnapshot: "codex",
    sessionId: 501,
    startedAt: 100_000,
    finishedAt: null,
  } as unknown as WorkflowRunNodeRecord;

  return {
    run: {
      id: 12,
      projectId: 1,
      issueId: 40,
      workflowNameSnapshot: "标准交付流",
      teamNameSnapshot: "核心研发小队",
      workspacePath: "/repo",
      snapshot: {
        execution: {
          members: [],
        },
      },
      status: "running",
      revision: 1,
      activeNodeId: "n-agent",
    },
    nodes: [memberNode],
  } as unknown as WorkflowRunDetail;
}

describe("useWorkflowBridgeActions 重视图懒加载隔离", () => {
  it("hook 初始化且 selectedRun === null 时不解析也不渲染 TeamCollabOverviewPanel 与 WorkflowMemberTabHost", () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );

    const { result } = renderHook(
      () =>
        useWorkflowBridgeActions({
          runsByDisplaySessionId: {},
          openMemberSessionIdsByRunId: {},
          sessionsById: new Map(),
          selectedDisplaySessionId: null,
          onOpenMemberTab: vi.fn(),
          onSelectSessionId: vi.fn(),
          onActivateSessionsView: vi.fn(),
          refreshRuns: vi.fn().mockResolvedValue([]),
          refreshSessions: vi.fn().mockResolvedValue([]),
          loadLocalIssues: vi.fn().mockResolvedValue([]),
          onNoticeError: vi.fn(),
        }),
      { wrapper },
    );

    render(
      <I18nProvider fixedLocale="zh">
        {result.current.dialogsNode}
      </I18nProvider>,
    );

    expect(result.current.renderTeamCollabContent).toBeUndefined();
    expect(result.current.memberTabsBySessionId).toEqual({});
    expect(lazyModuleSpies.teamCollabFactoryCount).toBe(0);
    expect(lazyModuleSpies.memberHostFactoryCount).toBe(0);
    expect(screen.queryByTestId("mock-team-collab-panel")).toBeNull();
    expect(screen.queryByTestId("mock-member-tab-host")).toBeNull();
  });

  it("渲染 renderTeamCollabContent、memberTabsBySessionId 与 renderMemberTabContent 时经 Suspense 加载并透传参数", async () => {
    const user = userEvent.setup();
    const detail = makeWorkflowDetail();
    const memberSession = makeAgentSession({ sessionId: 501 });
    const onOpenTeamFile = vi.fn();
    const onOpenMemberFile = vi.fn();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );

    const { result } = renderHook(
      () =>
        useWorkflowBridgeActions({
          runsByDisplaySessionId: { [-12]: detail },
          openMemberSessionIdsByRunId: { 12: [501, 999] },
          sessionsById: new Map([[501, memberSession]]),
          selectedDisplaySessionId: -12,
          onOpenMemberTab: vi.fn(),
          onSelectSessionId: vi.fn(),
          onActivateSessionsView: vi.fn(),
          refreshRuns: vi.fn().mockResolvedValue([]),
          refreshSessions: vi.fn().mockResolvedValue([]),
          loadLocalIssues: vi.fn().mockResolvedValue([]),
          onNoticeError: vi.fn(),
        }),
      { wrapper },
    );

    const teamNode = result.current.renderTeamCollabContent?.({
      isActive: false,
      onOpenFilePath: onOpenTeamFile,
      onOpenDiffPath: vi.fn(),
      onOpenChangesDrawer: vi.fn(),
    });
    const teamRender = render(
      <I18nProvider fixedLocale="zh">{teamNode}</I18nProvider>,
    );

    const teamPanel = await screen.findByTestId("mock-team-collab-panel");
    expect(lazyModuleSpies.teamCollabFactoryCount).toBe(1);
    expect(teamPanel).toHaveAttribute("data-run-id", "12");
    expect(teamPanel).toHaveAttribute("data-is-active", "false");
    expect(lazyModuleSpies.lastTeamCollabProps?.detail).toBe(detail);

    await user.click(screen.getByRole("button", { name: "open-collab-file" }));
    expect(onOpenTeamFile).toHaveBeenCalledWith("README.md", 501);
    teamRender.unmount();

    const defaultActiveTeamNode = result.current.renderTeamCollabContent?.({
      onOpenFilePath: onOpenTeamFile,
      onOpenDiffPath: vi.fn(),
      onOpenChangesDrawer: vi.fn(),
    });
    const defaultActiveRender = render(
      <I18nProvider fixedLocale="zh">{defaultActiveTeamNode}</I18nProvider>,
    );
    expect(await screen.findByTestId("mock-team-collab-panel")).toHaveAttribute(
      "data-is-active",
      "true",
    );
    defaultActiveRender.unmount();

    const memberTabNode =
      result.current.memberTabsBySessionId[-12]?.[0]?.content;
    const memberTabRender = render(
      <I18nProvider fixedLocale="zh">{memberTabNode}</I18nProvider>,
    );
    const memberTabHost = await screen.findByTestId("mock-member-tab-host");
    expect(lazyModuleSpies.memberHostFactoryCount).toBe(1);
    expect(memberTabHost).toHaveAttribute("data-session-id", "501");
    expect(lazyModuleSpies.lastMemberHostProps?.session).toBe(memberSession);
    memberTabRender.unmount();

    const missingTabNode =
      result.current.memberTabsBySessionId[-12]?.[1]?.content;
    const missingTabRender = render(
      <I18nProvider fixedLocale="zh">{missingTabNode}</I18nProvider>,
    );
    expect(await screen.findByTestId("mock-member-tab-host")).toHaveAttribute(
      "data-session-id",
      "null",
    );
    expect(lazyModuleSpies.lastMemberHostProps?.session).toBeNull();
    missingTabRender.unmount();

    const memberContentNode = result.current.renderMemberTabContent(501, {
      isActive: false,
      onOpenFilePath: onOpenMemberFile,
    });
    const memberContentRender = render(
      <I18nProvider fixedLocale="zh">{memberContentNode}</I18nProvider>,
    );
    const renderedHost = await screen.findByTestId("mock-member-tab-host");
    expect(renderedHost).toHaveAttribute("data-session-id", "501");
    expect(renderedHost).toHaveAttribute("data-is-active", "false");
    expect(lazyModuleSpies.lastMemberHostProps?.session).toBe(memberSession);

    await user.click(screen.getByRole("button", { name: "open-member-file" }));
    expect(onOpenMemberFile).toHaveBeenCalledWith(501, "src/index.ts");
    memberContentRender.unmount();

    const missingContentNode = result.current.renderMemberTabContent(999, {
      isActive: true,
      onOpenFilePath: onOpenMemberFile,
    });
    const missingContentRender = render(
      <I18nProvider fixedLocale="zh">{missingContentNode}</I18nProvider>,
    );
    const missingRenderedHost = await screen.findByTestId(
      "mock-member-tab-host",
    );
    expect(missingRenderedHost).toHaveAttribute("data-session-id", "null");
    expect(missingRenderedHost).toHaveAttribute("data-is-active", "true");
    missingContentRender.unmount();
  });
});
