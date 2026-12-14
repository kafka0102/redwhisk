import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  listAgentTeams,
  type AgentTeamRecord,
} from "../../../shared/commands/agent-team-commands";
import {
  listWorkflowDefinitions,
  type WorkflowDefinitionRecord,
} from "../../../shared/commands/workflow-commands";
import {
  promoteSessionToWorkflow,
  type WorkflowRunDetail,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  openShadcnSelect,
  selectShadcnOption,
} from "../../../test/select-helpers";
import {
  PromoteToWorkflowDialog,
  type PromoteTargetIssueOption,
  type PromoteToWorkflowDialogProps,
} from "./promote-to-workflow-dialog";

vi.mock("../../../shared/commands/workflow-commands", () => ({
  listWorkflowDefinitions: vi.fn(),
}));
vi.mock("../../../shared/commands/agent-team-commands", () => ({
  listAgentTeams: vi.fn(),
}));
vi.mock("../../../shared/commands/workflow-run-commands", () => ({
  promoteSessionToWorkflow: vi.fn(),
}));

const wfMock = vi.mocked(listWorkflowDefinitions);
const tmMock = vi.mocked(listAgentTeams);
const promoteMock = vi.mocked(promoteSessionToWorkflow);
const mkWf = (
  id: number,
  name: string,
  defaultTeamId: number,
  isDefault = false,
) =>
  ({
    id,
    name,
    defaultTeamId,
    isDefault,
    nodes: [],
  }) as unknown as WorkflowDefinitionRecord;
const mkTm = (id: number, name: string, isDefault = false) =>
  ({ id, name, isDefault, members: [] }) as unknown as AgentTeamRecord;
const WFS = [mkWf(11, "需求交付流", 101, true), mkWf(12, "缺陷修复流", 102)];
const TMS = [
  mkTm(101, "默认研发队", true),
  mkTm(102, "质检突击队"),
  mkTm(103, "专项攻坚队"),
];
const DETAIL = {
  run: { id: 88, projectId: 7, issueId: 42, anchorSessionId: 501 },
  nodes: [],
} as unknown as WorkflowRunDetail;
const ISSUES: PromoteTargetIssueOption[] = (
  [
    [301, 12, "待办本地单", "backlog", "local"],
    [302, 13, "无来源本地单", "planning", null],
    [303, 14, "进行中本地单", "running", "local"],
    [305, 16, "已完成单", "completed", "local"],
    [307, 18, "远端镜像单", "backlog", "github"],
  ] as const
).map(([id, number, title, status, source]) => ({
  id,
  number,
  title,
  status,
  source,
}));
const chat = (extra = {}) =>
  makeAgentSession({
    sessionId: 50,
    projectId: 7,
    issueId: null,
    issueNumber: null,
    issueTitle: null,
    issueStatus: null,
    title: "排查登录超时",
    latestOutput: "已定位到 token 刷新竞态",
    workspaceMode: "worktree",
    workspacePath: "/tmp/wt-50",
    targetBranch: "main",
    ...extra,
  });
const wrap = (p: Partial<PromoteToWorkflowDialogProps> = {}) => (
  <I18nProvider fixedLocale="zh">
    <PromoteToWorkflowDialog
      open
      session={chat()}
      onOpenChange={vi.fn()}
      {...p}
    />
  </I18nProvider>
);
const mount = (p: Partial<PromoteToWorkflowDialogProps> = {}) =>
  render(wrap(p));
const btn = (name: string) => screen.getByRole("button", { name });
const box = (name: string) => screen.getByRole("combobox", { name });

