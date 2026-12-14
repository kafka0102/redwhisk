import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
  PromoteToWorkflowDialog,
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
const WFS = [
  {
    id: 11,
    name: "需求交付流",
    defaultTeamId: 101,
    isDefault: true,
    nodes: [],
  } as unknown as WorkflowDefinitionRecord,
];
const TMS = [
  {
    id: 101,
    name: "默认研发队",
    isDefault: true,
    members: [],
  } as unknown as AgentTeamRecord,
];
const DETAIL = {
  run: { id: 88, projectId: 7, issueId: 42, anchorSessionId: 501 },
  nodes: [],
} as unknown as WorkflowRunDetail;

const chat = (extra = {}) =>
  makeAgentSession({
    sessionId: 50,
    projectId: 7,
    issueId: null,
    issueNumber: null,
    issueTitle: null,
    issueStatus: null,
    title: "排查登录超时",
    latestOutput: "摘要",
    workspaceMode: "worktree",
    workspacePath: "/tmp/wt-50",
    workingDir: "/repo/main",
    targetBranch: "main",
    ...extra,
  });

const mount = (p: Partial<PromoteToWorkflowDialogProps> = {}) =>
  render(
    <I18nProvider fixedLocale="zh">
      <PromoteToWorkflowDialog
        open
        session={chat()}
        onOpenChange={vi.fn()}
        {...p}
      />
    </I18nProvider>,
  );

const btn = (name: string) => screen.getByRole("button", { name });
const box = (name: string) => screen.getByRole("combobox", { name });

describe("PromoteToWorkflowDialog 条件门控与工作区文案", () => {
  beforeEach(() => {
    wfMock.mockReset().mockResolvedValue({ workflows: WFS });
    tmMock.mockReset().mockResolvedValue({ teams: TMS });
    promoteMock.mockReset().mockResolvedValue(DETAIL);
  });

  it("teams 为空时禁用执行小队 Select；link 模式无可用本地 Issue 时禁用提交", async () => {
    const user = userEvent.setup();
    tmMock.mockResolvedValueOnce({ teams: [] });
    const { rerender } = mount();

    await waitFor(() => expect(box("工作流")).toBeEnabled());
    expect(box("执行小队")).toBeDisabled();
    expect(btn("启动工作流")).toBeDisabled();

    tmMock.mockResolvedValueOnce({ teams: TMS });
    rerender(
      <I18nProvider fixedLocale="zh">
        <PromoteToWorkflowDialog
          open
          loadLocalIssues={vi.fn().mockResolvedValue([])}
          session={chat({ sessionId: 51 })}
          onOpenChange={vi.fn()}
        />
      </I18nProvider>,
    );
    await waitFor(() => expect(btn("启动工作流")).toBeEnabled());
    await user.click(screen.getByRole("radio", { name: "关联已有本地 Issue" }));
    expect(box("目标本地 Issue")).toBeDisabled();
    expect(btn("启动工作流")).toBeDisabled();
  });

  it("loading 与 submitting 挂起态均禁用提交/控件且 loading 期间不显示空工作流或空 Issue 提示", async () => {
    const user = userEvent.setup();
    let resolveWfs!: (v: { workflows: WorkflowDefinitionRecord[] }) => void;
    wfMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveWfs = resolve;
      }),
    );

    mount();
    expect(btn("启动工作流")).toBeDisabled();
    expect(screen.queryByText("当前没有可用的工作流")).toBeNull();
    await user.click(screen.getByRole("radio", { name: "关联已有本地 Issue" }));
    expect(
      screen.queryByText("当前项目没有可关联的本地未终态 Issue。"),
    ).toBeNull();

    resolveWfs({ workflows: WFS });
    await user.click(screen.getByRole("radio", { name: "新建本地 Issue" }));
    await waitFor(() => expect(btn("启动工作流")).toBeEnabled());

    let resolvePromote!: (v: WorkflowRunDetail) => void;
    promoteMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePromote = resolve;
      }),
    );
    await user.click(btn("启动工作流"));
    expect(btn("启动工作流")).toBeDisabled();
    expect(btn("取消")).toBeDisabled();
    expect(box("工作流")).toBeDisabled();
    expect(box("执行小队")).toBeDisabled();
    expect(screen.getByLabelText("Issue 标题")).toBeDisabled();
    expect(screen.getByLabelText("上下文摘要")).toBeDisabled();

    resolvePromote(DETAIL);
    await waitFor(() => expect(btn("取消")).toBeEnabled());
  });

  it("沿用工作区文本覆盖 worktree+workspacePath、worktree+空白回退 workingDir、current_branch 三种场景", async () => {
    const { rerender } = mount({
      session: chat({
        workspaceMode: "worktree",
        workspacePath: "/tmp/wt-50",
        workingDir: "/repo/main",
        targetBranch: "feat/ws",
      }),
    });
    expect(screen.getByText("/tmp/wt-50 · feat/ws")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <PromoteToWorkflowDialog
          open
          session={chat({
            sessionId: 52,
            workspaceMode: "worktree",
            workspacePath: "   ",
            workingDir: "/repo/fallback",
            targetBranch: null,
          })}
          onOpenChange={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("/repo/fallback")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <PromoteToWorkflowDialog
          open
          session={chat({
            sessionId: 53,
            workspaceMode: "current_branch",
            workspacePath: "/tmp/ignored",
            workingDir: "/repo/main",
            targetBranch: null,
          })}
          onOpenChange={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("当前分支")).toBeInTheDocument();
    expect(screen.queryByText(/\/tmp\/ignored/)).toBeNull();
    await waitFor(() => expect(btn("启动工作流")).toBeEnabled());
  });
});
