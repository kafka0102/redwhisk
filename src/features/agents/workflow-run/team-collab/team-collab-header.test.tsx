import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
  WorkflowRunRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import type { Locale } from "../../../../shared/i18n/i18n-constants";
import {
  TeamCollabHeader,
  TeamCollabStickyStatus,
  type TeamCollabHeaderProps,
} from "./team-collab-header";
import { resolveTeamCollabStickyTarget } from "./team-collab-steps-and-composer";

function makeNode(
  overrides: Partial<WorkflowRunNodeRecord> = {},
): WorkflowRunNodeRecord {
  return {
    id: 1,
    runId: 12,
    nodeId: "n1",
    nodeOrder: 0,
    name: "需求澄清",
    nodeType: "interactive",
    status: "running",
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    rejectToNodeId: null,
    requireConfirmAfter: false,
    reportMode: "comment",
    teamMemberId: 71,
    memberNameSnapshot: "产品经理",
    agentTypeSnapshot: "codex",
    sessionId: 501,
    gateDecision: null,
    gateReason: null,
    summary: null,
    gateResult: null,
    skipReason: null,
    waitingReason: null,
    startedAt: 1_700_000_000_000,
    finishedAt: null,
    updatedAt: 1_700_000_001_000,
    ...overrides,
  };
}

function makeDetail(
  nodes: WorkflowRunNodeRecord[],
  runOverrides: Partial<WorkflowRunRecord> = {},
): WorkflowRunDetail {
  return {
    run: {
      id: 12,
      projectId: 1,
      issueId: 40,
      workflowDefinitionId: 1,
      teamId: 2,
      workflowNameSnapshot: "标准交付流",
      teamNameSnapshot: "核心研发小队",
      snapshot: {
        execution: {
          workflow:
            {} as WorkflowRunDetail["run"]["snapshot"]["execution"]["workflow"],
          team: {} as WorkflowRunDetail["run"]["snapshot"]["execution"]["team"],
          members: [],
        },
        overrides: [],
        skippedNodeIds: [],
        workspaceMode: "current_branch",
        targetBranch: null,
        worktreeSetupCommand: null,
        sourceContextSummary: null,
      },
      status: "running",
      revision: 1,
      activeNodeId: nodes.find((n) => n.status === "running")?.nodeId ?? null,
      anchorSessionId: 501,
      sourceSessionId: null,
      workspaceMode: "current_branch",
      workspacePath: "/repo",
      targetBranch: null,
      parentRunId: null,
      parentNodeId: null,
      nestingDepth: 0,
      directiveRoundsUsed: 0,
      lastDirectivePair: null,
      consecutivePairRounds: 0,
      startedAt: 1_700_000_000_000,
      finishedAt: null,
      updatedAt: 1_700_000_001_000,
      ...runOverrides,
    },
    nodes,
  };
}

function renderHeader(props: TeamCollabHeaderProps, locale: Locale = "zh") {
  return render(
    <I18nProvider fixedLocale={locale}>
      <TeamCollabHeader {...props} />
    </I18nProvider>,
  );
}

