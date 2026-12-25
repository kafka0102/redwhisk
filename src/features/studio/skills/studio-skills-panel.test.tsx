import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AgentSkillListResponse,
  AgentSkillRecord,
} from "../../../shared/agent-skills/agent-skill-commands";
import type {
  SavedAgentSkillContentResponse,
  SavedAgentSkillDeleteImpact,
  SavedAgentSkillRecord,
} from "../../../shared/agent-skills/managed-skill-commands";
import { invokeCommand } from "../../../shared/commands/command-client";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { toast } from "../../../shared/toast";
import { StudioSkillsPanel } from "./studio-skills-panel";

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
const toastSuccessMock = vi.mocked(toast.success);
const toastErrorMock = vi.mocked(toast.error);

function makeSkill(
  overrides: Partial<SavedAgentSkillRecord> = {},
): SavedAgentSkillRecord {
  return {
    id: 1,
    name: "git-release",
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "managed",
    sourceOrigin: "git",
    sourceUrl: "https://github.com/org/skills/tree/main/git-release",
    managedPath: "/data/skills/git-release",
    contentSha256: "sha256-aaa111",
    summary: "Automate release tagging and notes.",
    ...overrides,
  };
}

interface MockSkillState {
  skills: SavedAgentSkillRecord[];
  contentsById: Record<number, SavedAgentSkillContentResponse>;
  impactsById: Record<number, SavedAgentSkillDeleteImpact>;
  localCatalog: AgentSkillRecord[];
}

function createDefaultState(): MockSkillState {
  return {
    skills: [
      makeSkill({
        id: 1,
        name: "git-release",
        sourceKind: "managed",
        sourceOrigin: "git",
        managedPath: "/data/skills/git-release",
        contentSha256: "sha256-git-111",
        summary: "Automate release tagging and notes.",
      }),
      makeSkill({
        id: 2,
        name: "zip-audit",
        sourceKind: "managed",
        sourceOrigin: "zip",
        sourceUrl: null,
        managedPath: "/data/skills/zip-audit",
        contentSha256: "sha256-zip-222",
        summary: "Security checklist uploaded from archive.",
      }),
      makeSkill({
        id: 3,
        name: "local-helper",
        sourceKind: "local",
        sourceOrigin: "local_scan",
        sourceUrl: null,
        managedPath: null,
        contentSha256: null,
        skillPaths: [
          { agentType: "codex", path: "/Users/me/.codex/skills/local-helper" },
          {
            agentType: "claude",
            path: "/Users/me/.claude/skills/local-helper",
          },
        ],
        summary: "Local helper from user home directory.",
      }),
    ],
    contentsById: {
      1: {
        skillId: 1,
        content: "# Git Release\n\nInitial git instructions.",
        editable: true,
        resolvedPath: "/data/skills/git-release/SKILL.md",
        contentSha256: "sha256-git-111",
      },
      2: {
        skillId: 2,
        content: "# Zip Audit\n\nInitial zip instructions.",
        editable: true,
        resolvedPath: "/data/skills/zip-audit/SKILL.md",
        contentSha256: "sha256-zip-222",
      },
      3: {
        skillId: 3,
        content: "# Local Helper\n\n- Read-only **rule**.",
        editable: false,
        resolvedPath: "/Users/me/.codex/skills/local-helper/SKILL.md",
        contentSha256: null,
      },
    },
    impactsById: {
      1: {
        skillId: 1,
        sourceKind: "managed",
        location: "/data/skills/git-release",
        labelRefs: ["release", "ops"],
        teamMemberRefs: [
          {
            teamId: 10,
            teamName: "交付小队",
            memberId: 20,
            memberName: "发布工程师",
          },
        ],
      },
      2: {
        skillId: 2,
        sourceKind: "managed",
        location: "/data/skills/zip-audit",
        labelRefs: [],
        teamMemberRefs: [],
      },
      3: {
        skillId: 3,
        sourceKind: "local",
        location: "/Users/me/.codex/skills/local-helper",
        labelRefs: ["lint"],
        teamMemberRefs: [],
      },
    },
    localCatalog: [],
  };
}

