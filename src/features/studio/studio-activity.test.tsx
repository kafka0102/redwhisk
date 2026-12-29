import { Profiler } from "react";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectSummary } from "../../app/app";
import type { SavedAgentSkillRecord } from "../../shared/agent-skills/managed-skill-commands";
import { invokeCommand } from "../../shared/commands/command-client";
import type { ProjectLabelRecord } from "../../shared/commands/label-commands";
import type { WorkflowDefinitionRecord } from "../../shared/commands/workflow-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";
import { StudioActivity } from "./studio-activity";
import { StudioLabelForm } from "./studio-label-form";
import { StudioLabelsPanel } from "./studio-labels-panel";
import type { StudioSection } from "./studio-types";
import { useStudioLabels } from "./use-studio-labels";

vi.mock("../../shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

vi.mock("../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const invokeCommandMock = vi.mocked(invokeCommand);
const toastSuccessMock = vi.mocked(toast.success);

const ALPHA_PROJECT: ProjectSummary = {
  id: 1,
  name: "Alpha Repo",
  path: "/tmp/alpha",
  worktreeLocation: "repo_sibling",
  worktreeSetupCommand: "",
  recentOpenedAt: "Today",
  status: "available",
};

function makeLabel(overrides: Partial<ProjectLabelRecord>): ProjectLabelRecord {
  return {
    id: 1,
    name: "bug",
    scope: "global",
    projectId: null,
    color: "#E11D48",
    workflowSkill: null,
    workflowIds: [],
    skillIds: [],
    del: 0,
    ...overrides,
  };
}

function makeSkill(
  overrides: Partial<SavedAgentSkillRecord>,
): SavedAgentSkillRecord {
  return {
    id: 1,
    name: "research",
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "local",
    sourceOrigin: "local_scan",
    sourceUrl: null,
    managedPath: null,
    contentSha256: null,
    summary: "",
    ...overrides,
  };
}

function makeWorkflow(
  overrides: Partial<WorkflowDefinitionRecord>,
): WorkflowDefinitionRecord {
  return {
    id: 1,
    name: "标准研发交付",
    defaultTeamId: 1,
    templateKey: "fullstack",
    isDefault: true,
    nodes: [],
    boundProjectNames: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

interface MockStudioBackendState {
  labels: ProjectLabelRecord[];
  workflows: WorkflowDefinitionRecord[];
  globalSkills: SavedAgentSkillRecord[];
}

function createDefaultState(): MockStudioBackendState {
  return {
    labels: [
      makeLabel({ id: 301, name: "global-bug", scope: "global" }),
      makeLabel({
        id: 401,
        name: "alpha-feat",
        scope: "global",
        color: "#3B82F6",
        workflowSkill: "label-skill-a",
        workflowIds: [10],
        skillIds: [1],
      }),
    ],
    workflows: [
      makeWorkflow({ id: 10, name: "标准研发交付" }),
      makeWorkflow({ id: 11, name: "Bug 快速修复", isDefault: false }),
    ],
    globalSkills: [
      makeSkill({ id: 1, name: "label-skill-a" }),
      makeSkill({ id: 3, name: "label-skill-b" }),
    ],
  };
}

function setupStudioInvokeMock(state: MockStudioBackendState) {
  let nextLabelId = 900;
  invokeCommandMock.mockImplementation(async (command, args) => {
    const payload = (args ?? {}) as Record<string, unknown>;
    const input = (payload.input ?? {}) as Record<string, unknown>;

    switch (command) {
      case "list_project_labels": {
        return { labels: [...state.labels] };
      }
      case "save_project_label": {
        const existingId = input.id as number | undefined;
        const skillIds = (input.skillIds as number[] | undefined) ?? [];
        const firstSkillName =
          state.globalSkills.find((item) => item.id === skillIds[0])?.name ??
          null;
        const record: ProjectLabelRecord = {
          id: existingId ?? nextLabelId++,
          name: String(input.name ?? ""),
          scope: "global",
          projectId: null,
          color: String(input.color ?? "#E11D48"),
          workflowSkill: firstSkillName,
          workflowIds: (input.workflowIds as number[] | undefined) ?? [],
          skillIds,
          del: 0,
        };
        state.labels = [
          ...state.labels.filter((item) => item.id !== record.id),
          record,
        ];
        return record;
      }
      case "get_project_label_delete_impact": {
        const id = input.id as number;
        const target = state.labels.find((item) => item.id === id);
        return {
          labelId: id,
          workflowNames: (target?.workflowIds ?? []).flatMap((wfId) => {
            const found = state.workflows.find((item) => item.id === wfId);
            return found ? [found.name] : [];
          }),
          skillNames: (target?.skillIds ?? []).flatMap((skillId) => {
            const found = state.globalSkills.find(
              (item) => item.id === skillId,
            );
            return found ? [found.name] : [];
          }),
        };
      }
      case "delete_project_label": {
        const id = input.id as number;
        state.labels = state.labels.filter((item) => item.id !== id);
        return undefined;
      }
      case "list_saved_agent_skills": {
        return { skills: [...state.globalSkills] };
      }
      case "reconcile_saved_agent_skills":
        return { changedCount: 0 };
      case "read_saved_agent_skill_content": {
        const id = Number(input.id ?? 1);
        return {
          skillId: id,
          content: "# Skill",
          editable: false,
          resolvedPath: null,
          contentSha256: null,
        };
      }
      case "get_saved_agent_skill_delete_impact":
        return {
          skillId: Number(input.id ?? 1),
          sourceKind: "local",
          location: null,
          labelRefs: [],
          teamMemberRefs: [],
        };
      case "list_agent_profiles":
        return { profiles: [] };
      case "list_agent_teams":
        return {
          teams: [
            {
              id: 1,
              name: "默认研发小队",
              description: "",
              isDefault: true,
              enableLeader: false,
              leaderMemberId: null,
              maxDispatchRounds: 6,
              members: [],
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        };
      case "list_workflow_definitions":
        return { workflows: [...state.workflows] };
      case "list_workflow_templates":
        return { templates: [] };
      case "discover_local_agent_clis":
        return { profileStatuses: [], unconfiguredClis: [] };
      case "detect_tui_hook_registration":
        return {
          codexRegistered: false,
          grokRegistered: false,
          antigravityRegistered: false,
          codexHooksOutdated: false,
          grokHooksOutdated: false,
          antigravityHooksOutdated: false,
          codexHooksFeatureEnabled: true,
          channelAvailable: true,
          registrationAllowed: true,
        };
      default:
        return undefined;
    }
  });
}

function renderStudio(options?: {
  activeSection?: StudioSection;
  onSectionChange?: (section: StudioSection) => void;
  activeProject?: ProjectSummary | null;
  locale?: "zh" | "en";
}) {
  return render(
    <I18nProvider fixedLocale={options?.locale ?? "zh"}>
      <StudioActivity
        activeSection={options?.activeSection}
        onSectionChange={options?.onSectionChange}
        activeProject={
          options && "activeProject" in options
            ? options.activeProject
            : ALPHA_PROJECT
        }
      />
    </I18nProvider>,
  );
}

describe("StudioActivity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupStudioInvokeMock(createDefaultState());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.document.body.style.cursor = "";
    window.document.body.style.userSelect = "";
  });

  it("默认选中智能体并可切换技能/小队/工作流占位与标签页，且支持键盘和拖拽调节分割线宽度", async () => {
    const user = userEvent.setup();
    renderStudio();

    expect(screen.getByRole("button", { name: "智能体" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      await screen.findByRole("heading", { name: "智能体" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "刷新探测" }),
    ).toBeInTheDocument();
    expect(invokeCommandMock).not.toHaveBeenCalledWith(
      "list_project_labels",
      expect.anything(),
    );

    const splitter = screen.getByRole("separator", {
      name: "调整工作室导航宽度",
    });
    expect(splitter).toHaveAttribute("aria-valuemin", "180");
    expect(splitter).toHaveAttribute("aria-valuemax", "420");
    expect(splitter).toHaveAttribute("aria-valuenow", "230");

    fireEvent.keyDown(splitter, { key: "ArrowRight" });
    expect(Number(splitter.getAttribute("aria-valuenow"))).toBe(246);
    fireEvent.keyDown(splitter, { key: "ArrowLeft" });
    expect(Number(splitter.getAttribute("aria-valuenow"))).toBe(230);
    fireEvent.keyDown(splitter, { key: "End" });
    expect(Number(splitter.getAttribute("aria-valuenow"))).toBe(420);
    fireEvent.keyDown(splitter, { key: "Home" });
    expect(Number(splitter.getAttribute("aria-valuenow"))).toBe(180);
    fireEvent.keyDown(splitter, { key: "Tab" });
    expect(Number(splitter.getAttribute("aria-valuenow"))).toBe(180);

    // 非左键忽略，左键拖拽仅通过 CSS 变量更新宽度，mouseup/blur 后提交 aria-valuenow 并清理
    const rafCallbacks: FrameRequestCallback[] = [];
    const requestRafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((cb) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      });
    const studioMain = document.querySelector(
      "main.activity-surface--studio",
    ) as HTMLElement;

    fireEvent.mouseDown(splitter, { button: 2, clientX: 200 });
    fireEvent.mouseMove(window, { clientX: 280 });
    expect(Number(splitter.getAttribute("aria-valuenow"))).toBe(180);
    expect(studioMain.style.getPropertyValue("--studio-menu-width")).toBe(
      "180px",
    );

    fireEvent.mouseDown(splitter, { button: 0, clientX: 200 });
    fireEvent.mouseMove(window, { clientX: 260 });
    act(() => {
      for (const cb of rafCallbacks.splice(0)) {
        cb(performance.now());
      }
    });
    expect(studioMain.style.getPropertyValue("--studio-menu-width")).toBe(
      "240px",
    );
    expect(Number(splitter.getAttribute("aria-valuenow"))).toBe(180);
    fireEvent.mouseUp(window);
    expect(Number(splitter.getAttribute("aria-valuenow"))).toBe(240);
    fireEvent.blur(window);
    requestRafSpy.mockRestore();

    await user.click(screen.getByRole("button", { name: "技能" }));
    expect(
      await screen.findByRole("heading", { name: "技能" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "添加技能" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "小队" }));
    expect(
      await screen.findByRole("heading", { name: "小队" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "新建小队" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("默认研发小队")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "工作流" }));
    expect(
      await screen.findByRole("button", { name: "新建工作流" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "工作流" })).toBeInTheDocument();
    expect(screen.getByText("标准研发交付")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "标签" }));
    expect(
      await screen.findByRole("heading", { name: "标签" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText("alpha-feat")).toBeInTheDocument();
      expect(screen.getByText("global-bug")).toBeInTheDocument();
    });
  });

  it("支持受控 activeSection 与 onSectionChange，并支持纯全局多关联标签新建/编辑/删除确认", async () => {
    const user = userEvent.setup();
    const onSectionChange = vi.fn();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <StudioActivity
          activeSection="labels"
          onSectionChange={onSectionChange}
          activeProject={ALPHA_PROJECT}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("alpha-feat")).toBeInTheDocument();
      expect(screen.getByText("global-bug")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "全部" })).toBeNull();
    expect(screen.queryByRole("button", { name: "当前项目" })).toBeNull();

    // 新建标签：校验空名称和超长名称，选择颜色、多选工作流与技能后保存
    await user.click(screen.getByRole("button", { name: "新建标签" }));
    const dialog = screen.getByRole("dialog", { name: "新建标签" });
    expect(dialog).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "标签名不能为空。",
    );

    const nameInput = within(dialog).getByRole("textbox", { name: "名称" });
    await user.type(nameInput, "this-label-name-is-way-too-long");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "标签名不能超过 15 个字符。",
    );

    await user.clear(nameInput);
    await user.type(nameInput, "urgent");
    await user.click(within(dialog).getByRole("button", { name: "#3B82F6" }));
    fireEvent.change(within(dialog).getByLabelText("颜色"), {
      target: { value: "#10b981" },
    });

    await user.click(
      within(dialog).getByRole("button", { name: "添加工作流" }),
    );
    await user.click(
      await screen.findByRole("option", { name: "标准研发交付" }),
    );
    await user.click(
      await screen.findByRole("option", { name: "Bug 快速修复" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "添加工作流" }),
    );

    await user.click(within(dialog).getByRole("button", { name: "添加技能" }));
    await user.click(
      await screen.findByRole("option", { name: "label-skill-a" }),
    );
    await user.click(within(dialog).getByRole("button", { name: "添加技能" }));

    await user.click(within(dialog).getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("save_project_label", {
        input: {
          id: undefined,
          name: "urgent",
          scope: "global",
          projectId: null,
          color: "#10B981",
          workflowIds: [10, 11],
          skillIds: [1],
        },
      });
    });
    expect(screen.getByText("urgent")).toBeInTheDocument();

    // 编辑已有标签（点击卡片 + 关闭遮罩）与保存
    await user.click(
      screen.getByRole("button", { name: "编辑标签 global-bug" }),
    );
    const editDialog = screen.getByRole("dialog", { name: "编辑标签" });
    const editNameInput = within(editDialog).getByRole("textbox", {
      name: "名称",
    });
    await user.clear(editNameInput);
    await user.type(editNameInput, "global-fix");
    await user.click(within(editDialog).getByRole("button", { name: "保存" }));
    await waitFor(() => {
      expect(screen.getByText("global-fix")).toBeInTheDocument();
    });

    // 点卡片打开编辑弹窗，点遮罩关闭；从编辑弹窗底栏点击「删除标签」取消保留编辑态，再确认删除
    await user.click(
      screen.getByRole("button", { name: "编辑标签 global-fix" }),
    );
    expect(
      screen.getByRole("dialog", { name: "编辑标签" }),
    ).toBeInTheDocument();
    const overlay = document.querySelector(".issue-dialog-overlay")!;
    fireEvent.mouseDown(overlay);
    expect(screen.queryByRole("dialog", { name: "编辑标签" })).toBeNull();

    await user.click(
      screen.getByRole("button", { name: "编辑标签 global-fix" }),
    );
    const reopenEditDialog = screen.getByRole("dialog", { name: "编辑标签" });
    await user.click(
      within(reopenEditDialog).getByRole("button", { name: "删除标签" }),
    );
    const cancelDeleteBtn = await within(
      screen.getByRole("dialog", { name: "删除标签" }),
    ).findByRole("button", { name: "取消" });
    await user.click(cancelDeleteBtn);
    expect(screen.queryByRole("dialog", { name: "删除标签" })).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "编辑标签" }),
    ).toBeInTheDocument();

    await user.click(
      within(reopenEditDialog).getByRole("button", { name: "删除标签" }),
    );
    const confirmDeleteBtn = await within(
      screen.getByRole("dialog", { name: "删除标签" }),
    ).findByRole("button", {
      name: "确认删除",
    });
    await waitFor(() => expect(confirmDeleteBtn).not.toBeDisabled());
    await user.click(confirmDeleteBtn);
    await waitFor(() => {
      expect(screen.queryByText("global-fix")).toBeNull();
      expect(screen.queryByRole("dialog", { name: "编辑标签" })).toBeNull();
    });
    expect(invokeCommandMock).toHaveBeenCalledWith("delete_project_label", {
      input: { id: 301 },
    });
    expect(toastSuccessMock).toHaveBeenCalled();

    // 切换回 skills（受控 rerender）
    rerender(
      <I18nProvider fixedLocale="zh">
        <StudioActivity
          activeSection="skills"
          onSectionChange={onSectionChange}
          activeProject={ALPHA_PROJECT}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("heading", { name: "技能" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "查看技能 label-skill-b" }),
    ).toBeInTheDocument();
  });

  it("无项目模式下标签页仍正常展示全部全局标签并支持新建关闭", async () => {
    const user = userEvent.setup();
    renderStudio({ activeSection: "labels", activeProject: null });

    await waitFor(() => {
      expect(screen.getByText("global-bug")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "当前项目" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "新建标签" }));
    const dialog = screen.getByRole("dialog", { name: "新建标签" });
    expect(within(dialog).queryByLabelText("范围")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "关闭" }));
    expect(screen.queryByRole("dialog", { name: "新建标签" })).toBeNull();
  });

  it("标签列表按名称排序渲染并过滤已删除的工作流/技能引用", async () => {
    const state = createDefaultState();
    state.labels = [
      makeLabel({
        id: 302,
        name: "zeta",
        workflowIds: [10, 999],
        skillIds: [],
      }),
      makeLabel({
        id: 301,
        name: "alpha",
        workflowIds: [11, 10],
        skillIds: [1, 3],
      }),
    ];
    setupStudioInvokeMock(state);

    renderStudio({ activeSection: "labels" });

    await waitFor(() => {
      expect(screen.getByText("alpha")).toBeInTheDocument();
    });

    const cards = Array.from(
      document.querySelectorAll<HTMLElement>(".studio-entity-card"),
    );
    expect(
      cards.map((card) =>
        card.querySelector(".studio-entity-card__title")?.textContent?.trim(),
      ),
    ).toEqual(["alpha", "zeta"]);
    expect(within(cards[0]).getByText("1. Bug 快速修复")).toBeInTheDocument();
    expect(within(cards[0]).getByText("2. 标准研发交付")).toBeInTheDocument();
    expect(within(cards[0]).getByText("1. label-skill-a")).toBeInTheDocument();
    expect(within(cards[0]).getByText("2. label-skill-b")).toBeInTheDocument();
    expect(within(cards[1]).getByText("标准研发交付")).toBeInTheDocument();
    expect(within(cards[1]).getByText("未绑定")).toBeInTheDocument();
  });

  it("处理标签加载失败、保存失败、删除失败、技能加载失败与空态", async () => {
    const user = userEvent.setup();
    invokeCommandMock.mockRejectedValue(new Error("labels backend down"));
    const failedRender = renderStudio({ activeSection: "labels" });

    expect(
      await screen.findByRole("status", { name: "设置状态" }),
    ).toHaveTextContent("labels backend down");
    expect(screen.getByText("暂无标签")).toBeInTheDocument();
    failedRender.unmount();

    // 恢复正常列表，但 save/delete/skills 失败
    const state = createDefaultState();
    invokeCommandMock.mockImplementation(async (command, args) => {
      const payload = (args ?? {}) as Record<string, unknown>;
      const input = (payload.input ?? {}) as Record<string, unknown>;
      if (command === "list_project_labels") {
        return { labels: [...state.labels] };
      }
      if (command === "list_workflow_definitions") {
        return { workflows: [...state.workflows] };
      }
      if (command === "list_saved_agent_skills") {
        throw new Error("skills down");
      }
      if (command === "save_project_label") {
        throw new Error("save failed");
      }
      if (command === "get_project_label_delete_impact") {
        return {
          labelId: Number(input.id ?? 301),
          workflowNames: [],
          skillNames: [],
        };
      }
      if (command === "delete_project_label") {
        throw new Error("delete failed");
      }
      return undefined;
    });

    const single = render(
      <I18nProvider fixedLocale="zh">
        <StudioActivity activeSection="labels" activeProject={ALPHA_PROJECT} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("global-bug")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "新建标签" }));
    await user.type(screen.getByRole("textbox", { name: "名称" }), "dup");
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(
      await screen.findByRole("status", { name: "标签状态" }),
    ).toHaveTextContent("save failed");
    await user.click(screen.getByRole("button", { name: "关闭" }));

    await user.click(
      screen.getByRole("button", { name: "编辑标签 global-bug" }),
    );
    const editForDelete = screen.getByRole("dialog", { name: "编辑标签" });
    await user.click(
      within(editForDelete).getByRole("button", { name: "删除标签" }),
    );
    const confirmDeleteBtn = await within(
      screen.getByRole("dialog", { name: "删除标签" }),
    ).findByRole("button", {
      name: "确认删除",
    });
    await waitFor(() => expect(confirmDeleteBtn).not.toBeDisabled());
    await user.click(confirmDeleteBtn);
    expect(await screen.findByRole("alert")).toHaveTextContent("delete failed");

    single.unmount();
  });

  it("StudioLabelsPanel 支持 loading 状态及多关联优先徽标展示", () => {
    const bugLabel = makeLabel({
      id: 201,
      name: "bug",
      color: "#3B82F6",
      workflowIds: [11, 10],
      skillIds: [1],
    });
    const plainLabel = makeLabel({ id: 101, name: "plain" });

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelsPanel
          addFormOpen={false}
          editingLabel={null}
          errorMessage={null}
          labels={[]}
          workflows={[]}
          skills={[]}
          loadState="loading"
          onAddFormOpenChange={vi.fn()}
          onRequestDeleteLabel={vi.fn()}
          onEditingLabelChange={vi.fn()}
          onLabelSaved={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("正在加载标签...")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <StudioLabelsPanel
          addFormOpen={false}
          editingLabel={null}
          errorMessage={null}
          labels={[bugLabel, plainLabel]}
          workflows={[
            makeWorkflow({ id: 10, name: "标准研发交付" }),
            makeWorkflow({ id: 11, name: "Bug 快速修复", isDefault: false }),
          ]}
          skills={[makeSkill({ id: 1, name: "label-skill-a" })]}
          loadState="ready"
          onAddFormOpenChange={vi.fn()}
          onRequestDeleteLabel={vi.fn()}
          onEditingLabelChange={vi.fn()}
          onLabelSaved={vi.fn()}
        />
      </I18nProvider>,
    );
    const cards = Array.from(
      document.querySelectorAll<HTMLElement>(".studio-entity-card"),
    );
    expect(within(cards[0]).getByText("1. Bug 快速修复")).toBeInTheDocument();
    expect(within(cards[0]).getByText("2. 标准研发交付")).toBeInTheDocument();
    expect(within(cards[0]).getByText("label-skill-a")).toBeInTheDocument();
    expect(within(cards[1]).getAllByText("未绑定")).toHaveLength(2);
  });

  it("useStudioLabels 与 StudioLabelForm 在卸载竞态与编辑态删除时安全处理状态", async () => {
    const user = userEvent.setup();
    let resolveSave!: (value: ProjectLabelRecord) => void;
    let rejectSave!: (reason: Error) => void;
    invokeCommandMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve as (value: ProjectLabelRecord) => void;
        }),
    );
    const formResolveRender = render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelForm mode="create" onCancel={vi.fn()} onSaved={vi.fn()} />
      </I18nProvider>,
    );
    await user.type(screen.getByRole("textbox", { name: "名称" }), "race");
    await user.click(screen.getByRole("button", { name: "保存" }));
    formResolveRender.unmount();
    await act(async () => {
      resolveSave(makeLabel({ id: 500, name: "race" }));
    });

    invokeCommandMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectSave = reject as (reason: Error) => void;
        }),
    );
    const formRejectRender = render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelForm mode="create" onCancel={vi.fn()} onSaved={vi.fn()} />
      </I18nProvider>,
    );
    await user.type(screen.getByRole("textbox", { name: "名称" }), "race2");
    await user.click(screen.getByRole("button", { name: "保存" }));
    formRejectRender.unmount();
    await act(async () => {
      rejectSave(new Error("late fail"));
    });

    let resolveLabels!: (value: { labels: ProjectLabelRecord[] }) => void;
    let rejectLabels!: (reason: Error) => void;
    invokeCommandMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLabels = resolve as (value: {
            labels: ProjectLabelRecord[];
          }) => void;
        }),
    );
    const hookResolve = renderHook(() => useStudioLabels());
    hookResolve.unmount();
    await act(async () => {
      resolveLabels({ labels: [] });
    });

    invokeCommandMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectLabels = reject as (reason: Error) => void;
        }),
    );
    const hookReject = renderHook(() => useStudioLabels());
    hookReject.unmount();
    await act(async () => {
      rejectLabels(new Error("late error"));
    });

    const labelA = makeLabel({ id: 11, name: "p1" });
    const labelB = makeLabel({ id: 12, name: "g1" });
    invokeCommandMock.mockImplementation(async (command) => {
      if (command === "list_project_labels") {
        return { labels: [labelA, labelB] };
      }
      if (command === "list_workflow_definitions") {
        return { workflows: [] };
      }
      if (command === "list_saved_agent_skills") {
        return { skills: [] };
      }
      return undefined;
    });

    const { result } = renderHook(() => useStudioLabels());

    await waitFor(() => {
      expect(result.current.labelsLoadState).toBe("ready");
    });

    act(() => {
      result.current.setEditingLabel(labelA);
    });
    act(() => {
      result.current.handleLabelDeleted(labelB.id);
    });
    expect(result.current.editingLabel?.id).toBe(11);

    act(() => {
      result.current.handleLabelDeleted(labelA.id);
    });
    expect(result.current.editingLabel).toBeNull();
  });

  it("拖拽 Studio 分割线期间零重渲染且通过 blur 提交一次宽度", () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const onRender = vi.fn();
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <Profiler id="studio-activity" onRender={onRender}>
          <StudioActivity activeProject={ALPHA_PROJECT} />
        </Profiler>
      </I18nProvider>,
    );

    const studioMain = container.querySelector(
      "main.activity-surface--studio",
    ) as HTMLElement;
    const splitter = screen.getByRole("separator", {
      name: "调整工作室导航宽度",
    });
    const renderCountBeforeDrag = onRender.mock.calls.length;

    fireEvent.mouseDown(splitter, { button: 0, clientX: 230 });
    fireEvent.mouseMove(window, { clientX: 290 });
    act(() => {
      for (const cb of rafQueue.splice(0)) {
        cb(performance.now());
      }
    });
    fireEvent.mouseMove(window, { clientX: 330 });
    act(() => {
      for (const cb of rafQueue.splice(0)) {
        cb(performance.now());
      }
    });

    expect(studioMain.style.getPropertyValue("--studio-menu-width")).toBe(
      "330px",
    );
    expect(splitter).toHaveAttribute("aria-valuenow", "230");
    expect(onRender.mock.calls.length).toBe(renderCountBeforeDrag);

    fireEvent(window, new Event("blur"));
    expect(splitter).toHaveAttribute("aria-valuenow", "330");
    expect(studioMain.style.getPropertyValue("--studio-menu-width")).toBe(
      "330px",
    );
    expect(onRender.mock.calls.length).toBe(renderCountBeforeDrag + 1);
  });
});
