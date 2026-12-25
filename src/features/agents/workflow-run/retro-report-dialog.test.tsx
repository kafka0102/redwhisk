import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { copyTextToClipboard } from "../../../shared/commands/copy-text-to-clipboard";
import { listProjects } from "../../../shared/commands/project-management-commands";
import {
  generateRetroReport,
  getWorkflowRunTelemetryAndEval,
  launchRetroDeepDiveSession,
  launchRunManualRetro,
  listRetroReports,
  type RetroReportRecord,
} from "../../../shared/commands/workflow-eval-commands";
import {
  listWorkflowRunEvents,
  type WorkflowRunDetail,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { useRetroReportDialog } from "../../../shared/workflow-eval/use-retro-report-dialog";
import { RetroReportDialog } from "./retro-report-dialog";
import { TeamCollabOverviewPanel } from "./team-collab-overview-panel";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("../../../shared/commands/workflow-run-commands", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../shared/commands/workflow-run-commands")
    >();
  return {
    ...actual,
    listWorkflowRunEvents: vi.fn(),
  };
});

vi.mock("../../../shared/commands/workflow-directive-commands", () => ({
  listWorkflowPlanRevisions: vi.fn().mockResolvedValue({ revisions: [] }),
  decideWorkflowPlanRevision: vi.fn(),
  listChildIssues: vi.fn().mockResolvedValue({ issues: [] }),
  dispatchWorkflowDirective: vi.fn(),
}));

vi.mock("../../../shared/commands/workflow-eval-commands", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../shared/commands/workflow-eval-commands")
    >();
  return {
    ...actual,
    getWorkflowRunTelemetryAndEval: vi.fn().mockResolvedValue({
      runId: 12,
      telemetry: [],
      eval: null,
    }),
    applyRunEvalRecommendation: vi.fn(),
    launchRunManualRetro: vi.fn(),
    listRetroReports: vi.fn(),
    generateRetroReport: vi.fn(),
    launchRetroDeepDiveSession: vi.fn(),
  };
});

vi.mock(
  "../../../shared/commands/project-management-commands",
  async (orig) => {
    const actual =
      await orig<
        typeof import("../../../shared/commands/project-management-commands")
      >();
    return {
      ...actual,
      listProjects: vi.fn(),
    };
  },
);

vi.mock("../../../shared/commands/copy-text-to-clipboard", () => ({
  copyTextToClipboard: vi.fn(),
}));

const listWorkflowRunEventsMock = vi.mocked(listWorkflowRunEvents);
const getTelemetryAndEvalMock = vi.mocked(getWorkflowRunTelemetryAndEval);
const listRetroReportsMock = vi.mocked(listRetroReports);
const generateRetroReportMock = vi.mocked(generateRetroReport);
const launchDeepDiveMock = vi.mocked(launchRetroDeepDiveSession);
const launchManualRetroMock = vi.mocked(launchRunManualRetro);
const listProjectsMock = vi.mocked(listProjects);
const copyTextMock = vi.mocked(copyTextToClipboard);

function makeReport(
  overrides: Partial<RetroReportRecord> = {},
): RetroReportRecord {
  return {
    id: 301,
    projectId: 1,
    workflowDefinitionId: 5,
    runId: 12,
    scope: "single_run",
    analyzedSessionCount: 3,
    skippedCleanSessionCount: 7,
    dimensions: [
      {
        dimension: "navigation",
        evidenceCount: 1,
        items: [
          {
            patternKey: "nav.missing_entry",
            targetHint: "CONTEXT.md",
            title: "模块入口定位耗时偏高",
            summary: "2 个会话反复全局搜索同一入口文件",
            hitSessionCount: 2,
            sampleExcerpts: ["rg -n TeamCollabOverviewPanel src/"],
            sessionIds: [101, 102],
            runIds: [12],
          },
        ],
      },
      { dimension: "automation_checks", evidenceCount: 0, items: [] },
      { dimension: "conventions", evidenceCount: 0, items: [] },
      { dimension: "agents_md", evidenceCount: 0, items: [] },
      { dimension: "tool_economy", evidenceCount: 0, items: [] },
      { dimension: "gate_config", evidenceCount: 0, items: [] },
      { dimension: "error_recovery", evidenceCount: 0, items: [] },
    ],
    summary: "已聚合 3 个高摩擦会话。",
    deepDiveSessionId: null,
    createdAt: 1_700_000_000_000,
    ...overrides,
  };
}