function setupSkillMocks(state: MockSkillState) {
  invokeCommandMock.mockImplementation(async (command, args) => {
    const payload = (args ?? {}) as Record<string, unknown>;
    const input = (payload.input ?? {}) as Record<string, unknown>;

    switch (command) {
      case "list_saved_agent_skills":
        return { skills: [...state.skills] };
      case "reconcile_saved_agent_skills":
        return { changedCount: 0 };
      case "read_saved_agent_skill_content": {
        const id = Number(input.id);
        return state.contentsById[id];
      }
      case "get_saved_agent_skill_delete_impact": {
        const id = Number(input.id);
        return state.impactsById[id];
      }
      case "update_managed_skill_content": {
        const id = Number(input.id);
        const content = String(input.content ?? "");
        const idx = state.skills.findIndex((s) => s.id === id);
        const updatedSkill: SavedAgentSkillRecord = {
          ...state.skills[idx],
          contentSha256: "sha256-saved-999",
          summary: "Updated from SKILL.md",
        };
        state.skills[idx] = updatedSkill;
        state.contentsById[id] = {
          ...state.contentsById[id],
          content,
          contentSha256: "sha256-saved-999",
        };
        return { skill: updatedSkill, content };
      }
      case "update_managed_skill": {
        const id = Number(input.id);
        const idx = state.skills.findIndex((s) => s.id === id);
        const updatedSkill: SavedAgentSkillRecord = {
          ...state.skills[idx],
          contentSha256: "sha256-git-updated",
          summary: "Fetched upstream summary",
        };
        state.skills[idx] = updatedSkill;
        state.contentsById[id] = {
          ...state.contentsById[id],
          content: "# Git Release\n\nUpstream content",
          contentSha256: "sha256-git-updated",
        };
        return {
          updated: true,
          previousSha256: "sha256-git-111",
          currentSha256: "sha256-git-updated",
          skill: updatedSkill,
        };
      }
      case "list_agent_skills":
        return {
          skills: [...state.localCatalog],
          globalStatus: "ready",
          projectStatus: "idle",
          lastError: null,
        } satisfies AgentSkillListResponse;
      case "refresh_agent_skills":
        return { changedCount: 0 };
      case "delete_saved_agent_skill": {
        const id = Number(input.id);
        state.skills = state.skills.filter((s) => s.id !== id);
        return undefined;
      }
      default:
        return undefined;
    }
  });
}

function renderPanel() {
  return render(
    <I18nProvider fixedLocale="zh">
      <StudioSkillsPanel />
    </I18nProvider>,
  );
}

