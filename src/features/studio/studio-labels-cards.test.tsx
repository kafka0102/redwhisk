import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SavedAgentSkillRecord } from "../../shared/agent-skills/managed-skill-commands";
import type {
  ProjectLabelDeleteImpact,
  ProjectLabelRecord,
} from "../../shared/commands/label-commands";
import type { WorkflowDefinitionRecord } from "../../shared/commands/workflow-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { StudioLabelCard, type ResolvedLabelLink } from "./studio-label-card";
import { StudioLabelDeleteDialog } from "./studio-label-delete-dialog";
import { StudioLabelForm } from "./studio-label-form";
import { StudioLabelsPanel, StudioLabelsSection } from "./studio-labels-panel";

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
    name: "标准研发交付",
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
  {
    id: 30,
    name: "Hotfix快修",
    defaultTeamId: 1,
    templateKey: "bugfix",
    isDefault: false,
    nodes: [],
    boundProjectNames: [],
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 40,
    name: "灰度验证流",
    defaultTeamId: 1,
    templateKey: "fullstack",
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
  {
    id: 103,
    name: "diagnosing-bugs",
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "local",
    sourceOrigin: "local_scan",
    sourceUrl: null,
    managedPath: null,
    contentSha256: null,
    summary: "Diagnose issues",
  },
  {
    id: 104,
    name: "release-check",
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "local",
    sourceOrigin: "local_scan",
    sourceUrl: null,
    managedPath: null,
    contentSha256: null,
    summary: "Check release readiness",
  },
];

function makeLabel(
  overrides: Partial<ProjectLabelRecord> = {},
): ProjectLabelRecord {
  return {
    id: 1,
    projectId: null,
    scope: "global",
    name: "bug",
    color: "#ef4444",
    workflowSkill: null,
    workflowIds: [],
    skillIds: [],
    del: 0,
    ...overrides,
  };
}

function renderCard(options: {
  label: ProjectLabelRecord;
  resolvedWorkflows?: ResolvedLabelLink[];
  resolvedSkills?: ResolvedLabelLink[];
  onEdit?: (label: ProjectLabelRecord) => void;
}) {
  const onEdit = options.onEdit ?? vi.fn();
  const utils = render(
    <I18nProvider fixedLocale="zh">
      <StudioLabelCard
        label={options.label}
        resolvedWorkflows={options.resolvedWorkflows ?? []}
        resolvedSkills={options.resolvedSkills ?? []}
        onEdit={onEdit}
      />
    </I18nProvider>,
  );
  return { ...utils, onEdit };
}