describe("TeamCollabHeader", () => {
  it("按「标题 → 状态 Badge → 小队名 → [revision > 1]」顺序渲染，并保留顶栏状态 badge 选择器", () => {
    const onOpenRetro = vi.fn();
    const { container, rerender, unmount } = renderHeader({
      detail: makeDetail([], { revision: 1, status: "running" }),
      onOpenRetro,
    });

    const header = container.querySelector(".wf-overview__header")!;
    expect(header).not.toBeNull();
    const identity = header.querySelector(".wf-overview__identity")!;
    const titleGroup = identity.querySelector(".wf-overview__title-group")!;
    expect(titleGroup.children[0]).toHaveTextContent("标准交付流");
    expect(titleGroup.children[1]).toHaveTextContent("进行中");
    expect(titleGroup.children[1]).toHaveAttribute("data-slot", "badge");
    expect(identity.children[1]).toHaveTextContent("核心研发小队");
    expect(identity.children[1]).toHaveClass("wf-overview__team");
    expect(screen.queryByText(/第 \d+ 轮/)).toBeNull();
    expect(
      container
        .querySelector(".wf-overview__header [data-slot='badge']:last-child")
        ?.getAttribute("data-variant"),
    ).toBe("default");

    // revision > 1 时在小队名之后渲染轮次 Badge，且主状态 badge 选择器仍命中状态 Badge
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabHeader
          detail={makeDetail([], { revision: 2, status: "failed" })}
          onOpenRetro={onOpenRetro}
        />
      </I18nProvider>,
    );
    expect(identity.children[2]).toHaveTextContent("第 2 轮");
    expect(
      container
        .querySelector(".wf-overview__header [data-slot='badge']:last-child")
        ?.getAttribute("data-variant"),
    ).toBe("destructive");
    unmount();

    // 英文 locale 与其它终态 variant
    const { container: enContainer } = renderHeader(
      {
        detail: makeDetail([], { revision: 3, status: "completed" }),
        onOpenRetro,
      },
      "en",
    );
    expect(screen.getByText("Completed")).toBeInTheDocument();
    expect(screen.getByText("Revision 3")).toBeInTheDocument();
    expect(
      enContainer
        .querySelector(".wf-overview__header [data-slot='badge']:last-child")
        ?.getAttribute("data-variant"),
    ).toBe("secondary");
  });

  it("右侧放置 Retro 按钮；「完成本阶段」仅在 running && interactive 时渲染在最右并按 pendingNodeId 禁用", async () => {
    const user = userEvent.setup();
    const onOpenRetro = vi.fn();
    const onCompleteInteractiveNode = vi.fn();

    // 1. 反例：running 但非 interactive（agent）-> 不渲染完成本阶段
    const runningAgent = makeNode({
      nodeId: "n-agent",
      nodeType: "agent",
      status: "running",
    });
    const { container, rerender, unmount } = renderHeader({
      detail: makeDetail([runningAgent]),
      onOpenRetro,
      onCompleteInteractiveNode,
    });
    expect(screen.queryByRole("button", { name: "完成本阶段" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Retro 复盘" }));
    expect(onOpenRetro).toHaveBeenCalledTimes(1);

    // 2. 反例：interactive 但非 running（succeeded）-> 不渲染完成本阶段
    const doneInteractive = makeNode({
      nodeId: "n-int-done",
      nodeType: "interactive",
      status: "succeeded",
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabHeader
          detail={makeDetail([doneInteractive])}
          onOpenRetro={onOpenRetro}
          onCompleteInteractiveNode={onCompleteInteractiveNode}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("button", { name: "完成本阶段" })).toBeNull();

    // 3. 正例：running && interactive，省略 pendingNodeId 默认可用，且排在 Retro 右侧
    const runningInteractive = makeNode({
      nodeId: "n-int-run",
      nodeType: "interactive",
      status: "running",
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabHeader
          detail={makeDetail([runningInteractive])}
          onOpenRetro={onOpenRetro}
          onCompleteInteractiveNode={onCompleteInteractiveNode}
        />
      </I18nProvider>,
    );
    const actionsEl = container.querySelector(".wf-overview__actions")!;
    const buttons = within(actionsEl as HTMLElement).getAllByRole("button");
    expect(buttons.map((b) => b.textContent?.trim())).toEqual([
      "Retro 复盘",
      "完成本阶段",
    ]);
    expect(buttons[1]).toBeEnabled();

    await user.click(buttons[1]);
    expect(onCompleteInteractiveNode).toHaveBeenCalledWith(runningInteractive);

    // 4. pendingNodeId 匹配其它节点时仍可用；匹配当前节点时禁用
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabHeader
          detail={makeDetail([runningInteractive])}
          pendingNodeId="other-node"
          onOpenRetro={onOpenRetro}
          onCompleteInteractiveNode={onCompleteInteractiveNode}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "完成本阶段" })).toBeEnabled();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabHeader
          detail={makeDetail([runningInteractive])}
          pendingNodeId="n-int-run"
          onOpenRetro={onOpenRetro}
          onCompleteInteractiveNode={onCompleteInteractiveNode}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "完成本阶段" })).toBeDisabled();
    unmount();

    // 5. 省略 onCompleteInteractiveNode 时点击不报错
    renderHeader(
      {
        detail: makeDetail([runningInteractive]),
        onOpenRetro,
      },
      "en",
    );
    await user.click(screen.getByRole("button", { name: "Complete stage" }));
  });
});