describe("StudioSkillsPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("顶部筛选框位于添加技能按钮左侧，支持按名称与摘要忽略大小写过滤，并支持来源分段筛选", async () => {
    const user = userEvent.setup();
    const state = createDefaultState();
    setupSkillMocks(state);

    renderPanel();

    const heading = await screen.findByRole("heading", { name: "技能" });
    const header = heading.closest(".studio-section__header") as HTMLElement;
    const searchInput =
      within(header).getByPlaceholderText("筛选技能名称或说明…");
    const addButton = within(header).getByRole("button", { name: "添加技能" });
    expect(
      searchInput.compareDocumentPosition(addButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // 列表加载 & 托管/本机徽章与类型区分
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "查看技能 git-release" }),
      ).toBeInTheDocument();
    });
    const managedRow = screen.getByRole("button", {
      name: "查看技能 git-release",
    });
    expect(within(managedRow).getByText("托管")).toBeInTheDocument();
    expect(within(managedRow).getByText("全部类型")).toBeInTheDocument();

    const localRow = screen.getByRole("button", {
      name: "查看技能 local-helper",
    });
    expect(within(localRow).getByText("本机")).toBeInTheDocument();
    expect(within(localRow).getByText("Codex")).toBeInTheDocument();
    expect(within(localRow).getByText("Claude")).toBeInTheDocument();

    // 来源分段筛选：托管
    await user.click(screen.getByRole("button", { name: "托管 (2)" }));
    expect(
      screen.getByRole("button", { name: "查看技能 git-release" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "查看技能 zip-audit" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "查看技能 local-helper" }),
    ).toBeNull();

    // 来源分段筛选：本机
    await user.click(screen.getByRole("button", { name: "本机 (1)" }));
    expect(
      screen.getByRole("button", { name: "查看技能 local-helper" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "查看技能 git-release" }),
    ).toBeNull();

    // 切回全部，按摘要关键词（大写）过滤
    await user.click(screen.getByRole("button", { name: "全部 (3)" }));
    await user.type(searchInput, "ARCHIVE");
    expect(
      screen.getByRole("button", { name: "查看技能 zip-audit" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "查看技能 git-release" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "查看技能 local-helper" }),
    ).toBeNull();

    // 无匹配提示
    await user.clear(searchInput);
    await user.type(searchInput, "not-exists-xyz");
    expect(screen.getByText("无匹配技能")).toBeInTheDocument();
  });

  it("详情区区分托管 Git / 托管 ZIP / 本机技能：校验值、检查更新、引用统计、SKILL.md 编辑工具栏与显式保存", async () => {
    const user = userEvent.setup();
    const state = createDefaultState();
    setupSkillMocks(state);

    renderPanel();

    // 进入托管 Git 技能二级详情：展示路径、SHA-256、检查更新按钮、引用统计与可编辑 SKILL.md
    await user.click(
      await screen.findByRole("button", { name: "查看技能 git-release" }),
    );
    expect(await screen.findByText("sha256-git-111")).toBeInTheDocument();
    expect(screen.getByText("/data/skills/git-release")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "检查更新" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("标签 · release")).toBeInTheDocument();
    expect(screen.getByText("交付小队 · 发布工程师")).toBeInTheDocument();

    const saveBtn = screen.getByRole("button", { name: "保存" });
    expect(saveBtn).toBeDisabled();

    // 点击工具栏 H 标题与 B 插入，并输入内容
    const editor = await screen.findByRole("textbox", {
      name: "SKILL.md 指令内容",
    });
    expect(editor).toHaveValue("# Git Release\n\nInitial git instructions.");
    await user.click(screen.getByRole("button", { name: "H标题" }));
    expect(saveBtn).toBeEnabled();

    // 切换预览模式渲染 Markdown
    await user.click(screen.getByRole("button", { name: "预览" }));
    expect(
      screen.queryByRole("textbox", { name: "SKILL.md 指令内容" }),
    ).toBeNull();

    // 切回编辑并显式保存，更新 SHA-256
    await user.click(screen.getByRole("button", { name: "编辑" }));
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "update_managed_skill_content",
        expect.objectContaining({
          input: expect.objectContaining({ id: 1 }),
        }),
      );
    });
    expect(await screen.findByText("sha256-saved-999")).toBeInTheDocument();
    expect(toastSuccessMock).toHaveBeenCalled();

    // 检查更新调用 update_managed_skill
    await user.click(screen.getByRole("button", { name: "检查更新" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("update_managed_skill", {
        input: { id: 1 },
      });
    });
    expect(await screen.findByText("sha256-git-updated")).toBeInTheDocument();

    // 返回列表切换到托管 ZIP 技能：不渲染「检查更新」按钮
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看技能 zip-audit" }),
    );
    expect(await screen.findByText("sha256-zip-222")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "检查更新" })).toBeNull();
    expect(screen.getByText("暂未被标签或小队成员引用。")).toBeInTheDocument();

    // 返回列表切换到本机技能：无 SHA-256、无检查更新、只读预览、无编辑工具栏与保存按钮
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看技能 local-helper" }),
    );
    expect(await screen.findByText("本机文件只读预览")).toBeInTheDocument();
    expect(await screen.findByText(/Read-only/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "检查更新" })).toBeNull();
    expect(
      screen.queryByRole("textbox", { name: "SKILL.md 指令内容" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "保存" })).toBeNull();
  });

  it("切换技能 A -> B -> A 时草稿/错误不回魂，且异步读取与保存竞态不串台", async () => {
    const user = userEvent.setup();
    const state = createDefaultState();

    let resolveReadAFirst!: (val: SavedAgentSkillContentResponse) => void;
    let rejectImpactAFirst!: (err: Error) => void;
    let rejectReadASecond!: (err: Error) => void;
    let resolveImpactASecond!: (val: SavedAgentSkillDeleteImpact) => void;
    let resolveReadB!: (val: SavedAgentSkillContentResponse) => void;
    let rejectSaveA!: (err: Error) => void;
    let rejectUpdateA!: (err: Error) => void;
    let readACount = 0;
    let impactACount = 0;
    let readBCount = 0;

    invokeCommandMock.mockImplementation(async (command, args) => {
      const payload = (args ?? {}) as Record<string, unknown>;
      const input = (payload.input ?? {}) as Record<string, unknown>;
      switch (command) {
        case "list_saved_agent_skills":
          return { skills: [...state.skills] };
        case "reconcile_saved_agent_skills":
          return { changedCount: 0 };
        case "get_saved_agent_skill_delete_impact": {
          const id = Number(input.id);
          if (id === 1) {
            impactACount += 1;
            if (impactACount === 1) {
              return new Promise((_resolve, reject) => {
                rejectImpactAFirst = reject;
              });
            }
            if (impactACount === 2) {
              return new Promise((resolve) => {
                resolveImpactASecond = resolve;
              });
            }
          }
          return state.impactsById[id];
        }
        case "read_saved_agent_skill_content": {
          const id = Number(input.id);
          if (id === 1) {
            readACount += 1;
            if (readACount === 1) {
              return new Promise((resolve) => {
                resolveReadAFirst = resolve;
              });
            }
            if (readACount === 2) {
              return new Promise((_resolve, reject) => {
                rejectReadASecond = reject;
              });
            }
          }
          if (id === 2) {
            readBCount += 1;
            if (readBCount === 1) {
              return new Promise((resolve) => {
                resolveReadB = resolve;
              });
            }
          }
          return state.contentsById[id];
        }
        case "update_managed_skill_content": {
          return new Promise((_resolve, reject) => {
            rejectSaveA = reject;
          });
        }
        case "update_managed_skill": {
          return new Promise((_resolve, reject) => {
            rejectUpdateA = reject;
          });
        }
        default:
          return undefined;
      }
    });

    renderPanel();

    // A 首次读取挂起中，先返回再切换到 B，再由迟到的 A 首次响应 resolve/reject，不能覆盖 B
    await user.click(
      await screen.findByRole("button", { name: "查看技能 git-release" }),
    );
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看技能 zip-audit" }),
    );

    await act(async () => {
      resolveReadAFirst({
        skillId: 1,
        content: "# STALE A CONTENT",
        editable: true,
        resolvedPath: "/data/skills/git-release/SKILL.md",
        contentSha256: "sha256-stale",
      });
      rejectImpactAFirst(new Error("stale impact err"));
    });

    await act(async () => {
      resolveReadB(state.contentsById[2]);
    });

    const editorB = await screen.findByRole("textbox", {
      name: "SKILL.md 指令内容",
    });
    expect(editorB).toHaveValue("# Zip Audit\n\nInitial zip instructions.");

    // 切到 A 触发第 2 次读取挂起并立刻返回切回 B，再由迟到的 rejectReadASecond / resolveImpactASecond 触发
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看技能 git-release" }),
    );
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看技能 zip-audit" }),
    );
    await act(async () => {
      rejectReadASecond(new Error("stale read error"));
      resolveImpactASecond(state.impactsById[1]);
    });

    // 在 B 上输入未保存草稿，再切回 A（第 3 次读取同步返回），确认 B 的未保存草稿不回魂
    const editorB2 = await screen.findByRole("textbox", {
      name: "SKILL.md 指令内容",
    });
    await user.type(editorB2, "\nUnsaved draft B");
    expect(editorB2).toHaveValue(
      "# Zip Audit\n\nInitial zip instructions.\nUnsaved draft B",
    );

    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看技能 git-release" }),
    );
    const editorA = await screen.findByRole("textbox", {
      name: "SKILL.md 指令内容",
    });
    expect(editorA).toHaveValue("# Git Release\n\nInitial git instructions.");

    // 在 A 上触发异步保存和检查更新并挂起，期间返回切回 B：迟到的 reject 不得影响 B 的表单
    await user.type(editorA, "\nPending A");
    await user.click(screen.getByRole("button", { name: "保存" }));
    await user.click(screen.getByRole("button", { name: "检查更新" }));
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看技能 zip-audit" }),
    );

    await act(async () => {
      rejectSaveA(new Error("late save error"));
      rejectUpdateA(new Error("late update error"));
    });

    const editorBAgain = await screen.findByRole("textbox", {
      name: "SKILL.md 指令内容",
    });
    expect(editorBAgain).toHaveValue(
      "# Zip Audit\n\nInitial zip instructions.",
    );
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it("覆盖 Markdown 全工具栏、富文本预览、更新最新/失败、内容错误与边界回退分支", async () => {
    const user = userEvent.setup();

    // 1. 列表加载失败 + 静默对账失败
    invokeCommandMock.mockRejectedValueOnce(new Error("skills backend down"));
    invokeCommandMock.mockRejectedValueOnce(new Error("reconcile fail"));
    const failedView = renderPanel();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "skills backend down",
    );
    expect(
      screen.getByText("暂无技能，点击右上角添加或扫描本机目录。"),
    ).toBeInTheDocument();
    failedView.unmount();

    // 2. 挂载后立即卸载（覆盖初始列表/对账回调与对账重拉过程中的 cancelled 分支）
    let resolveListFirst!: (val: { skills: SavedAgentSkillRecord[] }) => void;
    let resolveReconcileFirst!: (val: { changedCount: number }) => void;
    invokeCommandMock.mockImplementation((command) => {
      if (command === "list_saved_agent_skills") {
        return new Promise((resolve) => {
          resolveListFirst = resolve;
        });
      }
      if (command === "reconcile_saved_agent_skills") {
        return new Promise((resolve) => {
          resolveReconcileFirst = resolve;
        });
      }
      return Promise.resolve(undefined);
    });
    const unmountedEarly = renderPanel();
    unmountedEarly.unmount();
    await act(async () => {
      resolveListFirst({ skills: [] });
      resolveReconcileFirst({ changedCount: 0 });
    });

    let resolveListSecond!: (val: { skills: SavedAgentSkillRecord[] }) => void;
    let listLateCount = 0;
    invokeCommandMock.mockImplementation((command) => {
      if (command === "list_saved_agent_skills") {
        listLateCount += 1;
        if (listLateCount === 1) {
          return Promise.resolve({ skills: [] });
        }
        return new Promise((resolve) => {
          resolveListSecond = resolve;
        });
      }
      if (command === "reconcile_saved_agent_skills") {
        return Promise.resolve({ changedCount: 0 });
      }
      return Promise.resolve(undefined);
    });
    const unmountedView = renderPanel();
    await waitFor(() => {
      expect(listLateCount).toBe(2);
    });
    unmountedView.unmount();
    await act(async () => {
      resolveListSecond({ skills: [] });
    });

    // 3. 覆盖全工具栏、预览链接/列表、无摘要/无 sha256/local_manual/自定义源以及更新与保存失败
    const skills: SavedAgentSkillRecord[] = [
      makeSkill({
        id: 1,
        name: "git-no-meta",
        sourceKind: "managed",
        sourceOrigin: "git",
        managedPath: null,
        contentSha256: null,
        summary: "",
      }),
      makeSkill({
        id: 2,
        name: "manual-local",
        sourceKind: "local",
        sourceOrigin: "local_manual",
        managedPath: null,
        contentSha256: null,
        skillPaths: [],
        summary: "Manual skill",
      }),
      makeSkill({
        id: 3,
        name: "custom-origin",
        sourceKind: "local",
        sourceOrigin: "custom_src",
        managedPath: null,
        contentSha256: null,
        skillPaths: [],
        summary: "Custom origin skill",
      }),
    ];

    let updateCallCount = 0;
    let readCallCount = 0;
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
          if (id === 1) {
            readCallCount += 1;
            if (readCallCount >= 2) {
              throw new Error("re-read failed");
            }
            return {
              skillId: 1,
              content: "Hello",
              editable: true,
              resolvedPath: null,
              contentSha256: null,
            };
          }
          if (id === 2) {
            throw new Error("read local failed");
          }
          return {
            skillId: id,
            content:
              "See [docs](https://example.com)\n\n- bullet\n\n1. ordered",
            editable: false,
            resolvedPath: "/tmp/custom/SKILL.md",
            contentSha256: null,
          };
        }
        case "get_saved_agent_skill_delete_impact":
          if (Number(input.id) === 2) {
            throw new Error("impact failed");
          }
          return {
            skillId: Number(input.id),
            sourceKind: "managed",
            location: null,
            labelRefs: [],
            teamMemberRefs: [],
          };
        case "update_managed_skill_content": {
          const content = String(input.content ?? "");
          if (content.includes("DO_SAVE_OK")) {
            return {
              skill: { ...skills[0], contentSha256: "sha-null-path-ok" },
              content,
            };
          }
          throw new Error("save content failed");
        }
        case "update_managed_skill":
          updateCallCount += 1;
          if (updateCallCount === 1) {
            return {
              updated: false,
              previousSha256: null,
              currentSha256: null,
              skill: skills[0],
            };
          }
          if (updateCallCount === 2) {
            return {
              updated: true,
              previousSha256: null,
              currentSha256: "sha-new",
              skill: { ...skills[0], contentSha256: "sha-new" },
            };
          }
          throw new Error("git fetch failed");
        default:
          return undefined;
      }
    });

    renderPanel();

    await user.click(
      await screen.findByRole("button", { name: "查看技能 git-no-meta" }),
    );
    expect(await screen.findByText("暂无摘要")).toBeInTheDocument();
    const editor = await screen.findByRole("textbox", {
      name: "SKILL.md 指令内容",
    });

    // 测试选中内容与无选区点击所有工具栏按钮
    editor.focus();
    (editor as HTMLTextAreaElement).setSelectionRange(0, 5);
    await user.click(screen.getByRole("button", { name: "B" }));
    await user.click(screen.getByRole("button", { name: "I" }));
    await user.click(screen.getByRole("button", { name: "</>" }));
    await user.click(screen.getByRole("button", { name: "• 列表" }));
    expect((editor as HTMLTextAreaElement).value).toContain("**Hello**");
    expect((editor as HTMLTextAreaElement).value).toContain("*italic*");
    expect((editor as HTMLTextAreaElement).value).toContain("`code`");
    expect((editor as HTMLTextAreaElement).value).toContain("- item");

    // 对选区插入 italic / code / list / heading
    await user.clear(editor);
    await user.type(editor, "word");
    (editor as HTMLTextAreaElement).setSelectionRange(0, 4);
    await user.click(screen.getByRole("button", { name: "I" }));
    (editor as HTMLTextAreaElement).setSelectionRange(0, 6);
    await user.click(screen.getByRole("button", { name: "</>" }));
    (editor as HTMLTextAreaElement).setSelectionRange(0, 8);
    await user.click(screen.getByRole("button", { name: "• 列表" }));
    (editor as HTMLTextAreaElement).setSelectionRange(0, 4);
    await user.click(screen.getByRole("button", { name: "H标题" }));
    (editor as HTMLTextAreaElement).setSelectionRange(0, 0);
    await user.click(screen.getByRole("button", { name: "B" }));
    expect((editor as HTMLTextAreaElement).value).toContain("**bold**");
    expect((editor as HTMLTextAreaElement).value).toContain("## ");

    // 显式保存失败提示，随后输入 DO_SAVE_OK 验证 resolvedPath=null 时保存成功
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "save content failed",
    );
    await user.type(editor, " DO_SAVE_OK");
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("sha-null-path-ok")).toBeInTheDocument();

    // 检查更新：第 1 次已是最新，第 2 次有更新但内容重读失败降级，第 3 次报错
    const checkBtn = screen.getByRole("button", { name: "检查更新" });
    await user.click(checkBtn);
    expect(toastSuccessMock).toHaveBeenCalledWith("已是最新托管版本");

    await user.click(checkBtn);
    expect(await screen.findByText("sha-new")).toBeInTheDocument();

    await user.click(checkBtn);
    expect(await screen.findByText("git fetch failed")).toBeInTheDocument();

    // 返回列表切到 manual-local：读取内容与引用均失败
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看技能 manual-local" }),
    );
    expect(await screen.findByText("本机 · 手动添加")).toBeInTheDocument();
    expect(await screen.findByText("read local failed")).toBeInTheDocument();

    // 返回列表切到 custom-origin：未知 sourceOrigin 回退与 Markdown 链接/列表预览渲染
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看技能 custom-origin" }),
    );
    expect(await screen.findByText("本机 · custom_src")).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "docs" })).toHaveAttribute(
      "href",
      "https://example.com",
    );
    expect(screen.getByText("bullet")).toBeInTheDocument();
    expect(screen.getByText("ordered")).toBeInTheDocument();
  });
});