describe("StudioLabelCard & StudioLabelsPanel 卡片网格改版", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListWorkflowDefinitions.mockResolvedValue({ workflows: WORKFLOWS });
    mockListSavedAgentSkills.mockResolvedValue({ skills: SKILLS });
  });

  it("Header 显示总数徽标与实心主按钮，保留 aria-label=新建标签", async () => {
    mockListProjectLabels.mockResolvedValue({
      labels: [
        makeLabel({ id: 1, name: "alpha" }),
        makeLabel({ id: 2, name: "beta" }),
        makeLabel({ id: 3, name: "gamma" }),
      ],
    });

    render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelsSection />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("alpha")).toBeInTheDocument();
    });

    const header = document.querySelector(
      ".studio-section__header",
    ) as HTMLElement;
    const headerLeft = header.querySelector(
      ".studio-section__header-left",
    ) as HTMLElement;
    expect(headerLeft).not.toBeNull();
    expect(
      within(headerLeft).getByRole("heading", { name: "标签" }),
    ).toBeInTheDocument();
    expect(within(headerLeft).getByText("3")).toBeInTheDocument();

    const newBtn = within(header).getByRole("button", { name: "新建标签" });
    expect(newBtn).toHaveClass("bg-primary");
    expect(newBtn).not.toHaveClass("border-border");
  });

  it("loading 与空态不渲染分段筛选栏，ready 且有数据时按解析后有效关联计算计数并支持切换", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelsPanel
          addFormOpen={false}
          editingLabel={null}
          errorMessage={null}
          labels={[makeLabel({ id: 99, name: "loading-item" })]}
          workflows={WORKFLOWS}
          skills={SKILLS}
          loadState="loading"
          onAddFormOpenChange={vi.fn()}
          onRequestDeleteLabel={vi.fn()}
          onEditingLabelChange={vi.fn()}
          onLabelSaved={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("正在加载标签...")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "标签关联筛选" })).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <StudioLabelsPanel
          addFormOpen={false}
          editingLabel={null}
          errorMessage={null}
          labels={[]}
          workflows={WORKFLOWS}
          skills={SKILLS}
          loadState="ready"
          onAddFormOpenChange={vi.fn()}
          onRequestDeleteLabel={vi.fn()}
          onEditingLabelChange={vi.fn()}
          onLabelSaved={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("暂无标签")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "标签关联筛选" })).toBeNull();

    const mixedLabels: ProjectLabelRecord[] = [
      makeLabel({ id: 1, name: "wf-only", workflowIds: [10], skillIds: [] }),
      makeLabel({
        id: 2,
        name: "skill-only",
        workflowIds: [],
        skillIds: [101],
      }),
      makeLabel({ id: 3, name: "both", workflowIds: [20], skillIds: [102] }),
      // 仅含已删除/失效 ID，必须归入「未绑定」
      makeLabel({
        id: 4,
        name: "dangling",
        workflowIds: [999],
        skillIds: [888],
      }),
    ];

    rerender(
      <I18nProvider fixedLocale="zh">
        <StudioLabelsPanel
          addFormOpen={false}
          editingLabel={null}
          errorMessage={null}
          labels={mixedLabels}
          workflows={WORKFLOWS}
          skills={SKILLS}
          loadState="ready"
          onAddFormOpenChange={vi.fn()}
          onRequestDeleteLabel={vi.fn()}
          onEditingLabelChange={vi.fn()}
          onLabelSaved={vi.fn()}
        />
      </I18nProvider>,
    );

    const group = screen.getByRole("group", { name: "标签关联筛选" });
    const allBtn = within(group).getByRole("button", { name: "全部 (4)" });
    const wfBtn = within(group).getByRole("button", {
      name: "已绑定工作流 (2)",
    });
    const skillBtn = within(group).getByRole("button", {
      name: "已绑定技能 (2)",
    });
    const unboundBtn = within(group).getByRole("button", {
      name: "未绑定 (1)",
    });

    expect(allBtn).toHaveAttribute("aria-pressed", "true");
    expect(wfBtn).toHaveAttribute("aria-pressed", "false");
    expect(skillBtn).toHaveAttribute("aria-pressed", "false");
    expect(unboundBtn).toHaveAttribute("aria-pressed", "false");

    await user.click(wfBtn);
    expect(wfBtn).toHaveAttribute("aria-pressed", "true");
    expect(allBtn).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("wf-only")).toBeInTheDocument();
    expect(screen.getByText("both")).toBeInTheDocument();
    expect(screen.queryByText("skill-only")).toBeNull();
    expect(screen.queryByText("dangling")).toBeNull();

    await user.click(skillBtn);
    expect(skillBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("skill-only")).toBeInTheDocument();
    expect(screen.getByText("both")).toBeInTheDocument();
    expect(screen.queryByText("wf-only")).toBeNull();
    expect(screen.queryByText("dangling")).toBeNull();

    await user.click(unboundBtn);
    expect(unboundBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("dangling")).toBeInTheDocument();
    expect(screen.queryByText("wf-only")).toBeNull();
    expect(screen.queryByText("skill-only")).toBeNull();
    expect(screen.queryByText("both")).toBeNull();
    // 筛选期间括号计数仍基于全量 labels
    expect(
      within(group).getByRole("button", { name: "全部 (4)" }),
    ).toBeInTheDocument();
  });

  it("搜索支持 trim + 忽略大小写匹配标签名/工作流名/技能名，与筛选取交集并支持重置筛选", async () => {
    const user = userEvent.setup();
    const labels: ProjectLabelRecord[] = [
      makeLabel({ id: 1, name: "BugFix", workflowIds: [20], skillIds: [] }),
      makeLabel({ id: 2, name: "Docs", workflowIds: [], skillIds: [102] }),
      makeLabel({ id: 3, name: "Chore", workflowIds: [], skillIds: [] }),
    ];
    mockListProjectLabels.mockResolvedValue({ labels });

    render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelsSection />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("BugFix")).toBeInTheDocument();
    });

    const searchInput = screen.getByRole("searchbox", {
      name: "搜索标签、工作流或技能",
    });

    // 按标签名（前后空白 + 混合大小写）
    await user.type(searchInput, "  bUgF  ");
    expect(screen.getByText("BugFix")).toBeInTheDocument();
    expect(screen.queryByText("Docs")).toBeNull();
    expect(screen.queryByText("Chore")).toBeNull();

    // 按工作流名
    await user.clear(searchInput);
    await user.type(searchInput, "  发布评审  ");
    expect(screen.getByText("BugFix")).toBeInTheDocument();
    expect(screen.queryByText("Docs")).toBeNull();

    // 按技能名（忽略大小写）
    await user.clear(searchInput);
    await user.type(searchInput, "  CODE-REVIEW ");
    expect(screen.getByText("Docs")).toBeInTheDocument();
    expect(screen.queryByText("BugFix")).toBeNull();

    // 与分段筛选取交集：Docs 仅绑定技能，切换「已绑定工作流」后应无匹配
    const group = screen.getByRole("group", { name: "标签关联筛选" });
    await user.click(
      within(group).getByRole("button", { name: "已绑定工作流 (1)" }),
    );
    expect(screen.getByText("没有匹配的标签")).toBeInTheDocument();
    const resetBtn = screen.getByRole("button", { name: "重置筛选" });

    // 点击重置清空搜索并回到「全部」
    await user.click(resetBtn);
    expect(searchInput).toHaveValue("");
    expect(
      within(group).getByRole("button", { name: "全部 (3)" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("BugFix")).toBeInTheDocument();
    expect(screen.getByText("Docs")).toBeInTheDocument();
    expect(screen.getByText("Chore")).toBeInTheDocument();
  });

  it("卡片渲染四段式结构：色点/标题/大写 hex、有序徽章(0/1/2/3+折叠与高亮)、3格统计与4种互斥底栏状态", () => {
    // 0 项关联 + 缺省 issueStats
    const emptyRes = renderCard({
      label: makeLabel({
        id: 1,
        name: "plain-label",
        color: "#3b82f6",
        issueStats: undefined,
      }),
    });
    const emptyCard = emptyRes.container.querySelector(
      ".studio-entity-card",
    ) as HTMLElement;
    const dot = emptyCard.querySelector(
      ".studio-entity-card__head span[aria-hidden='true']",
    ) as HTMLElement;
    expect(dot.style.backgroundColor).toBe("rgb(59, 130, 246)");
    const title = emptyCard.querySelector(
      ".studio-entity-card__title",
    ) as HTMLElement;
    expect(title).toHaveTextContent("plain-label");
    expect(title).toHaveAttribute("title", "plain-label");
    expect(within(emptyCard).getByText("#3B82F6")).toBeInTheDocument();
    expect(within(emptyCard).getAllByText("未绑定")).toHaveLength(2);
    const emptyStats = emptyCard.querySelectorAll(".studio-stat-cell");
    expect(emptyStats).toHaveLength(3);
    expect(emptyStats[0]).toHaveTextContent("关联 Issue");
    expect(emptyStats[0]).toHaveTextContent("0");
    expect(emptyStats[0].querySelector(".studio-stat-cell__sub")).toBeNull();
    expect(emptyStats[1]).toHaveTextContent("工作流");
    expect(emptyStats[1]).toHaveTextContent("0");
    expect(emptyStats[2]).toHaveTextContent("技能");
    expect(emptyStats[2]).toHaveTextContent("0");
    const emptyFoot = emptyCard.querySelector(
      ".studio-card-foot-bar",
    ) as HTMLElement;
    expect(emptyFoot.querySelectorAll("button")).toHaveLength(0);
    expect(emptyFoot).toHaveTextContent("暂未关联 Issue");
    expect(emptyFoot.querySelector(".studio-status-dot")).toBeNull();
    emptyRes.unmount();

    // 1 项关联（无序号、首项高亮）+ running > 0
    const singleRes = renderCard({
      label: makeLabel({
        id: 2,
        name: "running-label",
        issueStats: { total: 5, open: 3, running: 2 },
      }),
      resolvedWorkflows: [{ id: 10, name: "标准研发交付" }],
      resolvedSkills: [{ id: 101, name: "tdd" }],
    });
    const wfPrimary = within(singleRes.container).getByText("标准研发交付");
    expect(wfPrimary).toHaveClass("text-[var(--color-lane-running-marker)]");
    expect(
      within(singleRes.container).queryByText("1. 标准研发交付"),
    ).toBeNull();
    const skillPrimary = within(singleRes.container).getByText("tdd");
    expect(skillPrimary).toHaveClass("text-[var(--color-lane-review-marker)]");
    const runSub = singleRes.container.querySelector(
      ".studio-stat-cell__sub",
    ) as HTMLElement;
    expect(runSub).not.toBeNull();
    expect(runSub).toHaveTextContent("2");
    expect(runSub.querySelector(".studio-status-dot--running")).not.toBeNull();
    const runFoot = singleRes.container.querySelector(
      ".studio-card-foot-bar",
    ) as HTMLElement;
    expect(runFoot).toHaveTextContent("2 个进行中 · 共 3 个未完成");
    expect(runFoot.querySelector(".studio-status-dot--running")).not.toBeNull();
    singleRes.unmount();

    // 2 项关联（1./2. 序号、无 +N）+ open > 0 && running === 0
    const twoRes = renderCard({
      label: makeLabel({
        id: 3,
        name: "open-label",
        issueStats: { total: 4, open: 2, running: 0 },
      }),
      resolvedWorkflows: [
        { id: 10, name: "标准研发交付" },
        { id: 20, name: "发布评审流" },
      ],
      resolvedSkills: [
        { id: 101, name: "tdd" },
        { id: 102, name: "code-review" },
      ],
    });
    expect(within(twoRes.container).getByText("1. 标准研发交付")).toHaveClass(
      "text-[var(--color-lane-running-marker)]",
    );
    expect(within(twoRes.container).getByText("2. 发布评审流")).not.toHaveClass(
      "text-[var(--color-lane-running-marker)]",
    );
    expect(within(twoRes.container).queryByText(/^\+\d+$/)).toBeNull();
    expect(twoRes.container.querySelector(".studio-stat-cell__sub")).toBeNull();
    const openFoot = twoRes.container.querySelector(
      ".studio-card-foot-bar",
    ) as HTMLElement;
    expect(openFoot).toHaveTextContent("2 个未完成 Issue");
    expect(openFoot.querySelector(".studio-status-dot")).toBeNull();
    twoRes.unmount();

    // 3+ 项关联（折叠 +N 并带 title）+ total > 0 && open === 0
    const manyRes = renderCard({
      label: makeLabel({
        id: 4,
        name: "done-label",
        issueStats: { total: 3, open: 0, running: 0 },
      }),
      resolvedWorkflows: [
        { id: 10, name: "标准研发交付" },
        { id: 20, name: "发布评审流" },
        { id: 30, name: "Hotfix快修" },
        { id: 40, name: "灰度验证流" },
      ],
      resolvedSkills: [
        { id: 101, name: "tdd" },
        { id: 102, name: "code-review" },
        { id: 103, name: "diagnosing-bugs" },
      ],
    });
    const moreWf = within(manyRes.container).getByText("+2");
    expect(moreWf).toHaveAttribute(
      "title",
      expect.stringContaining("Hotfix快修"),
    );
    expect(moreWf).toHaveAttribute(
      "title",
      expect.stringContaining("灰度验证流"),
    );
    expect(moreWf.getAttribute("title")).not.toContain("标准研发交付");
    const moreSkill = within(manyRes.container).getByText("+1");
    expect(moreSkill).toHaveAttribute("title", "diagnosing-bugs");
    const manyStats = manyRes.container.querySelectorAll(".studio-stat-cell");
    expect(manyStats[0]).toHaveTextContent("3");
    expect(manyStats[1]).toHaveTextContent("4");
    expect(manyStats[2]).toHaveTextContent("3");
    const doneFoot = manyRes.container.querySelector(
      ".studio-card-foot-bar",
    ) as HTMLElement;
    expect(doneFoot).toHaveTextContent("全部关联 Issue 已完成");
    expect(doneFoot.querySelector(".studio-status-dot--done")).not.toBeNull();
    manyRes.unmount();
  });

  it("卡片交互：点击、Enter、Space(含 preventDefault)触发 onEdit，其他按键不触发", () => {
    const label = makeLabel({ id: 7, name: "clickable" });
    const { onEdit } = renderCard({ label });
    const trigger = screen.getByRole("button", { name: "编辑标签 clickable" });

    fireEvent.click(trigger);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenLastCalledWith(label);

    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(onEdit).toHaveBeenCalledTimes(2);

    const spaceEvent = new KeyboardEvent("keydown", {
      key: " ",
      bubbles: true,
      cancelable: true,
    });
    trigger.dispatchEvent(spaceEvent);
    expect(spaceEvent.defaultPrevented).toBe(true);
    expect(onEdit).toHaveBeenCalledTimes(3);

    fireEvent.keyDown(trigger, { key: "Tab" });
    fireEvent.keyDown(trigger, { key: "Escape" });
    fireEvent.keyDown(trigger, { key: "a" });
    expect(onEdit).toHaveBeenCalledTimes(3);
  });

  it("StudioLabelForm 底栏删除按钮按 mode/onRequestDelete/isSaving 控制显示与禁用", async () => {
    const user = userEvent.setup();
    const label = makeLabel({ id: 9, name: "edit-me" });
    const onRequestDelete = vi.fn();

    const renderForm = (
      mode: "create" | "edit",
      extra: {
        label?: ProjectLabelRecord;
        onRequestDelete?: (target: ProjectLabelRecord) => void;
      } = {},
    ) =>
      render(
        <I18nProvider fixedLocale="zh">
          <StudioLabelForm
            mode={mode}
            onCancel={vi.fn()}
            onSaved={vi.fn()}
            {...extra}
          />
        </I18nProvider>,
      );

    // 分别隔离 mode === "edit"、label 与 onRequestDelete 三个门控
    const createRes = renderForm("create", { label, onRequestDelete });
    expect(screen.queryByRole("button", { name: "删除标签" })).toBeNull();
    createRes.unmount();

    const noLabelRes = renderForm("edit", { onRequestDelete });
    expect(screen.queryByRole("button", { name: "删除标签" })).toBeNull();
    noLabelRes.unmount();

    const noCbRes = renderForm("edit", { label });
    expect(screen.queryByRole("button", { name: "删除标签" })).toBeNull();
    noCbRes.unmount();

    // edit 模式传入 label 与 onRequestDelete 渲染在底栏左侧，保存中禁用，正常点击触发回调
    let resolveSave!: (value: ProjectLabelRecord) => void;
    mockSaveProjectLabel.mockImplementationOnce(
      () =>
        new Promise<ProjectLabelRecord>((resolve) => {
          resolveSave = resolve;
        }),
    );

    renderForm("edit", { label, onRequestDelete });

    const footer = document.querySelector(
      '[data-slot="dialog-footer"]',
    ) as HTMLElement;
    const deleteBtn = within(footer).getByRole("button", { name: "删除标签" });
    expect(footer.firstElementChild).toBe(deleteBtn);

    await user.click(deleteBtn);
    expect(onRequestDelete).toHaveBeenCalledTimes(1);
    expect(onRequestDelete).toHaveBeenCalledWith(label);

    await user.click(within(footer).getByRole("button", { name: "保存" }));
    expect(deleteBtn).toBeDisabled();
    fireEvent.click(deleteBtn);
    expect(onRequestDelete).toHaveBeenCalledTimes(1);

    resolveSave(label);
    await waitFor(() => expect(deleteBtn).not.toBeDisabled());
  });

  it("StudioLabelDeleteDialog 按 issueStats.total 显隐影响提示，且从编辑弹窗删除流转正确", async () => {
    const user = userEvent.setup();
    const targetLabel = makeLabel({
      id: 42,
      name: "perf",
      issueStats: { total: 6, open: 2, running: 1 },
    });

    // total > 0 显示影响提示
    const impactWithIssues: ProjectLabelDeleteImpact = {
      labelId: 42,
      workflowNames: [],
      skillNames: [],
      issueStats: { total: 6, open: 2, running: 1 },
    };
    mockGetProjectLabelDeleteImpact.mockResolvedValueOnce(impactWithIssues);
    const r1 = render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelDeleteDialog
          label={targetLabel}
          open
          onOpenChange={vi.fn()}
          onDeleted={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByText(
        "当前共 6 个 Issue（其中 2 个未完成）引用此标签。",
      ),
    ).toBeInTheDocument();
    r1.unmount();

    // total === 0 不渲染
    mockGetProjectLabelDeleteImpact.mockResolvedValueOnce({
      labelId: 42,
      workflowNames: [],
      skillNames: [],
      issueStats: { total: 0, open: 0, running: 0 },
    });
    const r2 = render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelDeleteDialog
          label={targetLabel}
          open
          onOpenChange={vi.fn()}
          onDeleted={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByText("确定要删除标签「perf」吗？"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/引用此标签/)).toBeNull();
    r2.unmount();

    // issueStats 缺省不渲染
    mockGetProjectLabelDeleteImpact.mockResolvedValueOnce({
      labelId: 42,
      workflowNames: [],
      skillNames: [],
    });
    const r3 = render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelDeleteDialog
          label={targetLabel}
          open
          onOpenChange={vi.fn()}
          onDeleted={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByText("确定要删除标签「perf」吗？"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/引用此标签/)).toBeNull();
    r3.unmount();

    // 从卡片打开编辑弹窗 -> 点击「删除标签」-> 取消保留编辑弹窗 -> 再次点击并确认删除关闭双弹窗
    mockListProjectLabels.mockResolvedValue({ labels: [targetLabel] });
    mockGetProjectLabelDeleteImpact.mockResolvedValue(impactWithIssues);
    mockDeleteProjectLabel.mockResolvedValue(undefined);

    render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelsSection />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("perf")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "编辑标签 perf" }));
    const editDialog = screen.getByRole("dialog", { name: "编辑标签" });
    await user.click(
      within(editDialog).getByRole("button", { name: "删除标签" }),
    );

    const deleteDialog = screen.getByRole("dialog", { name: "删除标签" });
    await within(deleteDialog).findByText(
      "当前共 6 个 Issue（其中 2 个未完成）引用此标签。",
    );
    await user.click(
      within(deleteDialog).getByRole("button", { name: "取消" }),
    );
    expect(screen.queryByRole("dialog", { name: "删除标签" })).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "编辑标签" }),
    ).toBeInTheDocument();

    await user.click(
      within(editDialog).getByRole("button", { name: "删除标签" }),
    );
    const confirmBtn = await within(
      screen.getByRole("dialog", { name: "删除标签" }),
    ).findByRole("button", { name: "确认删除" });
    await waitFor(() => expect(confirmBtn).not.toBeDisabled());
    await user.click(confirmBtn);

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "删除标签" })).toBeNull();
      expect(screen.queryByRole("dialog", { name: "编辑标签" })).toBeNull();
      expect(screen.queryByText("perf")).toBeNull();
    });
    expect(mockDeleteProjectLabel).toHaveBeenCalledWith({ id: 42 });
    expect(mockToastSuccess).toHaveBeenCalled();
  });
});