describe("TeamCollabStickyStatus", () => {
  it("渲染单行正在处理状态并在存在 sessionId 时展示会话按钮、省略 onOpenMemberTab 点击不报错", async () => {
    const user = userEvent.setup();
    const node = makeNode({ nodeId: "n-int", sessionId: 501 });
    const onOpenMemberTab = vi.fn();

    const { rerender, unmount } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabStickyStatus
          target={{
            label: "架构师",
            summary: "read: src/app.ts",
            node,
            sessionId: 501,
          }}
          onOpenMemberTab={onOpenMemberTab}
        />
      </I18nProvider>,
    );

    const statusBar = screen.getByRole("status");
    expect(statusBar).toHaveTextContent("正在处理");
    expect(statusBar).toHaveTextContent("架构师");
    expect(statusBar).toHaveTextContent("read: src/app.ts");
    await user.click(screen.getByRole("button", { name: "在 Tab 打开会话" }));
    expect(onOpenMemberTab).toHaveBeenCalledWith(501, node);

    // 省略 onOpenMemberTab 时点击不报错
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabStickyStatus
          target={{
            label: "架构师",
            summary: "read: src/app.ts",
            node,
            sessionId: 501,
          }}
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "在 Tab 打开会话" }));

    // sessionId 为 null 时隐藏会话按钮
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabStickyStatus
          target={{
            label: "构建检查",
            summary: "脚本执行中",
            node: makeNode({ nodeType: "script", sessionId: null }),
            sessionId: null,
          }}
          onOpenMemberTab={onOpenMemberTab}
        />
      </I18nProvider>,
    );
    expect(
      screen.queryByRole("button", { name: "在 Tab 打开会话" }),
    ).toBeNull();
    unmount();

    render(
      <I18nProvider fixedLocale="en">
        <TeamCollabStickyStatus
          target={{
            label: "Architect",
            summary: "Streaming JSON events…",
            node,
            sessionId: 501,
          }}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Processing");
  });
});

describe("resolveTeamCollabStickyTarget", () => {
  it("非运行态（succeeded / failed）script 节点返回 null，仅运行中 script 节点命中状态条", () => {
    const succeededScript = makeNode({
      nodeId: "n-script-ok",
      name: "单测检查",
      nodeType: "script",
      status: "succeeded",
      memberNameSnapshot: null,
      sessionId: null,
    });
    const failedScript = makeNode({
      nodeId: "n-script-fail",
      name: "类型检查",
      nodeType: "script",
      status: "failed",
      memberNameSnapshot: null,
      sessionId: null,
    });
    const runningScript = makeNode({
      nodeId: "n-script-run",
      name: "构建检查",
      nodeType: "script",
      status: "running",
      memberNameSnapshot: null,
      sessionId: null,
    });

    expect(
      resolveTeamCollabStickyTarget({
        detail: makeDetail([succeededScript]),
        slots: [],
        liveActivityByNodeId: {},
        liveStreamReceivingLabel: "接收中",
        scriptRunningLabel: "脚本执行中",
      }),
    ).toBeNull();

    expect(
      resolveTeamCollabStickyTarget({
        detail: makeDetail([failedScript]),
        slots: [],
        liveActivityByNodeId: {},
        liveStreamReceivingLabel: "接收中",
        scriptRunningLabel: "脚本执行中",
      }),
    ).toBeNull();

    expect(
      resolveTeamCollabStickyTarget({
        detail: makeDetail([succeededScript, failedScript, runningScript]),
        slots: [],
        liveActivityByNodeId: {},
        liveStreamReceivingLabel: "接收中",
        scriptRunningLabel: "脚本执行中",
      }),
    ).toMatchObject({
      label: "构建检查",
      summary: "脚本执行中",
      node: runningScript,
      sessionId: null,
    });
  });
});
