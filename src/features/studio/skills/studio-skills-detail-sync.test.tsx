import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  InstallSkillResult,
  SavedAgentSkillContentResponse,
  SavedAgentSkillRecord,
} from "../../../shared/agent-skills/managed-skill-commands";
import { invokeCommand } from "../../../shared/commands/command-client";
import { I18nProvider } from "../../../shared/i18n/i18n";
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

const LOADING_TEXT = "正在读取 SKILL.md...";
const EDITOR_NAME = "SKILL.md 指令内容";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
}

function defer<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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
    resolvedPath: `/data/skills/${skillId}/SKILL.md`,
    contentSha256: `sha-content-${String(skillId)}`,
  };
}

const SKILL_A = makeSkill(1, "alpha-skill");
const SKILL_B = makeSkill(2, "beta-skill");

type ReadHandler = (id: number, callIndex: number) => unknown;

function setupMocks(options: {
  skills: SavedAgentSkillRecord[];
  read: ReadHandler;
  install?: (input: Record<string, unknown>) => InstallSkillResult;
  save?: (input: Record<string, unknown>) => unknown;
}) {
  const readCalls = new Map<number, number>();
  invokeCommandMock.mockImplementation(async (command, args) => {
    const payload = (args ?? {}) as Record<string, unknown>;
    const input = (payload.input ?? {}) as Record<string, unknown>;
    switch (command) {
      case "list_saved_agent_skills":
        return { skills: [...options.skills] };
      case "reconcile_saved_agent_skills":
        return { changedCount: 0 };
      case "read_saved_agent_skill_content": {
        const id = Number(input.id);
        const callIndex = (readCalls.get(id) ?? 0) + 1;
        readCalls.set(id, callIndex);
        return options.read(id, callIndex);
      }
      case "get_saved_agent_skill_delete_impact": {
        const id = Number(input.id);
        return {
          skillId: id,
          sourceKind: "managed",
          location: `/data/skills/${String(id)}`,
          labelRefs: [],
          teamMemberRefs: [],
        };
      }
      case "update_managed_skill_content":
        return options.save?.(input);
      case "install_skill_from_git":
        return options.install?.(input);
      default:
        return undefined;
    }
  });
  return {
    readCount: (id: number) => readCalls.get(id) ?? 0,
  };
}

function renderPanel() {
  return render(
    <I18nProvider fixedLocale="zh">
      <StudioSkillsPanel />
    </I18nProvider>,
  );
}

