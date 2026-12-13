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
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectSummary } from "../../app/app";
import { invokeCommand } from "../../shared/commands/command-client";
import type { ProjectLabelRecord } from "../../shared/commands/label-commands";
import type { SavedAgentSkillRecord } from "../../shared/agent-skills/managed-skill-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";
import {
  openShadcnSelect,
  selectShadcnOption,
} from "../../test/select-helpers";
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

interface MockStudioBackendState {
  globalLabels: ProjectLabelRecord[];
  projectLabelsByProjectId: Record<number, ProjectLabelRecord[]>;
  globalSkills: SavedAgentSkillRecord[];
  projectSkillsByProjectId: Record<number, SavedAgentSkillRecord[]>;
}

function createDefaultState(): MockStudioBackendState {
  return {
    globalLabels: [makeLabel({ id: 301, name: "global-bug", scope: "global" })],
    projectLabelsByProjectId: {
      1: [
        makeLabel({
          id: 401,
          name: "alpha-feat",
          scope: "project",
          projectId: 1,
          color: "#3B82F6",
          workflowSkill: "label-skill-a",
        }),
      ],
    },
    globalSkills: [
      makeSkill({ id: 1, name: "label-skill-a" }),
      makeSkill({ id: 2, name: "label-skill-a" }),
      makeSkill({ id: 3, name: "label-skill-b" }),
    ],
    projectSkillsByProjectId: {
      1: [
        makeSkill({
          id: 4,
          name: "project-skill",
          scope: "project",
          projectId: 1,
        }),
      ],
    },
  };
}

