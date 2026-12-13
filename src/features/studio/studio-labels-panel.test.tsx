import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SavedAgentSkillRecord } from "../../shared/agent-skills/managed-skill-commands";
import type { ProjectLabelRecord } from "../../shared/commands/label-commands";
import type { WorkflowDefinitionRecord } from "../../shared/commands/workflow-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { StudioLabelDeleteDialog } from "./studio-label-delete-dialog";
import { StudioLabelForm } from "./studio-label-form";
import { StudioLabelsSection } from "./studio-labels-panel";

const mockListProjectLabels = vi.fn();
const mockSaveProjectLabel = vi.fn();
const mockGetProjectLabelDeleteImpact = vi.fn();
const mockDeleteProjectLabel = vi.fn();
const mockListWorkflowDefinitions = vi.fn();
const mockListSavedAgentSkills = vi.fn();
const mockToastSuccess = vi.fn();

vi.mock("../../shared/commands/label-commands", () => ({
  listProjectLabels: (...args: unknown[]) => mockListProjectLabels(...args),
  saveProjectLabel: (...args: unknown[]) => mockSaveProjectLabel(...args),
  getProjectLabelDeleteImpact: (...args: unknown[]) =>
    mockGetProjectLabelDeleteImpact(...args),
  deleteProjectLabel: (...args: unknown[]) => mockDeleteProjectLabel(...args),
}));

vi.mock("../../shared/commands/workflow-commands", () => ({
  listWorkflowDefinitions: (...args: unknown[]) =>
    mockListWorkflowDefinitions(...args),
}));

vi.mock("../../shared/agent-skills/managed-skill-commands", () => ({
  listSavedAgentSkills: (...args: unknown[]) =>
    mockListSavedAgentSkills(...args),
}));

vi.mock("../../shared/toast", () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: vi.fn(),
  },
}));

const WORKFLOWS: WorkflowDefinitionRecord[] = [
  {
    id: 10,
    name: "默认开发流",
    defaultTeamId: 1,
    templateKey: "fullstack",
    isDefault: true,
    nodes: [],
    boundProjectNames: [],
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 20,
    name: "发布评审流",
    defaultTeamId: 1,
    templateKey: "bugfix",
    isDefault: false,
    nodes: [],
    boundProjectNames: [],
    createdAt: 1,
    updatedAt: 1,
  },
];

const SKILLS: SavedAgentSkillRecord[] = [
  {
    id: 101,
    name: "tdd",
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "managed",
    sourceOrigin: "git",
    sourceUrl: null,
    managedPath: null,
    contentSha256: null,
    summary: "Test driven development",
  },
  {
    id: 102,
    name: "code-review",
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "local",
    sourceOrigin: "local_scan",
    sourceUrl: null,
    managedPath: null,
    contentSha256: null,
    summary: "Review changes",
  },
];

const BUG_LABEL: ProjectLabelRecord = {
  id: 1,
  projectId: null,
  scope: "global",
  name: "Bug",
  color: "#EF4444",
  workflowSkill: "tdd",
  workflowIds: [20, 10, 999],
  skillIds: [101],
  del: 0,
};