function makeRunDetail(
  status: WorkflowRunDetail["run"]["status"] = "completed",
): WorkflowRunDetail {
  return {
    run: {
      id: 12,
      issueId: 40,
      projectId: 1,
      workflowDefinitionId: 5,
      teamId: 1,
      workflowNameSnapshot: "标准交付流",
      teamNameSnapshot: "后端小队",
      snapshot: {
        execution: {
          members: [],
        },
      },
      status,
      revision: 1,
      activeNodeId: null,
      sourceSessionId: null,
      anchorSessionId: null,
      targetBranch: null,
      workspaceMode: null,
      workspacePath: null,
      directiveRoundsUsed: 0,
      consecutivePairRounds: 0,
      lastDirectivePair: null,
      parentRunId: null,
      parentNodeId: null,
      nestingDepth: 0,
      startedAt: 1_700_000_000_000,
      finishedAt: status === "running" ? null : 1_700_000_010_000,
      updatedAt: 1_700_000_010_000,
    },
    nodes: [],
  } as unknown as WorkflowRunDetail;
}

function wrapI18n(ui: React.ReactElement) {
  return render(<I18nProvider fixedLocale="zh">{ui}</I18nProvider>);
}

beforeEach(() => {
  listWorkflowRunEventsMock.mockReset().mockResolvedValue({ events: [] });
  listRetroReportsMock.mockReset().mockResolvedValue({ reports: [] });
  generateRetroReportMock.mockReset();
  launchDeepDiveMock.mockReset();
  listProjectsMock.mockReset().mockResolvedValue({ projects: [] });
  copyTextMock.mockReset().mockResolvedValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("RetroReportDialog", () => {
  it("空态可触发 generateRetroReport 生成 7 维去重清单与高摩擦/跳过计数", async () => {
    const user = userEvent.setup();
    const report = makeReport();
    generateRetroReportMock.mockResolvedValue(report);

    wrapI18n(
      <RetroReportDialog
        open
        scope="single_run"
        projectId={1}
        runId={12}
        workflowDefinitionId={5}
        onOpenChange={vi.fn()}
      />,
    );

    const emptyBtn = await screen.findByRole("button", {
      name: "生成复盘证据清单",
    });
    await user.click(emptyBtn);

    expect(
      await screen.findByText("已取证高摩擦会话 3 个 / 已跳过干净会话 7 个"),
    ).toBeInTheDocument();
    expect(generateRetroReportMock).toHaveBeenCalledWith({
      projectId: 1,
      runId: 12,
      workflowDefinitionId: 5,
    });

    expect(screen.getByText("导航索引")).toBeInTheDocument();
    expect(screen.getByText("自动化检查")).toBeInTheDocument();
    expect(screen.getByText("规范约定")).toBeInTheDocument();
    expect(screen.getByText("AGENTS.md 指南")).toBeInTheDocument();
    expect(screen.getByText("工具经济性")).toBeInTheDocument();
    expect(screen.getByText("门禁配置")).toBeInTheDocument();
    expect(screen.getByText("错误恢复")).toBeInTheDocument();
    expect(screen.queryByText("automation_checks")).not.toBeInTheDocument();

    expect(screen.getByText("模块入口定位耗时偏高")).toBeInTheDocument();
    expect(
      screen.getByText("rg -n TeamCollabOverviewPanel src/"),
    ).toBeInTheDocument();
  });

  it("支持复制 Markdown 清单、展开折叠维度与交给 Agent 深度复盘（含无跳转回调安全兜底）", async () => {
    const user = userEvent.setup();
    const onOpenDeepDive = vi.fn();
    listRetroReportsMock.mockResolvedValue({ reports: [makeReport()] });
    launchDeepDiveMock.mockResolvedValue({ reportId: 301, sessionId: 888 });

    const { rerender } = wrapI18n(
      <RetroReportDialog
        open
        scope="single_run"
        projectId={1}
        runId={12}
        onOpenChange={vi.fn()}
        onOpenDeepDiveSession={onOpenDeepDive}
      />,
    );

    expect(await screen.findByText("模块入口定位耗时偏高")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "导航索引" }));
    expect(screen.queryByText("模块入口定位耗时偏高")).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "复制清单（Markdown）" }),
    );
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "已复制清单" }),
      ).toBeInTheDocument();
    });
    expect(copyTextMock).toHaveBeenCalledTimes(1);
    expect(copyTextMock.mock.calls[0]?.[0]).toContain("模块入口定位耗时偏高");

    await user.click(screen.getByRole("button", { name: "已复制清单" }));
    await waitFor(() => {
      expect(copyTextMock).toHaveBeenCalledTimes(2);
    });

    await user.click(
      screen.getByRole("button", { name: "交给 Agent 深度复盘" }),
    );
    await waitFor(() => {
      expect(screen.getByText(/#888/)).toBeInTheDocument();
    });
    expect(launchDeepDiveMock).toHaveBeenCalledWith({ reportId: 301 });
    expect(onOpenDeepDive).toHaveBeenCalledWith(888);

    rerender(
      <I18nProvider fixedLocale="zh">
        <RetroReportDialog
          open
          scope="single_run"
          projectId={1}
          runId={12}
          onOpenChange={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText(/#888/)).toBeInTheDocument();
  });

  it("跨 Run 聚合未传 projectId 时从项目列表加载并自动选中首项，卸载后丢弃晚到响应", async () => {
    const deferred: {
      resolve?: (value: { reports: RetroReportRecord[] }) => void;
    } = {};
    listProjectsMock.mockResolvedValue({
      projects: [{ id: 9, name: "Project Nine" }] as never,
    });
    listRetroReportsMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          deferred.resolve = resolve;
        }),
    );

    const { unmount } = wrapI18n(
      <RetroReportDialog
        open
        scope="workflow_aggregate"
        workflowDefinitionId={5}
        onOpenChange={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
    expect(listProjectsMock).toHaveBeenCalled();

    unmount();
    deferred.resolve?.({
      reports: [
        makeReport({
          id: 400,
          projectId: 9,
          runId: null,
          scope: "workflow_aggregate",
        }),
      ],
    });
  });

  it("覆盖无项目提示、加载/生成/复制/深潜失败告警、空维度展开与关闭重置", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onOpenDeepDive = vi.fn();
    listProjectsMock.mockResolvedValue({ projects: [] });

    const { rerender } = wrapI18n(
      <RetroReportDialog
        open={false}
        scope="workflow_aggregate"
        onOpenChange={onOpenChange}
      />,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(listRetroReportsMock).not.toHaveBeenCalled();

    rerender(
      <I18nProvider fixedLocale="zh">
        <RetroReportDialog
          open
          scope="workflow_aggregate"
          onOpenChange={onOpenChange}
        />
      </I18nProvider>,
    );
    expect(await screen.findByText(/暂无可用项目/)).toBeInTheDocument();

    listRetroReportsMock.mockRejectedValueOnce(new Error("list failed"));
    rerender(
      <I18nProvider fixedLocale="zh">
        <RetroReportDialog
          open
          scope="single_run"
          projectId={1}
          runId={12}
          onOpenChange={onOpenChange}
        />
      </I18nProvider>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("list failed");

    generateRetroReportMock.mockRejectedValueOnce(new Error("gen failed"));
    await user.click(screen.getByRole("button", { name: "生成复盘证据清单" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("gen failed");

    listRetroReportsMock.mockResolvedValueOnce({
      reports: [
        makeReport({
          summary: "",
          deepDiveSessionId: 777,
          dimensions: [
            {
              dimension: "navigation",
              evidenceCount: 1,
              items: [
                {
                  patternKey: "nav.only",
                  targetHint: "AGENTS.md",
                  title: "精简条目",
                  summary: "",
                  hitSessionCount: 1,
                  sampleExcerpts: [],
                  sessionIds: [1],
                  runIds: [12],
                },
              ],
            },
          ],
        }),
      ],
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <RetroReportDialog
          open
          scope="single_run"
          projectId={2}
          runId={12}
          onOpenChange={onOpenChange}
          onOpenDeepDiveSession={onOpenDeepDive}
        />
      </I18nProvider>,
    );

    expect(await screen.findByText("精简条目")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "打开会话 #777" }));
    expect(onOpenDeepDive).toHaveBeenCalledWith(777);

    await user.click(screen.getByRole("button", { name: "自动化检查" }));
    expect(screen.getByText("本维度暂无命中高摩擦证据")).toBeInTheDocument();

    copyTextMock.mockResolvedValueOnce(false);
    await user.click(
      screen.getByRole("button", { name: "复制清单（Markdown）" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "无法写入剪贴板",
    );

    launchDeepDiveMock.mockRejectedValueOnce(new Error("launch failed"));
    await user.click(
      screen.getByRole("button", { name: "交给 Agent 深度复盘" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("launch failed");

    await user.click(screen.getByRole("button", { name: "关闭" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("跨 Run 聚合支持多项目切换、workflowName 可选副标题控制，且单项目且传 projectId 时隐藏项目选择器", async () => {
    const user = userEvent.setup();
    listProjectsMock.mockResolvedValueOnce({
      projects: [
        { id: 3, name: "Alpha" },
        { id: 4, name: "Beta" },
      ] as never,
    });
    listRetroReportsMock.mockResolvedValue({ reports: [] });

    const { rerender } = wrapI18n(
      <RetroReportDialog
        open
        scope="workflow_aggregate"
        projectId={3}
        workflowDefinitionId={5}
        workflowName="标准交付流"
        onOpenChange={vi.fn()}
      />,
    );

    const projectSelect = await screen.findByRole("combobox", {
      name: "目标项目",
    });
    expect(screen.getByText(/工作流：标准交付流/)).toBeInTheDocument();

    await user.click(projectSelect);
    const betaOption = await screen.findByRole("option", { name: "Beta" });
    await user.click(betaOption);
    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "目标项目" }),
      ).toHaveTextContent("Beta");
    });

    listProjectsMock.mockResolvedValueOnce({
      projects: [{ id: 3, name: "Alpha" }] as never,
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <RetroReportDialog
          open
          scope="single_run"
          projectId={3}
          runId={12}
          workflowName="仅聚合显示"
          onOpenChange={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      screen.queryByRole("combobox", { name: "目标项目" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/工作流：仅聚合显示/)).not.toBeInTheDocument();
  });

  it("支持重新生成现有清单、listProjects 失败兜底、省略 runId 兜底及 2 秒复制态重置", async () => {
    const user = userEvent.setup();
    listProjectsMock.mockRejectedValueOnce(new Error("projects unavailable"));
    listRetroReportsMock.mockResolvedValueOnce({
      reports: [makeReport({ scope: "workflow_aggregate", runId: null })],
    });

    const deferredGen: { resolve?: (r: RetroReportRecord) => void } = {};
    generateRetroReportMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deferredGen.resolve = resolve;
        }),
    );

    const { rerender } = wrapI18n(
      <RetroReportDialog
        open
        scope="workflow_aggregate"
        projectId={3}
        onOpenChange={vi.fn()}
      />,
    );

    const regenBtn = await screen.findByRole("button", {
      name: "重新生成清单",
    });
    await user.click(regenBtn);
    expect(
      screen.getByRole("button", { name: "正在提取证据..." }),
    ).toBeDisabled();
    deferredGen.resolve?.(
      makeReport({
        id: 302,
        scope: "workflow_aggregate",
        runId: null,
        analyzedSessionCount: 5,
        skippedCleanSessionCount: 2,
      }),
    );
    expect(
      await screen.findByText("已取证高摩擦会话 5 个 / 已跳过干净会话 2 个"),
    ).toBeInTheDocument();

    listRetroReportsMock.mockResolvedValueOnce({ reports: [] });
    rerender(
      <I18nProvider fixedLocale="zh">
        <RetroReportDialog
          open
          scope="single_run"
          projectId={3}
          onOpenChange={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(await screen.findByText(/Run #0/)).toBeInTheDocument();
  });

  it("workflow_aggregate 口径下列表仅含 single_run 时渲染空态，不跨口径错展", async () => {
    listRetroReportsMock.mockResolvedValueOnce({
      reports: [makeReport({ id: 309, scope: "single_run", runId: 12 })],
    });

    wrapI18n(
      <RetroReportDialog
        open
        scope="workflow_aggregate"
        projectId={1}
        workflowDefinitionId={5}
        onOpenChange={vi.fn()}
      />,
    );

    expect(
      await screen.findByRole("button", { name: "生成复盘证据清单" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("模块入口定位耗时偏高")).not.toBeInTheDocument();
  });

  it("workflow_aggregate 传入非空 projectId 且仅返回 1 个项目时不渲染项目选择器，省略 workflowName 时副标题不含工作流前缀", async () => {
    const deferredProjects: {
      resolve?: (val: { projects: never }) => void;
    } = {};
    listProjectsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deferredProjects.resolve = resolve;
        }),
    );
    listRetroReportsMock.mockResolvedValueOnce({ reports: [] });

    const { rerender } = wrapI18n(
      <RetroReportDialog
        open
        scope="workflow_aggregate"
        projectId={3}
        workflowDefinitionId={5}
        onOpenChange={vi.fn()}
      />,
    );

    expect(
      await screen.findByRole("button", { name: "生成复盘证据清单" }),
    ).toBeInTheDocument();
    await act(async () => {
      deferredProjects.resolve?.({
        projects: [{ id: 3, name: "Alpha" }] as never,
      });
    });
    expect(listProjectsMock).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("combobox", { name: "目标项目" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/工作流：/)).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "基于高摩擦会话的受限日志与遥测提取 7 维去重环境改进证据。",
      ),
    ).toBeInTheDocument();

    listProjectsMock.mockResolvedValueOnce({
      projects: [{ id: 9, name: "SingleWithoutProp" }] as never,
    });
    listRetroReportsMock.mockResolvedValueOnce({ reports: [] });
    rerender(
      <I18nProvider fixedLocale="zh">
        <RetroReportDialog
          open
          scope="workflow_aggregate"
          workflowDefinitionId={5}
          onOpenChange={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("combobox", { name: "目标项目" }),
    ).toBeInTheDocument();
  });

  it("useRetroReportDialog 在 isGenerating 与 isLaunching 期间拦截并发重入不重复发 IPC", async () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );
    listRetroReportsMock.mockResolvedValueOnce({ reports: [makeReport()] });

    const deferredGen: { resolve?: (r: RetroReportRecord) => void } = {};
    generateRetroReportMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deferredGen.resolve = resolve;
        }),
    );

    const deferredLaunch: {
      resolve?: (res: { reportId: number; sessionId: number }) => void;
    } = {};
    launchDeepDiveMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deferredLaunch.resolve = resolve;
        }),
    );

    const { result } = renderHook(
      () =>
        useRetroReportDialog({
          open: true,
          scope: "single_run",
          projectId: 1,
          workflowDefinitionId: 5,
          runId: 12,
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.report?.id).toBe(301);
    });

    let firstGen: Promise<void> | undefined;
    act(() => {
      firstGen = result.current.handleGenerate();
    });
    expect(result.current.isGenerating).toBe(true);
    await act(async () => {
      await result.current.handleGenerate();
    });
    expect(generateRetroReportMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      deferredGen.resolve?.(makeReport({ id: 305 }));
      await firstGen;
    });
    expect(result.current.isGenerating).toBe(false);

    let firstLaunch: Promise<void> | undefined;
    act(() => {
      firstLaunch = result.current.handleLaunchDeepDive();
    });
    expect(result.current.isLaunching).toBe(true);
    await act(async () => {
      await result.current.handleLaunchDeepDive();
    });
    expect(launchDeepDiveMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      deferredLaunch.resolve?.({ reportId: 305, sessionId: 707 });
      await firstLaunch;
    });
    expect(result.current.isLaunching).toBe(false);
  });

  it("useRetroReportDialog 覆盖 single_run 空 projectId、取消守卫、防御空操作与 2s 复制态自动复位", async () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );

    const { result, unmount: unmountEmpty } = renderHook(
      () =>
        useRetroReportDialog({
          open: true,
          scope: "single_run",
          projectId: null,
          workflowDefinitionId: null,
          runId: null,
        }),
      { wrapper },
    );
    expect(result.current.effectiveProjectId).toBeNull();
    await act(async () => {
      await result.current.handleGenerate();
      await result.current.handleCopyMarkdown();
      await result.current.handleLaunchDeepDive();
    });
    expect(generateRetroReportMock).not.toHaveBeenCalled();
    unmountEmpty();

    const deferredListErr: { reject?: (err: Error) => void } = {};
    listRetroReportsMock.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          deferredListErr.reject = reject;
        }),
    );
    const { unmount: unmountListErr } = renderHook(
      () =>
        useRetroReportDialog({
          open: true,
          scope: "single_run",
          projectId: 1,
          workflowDefinitionId: 5,
          runId: 12,
        }),
      { wrapper },
    );
    unmountListErr();
    deferredListErr.reject?.(new Error("late list err"));

    listRetroReportsMock.mockResolvedValueOnce({ reports: [makeReport()] });
    const { result: loaded } = renderHook(
      () =>
        useRetroReportDialog({
          open: true,
          scope: "single_run",
          projectId: 1,
          workflowDefinitionId: 5,
          runId: 12,
        }),
      { wrapper },
    );
    await waitFor(() => {
      expect(loaded.current.report?.id).toBe(301);
    });

    vi.useFakeTimers();
    await act(async () => {
      await loaded.current.handleCopyMarkdown();
    });
    expect(loaded.current.copied).toBe(true);
    act(() => {
      vi.advanceTimersByTime(2_100);
    });
    expect(loaded.current.copied).toBe(false);
    vi.useRealTimers();

    launchDeepDiveMock.mockResolvedValueOnce({ reportId: 999, sessionId: 888 });
    await act(async () => {
      await loaded.current.handleLaunchDeepDive();
    });
    expect(loaded.current.report?.deepDiveSessionId).toBeNull();

    const deferredCopy: { resolve?: (ok: boolean) => void } = {};
    listRetroReportsMock.mockResolvedValueOnce({ reports: [makeReport()] });
    copyTextMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deferredCopy.resolve = resolve;
        }),
    );
    const { result: copyHook, unmount: unmountCopy } = renderHook(
      () =>
        useRetroReportDialog({
          open: true,
          scope: "single_run",
          projectId: 1,
          workflowDefinitionId: 5,
          runId: 12,
        }),
      { wrapper },
    );
    await waitFor(() => {
      expect(copyHook.current.report?.id).toBe(301);
    });
    act(() => {
      void copyHook.current.handleCopyMarkdown();
    });
    unmountCopy();
    deferredCopy.resolve?.(true);
  });
});