function setupStudioInvokeMock(state: MockStudioBackendState) {
  let nextLabelId = 900;
  invokeCommandMock.mockImplementation(async (command, args) => {
    const payload = (args ?? {}) as Record<string, unknown>;
    const input = (payload.input ?? {}) as Record<string, unknown>;

    switch (command) {
      case "list_project_labels": {
        const scope = input.scope as "global" | "project";
        const projectId = input.projectId as number | null | undefined;
        return {
          labels:
            scope === "global"
              ? [...state.globalLabels]
              : [...(state.projectLabelsByProjectId[projectId ?? 0] ?? [])],
        };
      }
      case "save_project_label": {
        const existingId = input.id as number | undefined;
        const record: ProjectLabelRecord = {
          id: existingId ?? nextLabelId++,
          name: String(input.name ?? ""),
          scope: input.scope as "global" | "project",
          projectId:
            input.scope === "project"
              ? ((input.projectId as number) ?? null)
              : null,
          color: String(input.color ?? "#E11D48"),
          workflowSkill: (input.workflowSkill as string | null) ?? null,
          workflowIds: (input.workflowIds as number[] | undefined) ?? [],
          skillIds: (input.skillIds as number[] | undefined) ?? [],
          del: 0,
        };
        if (record.scope === "global") {
          state.globalLabels = [
            ...state.globalLabels.filter((item) => item.id !== record.id),
            record,
          ];
        } else if (record.projectId !== null) {
          const current =
            state.projectLabelsByProjectId[record.projectId] ?? [];
          state.projectLabelsByProjectId[record.projectId] = [
            ...current.filter((item) => item.id !== record.id),
            record,
          ];
        }
        return record;
      }
      case "delete_project_label": {
        const id = input.id as number;
        state.globalLabels = state.globalLabels.filter(
          (item) => item.id !== id,
        );
        for (const [pid, list] of Object.entries(
          state.projectLabelsByProjectId,
        )) {
          state.projectLabelsByProjectId[Number(pid)] = list.filter(
            (item) => item.id !== id,
          );
        }
        return undefined;
      }
      case "list_saved_agent_skills": {
        const scope = input.scope as "global" | "project" | undefined;
        const projectId = input.projectId as number | null | undefined;
        return {
          skills:
            scope === "project"
              ? [...(state.projectSkillsByProjectId[projectId ?? 0] ?? [])]
              : [...state.globalSkills],
        };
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
        return { workflows: [] };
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

  it("默认选中智能体并可切换技能/小队/工作流占位与标签页，且支持键盘和拖拽调节分割线宽度", async () => {
    const user = userEvent.setup();
    renderStudio();

    expect(screen.getByRole("button", { name: "智能体" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("heading", { name: "智能体" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "刷新探测" }),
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

    // 非左键忽略，左键拖拽更新宽度，mouseup/blur 清理
    fireEvent.mouseDown(splitter, { button: 2, clientX: 200 });
    fireEvent.mouseMove(window, { clientX: 280 });
    expect(Number(splitter.getAttribute("aria-valuenow"))).toBe(180);

    fireEvent.mouseDown(splitter, { button: 0, clientX: 200 });
    fireEvent.mouseMove(window, { clientX: 260 });
    expect(Number(splitter.getAttribute("aria-valuenow"))).toBe(240);
    fireEvent.mouseUp(window);
    fireEvent.blur(window);

    await user.click(screen.getByRole("button", { name: "技能" }));
    expect(screen.getByRole("heading", { name: "技能" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "添加技能" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "小队" }));
    expect(screen.getByRole("heading", { name: "小队" })).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "新建小队" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("默认研发小队")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "工作流" }));
    expect(screen.getByRole("heading", { name: "工作流" })).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "新建工作流" }),
    ).toBeInTheDocument();
    expect(screen.getByText("暂无工作流")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "标签" }));
    expect(screen.getByRole("heading", { name: "标签" })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText("alpha-feat")).toBeInTheDocument();
      expect(screen.getByText("global-bug")).toBeInTheDocument();
    });
  });

  it("支持受控 activeSection 与 onSectionChange，并支持标签列表 Scope 筛选与新建/编辑/删除及跳转技能", async () => {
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

    // Scope 筛选：全局 / 当前项目 / 全部
    await user.click(screen.getByRole("button", { name: "全局" }));
    expect(screen.getByText("global-bug")).toBeInTheDocument();
    expect(screen.queryByText("alpha-feat")).toBeNull();

    await user.click(screen.getByRole("button", { name: "当前项目" }));
    expect(screen.queryByText("global-bug")).toBeNull();
    expect(screen.getByText("alpha-feat")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "全部" }));
    expect(screen.getByText("global-bug")).toBeInTheDocument();
    expect(screen.getByText("alpha-feat")).toBeInTheDocument();

    // 新建标签：校验空名称和超长名称，选择颜色、Scope 与技能后保存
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
    await selectShadcnOption(user, screen, "范围", "项目");
    await user.click(within(dialog).getByRole("button", { name: "#3B82F6" }));
    fireEvent.change(within(dialog).getByLabelText("颜色"), {
      target: { value: "#10b981" },
    });
    await openShadcnSelect(user, screen, "工作流技能");
    expect(
      await screen.findByRole("option", { name: "project-skill" }),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("option", { name: "label-skill-a" }),
    ).toHaveLength(1);
    await user.click(screen.getByRole("option", { name: "label-skill-a" }));
    await user.click(within(dialog).getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("save_project_label", {
        input: {
          id: undefined,
          name: "urgent",
          scope: "project",
          projectId: 1,
          color: "#10B981",
          workflowSkill: "label-skill-a",
        },
      });
    });
    expect(screen.getByText("urgent")).toBeInTheDocument();

    // 工作流技能下拉点击「管理技能」回调跳转 skills
    await user.click(screen.getByRole("button", { name: "新建标签" }));
    await openShadcnSelect(user, screen, "工作流技能");
    await user.click(await screen.findByRole("option", { name: "管理技能" }));
    expect(onSectionChange).toHaveBeenCalledWith("skills");
    expect(screen.queryByRole("dialog", { name: "新建标签" })).toBeNull();

    // 编辑已有标签（点击名称 + 关闭遮罩）与保存
    await user.click(screen.getByRole("button", { name: "global-bug" }));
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

    // 点编辑按钮打开，点遮罩关闭；再次打开后删除当前正在编辑的标签
    await user.click(screen.getByRole("button", { name: "编辑 global-fix" }));
    expect(
      screen.getByRole("dialog", { name: "编辑标签" }),
    ).toBeInTheDocument();
    const overlay = document.querySelector(".issue-dialog-overlay")!;
    fireEvent.mouseDown(overlay);
    expect(screen.queryByRole("dialog", { name: "编辑标签" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "删除 global-fix" }));
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.getByText("global-fix")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "删除 global-fix" }));
    await user.click(screen.getByRole("button", { name: "确认" }));
    await waitFor(() => {
      expect(screen.queryByText("global-fix")).toBeNull();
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
    expect(screen.getByRole("heading", { name: "技能" })).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: /label-skill-b/ }),
    ).toBeInTheDocument();
  });

  it("无项目模式下标签页锁定 global scope，新建标签禁用项目范围", async () => {
    const user = userEvent.setup();
    renderStudio({ activeSection: "labels", activeProject: null });

    await waitFor(() => {
      expect(screen.getByText("global-bug")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "当前项目" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "新建标签" }));
    const scopeCombobox = screen.getByRole("combobox", { name: "范围" });
    expect(scopeCombobox).toHaveTextContent("全局");
    await user.click(scopeCombobox);
    expect(
      await screen.findByRole("option", { name: "全局" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "项目" })).toBeNull();
    await user.click(screen.getByRole("option", { name: "全局" }));
    await user.click(screen.getByRole("button", { name: "关闭" }));
    expect(screen.queryByRole("dialog", { name: "新建标签" })).toBeNull();
  });

  it("标签切至「全局」Scope 筛选时，与当前项目同名的全局标签仍保留覆盖态与排序", async () => {
    const user = userEvent.setup();
    const state = createDefaultState();
    state.globalLabels = [
      makeLabel({ id: 301, name: "bug", scope: "global" }),
      makeLabel({ id: 302, name: "global-only", scope: "global" }),
    ];
    state.projectLabelsByProjectId[1] = [
      makeLabel({
        id: 401,
        name: "bug",
        scope: "project",
        projectId: 1,
        color: "#3B82F6",
      }),
      makeLabel({
        id: 402,
        name: "Urgent",
        scope: "project",
        projectId: 1,
        color: "#E11D48",
      }),
    ];
    setupStudioInvokeMock(state);

    renderStudio({ activeSection: "labels" });

    await waitFor(() => {
      expect(screen.getByText("global-only")).toBeInTheDocument();
    });

    const allRows = screen.getAllByRole("row").slice(1);
    expect(
      allRows.map((row) => row.querySelectorAll("td")[0]?.textContent?.trim()),
    ).toEqual(["Urgent", "bug", "global-only", "bug"]);

    await user.click(screen.getByRole("button", { name: "全局" }));
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    const globalBugRow = rows.find((row) => row.textContent?.includes("bug"));
    const globalOnlyRow = rows.find((row) =>
      row.textContent?.includes("global-only"),
    );
    expect(globalBugRow).toHaveClass("bg-muted/50");
    expect(globalOnlyRow).not.toHaveClass("bg-muted/50");

    const globalBugButton = globalBugRow?.querySelector("button");
    expect(globalBugButton).not.toBeNull();
    await user.hover(globalBugButton ?? document.body);
    expect(
      await screen.findByText(
        "该标签被项目级同名标签覆盖，在本项目中不会被使用。",
      ),
    ).toBeInTheDocument();
  });

  it("处理标签加载失败、保存失败、删除失败、技能加载失败与空态，及非受控跳转技能", async () => {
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
        const scope = input.scope as "global" | "project";
        return {
          labels:
            scope === "global"
              ? [...state.globalLabels]
              : [...(state.projectLabelsByProjectId[1] ?? [])],
        };
      }
      if (command === "list_saved_agent_skills") {
        throw new Error("skills down");
      }
      if (command === "save_project_label") {
        throw new Error("save failed");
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

    // 非受控状态下从下拉跳到 skills
    await openShadcnSelect(user, screen, "工作流技能");
    await user.click(await screen.findByRole("option", { name: "管理技能" }));
    expect(screen.getByRole("heading", { name: "技能" })).toBeInTheDocument();

    // 切回 labels 并验证删除失败
    await user.click(screen.getByRole("button", { name: "标签" }));
    await waitFor(() => {
      expect(screen.getByText("global-bug")).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: "删除 global-bug" }));
    await user.click(screen.getByRole("button", { name: "确认" }));
    expect(
      await screen.findByRole("status", { name: "设置状态" }),
    ).toHaveTextContent("delete failed");

    single.unmount();
  });

  it("StudioLabelsPanel 省略 allProjectLabels 时仍识别同名覆盖态，且支持 loading 状态", () => {
    const projectBug = makeLabel({
      id: 201,
      name: "bug",
      scope: "project",
      projectId: 1,
      color: "#3B82F6",
    });
    const globalBug = makeLabel({ id: 101, name: "bug", scope: "global" });

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelsPanel
          addForm={null}
          deletingLabelId={101}
          editingLabel={null}
          errorMessage={null}
          labels={[]}
          loadState="loading"
          projectId={1}
          onAddFormChange={vi.fn()}
          onDeleteLabel={vi.fn()}
          onEditingLabelChange={vi.fn()}
          onLabelSaved={vi.fn()}
          onOpenSkillsMenu={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("正在加载标签...")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <StudioLabelsPanel
          addForm={null}
          deletingLabelId={101}
          editingLabel={null}
          errorMessage={null}
          labels={[projectBug, globalBug]}
          loadState="ready"
          projectId={1}
          onAddFormChange={vi.fn()}
          onDeleteLabel={vi.fn()}
          onEditingLabelChange={vi.fn()}
          onLabelSaved={vi.fn()}
          onOpenSkillsMenu={vi.fn()}
        />
      </I18nProvider>,
    );
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0]).not.toHaveClass("bg-muted/50");
    expect(rows[1]).toHaveClass("bg-muted/50");
    expect(
      within(rows[0]).getByRole("button", { name: "删除 bug" }),
    ).not.toBeDisabled();
    // id 101 对应第二行 globalBug 的删除按钮被禁用
    expect(
      within(rows[1]).getByRole("button", { name: "删除 bug" }),
    ).toBeDisabled();
  });

  it("useStudioLabels 与 StudioLabelForm 在卸载竞态、项目切换挂起与编辑态删除时安全处理状态", async () => {
    let resolveSkills!: (value: { skills: SavedAgentSkillRecord[] }) => void;
    let rejectSkills!: (reason: Error) => void;
    invokeCommandMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSkills = resolve as (value: {
            skills: SavedAgentSkillRecord[];
          }) => void;
        }),
    );
    const formResolveRender = render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelForm
          mode="create"
          projectId={null}
          onCancel={vi.fn()}
          onOpenSkillsMenu={vi.fn()}
          onSaved={vi.fn()}
        />
      </I18nProvider>,
    );
    formResolveRender.unmount();
    await act(async () => {
      resolveSkills({ skills: [] });
    });

    invokeCommandMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectSkills = reject as (reason: Error) => void;
        }),
    );
    const formRejectRender = render(
      <I18nProvider fixedLocale="zh">
        <StudioLabelForm
          mode="create"
          projectId={null}
          onCancel={vi.fn()}
          onOpenSkillsMenu={vi.fn()}
          onSaved={vi.fn()}
        />
      </I18nProvider>,
    );
    formRejectRender.unmount();
    await act(async () => {
      rejectSkills(new Error("late fail"));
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
    const hookResolve = renderHook(() =>
      useStudioLabels({
        selectedProjectId: null,
        effectiveScopeFilter: "global",
        confirm: vi.fn().mockResolvedValue(true),
      }),
    );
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
    const hookReject = renderHook(() =>
      useStudioLabels({
        selectedProjectId: null,
        effectiveScopeFilter: "global",
        confirm: vi.fn().mockResolvedValue(true),
      }),
    );
    hookReject.unmount();
    await act(async () => {
      rejectLabels(new Error("late error"));
    });

    const projLabel = makeLabel({
      id: 11,
      name: "p1",
      scope: "project",
      projectId: 1,
    });
    const globLabel = makeLabel({ id: 12, name: "g1", scope: "global" });
    let resolveProject2!: (value: { labels: ProjectLabelRecord[] }) => void;
    invokeCommandMock.mockImplementation(async (_cmd, args) => {
      const input = ((args as Record<string, unknown>)?.input ?? {}) as Record<
        string,
        unknown
      >;
      if (input.scope === "project" && input.projectId === 2) {
        return new Promise((resolve) => {
          resolveProject2 = resolve as (value: {
            labels: ProjectLabelRecord[];
          }) => void;
        });
      }
      if (input.scope === "project") return { labels: [projLabel] };
      if (input.scope === "global") return { labels: [globLabel] };
      return undefined;
    });

    const { result, rerender } = renderHook(
      ({ projectId }: { projectId: number }) =>
        useStudioLabels({
          selectedProjectId: projectId,
          effectiveScopeFilter: "all",
          confirm: vi.fn().mockResolvedValue(true),
        }),
      { initialProps: { projectId: 1 } },
    );

    await waitFor(() => {
      expect(result.current.labelsLoadState).toBe("ready");
    });

    act(() => {
      result.current.setEditingLabel({ contextProjectId: 1, label: projLabel });
    });
    await act(async () => {
      await result.current.handleDeleteLabel(globLabel);
    });
    expect(result.current.currentEditingLabel?.label.id).toBe(11);

    await act(async () => {
      await result.current.handleDeleteLabel(projLabel);
    });
    expect(result.current.currentEditingLabel).toBeNull();

    rerender({ projectId: 2 });
    expect(result.current.labelsLoadState).toBe("loading");
    expect(result.current.labelsErrorMessage).toBeNull();
    expect(result.current.filteredLabels).toEqual([]);

    await act(async () => {
      resolveProject2({ labels: [] });
    });
    await waitFor(() => {
      expect(result.current.labelsLoadState).toBe("ready");
    });
  });
});