describe("PromoteToWorkflowDialog", () => {
  beforeEach(() => {
    wfMock.mockReset().mockResolvedValue({ workflows: WFS });
    tmMock.mockReset().mockResolvedValue({ teams: TMS });
    promoteMock.mockReset().mockResolvedValue(DETAIL);
  });

  it("在 .activity-keep-alive-host[hidden] 下 Portal 挂载、禁用原生 select、取消恢复焦点；单 Agent 锁原单提交", async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <I18nProvider fixedLocale="zh">
          <style>
            {".activity-keep-alive-host[hidden] { display: none; }"}
          </style>
          <button type="button" onClick={() => setOpen(true)}>
            打开升级弹窗
          </button>
          <div className="activity-keep-alive-host" hidden>
            <PromoteToWorkflowDialog
              open={open}
              session={makeAgentSession({
                sessionId: 51,
                projectId: 7,
                issueId: 42,
                issueNumber: null,
                issueTitle: "已有单",
              })}
              onOpenChange={setOpen}
            />
          </div>
        </I18nProvider>
      );
    }
    const { unmount } = render(<Harness />);
    const trigger = btn("打开升级弹窗");
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.closest(".activity-keep-alive-host")).toBeNull();
    expect(window.getComputedStyle(dialog).display).not.toBe("none");
    expect(document.querySelector("select")).toBeNull();
    expect(screen.getByText("#42 已有单")).toBeInTheDocument();
    fireEvent.click(btn("取消"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    unmount();

    const loadLocalIssues = vi.fn().mockResolvedValue(ISSUES);
    const onPromoted = vi.fn();
    const onOpenChange = vi.fn();
    mount({
      session: makeAgentSession({
        sessionId: 60,
        projectId: 7,
        issueId: 42,
        issueNumber: 42,
        issueTitle: "修复缓存雪崩",
        workspaceMode: "worktree",
        workspacePath: "/tmp/wt-42",
        targetBranch: "release/1.0",
        latestOutput: "已补齐双层锁",
      }),
      loadLocalIssues,
      onPromoted,
      onOpenChange,
    });
    await screen.findByText(/#42 修复缓存雪崩/);
    expect(screen.queryByRole("radio", { name: "新建本地 Issue" })).toBeNull();
    expect(loadLocalIssues).not.toHaveBeenCalled();
    await waitFor(() => expect(btn("启动工作流")).toBeEnabled());
    fireEvent.click(btn("启动工作流"));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(onPromoted).toHaveBeenCalledWith(DETAIL);
    expect(promoteMock).toHaveBeenCalledWith({
      projectId: 7,
      sourceSessionId: 60,
      workflowId: 11,
      teamId: 101,
      targetIssueId: 42,
      workspaceMode: "worktree",
      targetBranch: "release/1.0",
      sourceContextSummary: "已补齐双层锁",
    });
  });

  it("自由对话新建（含空标题校验）与关联已有本地 Issue（过滤远端/终态）；联动 defaultTeamId 且尊重手选 teamTouched", async () => {
    const user = userEvent.setup();
    const onPromoted = vi.fn();
    const { unmount } = mount({
      loadLocalIssues: vi.fn().mockResolvedValue(ISSUES),
      onPromoted,
    });
    const titleInput = (await screen.findByLabelText(
      "Issue 标题",
    )) as HTMLInputElement;
    expect(titleInput.value).toBe("排查登录超时");
    await waitFor(() => expect(btn("启动工作流")).toBeEnabled());
    await user.clear(titleInput);
    await user.click(btn("启动工作流"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "请填写新建本地 Issue 的标题。",
    );
    await user.type(titleInput, "X");
    await user.click(screen.getByRole("radio", { name: "关联已有本地 Issue" }));
    await openShadcnSelect(user, screen, "目标本地 Issue");
    expect(
      await screen.findByRole("option", { name: /#12 待办本地单/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: /#13 无来源本地单/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /#16 已完成单/ })).toBeNull();
    expect(screen.queryByRole("option", { name: /#18 远端镜像单/ })).toBeNull();
    await user.click(screen.getByRole("option", { name: /#14 进行中本地单/ }));
    await user.click(btn("启动工作流"));
    await waitFor(() => expect(onPromoted).toHaveBeenCalledWith(DETAIL));
    expect(promoteMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 7,
        sourceSessionId: 50,
        targetIssueId: 303,
      }),
    );
    unmount();

    const onOpenChange = vi.fn();
    mount({
      onOpenChange,
      session: chat({
        sessionId: 55,
        title: "优化首屏渲染",
        latestOutput: null,
        workspaceMode: "current_branch",
        workspacePath: null,
        targetBranch: null,
      }),
    });
    await waitFor(() => expect(box("工作流")).toHaveTextContent("需求交付流"));
    await selectShadcnOption(user, screen, "工作流", "缺陷修复流");
    expect(box("执行小队")).toHaveTextContent("质检突击队");
    await selectShadcnOption(user, screen, "执行小队", "专项攻坚队");
    await selectShadcnOption(user, screen, "工作流", "需求交付流");
    expect(box("执行小队")).toHaveTextContent("专项攻坚队");
    await user.click(screen.getByRole("radio", { name: "关联已有本地 Issue" }));
    expect(
      screen.getByText("当前项目没有可关联的本地未终态 Issue。"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "新建本地 Issue" }));
    await user.type(screen.getByLabelText("上下文摘要"), "减少重复计算");
    await user.click(btn("启动工作流"));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(promoteMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 7,
        sourceSessionId: 55,
        workflowId: 11,
        teamId: 103,
        newIssueTitle: "优化首屏渲染",
        workspaceMode: "current_branch",
      }),
    );
  });

  it("列表刷新保留原选或回退首个可用；失败/空列表与卸载竞态安全处理", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    promoteMock.mockRejectedValueOnce(new Error("promote boom"));
    const session = chat({ sessionId: 70, title: "自由探索" });
    const { rerender, unmount } = mount({ session, onOpenChange });
    const reopen = () =>
      [false, true].forEach((open) =>
        rerender(wrap({ open, session, onOpenChange })),
      );
    await waitFor(() => expect(box("工作流")).toHaveTextContent("需求交付流"));
    await selectShadcnOption(user, screen, "工作流", "缺陷修复流");
    await selectShadcnOption(user, screen, "执行小队", "专项攻坚队");
    await user.click(btn("启动工作流"));
    expect(await screen.findByRole("alert")).toHaveTextContent("promote boom");
    wfMock.mockResolvedValueOnce({
      workflows: [mkWf(13, "新发布流", 999), mkWf(12, "缺陷修复流", 102)],
    });
    reopen();
    await waitFor(() => expect(box("工作流")).toHaveTextContent("缺陷修复流"));
    wfMock.mockResolvedValueOnce({ workflows: [mkWf(13, "新发布流", 999)] });
    tmMock.mockResolvedValueOnce({ teams: [] });
    reopen();
    await waitFor(() => expect(box("工作流")).toHaveTextContent("新发布流"));
    wfMock.mockResolvedValueOnce({ workflows: [] });
    reopen();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "当前没有可用的工作流",
    );
    wfMock.mockRejectedValueOnce(new Error("load failed"));
    reopen();
    expect(await screen.findByRole("alert")).toHaveTextContent("load failed");
    let res!: (v: { workflows: WorkflowDefinitionRecord[] }) => void;
    let rej!: (e: Error) => void;
    wfMock.mockReturnValueOnce(new Promise((r) => (res = r)));
    reopen();
    unmount();
    res({ workflows: WFS });
    wfMock.mockReturnValueOnce(new Promise((_, j) => (rej = j)));
    mount({ session }).unmount();
    rej(new Error("late err"));
  });
});
