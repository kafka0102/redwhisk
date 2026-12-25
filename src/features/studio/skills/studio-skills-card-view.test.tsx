import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  InstallSkillResult,
  SavedAgentSkillContentResponse,
  SavedAgentSkillDeleteImpact,
  SavedAgentSkillRecord,
} from "../../../shared/agent-skills/managed-skill-commands";
import { invokeCommand } from "../../../shared/commands/command-client";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { StudioSkillsPanel } from "./studio-skills-panel";
import { useStudioSkills } from "./use-studio-skills";

vi.mock("../../../shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

vi.mock("../../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

const invokeCommandMock = vi.mocked(invokeCommand);

function makeSkill(
  id: number,
  name: string,
  overrides: Partial<SavedAgentSkillRecord> = {},
): SavedAgentSkillRecord {
  return {
    id,
    name,
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "managed",
    sourceOrigin: "git",
    sourceUrl: `https://github.com/org/skills/tree/main/${name}`,
    managedPath: `/data/skills/${name}`,
    contentSha256: `sha-${name}`,
    summary: `${name} summary`,
    refCount: 0,
    ...overrides,
  };
}

function makeContent(
  skillId: number,
  content: string,
): SavedAgentSkillContentResponse {
  return {
    skillId,
    content,
    editable: true,
    resolvedPath: `/data/skills/${String(skillId)}/SKILL.md`,
    contentSha256: `sha-content-${String(skillId)}`,
  };
}

function setupMocks(options: {
  skills: SavedAgentSkillRecord[];
  read?: (id: number, callIndex: number) => unknown;
  impact?: (id: number) => SavedAgentSkillDeleteImpact;
  install?: (input: Record<string, unknown>) => InstallSkillResult;
  save?: (input: Record<string, unknown>) => unknown;
  onDelete?: (id: number) => unknown;
}) {
  const skills = [...options.skills];
  const readCalls = new Map<number, number>();
  const impactCalls = new Map<number, number>();

  invokeCommandMock.mockImplementation(async (command, args) => {
    const payload = (args ?? {}) as Record<string, unknown>;
    const input = (payload.input ?? {}) as Record<string, unknown>;
    switch (command) {
      case "list_saved_agent_skills":
        return { skills: [...skills] };
      case "reconcile_saved_agent_skills":
        return { changedCount: 0 };
      case "read_saved_agent_skill_content": {
        const id = Number(input.id);
        const callIndex = (readCalls.get(id) ?? 0) + 1;
        readCalls.set(id, callIndex);
        return options.read
          ? options.read(id, callIndex)
          : makeContent(id, `# Skill ${String(id)}`);
      }
      case "get_saved_agent_skill_delete_impact": {
        const id = Number(input.id);
        impactCalls.set(id, (impactCalls.get(id) ?? 0) + 1);
        if (options.impact) {
          return options.impact(id);
        }
        return {
          skillId: id,
          sourceKind: "managed",
          location: `/data/skills/${String(id)}`,
          labelRefs: [],
          teamMemberRefs: [],
        } satisfies SavedAgentSkillDeleteImpact;
      }
      case "update_managed_skill_content":
        return options.save?.(input);
      case "install_skill_from_git": {
        const result = options.install?.(input);
        if (result?.skill) {
          const idx = skills.findIndex((item) => item.id === result.skill!.id);
          if (idx >= 0) {
            skills[idx] = result.skill;
          } else {
            skills.push(result.skill);
          }
        }
        return result;
      }
      case "delete_saved_agent_skill": {
        const id = Number(input.id);
        if (options.onDelete) {
          await options.onDelete(id);
        }
        const idx = skills.findIndex((item) => item.id === id);
        if (idx >= 0) {
          skills.splice(idx, 1);
        }
        return undefined;
      }
      default:
        return undefined;
    }
  });

  return {
    readCount: (id: number) => readCalls.get(id) ?? 0,
    totalReadCalls: () => [...readCalls.values()].reduce((a, b) => a + b, 0),
    totalImpactCalls: () =>
      [...impactCalls.values()].reduce((a, b) => a + b, 0),
  };
}

function renderPanel(options?: { wrapScrollContainer?: boolean }) {
  const inner = (
    <I18nProvider fixedLocale="zh">
      <StudioSkillsPanel />
    </I18nProvider>
  );
  if (options?.wrapScrollContainer) {
    return render(<div className="studio-content">{inner}</div>);
  }
  return render(inner);
}

describe("StudioSkillsPanel 卡片视图与二级详情", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("列表顶栏展示总数徽标，分段计数取全量 skills 且不受搜索词或筛选切换影响，并挂载独立容器查询包装", async () => {
    const user = userEvent.setup();
    const { totalReadCalls, totalImpactCalls } = setupMocks({
      skills: [
        makeSkill(1, "alpha-managed", {
          sourceKind: "managed",
          summary: "release helper",
        }),
        makeSkill(2, "beta-managed", {
          sourceKind: "managed",
          summary: "audit helper",
        }),
        makeSkill(3, "gamma-local", {
          sourceKind: "local",
          sourceOrigin: "local_scan",
          managedPath: null,
          contentSha256: null,
          summary: "local script",
        }),
      ],
    });

    const { container } = renderPanel();

    const heading = await screen.findByRole("heading", { name: "技能" });
    const header = heading.closest(".studio-section__header") as HTMLElement;
    expect(within(header).getByText("3")).toBeInTheDocument();

    expect(screen.getByRole("button", { name: "全部 (3)" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "托管 (2)" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByRole("button", { name: "本机 (1)" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    const sectionBody = container.querySelector(".studio-section__body");
    const gridContainer = container.querySelector(
      ".studio-card-grid-container",
    );
    const grid = container.querySelector(".studio-card-grid");
    expect(sectionBody).not.toBeNull();
    expect(sectionBody?.classList.contains("studio-card-grid-container")).toBe(
      false,
    );
    expect(gridContainer).not.toBeNull();
    expect(grid).not.toBeNull();
    expect(gridContainer?.contains(grid)).toBe(true);

    // 列表态不预拉取详情内容或删除影响
    expect(totalReadCalls()).toBe(0);
    expect(totalImpactCalls()).toBe(0);

    // 按摘要搜索后分段计数保持 3 / 2 / 1
    const searchInput =
      within(header).getByPlaceholderText("筛选技能名称或说明…");
    await user.type(searchInput, "AUDIT");
    expect(
      screen.getByRole("button", { name: "全部 (3)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "托管 (2)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "本机 (1)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "查看技能 beta-managed" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "查看技能 alpha-managed" }),
    ).toBeNull();

    // 切换本机筛选无匹配显示 emptyFiltered（而非 emptyHint）
    await user.click(screen.getByRole("button", { name: "本机 (1)" }));
    expect(screen.getByText("无匹配技能")).toBeInTheDocument();
    expect(
      screen.queryByText("暂无技能，点击右上角添加或扫描本机目录。"),
    ).toBeNull();
  });

  it("全量为空时展示 emptyHint 文案且顶栏总数徽标为 0", async () => {
    setupMocks({ skills: [] });

    renderPanel();

    const heading = await screen.findByRole("heading", { name: "技能" });
    const header = heading.closest(".studio-section__header") as HTMLElement;
    expect(within(header).getByText("0")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "全部 (0)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "托管 (0)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "本机 (0)" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("暂无技能，点击右上角添加或扫描本机目录。"),
    ).toBeInTheDocument();
    expect(screen.queryByText("无匹配技能")).toBeNull();
  });

  it("卡片正确渲染空摘要回落、托管全部类型、本机 0/3/4 个去重智能体标签与引用数边界", async () => {
    setupMocks({
      skills: [
        makeSkill(1, "managed-empty-summary", {
          sourceKind: "managed",
          summary: "   ",
          refCount: 3,
        }),
        makeSkill(2, "local-zero", {
          sourceKind: "local",
          sourceOrigin: "local_scan",
          managedPath: null,
          contentSha256: null,
          skillPaths: [],
          refCount: 0,
        }),
        makeSkill(3, "local-three", {
          sourceKind: "local",
          sourceOrigin: "local_scan",
          managedPath: null,
          contentSha256: null,
          skillPaths: [
            { agentType: "codex", path: "/a/1" },
            { agentType: "codex", path: "/a/2" },
            { agentType: "claude", path: "/b/1" },
            { agentType: "opencode", path: "/c/1" },
          ],
          refCount: null,
        }),
        makeSkill(4, "local-four", {
          sourceKind: "local",
          sourceOrigin: "local_scan",
          managedPath: null,
          contentSha256: null,
          skillPaths: [
            { agentType: "codex", path: "/d/1" },
            { agentType: "claude", path: "/d/2" },
            { agentType: "opencode", path: "/d/3" },
            { agentType: "grok", path: "/d/4" },
          ],
          refCount: undefined,
        }),
      ],
    });

    renderPanel();

    const managedCard = (
      await screen.findByRole("button", {
        name: "查看技能 managed-empty-summary",
      })
    ).closest(".studio-entity-card") as HTMLElement;
    expect(within(managedCard).getByText("托管")).toBeInTheDocument();
    expect(within(managedCard).getByText("全部类型")).toBeInTheDocument();
    expect(within(managedCard).getByText("暂无摘要")).toHaveClass(
      "studio-entity-card__desc--empty",
    );
    expect(within(managedCard).getByText("被 3 处引用")).toBeInTheDocument();
    expect(
      within(managedCard).getByTitle("managed-empty-summary"),
    ).toBeInTheDocument();

    const zeroCard = screen
      .getByRole("button", { name: "查看技能 local-zero" })
      .closest(".studio-entity-card") as HTMLElement;
    expect(within(zeroCard).getByText("未检测到适用类型")).toBeInTheDocument();
    expect(
      within(zeroCard).getByText("local-zero summary"),
    ).toBeInTheDocument();
    expect(within(zeroCard).getByText("未被引用")).toBeInTheDocument();

    const threeCard = screen
      .getByRole("button", { name: "查看技能 local-three" })
      .closest(".studio-entity-card") as HTMLElement;
    expect(within(threeCard).getByText("Codex")).toBeInTheDocument();
    expect(within(threeCard).getByText("Claude")).toBeInTheDocument();
    expect(within(threeCard).getByText("OpenCode")).toBeInTheDocument();
    expect(within(threeCard).queryByText(/^\+\d+$/)).toBeNull();
    expect(within(threeCard).getByText("未被引用")).toBeInTheDocument();

    const fourCard = screen
      .getByRole("button", { name: "查看技能 local-four" })
      .closest(".studio-entity-card") as HTMLElement;
    expect(within(fourCard).getByText("Codex")).toBeInTheDocument();
    expect(within(fourCard).getByText("Claude")).toBeInTheDocument();
    expect(within(fourCard).getByText("OpenCode")).toBeInTheDocument();
    expect(within(fourCard).queryByText("Grok")).toBeNull();
    expect(within(fourCard).getByText("+1")).toBeInTheDocument();
    expect(within(fourCard).getByText("未被引用")).toBeInTheDocument();
  });

  it("卡片主体与删除按钮为兄弟节点（严禁嵌套 button），点击删除不进入详情且支持 Enter/Space 打开", async () => {
    const user = userEvent.setup();
    setupMocks({
      skills: [makeSkill(1, "alpha-skill")],
    });

    const { container } = renderPanel();

    const openTrigger = await screen.findByRole("button", {
      name: "查看技能 alpha-skill",
    });
    const card = openTrigger.closest(
      "article.studio-entity-card",
    ) as HTMLElement;
    const deleteBtn = within(card).getByRole("button", {
      name: "删除 alpha-skill",
    });

    expect(openTrigger.contains(deleteBtn)).toBe(false);
    expect(deleteBtn.contains(openTrigger)).toBe(false);
    expect(container.querySelector("button button")).toBeNull();
    expect(container.querySelector('[role="button"] button')).toBeNull();

    // 非 Enter / Space 按键不打开详情
    openTrigger.focus();
    fireEvent.keyDown(openTrigger, { key: "a" });
    expect(screen.queryByRole("button", { name: "返回" })).toBeNull();

    // 点击删除仅弹出删除确认弹窗，不触发进入详情
    await user.click(deleteBtn);
    const deleteDialog = await screen.findByRole("dialog", {
      name: "删除技能",
    });
    expect(screen.queryByRole("button", { name: "返回" })).toBeNull();
    await user.click(
      within(deleteDialog).getByRole("button", { name: "取消" }),
    );

    // Enter 键打开详情
    openTrigger.focus();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("button", { name: "返回" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { name: "alpha-skill" }),
    ).toBeInTheDocument();
    expect(screen.getByText("alpha-skill summary")).toBeInTheDocument();

    // 返回后用 Space 键打开详情，验证 preventDefault
    await user.click(screen.getByRole("button", { name: "返回" }));
    const openTriggerAgain = await screen.findByRole("button", {
      name: "查看技能 alpha-skill",
    });
    const spaceEvent = new KeyboardEvent("keydown", {
      key: " ",
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      openTriggerAgain.dispatchEvent(spaceEvent);
    });
    expect(spaceEvent.defaultPrevented).toBe(true);
    expect(
      await screen.findByRole("button", { name: "返回" }),
    ).toBeInTheDocument();
  });

  it("进入详情前记录 .studio-content scrollTop，返回后通过 requestAnimationFrame 恢复并保留筛选与搜索", async () => {
    const user = userEvent.setup();
    const rafQueue: FrameRequestCallback[] = [];
    const rafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        rafQueue.push(callback);
        return rafQueue.length;
      });
    const cancelSpy = vi
      .spyOn(window, "cancelAnimationFrame")
      .mockImplementation(() => undefined);

    try {
      setupMocks({
        skills: [
          makeSkill(1, "managed-one", { sourceKind: "managed" }),
          makeSkill(2, "local-alpha", {
            sourceKind: "local",
            sourceOrigin: "local_scan",
            managedPath: null,
            contentSha256: null,
          }),
          makeSkill(3, "local-beta", {
            sourceKind: "local",
            sourceOrigin: "local_scan",
            managedPath: null,
            contentSha256: null,
          }),
        ],
      });

      const { container } = renderPanel({ wrapScrollContainer: true });
      const scrollHost = container.querySelector(
        ".studio-content",
      ) as HTMLElement;
      expect(scrollHost).not.toBeNull();

      await screen.findByRole("button", { name: "查看技能 managed-one" });
      await user.click(screen.getByRole("button", { name: "本机 (2)" }));
      const searchInput = screen.getByPlaceholderText("筛选技能名称或说明…");
      await user.type(searchInput, "beta");

      // 模拟滚到下方 240px 后点击卡片进详情
      scrollHost.scrollTop = 240;
      await user.click(
        screen.getByRole("button", { name: "查看技能 local-beta" }),
      );
      expect(
        await screen.findByRole("button", { name: "返回" }),
      ).toBeInTheDocument();
      const detailHeader = screen
        .getByRole("heading", { name: "local-beta" })
        .closest(".studio-section__header") as HTMLElement;
      expect(within(detailHeader).getByText("本机")).toBeInTheDocument();

      // 详情态滚动位置重置，点击返回后再执行 rAF 恢复为 240
      scrollHost.scrollTop = 0;
      await user.click(screen.getByRole("button", { name: "返回" }));
      await screen.findByRole("button", { name: "查看技能 local-beta" });
      expect(screen.getByRole("button", { name: "本机 (2)" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      expect(screen.getByPlaceholderText("筛选技能名称或说明…")).toHaveValue(
        "beta",
      );
      expect(scrollHost.scrollTop).toBe(0);
      expect(rafQueue.length).toBeGreaterThan(0);

      act(() => {
        const callback = rafQueue.shift();
        callback?.(0);
      });
      expect(scrollHost.scrollTop).toBe(240);
    } finally {
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });

  it("在筛选与搜索隐藏新技能时安装新技能仍自动进入该技能详情，且跳过安装留在列表", async () => {
    const user = userEvent.setup();
    let mode: "install" | "skip" = "skip";
    setupMocks({
      skills: [
        makeSkill(1, "local-only", {
          sourceKind: "local",
          sourceOrigin: "local_scan",
          managedPath: null,
          contentSha256: null,
        }),
      ],
      read: (id) => makeContent(id, `# Body ${String(id)}`),
      install: () => {
        if (mode === "skip") {
          return { outcome: "skipped", skill: null, message: null };
        }
        return {
          outcome: "installed",
          skill: makeSkill(99, "brand-new-managed", { sourceKind: "managed" }),
          message: null,
        };
      },
    });

    renderPanel();
    await screen.findByRole("button", { name: "查看技能 local-only" });
    await user.click(screen.getByRole("button", { name: "本机 (1)" }));
    await user.type(screen.getByPlaceholderText("筛选技能名称或说明…"), "only");

    // 跳过安装：留在列表态
    await user.click(screen.getByRole("button", { name: "添加技能" }));
    const skipDialog = await screen.findByRole("dialog", { name: "添加技能" });
    await user.type(
      within(skipDialog).getByLabelText("仓库或技能目录地址"),
      "https://github.com/org/skills/tree/main/skip-me",
    );
    await user.click(
      within(skipDialog).getByRole("button", { name: "安装并保存" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "添加技能" })).toBeNull();
    });
    expect(screen.queryByRole("button", { name: "返回" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "查看技能 local-only" }),
    ).toBeInTheDocument();

    // 安装新托管技能：即使当前筛选为「本机」+ 搜索词 only，仍自动进入新技能详情
    mode = "install";
    await user.click(screen.getByRole("button", { name: "添加技能" }));
    const addDialog = await screen.findByRole("dialog", { name: "添加技能" });
    await user.type(
      within(addDialog).getByLabelText("仓库或技能目录地址"),
      "https://github.com/org/skills/tree/main/brand-new-managed",
    );
    await user.click(
      within(addDialog).getByRole("button", { name: "安装并保存" }),
    );

    expect(
      await screen.findByRole("heading", { name: "brand-new-managed" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("textbox", { name: "SKILL.md 指令内容" }),
    ).toHaveValue("# Body 99");

    // 返回列表时原筛选与搜索仍保留
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(screen.getByRole("button", { name: "本机 (1)" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByPlaceholderText("筛选技能名称或说明…")).toHaveValue(
      "only",
    );
    expect(
      screen.getByRole("button", { name: "查看技能 local-only" }),
    ).toBeInTheDocument();
  });

  it("列表卡片删除成功后留在列表态，详情页删除当前技能成功后退回列表，详情取消删除留在详情", async () => {
    const user = userEvent.setup();
    setupMocks({
      skills: [makeSkill(1, "first-skill"), makeSkill(2, "second-skill")],
      read: (id) => makeContent(id, `# Body ${String(id)}`),
    });

    renderPanel();

    // 列表删除 first-skill：确认后留在列表态
    await user.click(
      await screen.findByRole("button", { name: "删除 first-skill" }),
    );
    const listDelDialog = await screen.findByRole("dialog", {
      name: "删除技能",
    });
    await user.click(
      within(listDelDialog).getByRole("button", { name: "确认删除" }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "查看技能 first-skill" }),
      ).toBeNull();
    });
    expect(screen.queryByRole("button", { name: "返回" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "查看技能 second-skill" }),
    ).toBeInTheDocument();

    // 进入 second-skill 详情，点删除后取消：留在详情
    await user.click(
      screen.getByRole("button", { name: "查看技能 second-skill" }),
    );
    expect(
      await screen.findByRole("heading", { name: "second-skill" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "删除" }));
    const cancelDelDialog = await screen.findByRole("dialog", {
      name: "删除技能",
    });
    await user.click(
      within(cancelDelDialog).getByRole("button", { name: "取消" }),
    );
    expect(screen.getByRole("button", { name: "返回" })).toBeInTheDocument();

    // 详情页确认删除 second-skill：自动退回列表空态
    await user.click(screen.getByRole("button", { name: "删除" }));
    const detailDelDialog = await screen.findByRole("dialog", {
      name: "删除技能",
    });
    await user.click(
      within(detailDelDialog).getByRole("button", { name: "确认删除" }),
    );
    expect(
      await screen.findByText("暂无技能，点击右上角添加或扫描本机目录。"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "返回" })).toBeNull();
  });

  it("详情页保存在途时禁用保存按钮，保存完成后恢复可点击", async () => {
    const user = userEvent.setup();
    let resolveSave!: (value: unknown) => void;
    setupMocks({
      skills: [makeSkill(1, "saving-skill")],
      read: (id) => makeContent(id, "# Initial"),
      save: () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    });

    renderPanel();
    await user.click(
      await screen.findByRole("button", { name: "查看技能 saving-skill" }),
    );
    const editor = await screen.findByRole("textbox", {
      name: "SKILL.md 指令内容",
    });
    await user.type(editor, " updated");
    const saveBtn = screen.getByRole("button", { name: "保存" });
    expect(saveBtn).toBeEnabled();
    await user.click(saveBtn);

    expect(
      await screen.findByRole("button", { name: "保存中..." }),
    ).toBeDisabled();

    await act(async () => {
      resolveSave({
        skill: makeSkill(1, "saving-skill", { contentSha256: "sha-saved-2" }),
        content: "# Initial updated",
      });
    });
    expect(await screen.findByRole("button", { name: "保存" })).toBeDisabled();
  });

  it("useStudioSkills 在详情打开不存在 ID 时回落 null，删除非当前技能时保持详情态", async () => {
    setupMocks({
      skills: [makeSkill(1, "keep-me"), makeSkill(2, "remove-me")],
      read: (id) => makeContent(id, `# Body ${String(id)}`),
    });

    const wrapper = ({ children }: { children: ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );
    const { result } = renderHook(() => useStudioSkills(), { wrapper });
    await waitFor(() => {
      expect(result.current.loadState).toBe("ready");
    });

    act(() => {
      result.current.openSkillDetail(999);
    });
    expect(result.current.selectedSkill).toBeNull();
    expect(result.current.selectedSkillId).toBeNull();

    act(() => {
      result.current.openSkillDetail(1);
    });
    expect(result.current.viewMode).toBe("detail");
    expect(result.current.selectedSkill?.id).toBe(1);

    await act(async () => {
      await result.current.deleteSkill(2);
    });
    expect(result.current.viewMode).toBe("detail");
    expect(result.current.selectedSkill?.id).toBe(1);
  });

  it("在 rAF 恢复执行前卸载组件时调用 cancelAnimationFrame 清理回调", async () => {
    const user = userEvent.setup();
    const cancelSpy = vi
      .spyOn(window, "cancelAnimationFrame")
      .mockImplementation(() => undefined);
    const rafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation(() => 42);

    try {
      setupMocks({
        skills: [makeSkill(1, "alpha-skill")],
      });
      const view = renderPanel({ wrapScrollContainer: true });
      await user.click(
        await screen.findByRole("button", { name: "查看技能 alpha-skill" }),
      );
      await user.click(await screen.findByRole("button", { name: "返回" }));
      await screen.findByRole("button", { name: "查看技能 alpha-skill" });
      view.unmount();
      expect(cancelSpy).toHaveBeenCalledWith(42);
    } finally {
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });
});