describe("StudioSkillsPanel 详情同步", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("覆盖安装命中当前选中技能时重拉 SKILL.md，卡片 3 显示覆盖后的最新正文", async () => {
    const user = userEvent.setup();
    let currentContent = "# Alpha\n\nOLD body";
    const { readCount } = setupMocks({
      skills: [SKILL_A],
      read: (id) => makeContent(id, currentContent),
      install: () => {
        currentContent = "# Alpha\n\nNEW body after overwrite";
        return {
          outcome: "overwritten",
          skill: { ...SKILL_A, contentSha256: "sha-alpha-new" },
          message: null,
        };
      },
    });

    renderPanel();
    await user.click(
      await screen.findByRole("button", { name: "查看技能 alpha-skill" }),
    );
    expect(
      await screen.findByRole("textbox", { name: EDITOR_NAME }),
    ).toHaveValue("# Alpha\n\nOLD body");
    expect(readCount(1)).toBe(1);

    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(screen.getByRole("button", { name: "添加技能" }));
    const dialog = await screen.findByRole("dialog", { name: "添加技能" });
    await user.type(
      within(dialog).getByLabelText("仓库或技能目录地址"),
      "https://github.com/org/skills/tree/main/alpha-skill",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "安装并保存" }),
    );

    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: EDITOR_NAME })).toHaveValue(
        "# Alpha\n\nNEW body after overwrite",
      );
    });
    expect(readCount(1)).toBe(2);
  });

  it("覆盖安装的是非当前选中技能时不重拉当前技能正文", async () => {
    const user = userEvent.setup();
    const { readCount } = setupMocks({
      skills: [SKILL_A, SKILL_B],
      read: (id) => makeContent(id, `# body ${String(id)}`),
      install: () => ({
        outcome: "overwritten",
        skill: { ...SKILL_B, contentSha256: "sha-beta-new" },
        message: null,
      }),
    });

    renderPanel();
    await user.click(
      await screen.findByRole("button", { name: "查看技能 alpha-skill" }),
    );
    await screen.findByRole("textbox", { name: EDITOR_NAME });
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(screen.getByRole("button", { name: "添加技能" }));
    const dialog = await screen.findByRole("dialog", { name: "添加技能" });
    await user.type(
      within(dialog).getByLabelText("仓库或技能目录地址"),
      "https://github.com/org/skills/tree/main/beta-skill",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "安装并保存" }),
    );

    // 安装结果会进入被覆盖的 B 详情，此时 B 走常规选中拉取（1 次），A 不应被重拉
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: EDITOR_NAME })).toHaveValue(
        "# body 2",
      );
    });
    expect(readCount(1)).toBe(1);
    expect(readCount(2)).toBe(1);
  });

  it("A -> B(pending) -> A：回到 A 时不回显上一次的错误，重新读取完成后才展示最新内容", async () => {
    const user = userEvent.setup();
    const pendingB = defer<SavedAgentSkillContentResponse>();
    const secondA = defer<SavedAgentSkillContentResponse>();
    setupMocks({
      skills: [SKILL_A, SKILL_B],
      read: (id, callIndex) => {
        if (id === 1 && callIndex === 1) {
          return Promise.reject(new Error("first A read error"));
        }
        if (id === 1) return secondA.promise;
        return pendingB.promise;
      },
    });

    renderPanel();
    await user.click(
      await screen.findByRole("button", { name: "查看技能 alpha-skill" }),
    );
    expect(await screen.findByText("first A read error")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看技能 beta-skill" }),
    );
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看技能 alpha-skill" }),
    );

    expect(screen.queryByText("first A read error")).not.toBeInTheDocument();
    expect(screen.getByText(LOADING_TEXT)).toBeInTheDocument();

    await act(async () => {
      secondA.resolve(makeContent(1, "# Alpha\n\nfresh A"));
      pendingB.resolve(makeContent(2, "# stale B"));
    });
    expect(
      await screen.findByRole("textbox", { name: EDITOR_NAME }),
    ).toHaveValue("# Alpha\n\nfresh A");
  });

  it("A(ready) -> B(pending) -> A：回到 A 时不回显旧正文，不允许在旧内容上编辑", async () => {
    const user = userEvent.setup();
    const pendingB = defer<SavedAgentSkillContentResponse>();
    const secondA = defer<SavedAgentSkillContentResponse>();
    setupMocks({
      skills: [SKILL_A, SKILL_B],
      read: (id, callIndex) => {
        if (id === 1 && callIndex === 1) {
          return makeContent(1, "# Alpha\n\nstale A v1");
        }
        if (id === 1) return secondA.promise;
        return pendingB.promise;
      },
    });

    renderPanel();
    await user.click(
      await screen.findByRole("button", { name: "查看技能 alpha-skill" }),
    );
    expect(
      await screen.findByRole("textbox", { name: EDITOR_NAME }),
    ).toHaveValue("# Alpha\n\nstale A v1");

    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看技能 beta-skill" }),
    );
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看技能 alpha-skill" }),
    );

    expect(
      screen.queryByRole("textbox", { name: EDITOR_NAME }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(LOADING_TEXT)).toBeInTheDocument();

    await act(async () => {
      secondA.resolve(makeContent(1, "# Alpha\n\nfresh A v2"));
    });
    expect(
      await screen.findByRole("textbox", { name: EDITOR_NAME }),
    ).toHaveValue("# Alpha\n\nfresh A v2");
  });

  it("A -> B(settled) -> A：回到 A 时同样先显示加载态，再展示重新读取的内容", async () => {
    const user = userEvent.setup();
    const secondA = defer<SavedAgentSkillContentResponse>();
    setupMocks({
      skills: [SKILL_A, SKILL_B],
      read: (id, callIndex) => {
        if (id === 1 && callIndex === 1) {
          return makeContent(1, "# Alpha\n\nA v1");
        }
        if (id === 1) return secondA.promise;
        return makeContent(2, "# Beta\n\nB body");
      },
    });

    renderPanel();
    await user.click(
      await screen.findByRole("button", { name: "查看技能 alpha-skill" }),
    );
    await screen.findByRole("textbox", { name: EDITOR_NAME });

    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看技能 beta-skill" }),
    );
    expect(
      await screen.findByRole("textbox", { name: EDITOR_NAME }),
    ).toHaveValue("# Beta\n\nB body");

    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看技能 alpha-skill" }),
    );
    expect(
      screen.queryByRole("textbox", { name: EDITOR_NAME }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(LOADING_TEXT)).toBeInTheDocument();

    await act(async () => {
      secondA.resolve(makeContent(1, "# Alpha\n\nA v2"));
    });
    expect(
      await screen.findByRole("textbox", { name: EDITOR_NAME }),
    ).toHaveValue("# Alpha\n\nA v2");
  });

  it("保存结果迟到且已切换到其他技能时被忽略，不污染当前选中技能的正文", async () => {
    const user = userEvent.setup();
    const saveA = defer<unknown>();
    setupMocks({
      skills: [SKILL_A, SKILL_B],
      read: (id) => makeContent(id, id === 1 ? "# A body" : "# B body"),
      save: () => saveA.promise,
    });

    renderPanel();
    await user.click(
      await screen.findByRole("button", { name: "查看技能 alpha-skill" }),
    );
    const editorA = await screen.findByRole("textbox", { name: EDITOR_NAME });
    await user.type(editorA, " edited");
    await user.click(screen.getByRole("button", { name: "保存" }));
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看技能 beta-skill" }),
    );
    expect(
      await screen.findByRole("textbox", { name: EDITOR_NAME }),
    ).toHaveValue("# B body");

    await act(async () => {
      saveA.resolve({
        skill: { ...SKILL_A, contentSha256: "sha-saved" },
        content: "# A body edited",
      });
    });

    expect(screen.getByRole("textbox", { name: EDITOR_NAME })).toHaveValue(
      "# B body",
    );
  });

  it("A 保存在途时 A -> B -> A 回切：保存结果直接生效，并使更晚到达的旧读取失效", async () => {
    const user = userEvent.setup();
    const saveA = defer<unknown>();
    const pendingB = defer<SavedAgentSkillContentResponse>();
    const secondA = defer<SavedAgentSkillContentResponse>();
    setupMocks({
      skills: [SKILL_A, SKILL_B],
      read: (id, callIndex) => {
        if (id === 1 && callIndex === 1) return makeContent(1, "# A body");
        if (id === 1) return secondA.promise;
        return pendingB.promise;
      },
      save: () => saveA.promise,
    });

    renderPanel();
    await user.click(
      await screen.findByRole("button", { name: "查看技能 alpha-skill" }),
    );
    const editorA = await screen.findByRole("textbox", { name: EDITOR_NAME });
    await user.type(editorA, " edited");
    await user.click(screen.getByRole("button", { name: "保存" }));
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看技能 beta-skill" }),
    );
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看技能 alpha-skill" }),
    );
    expect(screen.getByText(LOADING_TEXT)).toBeInTheDocument();

    await act(async () => {
      saveA.resolve({
        skill: { ...SKILL_A, contentSha256: "sha-saved" },
        content: "# A body edited",
      });
    });
    expect(
      await screen.findByRole("textbox", { name: EDITOR_NAME }),
    ).toHaveValue("# A body edited");

    await act(async () => {
      secondA.resolve(makeContent(1, "# STALE read after save"));
      pendingB.resolve(makeContent(2, "# stale B"));
    });
    expect(screen.getByRole("textbox", { name: EDITOR_NAME })).toHaveValue(
      "# A body edited",
    );
  });

  it("覆盖安装的重拉在途时切换到其他技能，迟到的重拉结果被丢弃", async () => {
    const user = userEvent.setup();
    const refreshA = defer<SavedAgentSkillContentResponse>();
    setupMocks({
      skills: [SKILL_A, SKILL_B],
      read: (id, callIndex) => {
        if (id === 1 && callIndex === 2) return refreshA.promise;
        return makeContent(id, id === 1 ? "# A body" : "# B body");
      },
      install: () => ({
        outcome: "overwritten",
        skill: { ...SKILL_A, contentSha256: "sha-alpha-new" },
        message: null,
      }),
    });

    renderPanel();
    await user.click(
      await screen.findByRole("button", { name: "查看技能 alpha-skill" }),
    );
    await screen.findByRole("textbox", { name: EDITOR_NAME });
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(screen.getByRole("button", { name: "添加技能" }));
    const dialog = await screen.findByRole("dialog", { name: "添加技能" });
    await user.type(
      within(dialog).getByLabelText("仓库或技能目录地址"),
      "https://github.com/org/skills/tree/main/alpha-skill",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "安装并保存" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "添加技能" })).toBeNull();
    });

    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(
      await screen.findByRole("button", { name: "查看技能 beta-skill" }),
    );
    expect(
      await screen.findByRole("textbox", { name: EDITOR_NAME }),
    ).toHaveValue("# B body");
    await act(async () => {
      refreshA.resolve(makeContent(1, "# LATE A refresh"));
    });
    expect(screen.getByRole("textbox", { name: EDITOR_NAME })).toHaveValue(
      "# B body",
    );
  });
});