describe("Retro 单 Run 入口触发与口径", () => {
  it("TeamCollabOverviewPanel 顶栏不再常驻 Retro 按钮，通过 RunEval 卡片「查看 7 维取证证据」打开单 Run Retro 弹窗", async () => {
    const user = userEvent.setup();
    getTelemetryAndEvalMock.mockResolvedValueOnce({
      runId: 12,
      telemetry: [],
      eval: {
        id: 71,
        runId: 12,
        workflowDefinitionId: 5,
        projectId: 1,
        totalScore: 80,
        passedThreshold: true,
        dimensions: [],
        recommendations: [],
        summary: "",
        createdAt: 1_700_000_000_000,
        autoReworkCount: 0,
        humanRejectCount: 0,
        blockingByCategory: {},
        retroAdvice: null,
      },
    });
    const { container } = wrapI18n(
      <TeamCollabOverviewPanel detail={makeRunDetail("completed")} />,
    );

    expect(
      container
        .querySelector(".wf-overview__header [data-slot='badge']:last-child")
        ?.getAttribute("data-variant"),
    ).toBe("secondary");
    expect(
      screen.queryByRole("button", { name: /Retro 复盘/ }),
    ).not.toBeInTheDocument();

    const evidenceBtn = await screen.findByRole("button", {
      name: "查看 7 维取证证据",
    });
    await user.click(evidenceBtn);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Run #12/)).toBeInTheDocument();
    expect(listRetroReportsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 1,
        runId: 12,
      }),
    );
  });

  it("TeamCollabOverviewPanel 显式传入 onOpenRetroDeepDiveSession 时将深潜及定向手动 Retro sessionId 真实透传给回调", async () => {
    const user = userEvent.setup();
    const onOpenRetroDeepDiveSession = vi.fn();
    getTelemetryAndEvalMock.mockResolvedValueOnce({
      runId: 12,
      telemetry: [],
      eval: {
        id: 71,
        runId: 12,
        workflowDefinitionId: 5,
        projectId: 1,
        totalScore: 80,
        passedThreshold: true,
        dimensions: [],
        recommendations: [],
        summary: "",
        createdAt: 1_700_000_000_000,
        autoReworkCount: 1,
        humanRejectCount: 0,
        blockingByCategory: {},
        retroAdvice: {
          shouldRecommend: true,
          reasonCode: "rework_triggered",
          reason: "Rework occurred",
          highFrictionSessionCount: 1,
          evidenceSummaryByDim: [],
          recommendedTargetId: "resume:nd-dev:1:101",
          candidates: [
            {
              targetId: "resume:nd-dev:1:101",
              nodeId: "nd-dev",
              nodeName: "代码实现",
              memberId: 11,
              memberName: "全栈开发",
              attempt: 1,
              sessionId: 101,
              providerSessionId: "p-1",
              mode: "resume",
              canResume: true,
              cannotResumeReason: null,
              isRecommended: true,
            },
          ],
        },
      },
    });
    listRetroReportsMock.mockResolvedValue({
      reports: [makeReport({ id: 301, deepDiveSessionId: null })],
    });
    launchDeepDiveMock.mockResolvedValueOnce({
      reportId: 301,
      sessionId: 9527,
    });
    launchManualRetroMock.mockResolvedValueOnce({
      runId: 12,
      sessionId: 9601,
      targetNodeId: "nd-dev",
      targetMemberName: "全栈开发",
      mode: "resumed_dev_session",
      fallbackReason: null,
    });

    wrapI18n(
      <TeamCollabOverviewPanel
        detail={makeRunDetail("completed")}
        onOpenRetroDeepDiveSession={onOpenRetroDeepDiveSession}
      />,
    );

    await user.click(
      await screen.findByRole("button", { name: "发起开发会话 Retro" }),
    );
    const confirmDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmDialog).getByRole("button", { name: "确认发起" }),
    );
    await waitFor(() => {
      expect(onOpenRetroDeepDiveSession).toHaveBeenCalledWith(9601);
    });
    expect(launchManualRetroMock).toHaveBeenCalledWith({
      runId: 12,
      targetNodeId: "nd-dev",
      targetSessionId: 101,
      forceNewSession: false,
    });

    await user.click(screen.getByRole("button", { name: "查看 7 维取证证据" }));
    const dialog = await screen.findByRole("dialog");
    const launchBtn = await within(dialog).findByRole("button", {
      name: "交给 Agent 深度复盘",
    });
    await user.click(launchBtn);

    await waitFor(() => {
      expect(onOpenRetroDeepDiveSession).toHaveBeenCalledWith(9527);
    });
    expect(launchDeepDiveMock).toHaveBeenCalledWith({ reportId: 301 });
  });
});