describe("StudioLabelsSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListWorkflowDefinitions.mockResolvedValue({ workflows: WORKFLOWS });
    mockListSavedAgentSkills.mockResolvedValue({ skills: SKILLS });
    mockListProjectLabels.mockResolvedValue({ labels: [BUG_LABEL] });
  });

  it("单次全局加载标签，移除作用域筛选与作用域列，展示 4 列及有序多关联徽标", async () => {
    render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelsSection />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Bug")).toBeInTheDocument();
    });

    expect(mockListProjectLabels).toHaveBeenCalledTimes(1);
    expect(mockListProjectLabels).toHaveBeenCalledWith();
    expect(mockListWorkflowDefinitions).toHaveBeenCalledTimes(1);
    expect(mockListSavedAgentSkills).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("group", { name: "范围筛选" })).toBeNull();
    expect(screen.queryByText("作用域")).toBeNull();
    expect(screen.queryByText("范围")).toBeNull();

    const headers = screen
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent?.trim());
    expect(headers).toEqual([
      "标签",
      "关联工作流（优先排序）",
      "关联技能（优先排序）",
      "操作",
    ]);

    const row = screen.getByText("Bug").closest("tr");
    expect(row).not.toBeNull();
    const rowQueries = within(row!);
    expect(rowQueries.getByText("1. 发布评审流")).toBeInTheDocument();
    expect(rowQueries.getByText("2. 默认开发流")).toBeInTheDocument();
    expect(rowQueries.queryByText("999")).toBeNull();
    expect(rowQueries.getByText("tdd")).toBeInTheDocument();
  });

  it("新建与编辑表单使用 OrderedMultiSelectChips 配置有序多关联并传 global payload 保存", async () => {
    const user = userEvent.setup();
    const savedLabel: ProjectLabelRecord = {
      id: 2,
      projectId: null,
      scope: "global",
      name: "feature",
      color: "#3B82F6",
      workflowSkill: "code-review",
      workflowIds: [10, 20],
      skillIds: [102, 101],
      del: 0,
    };
    mockSaveProjectLabel.mockResolvedValue(savedLabel);

    render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelsSection />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Bug")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "新建标签" }));
    const dialog = screen.getByRole("dialog", { name: "新建标签" });
    await user.type(
      within(dialog).getByRole("textbox", { name: "名称" }),
      "feature",
    );
    await user.click(within(dialog).getByRole("button", { name: "#3B82F6" }));

    await user.click(
      within(dialog).getByRole("button", { name: "添加工作流" }),
    );
    await user.click(await screen.findByRole("option", { name: "默认开发流" }));
    await user.click(await screen.findByRole("option", { name: "发布评审流" }));
    expect(within(dialog).getByText("1. 默认开发流")).toBeInTheDocument();
    expect(within(dialog).getByText("2. 发布评审流")).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: "添加工作流" }),
    );

    await user.click(within(dialog).getByRole("button", { name: "添加技能" }));
    await user.type(
      await screen.findByPlaceholderText("搜索技能名称或说明…"),
      "review",
    );
    await user.click(
      await screen.findByRole("option", { name: /code-review/ }),
    );
    await user.clear(await screen.findByPlaceholderText("搜索技能名称或说明…"));
    await user.click(await screen.findByRole("option", { name: /tdd/ }));
    expect(within(dialog).getByText("1. code-review")).toBeInTheDocument();
    expect(within(dialog).getByText("2. tdd")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(mockSaveProjectLabel).toHaveBeenCalledWith({
        id: undefined,
        name: "feature",
        scope: "global",
        projectId: null,
        color: "#3B82F6",
        workflowIds: [10, 20],
        skillIds: [102, 101],
      });
    });

    expect(screen.getByText("1. code-review")).toBeInTheDocument();
    expect(screen.getByText("2. tdd")).toBeInTheDocument();
  });

  it("编辑表单按 key 隔离切换不同标签，不会串用上一个标签状态", () => {
    const firstLabel: ProjectLabelRecord = {
      ...BUG_LABEL,
      id: 1,
      name: "Alpha",
      workflowIds: [10],
    };
    const secondLabel: ProjectLabelRecord = {
      ...BUG_LABEL,
      id: 2,
      name: "Beta",
      workflowIds: [20],
    };

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelForm
          key={firstLabel.id}
          mode="edit"
          label={firstLabel}
          workflows={WORKFLOWS}
          skills={SKILLS}
          onCancel={vi.fn()}
          onSaved={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue("Alpha");
    expect(screen.getByText("默认开发流")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <StudioLabelForm
          key={secondLabel.id}
          mode="edit"
          label={secondLabel}
          workflows={WORKFLOWS}
          skills={SKILLS}
          onCancel={vi.fn()}
          onSaved={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue("Beta");
    expect(screen.getByText("发布评审流")).toBeInTheDocument();
    expect(screen.queryByText("默认开发流")).toBeNull();
  });

  it("删除弹窗先拉取 delete impact 并展示关联工作流与技能后再确认删除，且卸载竞态安全", async () => {
    const user = userEvent.setup();
    const onDeleted = vi.fn();
    const onOpenChange = vi.fn();
    mockGetProjectLabelDeleteImpact.mockResolvedValue({
      labelId: 1,
      workflowNames: ["发布评审流"],
      skillNames: ["tdd"],
    });
    mockDeleteProjectLabel.mockResolvedValue(undefined);

    const { unmount } = render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelDeleteDialog
          label={BUG_LABEL}
          open
          onOpenChange={onOpenChange}
          onDeleted={onDeleted}
        />
      </I18nProvider>,
    );

    const deleteDialog = screen.getByRole("dialog", { name: "删除标签" });
    expect(
      await within(deleteDialog).findByText("确定要删除标签「Bug」吗？"),
    ).toBeInTheDocument();
    expect(mockGetProjectLabelDeleteImpact).toHaveBeenCalledWith({ id: 1 });
    expect(within(deleteDialog).queryByText("Bug")).toBeNull();
    expect(deleteDialog.textContent?.match(/Bug/g) ?? []).toHaveLength(1);
    expect(screen.getByText("发布评审流")).toBeInTheDocument();
    expect(screen.getByText("tdd")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => {
      expect(mockDeleteProjectLabel).toHaveBeenCalledWith({ id: 1 });
    });
    expect(onDeleted).toHaveBeenCalledWith(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    unmount();

    // impact 卸载后回包不触发报错（resolve 与 reject 均安全忽略）
    let resolveLateImpact!: (value: {
      labelId: number;
      workflowNames: string[];
      skillNames: string[];
    }) => void;
    mockGetProjectLabelDeleteImpact.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLateImpact = resolve;
        }),
    );
    const lateRender = render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelDeleteDialog
          label={BUG_LABEL}
          open
          onOpenChange={vi.fn()}
          onDeleted={vi.fn()}
        />
      </I18nProvider>,
    );
    lateRender.unmount();
    await act(async () => {
      resolveLateImpact({ labelId: 1, workflowNames: [], skillNames: [] });
    });

    let rejectLateImpact!: (error: Error) => void;
    mockGetProjectLabelDeleteImpact.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectLateImpact = reject;
        }),
    );
    const lateRejectRender = render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelDeleteDialog
          label={BUG_LABEL}
          open
          onOpenChange={vi.fn()}
          onDeleted={vi.fn()}
        />
      </I18nProvider>,
    );
    lateRejectRender.unmount();
    await act(async () => {
      rejectLateImpact(new Error("late impact error"));
    });
  });

  it("删除弹窗处理 impact 加载失败、Escape 取消/删除中锁定、label=null 及卸载后删除回包", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();

    // open=true 且 label=null 不发起 impact 查询
    const { rerender, unmount: unmountFirst } = render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelDeleteDialog
          label={null}
          open
          onOpenChange={onOpenChange}
          onDeleted={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(mockGetProjectLabelDeleteImpact).not.toHaveBeenCalled();

    // impact 加载失败展示错误提示，Escape 关闭弹窗
    mockGetProjectLabelDeleteImpact.mockRejectedValueOnce(
      new Error("impact error"),
    );
    rerender(
      <I18nProvider fixedLocale="zh">
        <StudioLabelDeleteDialog
          label={BUG_LABEL}
          open
          onOpenChange={onOpenChange}
          onDeleted={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("impact error");
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    unmountFirst();
    onOpenChange.mockClear();

    // 删除中（isDeleting=true）按 Escape 不会关闭，且卸载后 resolve/reject 不触发回调
    mockGetProjectLabelDeleteImpact.mockResolvedValue({
      labelId: 1,
      workflowNames: [],
      skillNames: [],
    });
    let resolveDelete!: () => void;
    mockDeleteProjectLabel.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveDelete = resolve;
        }),
    );
    const { unmount: unmountPending } = render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelDeleteDialog
          label={BUG_LABEL}
          open
          onOpenChange={onOpenChange}
          onDeleted={vi.fn()}
        />
      </I18nProvider>,
    );
    const confirmBtn = await screen.findByRole("button", { name: "确认删除" });
    await waitFor(() => expect(confirmBtn).not.toBeDisabled());
    await user.click(confirmBtn);
    await user.keyboard("{Escape}");
    expect(onOpenChange).not.toHaveBeenCalled();
    unmountPending();
    await act(async () => {
      resolveDelete();
    });

    let rejectDelete!: (error: Error) => void;
    mockDeleteProjectLabel.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectDelete = reject;
        }),
    );
    const { unmount: unmountReject } = render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelDeleteDialog
          label={BUG_LABEL}
          open
          onOpenChange={vi.fn()}
          onDeleted={vi.fn()}
        />
      </I18nProvider>,
    );
    const confirmBtn2 = await screen.findByRole("button", { name: "确认删除" });
    await waitFor(() => expect(confirmBtn2).not.toBeDisabled());
    await user.click(confirmBtn2);
    unmountReject();
    await act(async () => {
      rejectDelete(new Error("late delete error"));
    });

    // StudioLabelForm 卸载后 resolve / reject 不回调 onSaved
    const onSaved = vi.fn();
    let resolveSave!: (value: ProjectLabelRecord) => void;
    mockSaveProjectLabel.mockImplementationOnce(
      () =>
        new Promise<ProjectLabelRecord>((resolve) => {
          resolveSave = resolve;
        }),
    );
    const formRes = render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelForm mode="create" onCancel={vi.fn()} onSaved={onSaved} />
      </I18nProvider>,
    );
    await user.type(screen.getByRole("textbox", { name: "名称" }), "race");
    await user.click(screen.getByRole("button", { name: "保存" }));
    formRes.unmount();
    await act(async () => {
      resolveSave(BUG_LABEL);
    });
    expect(onSaved).not.toHaveBeenCalled();

    let rejectSave!: (error: Error) => void;
    mockSaveProjectLabel.mockImplementationOnce(
      () =>
        new Promise<ProjectLabelRecord>((_resolve, reject) => {
          rejectSave = reject;
        }),
    );
    const formRej = render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelForm mode="create" onCancel={vi.fn()} onSaved={onSaved} />
      </I18nProvider>,
    );
    await user.type(screen.getByRole("textbox", { name: "名称" }), "race2");
    await user.click(screen.getByRole("button", { name: "保存" }));
    formRej.unmount();
    await act(async () => {
      rejectSave(new Error("late save error"));
    });
  });

  it("保存中禁用关闭按钮且点击 × 与遮罩层不触发 onCancel；非保存态可正常关闭", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    const onSaved = vi.fn();
    let resolveSave!: (value: ProjectLabelRecord) => void;
    mockSaveProjectLabel.mockImplementationOnce(
      () =>
        new Promise<ProjectLabelRecord>((resolve) => {
          resolveSave = resolve;
        }),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelForm mode="create" onCancel={onCancel} onSaved={onSaved} />
      </I18nProvider>,
    );

    const dialog = screen.getByRole("dialog", { name: "新建标签" });
    const overlay = dialog.parentElement as HTMLElement;
    const closeButton = screen.getByRole("button", { name: "关闭" });

    // 非保存态：点击弹窗内部不触发关闭，点击遮罩层与 × 可关闭
    fireEvent.mouseDown(dialog);
    expect(onCancel).not.toHaveBeenCalled();

    fireEvent.mouseDown(overlay);
    expect(onCancel).toHaveBeenCalledTimes(1);

    await user.click(closeButton);
    expect(onCancel).toHaveBeenCalledTimes(2);
    onCancel.mockClear();

    // 保存请求挂起期间：× 按钮禁用，点击 × 与遮罩层均不触发 onCancel
    await user.type(screen.getByRole("textbox", { name: "名称" }), "pending");
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(closeButton).toBeDisabled();
    await user.click(closeButton);
    fireEvent.click(closeButton);
    fireEvent.mouseDown(overlay);
    expect(onCancel).not.toHaveBeenCalled();

    await act(async () => {
      resolveSave(BUG_LABEL);
    });
    expect(onSaved).toHaveBeenCalledWith(BUG_LABEL);
  });
});
