import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  launchRunManualRetro,
  getWorkflowRunTelemetryAndEval,
} from "../../../shared/commands/workflow-eval-commands";
import {
  completeWorkflowInteractiveNode,
  decideWorkflowGate,
  listWorkflowRuns,
  type WorkflowRunDetail,
  type WorkflowRunNodeRecord,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { useWorkflowRunEval } from "./team-collab/use-workflow-run-eval";
import { useWorkflowBridgeDialogs } from "./use-workflow-bridge-dialogs";
import { useSingleWindowWorkflowBridge } from "./use-single-window-workflow-bridge";
import {
  useWorkflowBridgeActions,
  type UseWorkflowBridgeActionsOptions,
} from "./use-workflow-bridge-actions";

const spies = vi.hoisted(() => ({
  lastTeamProps: null as Record<string, unknown> | null,
  lastMemberHostProps: null as Record<string, unknown> | null,
  promoteAnchorSessionId: 777 as number | null,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock("../../../shared/commands/workflow-run-commands", async (orig) => ({
  ...(await orig<
    typeof import("../../../shared/commands/workflow-run-commands")
  >()),
  listWorkflowRuns: vi.fn(),
  decideWorkflowGate: vi.fn(),
  completeWorkflowInteractiveNode: vi.fn(),
}));
vi.mock("../../../shared/commands/workflow-eval-commands", async (orig) => ({
  ...(await orig<
    typeof import("../../../shared/commands/workflow-eval-commands")
  >()),
  getWorkflowRunTelemetryAndEval: vi.fn(),
  launchRunManualRetro: vi.fn(),
}));
vi.mock("../../../shared/commands/workflow-commands", () => ({
  listWorkflowDefinitions: vi.fn().mockResolvedValue({ workflows: [] }),
}));
vi.mock("../../../shared/commands/agent-team-commands", () => ({
  listAgentTeams: vi.fn().mockResolvedValue({ teams: [] }),
}));

vi.mock("./team-collab-overview-panel", () => ({
  TeamCollabOverviewPanel: (props: Record<string, unknown>) => {
    spies.lastTeamProps = props;
    const sessions =
      (props.sessions as Array<{ sessionId: number; title?: string }>) ?? [];
    return (
      <div
        data-session-count={String(sessions.length)}
        data-session-titles={sessions.map((s) => s.title ?? "").join(",")}
        data-testid="stability-team-panel"
        data-waiting={String(props.isWaitingConfirmation)}
      />
    );
  },
}));

vi.mock("./workflow-member-tab-host", () => ({
  WorkflowMemberTabHost: (props: Record<string, unknown>) => {
    spies.lastMemberHostProps = props;
    const session = props.session as {
      sessionId: number;
      title?: string;
    } | null;
    return (
      <div
        data-session-id={session ? String(session.sessionId) : "null"}
        data-session-title={session?.title ?? ""}
        data-testid="stability-member-host"
      />
    );
  },
}));

vi.mock("./workflow-gate-dialogs", () => ({
  WorkflowGateDialogs: (props: Record<string, unknown>) => (
    <div
      data-kind={String(props.kind)}
      data-nodes-length={String((props.nodes as unknown[]).length)}
      data-open={String(props.open)}
      data-testid="stability-gate-dialogs"
    >
      <button
        type="button"
        onClick={() =>
          void (
            props.onConfirmRejectTo as (
              node: WorkflowRunNodeRecord,
              targetNodeId: string,
              reason: string,
            ) => Promise<void>
          )(props.targetNode as WorkflowRunNodeRecord, "n0", "返工")
        }
      >
        confirm-reject
      </button>
      <button
        type="button"
        onClick={() =>
          void (
            props.onConfirmRerun as (
              node: WorkflowRunNodeRecord,
              reason: string,
            ) => Promise<void>
          )(props.targetNode as WorkflowRunNodeRecord, "重跑")
        }
      >
        confirm-rerun
      </button>
      <button
        type="button"
        onClick={() => (props.onOpenChange as (open: boolean) => void)(false)}
      >
        close-gate
      </button>
    </div>
  ),
}));

vi.mock("./promote-to-workflow-dialog", () => ({
  PromoteToWorkflowDialog: (props: Record<string, unknown>) => {
    const session = props.session as { sessionId: number } | null;
    return (
      <div
        data-open={String(props.open)}
        data-session-id={session ? String(session.sessionId) : "null"}
        data-testid="stability-promote-dialog"
      >
        <button
          type="button"
          onClick={() =>
            (props.onPromoted as (detail: WorkflowRunDetail) => void)(
              makeDetail(88, spies.promoteAnchorSessionId),
            )
          }
        >
          confirm-promote
        </button>
        <button
          type="button"
          onClick={() => (props.onOpenChange as (open: boolean) => void)(false)}
        >
          close-promote
        </button>
      </div>
    );
  },
}));

const wrapper = ({ children }: { children: ReactNode }) => (
  <I18nProvider fixedLocale="zh">{children}</I18nProvider>
);

function makeNode(
  runId: number,
  nodeId: string,
  sessionId: number | null,
  status: WorkflowRunNodeRecord["status"] = "running",
  memberNameSnapshot = "成员",
): WorkflowRunNodeRecord {
  return {
    id: runId * 100 + (sessionId ?? 1),
    runId,
    nodeId,
    nodeOrder: 0,
    name: `节点-${nodeId}`,
    nodeType: "agent",
    status,
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    rejectToNodeId: null,
    requireConfirmAfter: false,
    reportMode: "card",
    teamMemberId: 1,
    memberNameSnapshot,
    agentTypeSnapshot: "claude",
    sessionId,
    gateDecision: null,
    gateReason: null,
    summary: null,
    gateResult: null,
    skipReason: null,
    waitingReason: null,
    startedAt: 1000,
    finishedAt: null,
    updatedAt: 2000,
  };
}

function makeDetail(
  id: number,
  anchorSessionId: number | null,
  nodes: WorkflowRunNodeRecord[] = [makeNode(id, "n0", anchorSessionId)],
): WorkflowRunDetail {
  return {
    run: {
      id,
      projectId: 1,
      issueId: 40,
      workflowDefinitionId: 1,
      teamId: 1,
      workflowNameSnapshot: "交付流",
      teamNameSnapshot: "小队",
      snapshot: {
        execution: { members: [] },
        overrides: [],
        skippedNodeIds: [],
        workspaceMode: "worktree",
        targetBranch: "main",
        worktreeSetupCommand: null,
        sourceContextSummary: null,
      } as unknown as WorkflowRunDetail["run"]["snapshot"],
      status: "waiting_approval",
      revision: 1,
      activeNodeId: nodes[0]?.nodeId ?? "n0",
      anchorSessionId,
      sourceSessionId: null,
      workspaceMode: "worktree",
      workspacePath: "/tmp/wt",
      targetBranch: "main",
      parentRunId: null,
      parentNodeId: null,
      nestingDepth: 0,
      directiveRoundsUsed: 0,
      lastDirectivePair: null,
      consecutivePairRounds: 0,
      startedAt: 1000,
      finishedAt: null,
      updatedAt: 2000,
    },
    nodes,
  };
}

describe("Ticket 02 桥接回调与派生对象引用稳定化", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    spies.lastTeamProps = null;
    spies.lastMemberHostProps = null;
    spies.promoteAnchorSessionId = 777;
    vi.mocked(listWorkflowRuns).mockResolvedValue({ runs: [] });
    vi.mocked(decideWorkflowGate).mockResolvedValue(makeDetail(12, 100));
    vi.mocked(completeWorkflowInteractiveNode).mockResolvedValue(
      makeDetail(12, 100),
    );
    vi.mocked(getWorkflowRunTelemetryAndEval).mockResolvedValue({
      runId: 12,
      telemetry: [],
      eval: null,
    });
    vi.mocked(launchRunManualRetro).mockResolvedValue({
      sessionId: 901,
    } as Awaited<ReturnType<typeof launchRunManualRetro>>);
  });

  it("useWorkflowBridgeActions 稳定 7 个面板回调、handlePromoteToWorkflow、renderMemberTabContent、memberTabsBySessionId 与 dialogsNode", async () => {
    const user = userEvent.setup();
    const anchor = makeAgentSession({
      sessionId: 100,
      issueId: 40,
      title: "主卡",
    });
    const member501 = makeAgentSession({
      sessionId: 501,
      issueId: 40,
      title: "成员A-v1",
      workflowRunNodeId: "run:12:node:n1:attempt:1",
    });
    const unrelated = makeAgentSession({
      sessionId: 999,
      issueId: 99,
      title: "无关-v1",
    });
    const node501 = makeNode(12, "n1", 501, "running", "架构师");
    const run12 = makeDetail(12, 100, [
      makeNode(12, "n0", 100, "waiting_approval", "主责"),
      node501,
    ]);
    const run13 = makeDetail(13, 200, [
      makeNode(13, "m0", 200, "succeeded", "另一组"),
    ]);
    const onOpenMemberTab = vi.fn();
    const onSelectSessionId = vi.fn();
    const onActivateSessionsView = vi.fn();
    const refreshRuns = vi.fn().mockResolvedValue([]);
    const refreshSessions = vi.fn().mockResolvedValue([]);

    const baseOpts: UseWorkflowBridgeActionsOptions = {
      runsByDisplaySessionId: { 100: run12, 200: run13 },
      openMemberSessionIdsByRunId: { 12: [501], 13: [200] },
      sessionsById: new Map([
        [100, anchor],
        [501, member501],
        [999, unrelated],
      ]),
      selectedDisplaySessionId: 100,
      externalWaitingConfirmSessionIds: new Set([100]),
      onOpenMemberTab,
      onSelectSessionId,
      onActivateSessionsView,
      refreshRuns,
      refreshSessions,
      loadLocalIssues: vi.fn().mockResolvedValue([]),
      onNoticeError: vi.fn(),
    };

    const { result, rerender } = renderHook(
      (props: UseWorkflowBridgeActionsOptions) =>
        useWorkflowBridgeActions(props),
      { initialProps: baseOpts, wrapper },
    );

    expect(result.current.dialogsNode).toBeNull();
    const initialRenderTeam = result.current.renderTeamCollabContent;
    const initialPromote = result.current.handlePromoteToWorkflow;
    const initialRenderMember = result.current.renderMemberTabContent;
    const initialMemberTabs = result.current.memberTabsBySessionId;

    const onOpenChangesDrawer = vi.fn();
    const onOpenDiffPath = vi.fn();
    const onSessionSubagentsChange = vi.fn();
    const teamNode = initialRenderTeam?.({
      isActive: true,
      onOpenFilePath: vi.fn(),
      onOpenDiffPath,
      onOpenChangesDrawer,
      onSessionSubagentsChange,
    });
    const teamView = render(
      <I18nProvider fixedLocale="zh">{teamNode}</I18nProvider>,
    );
    await screen.findByTestId("stability-team-panel");
    expect(spies.lastTeamProps?.isWaitingConfirmation).toBe(true);
    expect(spies.lastTeamProps?.onOpenChangesDrawer).toBe(onOpenChangesDrawer);
    expect(spies.lastTeamProps?.onOpenDiffPath).toBe(onOpenDiffPath);
    expect(spies.lastTeamProps?.onSessionSubagentsChange).toBe(
      onSessionSubagentsChange,
    );
    const initialTeamCallbacks = {
      onApproveGate: spies.lastTeamProps?.onApproveGate,
      onCompleteInteractiveNode: spies.lastTeamProps?.onCompleteInteractiveNode,
      onRefreshRun: spies.lastTeamProps?.onRefreshRun,
      onOpenMemberTab: spies.lastTeamProps?.onOpenMemberTab,
      onOpenRetroDeepDiveSession:
        spies.lastTeamProps?.onOpenRetroDeepDiveSession,
      onRejectToUpstream: spies.lastTeamProps?.onRejectToUpstream,
      onRerunNode: spies.lastTeamProps?.onRerunNode,
    };

    const memberView = render(
      <I18nProvider fixedLocale="zh">
        {initialMemberTabs[100][0].content}
      </I18nProvider>,
    );
    expect(await screen.findByTestId("stability-member-host")).toHaveAttribute(
      "data-session-title",
      "成员A-v1",
    );
    expect(initialMemberTabs[100][0].status).toBe("running");
    expect(initialMemberTabs[200][0].status).toBe("completed");

    // 无关会话更新 + externalWaitingConfirmSessionIds 新 Set（目标 100 状态未变）
    const nextUnrelated = { ...unrelated, title: "无关-v2" };
    const nextSessionsById = new Map([
      [100, anchor],
      [501, member501],
      [999, nextUnrelated],
    ]);
    rerender({
      ...baseOpts,
      sessionsById: nextSessionsById,
      externalWaitingConfirmSessionIds: new Set([100, 999]),
    });

    expect(result.current.renderTeamCollabContent).toBe(initialRenderTeam);
    expect(result.current.handlePromoteToWorkflow).toBe(initialPromote);
    expect(result.current.renderMemberTabContent).toBe(initialRenderMember);
    expect(result.current.memberTabsBySessionId).toBe(initialMemberTabs);
    expect(result.current.memberTabsBySessionId[100]).toBe(
      initialMemberTabs[100],
    );
    expect(result.current.memberTabsBySessionId[100][0]).toBe(
      initialMemberTabs[100][0],
    );

    // 仅 run12 成员 501 会话变化：renderTeamCollabContent 与 memberTabsBySessionId 仍保持 ===，但面板与成员宿主的 session 实时更新
    const member501V2 = { ...member501, title: "成员A-v2" };
    rerender({
      ...baseOpts,
      sessionsById: new Map([
        [100, anchor],
        [501, member501V2],
        [999, nextUnrelated],
      ]),
      externalWaitingConfirmSessionIds: new Set([100, 999]),
    });
    expect(result.current.renderTeamCollabContent).toBe(initialRenderTeam);
    expect(result.current.memberTabsBySessionId).toBe(initialMemberTabs);
    await waitFor(() =>
      expect(screen.getByTestId("stability-team-panel")).toHaveAttribute(
        "data-session-titles",
        "主卡,成员A-v2",
      ),
    );
    expect(screen.getByTestId("stability-member-host")).toHaveAttribute(
      "data-session-title",
      "成员A-v2",
    );
    memberView.unmount();

    // run13 关闭成员 Tab 时触发 prevByRunId 清理，再次打开时重新创建；run13 变化时 run12 继续复用
    const run13V2 = makeDetail(13, 200, [
      makeNode(13, "m0", 200, "waiting_approval", "另一组-新"),
    ]);
    rerender({
      ...baseOpts,
      openMemberSessionIdsByRunId: { 12: [501] },
      runsByDisplaySessionId: { 100: run12, 200: run13V2 },
      sessionsById: new Map([
        [100, anchor],
        [501, member501V2],
        [999, nextUnrelated],
      ]),
    });
    expect(result.current.memberTabsBySessionId[100]).toBe(
      initialMemberTabs[100],
    );
    expect(result.current.memberTabsBySessionId[200]).toBeUndefined();

    rerender({
      ...baseOpts,
      runsByDisplaySessionId: { 100: run12, 200: run13V2 },
      sessionsById: new Map([
        [100, anchor],
        [501, member501V2],
        [999, nextUnrelated],
      ]),
    });
    expect(result.current.memberTabsBySessionId).not.toBe(initialMemberTabs);
    expect(result.current.memberTabsBySessionId[100]).toBe(
      initialMemberTabs[100],
    );
    expect(result.current.memberTabsBySessionId[200]).not.toBe(
      initialMemberTabs[200],
    );

    // 验证 7 个回调引用完全稳定且在依赖更新后调用最新目标
    const onOpenMemberTabV2 = vi.fn();
    const onSelectSessionIdV2 = vi.fn();
    const onActivateSessionsViewV2 = vi.fn();
    rerender({
      ...baseOpts,
      selectedDisplaySessionId: 100,
      runsByDisplaySessionId: { 100: run12, 200: run13V2 },
      onOpenMemberTab: onOpenMemberTabV2,
      onSelectSessionId: onSelectSessionIdV2,
      onActivateSessionsView: onActivateSessionsViewV2,
      sessionsById: new Map([
        [100, anchor],
        [501, member501V2],
        [999, nextUnrelated],
      ]),
    });
    const rerenderedTeamNode = result.current.renderTeamCollabContent?.({
      isActive: true,
      onOpenFilePath: vi.fn(),
      onOpenDiffPath: vi.fn(),
      onOpenChangesDrawer: vi.fn(),
    });
    teamView.rerender(
      <I18nProvider fixedLocale="zh">{rerenderedTeamNode}</I18nProvider>,
    );
    await screen.findByTestId("stability-team-panel");
    expect(spies.lastTeamProps?.onApproveGate).toBe(
      initialTeamCallbacks.onApproveGate,
    );
    expect(spies.lastTeamProps?.onCompleteInteractiveNode).toBe(
      initialTeamCallbacks.onCompleteInteractiveNode,
    );
    expect(spies.lastTeamProps?.onRefreshRun).toBe(
      initialTeamCallbacks.onRefreshRun,
    );
    expect(spies.lastTeamProps?.onOpenMemberTab).toBe(
      initialTeamCallbacks.onOpenMemberTab,
    );
    expect(spies.lastTeamProps?.onOpenRetroDeepDiveSession).toBe(
      initialTeamCallbacks.onOpenRetroDeepDiveSession,
    );
    expect(spies.lastTeamProps?.onRejectToUpstream).toBe(
      initialTeamCallbacks.onRejectToUpstream,
    );
    expect(spies.lastTeamProps?.onRerunNode).toBe(
      initialTeamCallbacks.onRerunNode,
    );

    await act(async () => {
      (
        initialTeamCallbacks.onApproveGate as (n: WorkflowRunNodeRecord) => void
      )(node501);
      (
        initialTeamCallbacks.onCompleteInteractiveNode as (
          n: WorkflowRunNodeRecord,
        ) => void
      )(node501);
      (initialTeamCallbacks.onRefreshRun as () => void)();
      (initialTeamCallbacks.onOpenMemberTab as (id: number) => void)(501);
      (initialTeamCallbacks.onOpenRetroDeepDiveSession as (id: number) => void)(
        901,
      );
    });
    expect(decideWorkflowGate).toHaveBeenCalledWith({
      runId: 12,
      nodeId: "n1",
      action: "approve",
    });
    expect(completeWorkflowInteractiveNode).toHaveBeenCalledWith({
      runId: 12,
      nodeId: "n1",
    });
    expect(onOpenMemberTabV2).toHaveBeenCalledWith(100, 501);
    expect(onSelectSessionIdV2).toHaveBeenCalledWith(901);
    expect(onActivateSessionsViewV2).toHaveBeenCalled();

    // 打开 gate dialog（验证 reject_to、rerun 与关闭回到 null）
    act(() => {
      (
        initialTeamCallbacks.onRejectToUpstream as (
          n: WorkflowRunNodeRecord,
        ) => void
      )(node501);
    });
    const dialogsOpen1 = result.current.dialogsNode;
    expect(dialogsOpen1).not.toBeNull();
    // 无关 sessions 更新不重建 dialogsNode
    rerender({
      ...baseOpts,
      runsByDisplaySessionId: { 100: run12, 200: run13V2 },
      sessionsById: new Map([
        [100, anchor],
        [501, { ...member501V2, title: "成员A-v3" }],
        [999, nextUnrelated],
      ]),
    });
    expect(result.current.dialogsNode).toBe(dialogsOpen1);

    const dialogView = render(
      <I18nProvider fixedLocale="zh">
        {result.current.dialogsNode}
      </I18nProvider>,
    );
    expect(screen.getByTestId("stability-gate-dialogs")).toHaveAttribute(
      "data-kind",
      "reject_to",
    );
    await user.click(screen.getByRole("button", { name: "confirm-reject" }));
    expect(decideWorkflowGate).toHaveBeenCalledWith({
      runId: 12,
      nodeId: "n1",
      action: "reject_to",
      targetNodeId: "n0",
      reason: "返工",
    });
    await user.click(screen.getByRole("button", { name: "close-gate" }));
    expect(result.current.dialogsNode).toBeNull();

    act(() => {
      (initialTeamCallbacks.onRerunNode as (n: WorkflowRunNodeRecord) => void)(
        node501,
      );
    });
    dialogView.rerender(
      <I18nProvider fixedLocale="zh">
        {result.current.dialogsNode}
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "confirm-rerun" }));
    expect(decideWorkflowGate).toHaveBeenCalledWith({
      runId: 12,
      nodeId: "n1",
      action: "rerun",
      reason: "重跑",
    });
    await user.click(screen.getByRole("button", { name: "close-gate" }));
    expect(result.current.dialogsNode).toBeNull();

    // handlePromoteToWorkflow 读取最新 sessionsById，弹窗回调与关闭回到 null
    act(() => {
      initialPromote(999);
    });
    dialogView.rerender(
      <I18nProvider fixedLocale="zh">
        {result.current.dialogsNode}
      </I18nProvider>,
    );
    expect(screen.getByTestId("stability-promote-dialog")).toHaveAttribute(
      "data-session-id",
      "999",
    );
    await user.click(screen.getByRole("button", { name: "confirm-promote" }));
    expect(onSelectSessionId).toHaveBeenCalledWith(777);
    spies.promoteAnchorSessionId = null;
    await user.click(screen.getByRole("button", { name: "confirm-promote" }));
    expect(onSelectSessionId).toHaveBeenLastCalledWith(-88);
    await user.click(screen.getByRole("button", { name: "close-promote" }));
    expect(result.current.dialogsNode).toBeNull();

    // 切换 selectedDisplaySessionId 为 null 后，已缓存的 5 个面板回调安全空操作
    vi.mocked(decideWorkflowGate).mockClear();
    vi.mocked(completeWorkflowInteractiveNode).mockClear();
    onOpenMemberTabV2.mockClear();
    rerender({
      ...baseOpts,
      selectedDisplaySessionId: null,
      onOpenMemberTab: onOpenMemberTabV2,
      sessionsById: new Map([
        [100, anchor],
        [501, { ...member501V2, title: "成员A-v3" }],
        [999, nextUnrelated],
      ]),
    });
    act(() => {
      (
        initialTeamCallbacks.onApproveGate as (n: WorkflowRunNodeRecord) => void
      )(node501);
      (
        initialTeamCallbacks.onCompleteInteractiveNode as (
          n: WorkflowRunNodeRecord,
        ) => void
      )(node501);
      (initialTeamCallbacks.onOpenMemberTab as (id: number) => void)(501);
      (
        initialTeamCallbacks.onRejectToUpstream as (
          n: WorkflowRunNodeRecord,
        ) => void
      )(node501);
      (initialTeamCallbacks.onRerunNode as (n: WorkflowRunNodeRecord) => void)(
        node501,
      );
    });
    expect(decideWorkflowGate).not.toHaveBeenCalled();
    expect(completeWorkflowInteractiveNode).not.toHaveBeenCalled();
    expect(onOpenMemberTabV2).not.toHaveBeenCalled();
    expect(result.current.dialogsNode).toBeNull();

    // 成员宿主实时读取 sessionsById，不依赖重建 renderMemberTabContent，且透传可选 subagent 属性
    teamView.unmount();
    dialogView.unmount();
    const onOpenSubagentTab = vi.fn();
    const onMemberSubagentsChange = vi.fn();
    const memberNode = initialRenderMember(501, {
      activeSubagentId: "sub-1",
      isActive: true,
      onOpenFilePath: vi.fn(),
      onOpenSubagentTab,
      onSessionSubagentsChange: onMemberSubagentsChange,
    });
    render(<I18nProvider fixedLocale="zh">{memberNode}</I18nProvider>);
    expect(await screen.findByTestId("stability-member-host")).toHaveAttribute(
      "data-session-title",
      "成员A-v3",
    );
    expect(spies.lastMemberHostProps?.activeSubagentId).toBe("sub-1");
    expect(spies.lastMemberHostProps?.onOpenSubagentTab).toBe(
      onOpenSubagentTab,
    );
    expect(spies.lastMemberHostProps?.onSessionSubagentsChange).toBeUndefined();

    // 非流式运行成员（如 100，waiting_approval）透传 onSessionSubagentsChange
    const waitingMemberNode = result.current.renderMemberTabContent(100, {
      activeSubagentId: "sub-2",
      isActive: true,
      onOpenFilePath: vi.fn(),
      onOpenSubagentTab,
      onSessionSubagentsChange: onMemberSubagentsChange,
    });
    render(<I18nProvider fixedLocale="zh">{waitingMemberNode}</I18nProvider>);
    await waitFor(() =>
      expect(spies.lastMemberHostProps?.onSessionSubagentsChange).toBe(
        onMemberSubagentsChange,
      ),
    );

    // 不在 externalWaitingConfirmSessionIds 中时 isWaitingConfirmation 为 false
    rerender({
      ...baseOpts,
      externalWaitingConfirmSessionIds: new Set([999]),
    });
    const nonWaitingTeam = render(
      <I18nProvider fixedLocale="zh">
        {result.current.renderTeamCollabContent?.({
          isActive: true,
          onOpenFilePath: vi.fn(),
          onOpenDiffPath: vi.fn(),
          onOpenChangesDrawer: vi.fn(),
        })}
      </I18nProvider>,
    );
    await waitFor(() =>
      expect(spies.lastTeamProps?.isWaitingConfirmation).toBe(false),
    );
    nonWaitingTeam.unmount();
  });

  it("useSingleWindowWorkflowBridge 空 externalExecutionMetaBySessionId 复用 wf 引用，且无 render 期 setState 完成已读同步", async () => {
    const waitingRun = makeDetail(30, null, [
      makeNode(30, "n0", null, "waiting_approval"),
    ]);
    vi.mocked(listWorkflowRuns).mockResolvedValue({ runs: [waitingRun] });

    const baseProps = {
      projects: [{ id: 1, hiddenInAll: false }],
      allSessions: [],
      selectedSessionId: null,
      activeView: "sessions",
      isDraftActive: false,
      projectScope: "all" as const,
      unreadAttentionSessionIds: new Set<number>(),
      attentionBadgeCount: 0,
      setSelectedSessionId: vi.fn(),
      onSelectRealSession: vi.fn(),
      onOpenRealSessionById: vi.fn().mockResolvedValue(undefined),
      onActivateSessionsView: vi.fn(),
      onTouchProjectMru: vi.fn(),
      refreshSessions: vi.fn().mockResolvedValue([]),
      loadLocalIssues: vi.fn().mockResolvedValue([]),
      onNoticeError: vi.fn(),
    };

    type BridgeTestProps = typeof baseProps & {
      externalExecutionMetaBySessionId?: Record<
        number,
        { kind: "team"; teamName: string }
      >;
    };
    const { result, rerender } = renderHook(
      (props: BridgeTestProps) => useSingleWindowWorkflowBridge(props),
      {
        initialProps: {
          ...baseProps,
          externalExecutionMetaBySessionId: {},
        } as BridgeTestProps,
        wrapper,
      },
    );

    await waitFor(() =>
      expect(result.current.externalWaitingConfirmSessionIds.has(-30)).toBe(
        true,
      ),
    );
    const metaRefEmpty = result.current.executionMetaBySessionId;
    rerender({ ...baseProps, externalExecutionMetaBySessionId: undefined });
    expect(result.current.executionMetaBySessionId).toBe(metaRefEmpty);

    rerender({
      ...baseProps,
      externalExecutionMetaBySessionId: {
        77: { kind: "team", teamName: "外部" },
      },
    });
    expect(result.current.executionMetaBySessionId).not.toBe(metaRefEmpty);
    expect(result.current.executionMetaBySessionId[77]?.teamName).toBe("外部");

    // 选中并切离 waiting 合成会话：保持已读直到退出 waiting，再重复点击覆盖 markRead 幂等
    const syn30 = result.current.projectedSessions[0];
    act(() => {
      result.current.handleSelectSession(syn30);
      result.current.handleSelectSession(syn30);
    });
    expect(result.current.unreadAttentionSessionIds.has(-30)).toBe(false);
    rerender({ ...baseProps, activeView: "issues" });
    expect(result.current.unreadAttentionSessionIds.has(-30)).toBe(false);
  });

  it("useWorkflowBridgeDialogs 在 detail.nodes 缺失时回退空数组常量且不报错", () => {
    const { result } = renderHook(
      () =>
        useWorkflowBridgeDialogs({
          loadLocalIssues: vi.fn().mockResolvedValue([]),
          onSelectSessionId: vi.fn(),
          onActivateSessionsView: vi.fn(),
          refreshRuns: vi.fn().mockResolvedValue([]),
          refreshSessions: vi.fn().mockResolvedValue([]),
        }),
      { wrapper },
    );

    const detailWithoutNodes = {
      ...makeDetail(12, 100),
      nodes: undefined,
    } as unknown as WorkflowRunDetail;
    act(() => {
      result.current.openGateDialog({
        detail: detailWithoutNodes,
        kind: "rerun",
        targetNode: makeNode(12, "n0", 100),
        reviewMode: false,
      });
    });
    render(
      <I18nProvider fixedLocale="zh">
        {result.current.dialogsNode}
      </I18nProvider>,
    );
    expect(screen.getByTestId("stability-gate-dialogs")).toHaveAttribute(
      "data-nodes-length",
      "0",
    );
  });

  it("useWorkflowRunEval 的 launchManualRetro 不因 onManualRetroLaunched 新闭包失稳并调用最新回调", async () => {
    const firstCb = vi.fn();
    const latestCb = vi.fn();
    const { result, rerender } = renderHook(
      ({ cb }: { cb: (sessionId: number) => void }) =>
        useWorkflowRunEval({
          runId: 12,
          status: "completed",
          onManualRetroLaunched: cb,
        }),
      { initialProps: { cb: firstCb }, wrapper },
    );

    const initialLaunch = result.current.launchManualRetro;
    rerender({ cb: latestCb });
    expect(result.current.launchManualRetro).toBe(initialLaunch);

    await act(async () => {
      await initialLaunch({ prompt: "复盘" } as Parameters<
        typeof initialLaunch
      >[0]);
    });
    expect(firstCb).not.toHaveBeenCalled();
    expect(latestCb).toHaveBeenCalledWith(901);
  });
});
