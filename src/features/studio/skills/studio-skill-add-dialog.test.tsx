import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AgentSkillListResponse,
  AgentSkillRecord,
} from "../../../shared/agent-skills/agent-skill-commands";
import type {
  SavedAgentSkillDeleteImpact,
  SavedAgentSkillRecord,
} from "../../../shared/agent-skills/managed-skill-commands";
import { invokeCommand } from "../../../shared/commands/command-client";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { toast } from "../../../shared/toast";
import { selectShadcnOption } from "../../../test/select-helpers";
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
const openDialogMock = vi.mocked(openFileDialog);
const toastSuccessMock = vi.mocked(toast.success);

function makeSkill(
  overrides: Partial<SavedAgentSkillRecord> = {},
): SavedAgentSkillRecord {
  return {
    id: 1,
    name: "existing-skill",
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "managed",
    sourceOrigin: "git",
    sourceUrl: "https://github.com/org/repo/tree/main/existing-skill",
    managedPath: "/data/skills/existing-skill",
    contentSha256: "sha256-init",
    summary: "Existing managed skill",
    ...overrides,
  };
}

function makeLocalRecord(
  overrides: Partial<AgentSkillRecord> = {},
): AgentSkillRecord {
  return {
    name: "code-reviewer",
    path: "/Users/me/.claude/skills/code-reviewer/SKILL.md",
    agentType: "claude",
    scope: "global",
    projectId: null,
    sourceRoot: "/Users/me/.claude/skills",
    description: "Review pull request diffs carefully.",
    userInvocable: true,
    disableModelInvocation: false,
    overridesGlobal: false,
    ...overrides,
  };
}

function renderSkillsPanel() {
  return render(
    <I18nProvider fixedLocale="zh">
      <StudioSkillsPanel />
    </I18nProvider>,
  );
}

describe("StudioSkillsPanel 添加弹窗与删除确认弹窗", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("添加技能弹窗：固定底栏、Git 三种冲突策略、ZIP 选择取消安全回退与正常安装", async () => {
    const user = userEvent.setup();
    const skills: SavedAgentSkillRecord[] = [makeSkill()];
    let nextId = 10;

    invokeCommandMock.mockImplementation(async (command, args) => {
      const payload = (args ?? {}) as Record<string, unknown>;
      const input = (payload.input ?? {}) as Record<string, unknown>;
      switch (command) {
        case "list_saved_agent_skills":
          return { skills: [...skills] };
        case "reconcile_saved_agent_skills":
          return { changedCount: 0 };
        case "read_saved_agent_skill_content":
          return {
            skillId: Number(input.id),
            content: "# Skill",
            editable: true,
            resolvedPath: "/data/skills/demo/SKILL.md",
            contentSha256: "sha256-demo",
          };
        case "get_saved_agent_skill_delete_impact":
          return {
            skillId: Number(input.id),
            sourceKind: "managed",
            location: "/data/skills/demo",
            labelRefs: [],
            teamMemberRefs: [],
          } satisfies SavedAgentSkillDeleteImpact;
        case "install_skill_from_git": {
          const created = makeSkill({
            id: nextId++,
            name: "git-new",
            sourceOrigin: "git",
            sourceUrl: String(input.sourceUrl ?? ""),
            managedPath: "/data/skills/git-new",
            contentSha256: "sha256-git-new",
          });
          skills.push(created);
          return {
            outcome: "installed",
            skill: created,
            message: null,
          };
        }
        case "install_skill_from_zip": {
          if (input.conflictPolicy === "skip") {
            return {
              outcome: "skipped",
              skill: null,
              message: null,
            };
          }
          const created = makeSkill({
            id: nextId++,
            name: "zip-new",
            sourceOrigin: "zip",
            sourceUrl: null,
            managedPath: "/data/skills/zip-new",
            contentSha256: "sha256-zip-new",
          });
          skills.push(created);
          return {
            outcome: "renamed",
            skill: created,
            message: null,
          };
        }
        default:
          return undefined;
      }
    });

    renderSkillsPanel();
    await screen.findByRole("button", { name: "查看技能 existing-skill" });

    // 打开弹窗：空 URL 提交校验
    await user.click(screen.getByRole("button", { name: "添加技能" }));
    const dialog = await screen.findByRole("dialog", { name: "添加技能" });
    await user.click(
      within(dialog).getByRole("button", { name: "安装并保存" }),
    );
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "请输入仓库或技能地址",
    );

    // Git Tab：输入 URL + 切换冲突策略 rename
    await user.type(
      within(dialog).getByLabelText("仓库或技能目录地址"),
      "https://github.com/org/repo/tree/main/git-new",
    );
    await selectShadcnOption(
      user,
      screen,
      "同名冲突策略",
      "自动重命名保留两份",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "安装并保存" }),
    );

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("install_skill_from_git", {
        input: {
          sourceUrl: "https://github.com/org/repo/tree/main/git-new",
          conflictPolicy: "rename",
        },
      });
    });
    expect(
      await screen.findByRole("heading", { name: "git-new" }),
    ).toBeInTheDocument();

    // 返回列表重新打开弹窗，切到 ZIP Tab：未选文件直接提交校验
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(screen.getByRole("button", { name: "添加技能" }));
    const zipDialog = await screen.findByRole("dialog", { name: "添加技能" });
    await user.click(
      within(zipDialog).getByRole("button", { name: "上传 ZIP" }),
    );
    await user.click(
      within(zipDialog).getByRole("button", { name: "安装并保存" }),
    );
    expect(within(zipDialog).getByRole("alert")).toHaveTextContent(
      "请先选择 .zip 或 .skill 文件",
    );

    // 取消文件选择（返回 null 与空字符串）不触发 install_skill_from_zip
    openDialogMock.mockResolvedValueOnce(null);
    await user.click(
      within(zipDialog).getByRole("button", { name: "选择文件" }),
    );
    openDialogMock.mockResolvedValueOnce("   ");
    await user.click(
      within(zipDialog).getByRole("button", { name: "选择文件" }),
    );
    expect(invokeCommandMock).not.toHaveBeenCalledWith(
      "install_skill_from_zip",
      expect.anything(),
    );
    expect(
      within(zipDialog).getByRole("button", { name: "选择文件" }),
    ).toBeInTheDocument();

    // 正常选择 ZIP 文件 + skip 策略（message: null 回退默认提示）
    openDialogMock.mockResolvedValueOnce("/tmp/archive/demo.skill.zip");
    await user.click(
      within(zipDialog).getByRole("button", { name: "选择文件" }),
    );
    expect(within(zipDialog).getByText("demo.skill.zip")).toBeInTheDocument();
    await selectShadcnOption(user, screen, "同名冲突策略", "若已存在则跳过");
    await user.click(
      within(zipDialog).getByRole("button", { name: "安装并保存" }),
    );

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("install_skill_from_zip", {
        input: {
          zipPath: "/tmp/archive/demo.skill.zip",
          conflictPolicy: "skip",
        },
      });
    });
    expect(toastSuccessMock).toHaveBeenCalledWith(
      "已存在同名技能，已按策略跳过安装。",
    );
  });

  it("本地目录 Tab：刷新扫描 + Portal 渲染防遮挡下拉 + 过滤已添加同名 + 关键词过滤 + 添加引用", async () => {
    const user = userEvent.setup();
    const skills: SavedAgentSkillRecord[] = [
      makeSkill({ id: 1, name: "existing-skill" }),
    ];
    let localCatalog: AgentSkillRecord[] = [
      makeLocalRecord({
        name: "existing-skill",
        description: "Already added skill",
      }),
      makeLocalRecord({
        name: "code-reviewer",
        agentType: "claude",
        path: "/Users/me/.claude/skills/code-reviewer/SKILL.md",
        description: "Inspect code quality.",
      }),
      makeLocalRecord({
        name: "code-reviewer",
        agentType: "codex",
        path: "/Users/me/.codex/skills/code-reviewer/SKILL.md",
        description: "Inspect code quality.",
      }),
      makeLocalRecord({
        name: "test-writer",
        agentType: "opencode",
        path: "/Users/me/.opencode/skills/test-writer/SKILL.md",
        description: "Generate unit test suites.",
      }),
    ];

    invokeCommandMock.mockImplementation(async (command, args) => {
      const payload = (args ?? {}) as Record<string, unknown>;
      const input = (payload.input ?? {}) as Record<string, unknown>;
      switch (command) {
        case "list_saved_agent_skills":
          return { skills: [...skills] };
        case "reconcile_saved_agent_skills":
          return { changedCount: 0 };
        case "read_saved_agent_skill_content":
          return {
            skillId: Number(input.id),
            content: "# Skill",
            editable: false,
            resolvedPath: "/Users/me/.codex/skills/code-reviewer/SKILL.md",
            contentSha256: null,
          };
        case "get_saved_agent_skill_delete_impact":
          return {
            skillId: Number(input.id),
            sourceKind: "local",
            location: "/Users/me/.codex/skills/code-reviewer",
            labelRefs: [],
            teamMemberRefs: [],
          };
        case "list_agent_skills":
          return {
            skills: [...localCatalog],
            globalStatus: "ready",
            projectStatus: "idle",
            lastError: null,
          } satisfies AgentSkillListResponse;
        case "refresh_agent_skills":
          localCatalog = [
            ...localCatalog,
            makeLocalRecord({
              name: "pr-summary-writer",
              agentType: "codex",
              path: "/Users/me/.agents/skills/pr-summary-writer/SKILL.md",
              description: "Draft structured PR summary.",
            }),
          ];
          return { changedCount: 1 };
        case "save_saved_agent_skill": {
          const saved: SavedAgentSkillRecord = {
            id: 20,
            name: String(input.name),
            scope: "global",
            projectId: null,
            skillPaths: input.skillPaths as SavedAgentSkillRecord["skillPaths"],
            sourceKind: "local",
            sourceOrigin: "local_scan",
            sourceUrl: null,
            managedPath: null,
            contentSha256: null,
            summary: "Inspect code quality.",
          };
          skills.push(saved);
          return saved;
        }
        default:
          return undefined;
      }
    });

    renderSkillsPanel();
    await screen.findByRole("button", { name: "查看技能 existing-skill" });

    await user.click(screen.getByRole("button", { name: "添加技能" }));
    const dialog = await screen.findByRole("dialog", { name: "添加技能" });
    await user.click(within(dialog).getByRole("button", { name: "本地目录" }));

    // 底部主按钮切换为「添加引用」
    expect(
      within(dialog).getByRole("button", { name: "添加引用" }),
    ).toBeInTheDocument();

    // 刷新扫描触发 refresh_agent_skills({}) 并更新下拉候选
    await user.click(within(dialog).getByRole("button", { name: "刷新扫描" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("refresh_agent_skills", {
        input: {},
      });
    });

    // 打开下拉框：验证 PopoverContent 挂载在 dialog 容器外部（document.body Portal 防遮挡）
    const trigger = within(dialog).getByRole("combobox", {
      name: /技能名称/,
    });
    await user.click(trigger);

    const listbox = await screen.findByRole("listbox", { name: /技能名称/ });
    expect(dialog.contains(listbox)).toBe(false);
    expect(document.body.contains(listbox)).toBe(true);

    // 已添加同名项 existing-skill 被排除
    expect(
      within(listbox).queryByRole("option", { name: /existing-skill/ }),
    ).toBeNull();
    expect(
      within(listbox).getByRole("option", { name: /pr-summary-writer/ }),
    ).toBeInTheDocument();

    // 按描述关键词过滤
    const searchInput = screen.getByPlaceholderText("搜索技能名称或描述…");
    await user.type(searchInput, "unit test");
    expect(
      within(listbox).getByRole("option", { name: /test-writer/ }),
    ).toBeInTheDocument();
    expect(
      within(listbox).queryByRole("option", { name: /code-reviewer/ }),
    ).toBeNull();

    // 清空后选择 code-reviewer，查看扫描路径/类型/摘要并提交
    await user.clear(searchInput);
    await user.click(
      within(listbox).getByRole("option", { name: /code-reviewer/ }),
    );
    expect(
      within(dialog).getByText(
        "/Users/me/.codex/skills/code-reviewer/SKILL.md",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText("Inspect code quality."),
    ).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "添加引用" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("save_saved_agent_skill", {
        input: {
          name: "code-reviewer",
          scope: "global",
          projectId: null,
          skillPaths: [
            {
              agentType: "codex",
              path: "/Users/me/.codex/skills/code-reviewer/SKILL.md",
            },
            {
              agentType: "claude",
              path: "/Users/me/.claude/skills/code-reviewer/SKILL.md",
            },
          ],
        },
      });
    });
    expect(
      await screen.findByRole("heading", { name: "code-reviewer" }),
    ).toBeInTheDocument();
  });

  it("删除确认弹窗：托管删目录警示 vs 本机保盘提示 + 引用警示 + 确认删除", async () => {
    const user = userEvent.setup();
    let skills: SavedAgentSkillRecord[] = [
      makeSkill({
        id: 1,
        name: "managed-one",
        sourceKind: "managed",
        managedPath: "/data/skills/managed-one",
      }),
      makeSkill({
        id: 2,
        name: "local-one",
        sourceKind: "local",
        sourceOrigin: "local_scan",
        managedPath: null,
        contentSha256: null,
        skillPaths: [
          { agentType: "claude", path: "/Users/me/.claude/skills/local-one" },
        ],
      }),
    ];

    invokeCommandMock.mockImplementation(async (command, args) => {
      const payload = (args ?? {}) as Record<string, unknown>;
      const input = (payload.input ?? {}) as Record<string, unknown>;
      switch (command) {
        case "list_saved_agent_skills":
          return { skills: [...skills] };
        case "reconcile_saved_agent_skills":
          return { changedCount: 0 };
        case "read_saved_agent_skill_content":
          return {
            skillId: Number(input.id),
            content: "# Skill",
            editable: Number(input.id) === 1,
            resolvedPath: null,
            contentSha256: null,
          };
        case "get_saved_agent_skill_delete_impact":
          return Number(input.id) === 1
            ? {
                skillId: 1,
                sourceKind: "managed",
                location: "/data/skills/managed-one",
                labelRefs: ["release"],
                teamMemberRefs: [],
              }
            : {
                skillId: 2,
                sourceKind: "local",
                location: "/Users/me/.claude/skills/local-one",
                labelRefs: [],
                teamMemberRefs: [],
              };
        case "delete_saved_agent_skill":
          skills = skills.filter((item) => item.id !== Number(input.id));
          return undefined;
        default:
          return undefined;
      }
    });

    renderSkillsPanel();
    await screen.findByRole("button", { name: "查看技能 managed-one" });

    // 删除托管技能：提示删除托管目录副本及引用标签
    await user.click(screen.getByRole("button", { name: "删除 managed-one" }));
    const managedDialog = await screen.findByRole("dialog", {
      name: "删除技能",
    });
    expect(
      await within(managedDialog).findByText(
        /将同时删除托管目录 \/data\/skills\/managed-one 中的副本/,
      ),
    ).toBeInTheDocument();
    expect(
      within(managedDialog).getByText("标签 · release"),
    ).toBeInTheDocument();

    await user.click(
      within(managedDialog).getByRole("button", { name: "确认删除" }),
    );
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "delete_saved_agent_skill",
        { input: { id: 1 } },
      );
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "查看技能 managed-one" }),
      ).toBeNull();
    });

    // 删除本机技能：明确说明不删除本机磁盘原文件
    await user.click(screen.getByRole("button", { name: "删除 local-one" }));
    const localDialog = await screen.findByRole("dialog", { name: "删除技能" });
    expect(
      await within(localDialog).findByText(
        /仅移除列表引用，不会删除本机磁盘 \/Users\/me\/\.claude\/skills\/local-one 中的原文件/,
      ),
    ).toBeInTheDocument();
    await user.click(
      within(localDialog).getByRole("button", { name: "确认删除" }),
    );
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "delete_saved_agent_skill",
        { input: { id: 2 } },
      );
    });
  });

  it("覆盖弹窗取消、加载与提交报错、数组路径返回、空位置删除及竞态取消分支", async () => {
    const user = userEvent.setup();
    const skills: SavedAgentSkillRecord[] = [
      makeSkill({
        id: 1,
        name: "managed-no-path",
        sourceKind: "managed",
        managedPath: null,
      }),
      makeSkill({
        id: 2,
        name: "local-no-path",
        sourceKind: "local",
        sourceOrigin: "local_scan",
        managedPath: null,
        contentSha256: null,
        skillPaths: [],
      }),
    ];

    let rejectLocalList1!: (err: Error) => void;
    let resolveLocalList2!: (val: AgentSkillListResponse) => void;
    let resolveImpactPending!: (val: SavedAgentSkillDeleteImpact) => void;
    let rejectImpactPending!: (err: Error) => void;
    let resolveDeletePending!: () => void;
    let impactCallCount = 0;
    let rejectDeleteOnce = true;
    let holdDeleteOnce = true;
    let failLocalRefresh = true;
    let failSaveLocal = true;
    let localListCalls = 0;

    invokeCommandMock.mockImplementation(async (command, args) => {
      const payload = (args ?? {}) as Record<string, unknown>;
      const input = (payload.input ?? {}) as Record<string, unknown>;
      switch (command) {
        case "list_saved_agent_skills":
          return { skills: [...skills] };
        case "reconcile_saved_agent_skills":
          return { changedCount: 0 };
        case "read_saved_agent_skill_content":
          return {
            skillId: Number(input.id),
            content: "# Skill",
            editable: true,
            resolvedPath: null,
            contentSha256: null,
          };
        case "install_skill_from_git":
          throw new Error("git install failed");
        case "install_skill_from_zip":
          throw new Error("zip install failed");
        case "list_agent_skills":
          localListCalls += 1;
          if (localListCalls === 1) {
            return new Promise((_resolve, reject) => {
              rejectLocalList1 = reject;
            });
          }
          if (localListCalls === 2) {
            return new Promise((resolve) => {
              resolveLocalList2 = resolve;
            });
          }
          if (localListCalls === 3) {
            throw new Error("scan list failed");
          }
          return {
            skills: [
              makeLocalRecord({
                name: "no-desc-skill",
                agentType: "codex",
                path: "/Users/me/.codex/skills/no-desc-skill",
                description: null,
              }),
            ],
            globalStatus: "ready",
            projectStatus: "idle",
            lastError: null,
          } satisfies AgentSkillListResponse;
        case "refresh_agent_skills":
          if (failLocalRefresh) {
            failLocalRefresh = false;
            throw new Error("refresh failed");
          }
          return { changedCount: 0 };
        case "save_saved_agent_skill":
          if (failSaveLocal) {
            failSaveLocal = false;
            throw new Error("save local failed");
          }
          return skills[1];
        case "get_saved_agent_skill_delete_impact":
          impactCallCount += 1;
          if (impactCallCount === 1) {
            return new Promise((resolve) => {
              resolveImpactPending = resolve;
            });
          }
          if (impactCallCount === 2) {
            return new Promise((_resolve, reject) => {
              rejectImpactPending = reject;
            });
          }
          if (impactCallCount === 3) {
            throw new Error("impact query error");
          }
          return Number(input.id) === 1
            ? {
                skillId: 1,
                sourceKind: "managed",
                location: null,
                labelRefs: [],
                teamMemberRefs: [
                  {
                    teamId: 5,
                    teamName: "研发小队",
                    memberId: 8,
                    memberName: "架构师",
                  },
                ],
              }
            : {
                skillId: 2,
                sourceKind: "local",
                location: null,
                labelRefs: [],
                teamMemberRefs: [],
              };
        case "delete_saved_agent_skill":
          if (rejectDeleteOnce) {
            rejectDeleteOnce = false;
            throw new Error("delete failed");
          }
          skills.shift();
          if (holdDeleteOnce) {
            holdDeleteOnce = false;
            return new Promise<void>((resolve) => {
              resolveDeletePending = resolve;
            });
          }
          return undefined;
        default:
          return undefined;
      }
    });

    renderSkillsPanel();
    await screen.findByRole("button", { name: "查看技能 managed-no-path" });

    // 添加弹窗：Git 提交报错、ZIP 返回数组路径与提交报错、Local 加载中关闭竞态
    await user.click(screen.getByRole("button", { name: "添加技能" }));
    const dialog = await screen.findByRole("dialog", { name: "添加技能" });
    await user.type(
      within(dialog).getByLabelText("仓库或技能目录地址"),
      "https://github.com/org/repo",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "安装并保存" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "git install failed",
    );

    // ZIP 返回数组并报错
    await user.click(within(dialog).getByRole("button", { name: "上传 ZIP" }));
    openDialogMock.mockResolvedValueOnce(["/tmp/array-picked.zip"]);
    await user.click(within(dialog).getByRole("button", { name: "选择文件" }));
    expect(within(dialog).getByText("array-picked.zip")).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: "安装并保存" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "zip install failed",
    );

    // 切到 Local：加载中关闭弹窗，然后迟到的 promise reject 与 resolve 不污染
    await user.click(within(dialog).getByRole("button", { name: "本地目录" }));
    await user.click(
      within(dialog).getByRole("combobox", { name: /技能名称/ }),
    );
    expect(await screen.findByText("正在扫描本机目录...")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await act(async () => {
      rejectLocalList1(new Error("cancelled err"));
    });

    await user.click(screen.getByRole("button", { name: "添加技能" }));
    const dialog1b = await screen.findByRole("dialog", { name: "添加技能" });
    await user.click(
      within(dialog1b).getByRole("button", { name: "本地目录" }),
    );
    await user.click(within(dialog1b).getByRole("button", { name: "取消" }));
    await act(async () => {
      resolveLocalList2({
        skills: [],
        globalStatus: "ready",
        projectStatus: "idle",
        lastError: null,
      });
    });

    // 重新打开到 Local Tab：第 3 次 list_agent_skills 报错 + 未选直接提交 + 刷新失败
    await user.click(screen.getByRole("button", { name: "添加技能" }));
    const dialog2 = await screen.findByRole("dialog", { name: "添加技能" });
    await user.click(within(dialog2).getByRole("button", { name: "本地目录" }));
    await user.click(
      within(dialog2).getByRole("combobox", { name: /技能名称/ }),
    );
    expect(await screen.findByText("scan list failed")).toBeInTheDocument();
    await user.keyboard("{Escape}");

    await user.click(within(dialog2).getByRole("button", { name: "添加引用" }));
    expect(await within(dialog2).findByRole("alert")).toHaveTextContent(
      "请先选择要添加的本机技能",
    );

    await user.click(within(dialog2).getByRole("button", { name: "刷新扫描" }));
    expect(await within(dialog2).findByRole("alert")).toHaveTextContent(
      "refresh failed",
    );

    // 再次刷新扫描成功（changedCount = 0），选择无描述技能 + 搜索无匹配 + 提交报错
    await user.click(within(dialog2).getByRole("button", { name: "刷新扫描" }));
    await user.click(
      within(dialog2).getByRole("combobox", { name: /技能名称/ }),
    );
    const searchInput = screen.getByPlaceholderText("搜索技能名称或描述…");
    await user.type(searchInput, "zzz-no-match");
    expect(
      await screen.findByText("未匹配到未添加的本机技能"),
    ).toBeInTheDocument();
    await user.clear(searchInput);
    await user.click(
      await screen.findByRole("option", { name: /no-desc-skill/ }),
    );
    await user.click(within(dialog2).getByRole("button", { name: "添加引用" }));
    expect(await within(dialog2).findByRole("alert")).toHaveTextContent(
      "save local failed",
    );
    await user.click(within(dialog2).getByRole("button", { name: "取消" }));

    // 删除弹窗：impact 挂起时 Escape 关闭两次（分别 resolve / reject）
    await user.click(
      screen.getByRole("button", { name: "删除 managed-no-path" }),
    );
    await screen.findByRole("dialog", { name: "删除技能" });
    await user.keyboard("{Escape}");
    await act(async () => {
      resolveImpactPending({
        skillId: 1,
        sourceKind: "managed",
        location: null,
        labelRefs: [],
        teamMemberRefs: [],
      });
    });

    await user.click(
      screen.getByRole("button", { name: "删除 managed-no-path" }),
    );
    await screen.findByRole("dialog", { name: "删除技能" });
    await user.keyboard("{Escape}");
    await act(async () => {
      rejectImpactPending(new Error("late impact err"));
    });

    // 删除弹窗：影响查询失败 -> 取消 -> 成功（空路径托管 + teamMemberRefs + 删除报错 -> 删除中按 Escape 被拦截 -> 完成）
    await user.click(
      screen.getByRole("button", { name: "删除 managed-no-path" }),
    );
    const delFailDlg = await screen.findByRole("dialog", { name: "删除技能" });
    expect(await within(delFailDlg).findByRole("alert")).toHaveTextContent(
      "impact query error",
    );
    await user.click(within(delFailDlg).getByRole("button", { name: "取消" }));

    await user.click(
      screen.getByRole("button", { name: "删除 managed-no-path" }),
    );
    const delManagedDlg = await screen.findByRole("dialog", {
      name: "删除技能",
    });
    expect(
      await within(delManagedDlg).findByText("将同时删除托管目录中的副本。"),
    ).toBeInTheDocument();
    expect(
      within(delManagedDlg).getByText("研发小队 · 架构师"),
    ).toBeInTheDocument();

    await user.click(
      within(delManagedDlg).getByRole("button", { name: "确认删除" }),
    );
    expect(await within(delManagedDlg).findByRole("alert")).toHaveTextContent(
      "delete failed",
    );
    await user.click(
      within(delManagedDlg).getByRole("button", { name: "确认删除" }),
    );
    // 删除进行中，按 Escape 不得关闭
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("dialog", { name: "删除技能" }),
    ).toBeInTheDocument();
    await act(async () => {
      resolveDeletePending();
    });

    // 剩余第 2 个本机无路径技能，验证无路径本机提示并确认删除至空态
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "查看技能 managed-no-path" }),
      ).toBeNull();
    });
    await user.click(
      screen.getByRole("button", { name: "删除 local-no-path" }),
    );
    const delLocalDlg = await screen.findByRole("dialog", { name: "删除技能" });
    expect(
      await within(delLocalDlg).findByText(
        "仅移除列表引用，不会删除本机磁盘中的原文件。",
      ),
    ).toBeInTheDocument();
    await user.click(
      within(delLocalDlg).getByRole("button", { name: "确认删除" }),
    );
    expect(
      await screen.findByText("暂无技能，点击右上角添加或扫描本机目录。"),
    ).toBeInTheDocument();
  });
});
