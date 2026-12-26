// AgentComposer 组件测试（覆盖输入、发送、快捷键、IME、附件、模型选择器与触发菜单）。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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

import { AgentComposer } from "./agent-composer";
import { ComposerAttachments } from "./composer-attachments";
import type { ComposerAttachment } from "./composer-types";
import { clearAgentModelsCacheForTest } from "./agent-models-cache";
import { clearAgentSlashCommandsCacheForTest } from "./agent-slash-commands-cache";
import { clearComposerDraftCacheForTest } from "./use-agent-composer";
import type { AgentUsage } from "../agent-stream-types";
import { clearAgentSkillsCacheForTesting } from "../../../shared/agent-skills/use-agent-skills";
import type { AgentSkillRecord } from "../../../shared/agent-skills/agent-skill-commands";
import type { AgentSlashCommand } from "../agent-slash-commands";

const dialogMocks = vi.hoisted(() => ({
  open: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: dialogMocks.open,
}));

vi.mock("../agent-session-commands", () => ({
  listAgentModels: vi.fn(),
  listAgentProfileModels: vi.fn(),
  listAgentModes: vi.fn(),
  setAgentModel: vi.fn(),
  sendAgentMessage: vi.fn(),
  cancelAgentTurn: vi.fn(),
  saveAgentAttachment: vi.fn(),
}));

const profileMocks = vi.hoisted(() => ({
  listVisibleEnabledAgentProfiles: vi.fn(),
}));

vi.mock("../session-create/standalone-session-commands", () => ({
  listVisibleEnabledAgentProfiles: profileMocks.listVisibleEnabledAgentProfiles,
}));

const skillCommandMocks = vi.hoisted(() => ({
  listAgentSkills: vi.fn(),
  refreshAgentSkills: vi.fn(),
  subscribeAgentSkillsUpdated: vi.fn(() => () => {}),
  listAgentSlashCommands: vi.fn(),
}));

vi.mock("../../../shared/agent-skills/agent-skill-commands", () => ({
  AGENT_SKILLS_UPDATED_EVENT: "agent-skills-updated",
  listAgentSkills: skillCommandMocks.listAgentSkills,
  refreshAgentSkills: skillCommandMocks.refreshAgentSkills,
  reconcileSavedAgentSkills: vi.fn(),
  subscribeAgentSkillsUpdated: skillCommandMocks.subscribeAgentSkillsUpdated,
}));

vi.mock("../agent-slash-commands", () => ({
  listAgentSlashCommands: skillCommandMocks.listAgentSlashCommands,
}));

const {
  listAgentModels,
  listAgentProfileModels,
  setAgentModel,
  sendAgentMessage,
  cancelAgentTurn,
  saveAgentAttachment,
} = await import("../agent-session-commands");
const listAgentModelsMock = vi.mocked(listAgentModels);
const listAgentProfileModelsMock = vi.mocked(listAgentProfileModels);
const setAgentModelMock = vi.mocked(setAgentModel);
const sendAgentMessageMock = vi.mocked(sendAgentMessage);
const cancelAgentTurnMock = vi.mocked(cancelAgentTurn);
const saveAgentAttachmentMock = vi.mocked(saveAgentAttachment);

const SAMPLE_USAGE: AgentUsage = {
  contextWindowUsedTokens: 30000,
  contextWindowMaxTokens: 200000,
};

beforeEach(() => {
  vi.clearAllMocks();
  // 草稿缓存是 module-level 单例，跨用例共享，每个用例前清空避免互相污染。
  clearComposerDraftCacheForTest();
  clearAgentModelsCacheForTest();
  clearAgentSlashCommandsCacheForTest();
  clearAgentSkillsCacheForTesting();
  skillCommandMocks.subscribeAgentSkillsUpdated.mockReturnValue(() => {});
  skillCommandMocks.listAgentSkills.mockResolvedValue({
    skills: [],
    globalStatus: "ready",
    projectStatus: "ready",
    lastError: null,
  });
  skillCommandMocks.refreshAgentSkills.mockResolvedValue({ changedCount: 0 });
  skillCommandMocks.listAgentSlashCommands.mockResolvedValue({
    commands: [],
    availability: "pending_connection",
  });
  dialogMocks.open.mockResolvedValue(null);
  sendAgentMessageMock.mockResolvedValue(undefined);
  cancelAgentTurnMock.mockResolvedValue(undefined);
  setAgentModelMock.mockResolvedValue(undefined);
  profileMocks.listVisibleEnabledAgentProfiles.mockResolvedValue([]);
  listAgentProfileModelsMock.mockResolvedValue({
    capabilities: {
      modelTypeLabel: "Codex",
      canShowModel: true,
      supportsModelSwitching: true,
      supportsReasoningEffort: true,
      supportsModes: true,
      supportsTuiResume: false,
    },
    models: [
      {
        modelId: "gpt-5",
        displayName: "GPT-5",
        isDefault: true,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
      },
      {
        modelId: "gpt-4o",
        displayName: "GPT-4o",
        supportedReasoningEfforts: [],
      },
    ],
  });
  saveAgentAttachmentMock.mockImplementation(
    async (input: { sourcePath: string; displayName: string }) => ({
      path: `/data/agent-attachments/1/${input.displayName}`,
      displayName: input.displayName,
      kind: "text",
    }),
  );
  listAgentModelsMock.mockResolvedValue({
    capabilities: {
      modelTypeLabel: "Codex",
      canShowModel: true,
      supportsModelSwitching: true,
      supportsReasoningEffort: true,
      supportsModes: true,
      supportsTuiResume: false,
    },
    models: [
      {
        modelId: "gpt-5",
        displayName: "GPT-5",
        isDefault: true,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
      },
      {
        modelId: "gpt-4o",
        displayName: "GPT-4o",
        supportedReasoningEfforts: [],
      },
    ],
  });
});

async function renderComposer(
  overrides: {
    turnStatus?: "idle" | "running" | "failed" | "canceled";
    usage?: AgentUsage | null;
    currentModelId?: string | null;
  } = {},
) {
  const result = render(
    <AgentComposer
      projectId={1}
      sessionId={10}
      turnStatus={overrides.turnStatus ?? "idle"}
      usage={overrides.usage ?? null}
      currentModelId={overrides.currentModelId}
    />,
  );
  // list_agent_models 始终拉取（capabilities 一并返回）。
  await waitFor(() => {
    expect(listAgentModelsMock).toHaveBeenCalled();
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return result;
}

describe("AgentComposer", () => {
  it("不再渲染 agent-composer-output-source 与 Output source 下拉控件", async () => {
    await renderComposer();
    expect(document.getElementById("agent-composer-output-source")).toBeNull();
    expect(
      screen.queryByRole("combobox", { name: "Output source" }),
    ).not.toBeInTheDocument();
    expect(document.getElementById("agent-composer-effort")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Send message" }),
    ).toBeInTheDocument();
  });

  it("移除来源下拉后 Think 选择器、发送按钮与 composer.css 样式契约保持完整", async () => {
    await renderComposer();
    const selects = document.querySelector(".agents-composer__selects");
    const ids = [...(selects?.querySelectorAll("[id]") ?? [])].map(
      (element) => element.id,
    );
    expect(ids).toContain("agent-composer-effort");
    expect(ids).not.toContain("agent-composer-output-source");
    expect(
      screen.getByRole("button", { name: "Send message" }),
    ).toBeInTheDocument();
    const css = readFileSync(
      resolve(process.cwd(), "src/shared/styles/composer.css"),
      "utf8",
    );
    expect(css).not.toMatch(/\.agents-composer__output-source/);
    const actions = css.match(/\.agents-composer__actions\s*\{[^}]+\}/)?.[0];
    expect(actions).toMatch(/flex-shrink:\s*0/);
  });

  it("渲染输入框、附件按钮与发送按钮（默认禁用）", async () => {
    await renderComposer();
    expect(
      screen.getByRole("textbox", { name: "Message input" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Add attachment" }),
    ).toBeInTheDocument();
    const sendButton = screen.getByRole("button", { name: "Send message" });
    expect(sendButton).toBeDisabled();
  });

  it("输入文本后发送按钮启用", async () => {
    const user = userEvent.setup();
    await renderComposer();
    const textarea = screen.getByRole("textbox", { name: "Message input" });
    await user.type(textarea, "你好");
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
  });

  it("点击发送按钮调用 sendAgentMessage 并清空输入", async () => {
    const user = userEvent.setup();
    await renderComposer();
    const textarea = screen.getByRole("textbox", { name: "Message input" });
    await user.type(textarea, "你好");
    await user.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => {
      expect(sendAgentMessageMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
        message: "你好",
        attachments: [],
      });
    });
    expect(textarea).toHaveValue("");
  });

  it("点击发送后按钮立即禁用，重复点击不会重复发送", async () => {
    let resolveSend: (() => void) | null = null;
    const releaseSend = () => {
      if (resolveSend === null) {
        throw new Error("send promise was not initialized");
      }
      resolveSend();
    };
    sendAgentMessageMock.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveSend = resolve;
      }),
    );
    const user = userEvent.setup();
    await renderComposer();
    const textarea = screen.getByRole("textbox", { name: "Message input" });
    await user.type(textarea, "你好");

    const sendButton = screen.getByRole("button", { name: "Send message" });
    await user.click(sendButton);

    await waitFor(() => {
      expect(sendButton).toBeDisabled();
    });

    await user.click(sendButton);
    expect(sendAgentMessageMock).toHaveBeenCalledTimes(1);

    releaseSend();
    await waitFor(() => {
      expect(textarea).toHaveValue("");
    });
  });

  it("Enter 发送消息并清空输入", async () => {
    const user = userEvent.setup();
    await renderComposer();
    const textarea = screen.getByRole("textbox", { name: "Message input" });
    await user.type(textarea, "你好");
    await user.type(textarea, "{Enter}");
    await waitFor(() => {
      expect(sendAgentMessageMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
        message: "你好",
        attachments: [],
      });
    });
    expect(textarea).toHaveValue("");
  });

  it("Shift+Enter 不发送消息，插入换行", async () => {
    const user = userEvent.setup();
    await renderComposer();
    const textarea = screen.getByRole("textbox", { name: "Message input" });
    await user.type(textarea, "你好");
    await user.type(textarea, "{Shift>}{Enter}{/Shift}");
    expect(sendAgentMessageMock).not.toHaveBeenCalled();
    expect(textarea).toHaveValue("你好\n");
  });

  it("Ctrl+Enter 发送消息并清空输入", async () => {
    const user = userEvent.setup();
    await renderComposer();
    const textarea = screen.getByRole("textbox", { name: "Message input" });
    await user.type(textarea, "你好");
    await user.type(textarea, "{Control>}{Enter}{/Control}");
    await waitFor(() => {
      expect(sendAgentMessageMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
        message: "你好",
        attachments: [],
      });
    });
    expect(textarea).toHaveValue("");
  });

  it("Cmd+Enter 发送消息并清空输入", async () => {
    const user = userEvent.setup();
    await renderComposer();
    const textarea = screen.getByRole("textbox", { name: "Message input" });
    await user.type(textarea, "你好");
    await user.type(textarea, "{Meta>}{Enter}{/Meta}");
    await waitFor(() => {
      expect(sendAgentMessageMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
        message: "你好",
        attachments: [],
      });
    });
    expect(textarea).toHaveValue("");
  });

  it("IME 合成中 Enter 不触发提交", async () => {
    const user = userEvent.setup();
    await renderComposer();
    const textarea = screen.getByRole("textbox", { name: "Message input" });
    await user.type(textarea, "你好");
    fireEvent.keyDown(textarea, {
      key: "Enter",
      isComposing: true,
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(sendAgentMessageMock).not.toHaveBeenCalled();
  });

  // 部分 WebKit / 中文输入法在确认候选时不置 isComposing，只报 keyCode 229 或 key=Process。
  // 这是 JSON 模式 composer 误把「上屏」当「提交」的常见路径。
  it("IME keyCode=229 时 Enter 不触发提交（即使 isComposing=false）", async () => {
    const user = userEvent.setup();
    await renderComposer();
    const textarea = screen.getByRole("textbox", { name: "Message input" });
    await user.type(textarea, "nihao");
    fireEvent.keyDown(textarea, {
      key: "Enter",
      keyCode: 229,
      which: 229,
      isComposing: false,
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(sendAgentMessageMock).not.toHaveBeenCalled();
    expect(textarea).toHaveValue("nihao");
  });

  it("IME key=Process 时不触发提交", async () => {
    const user = userEvent.setup();
    await renderComposer();
    const textarea = screen.getByRole("textbox", { name: "Message input" });
    await user.type(textarea, "nihao");
    fireEvent.keyDown(textarea, {
      key: "Process",
      keyCode: 229,
      which: 229,
      isComposing: false,
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(sendAgentMessageMock).not.toHaveBeenCalled();
  });

  it("发送按钮仅显示图标，不展示文字", async () => {
    await renderComposer();
    const sendButton = screen.getByRole("button", { name: "Send message" });
    expect(sendButton).toBeInTheDocument();
    expect(sendButton).not.toHaveTextContent("发送");
  });

  it("turnStatus=running 时显示终止按钮并调用 cancelAgentTurn", async () => {
    const user = userEvent.setup();
    await renderComposer({ turnStatus: "running" });
    const stopButton = screen.getByRole("button", {
      name: "Cancel current task",
    });
    expect(stopButton).not.toHaveTextContent("停止");
    await user.click(stopButton);
    await waitFor(() => {
      expect(cancelAgentTurnMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
      });
    });
  });

  it("终止失败时使用 toast 提示，不渲染为输入框下方错误", async () => {
    cancelAgentTurnMock.mockRejectedValueOnce(new Error("后端不可达"));
    const user = userEvent.setup();
    await renderComposer({ turnStatus: "running" });

    await user.click(
      screen.getByRole("button", { name: "Cancel current task" }),
    );

    const toast = await screen.findByText("后端不可达");
    expect(toast).toHaveClass("agents-composer__toast");
    expect(document.querySelector(".agents-composer__error")).toBeNull();
  });

  it("无 usage 时不显示上下文用量", async () => {
    await renderComposer({ usage: null });
    expect(screen.queryByText(/上下文/)).not.toBeInTheDocument();
  });

  it("有 usage 时渲染用量文本与百分比详情", async () => {
    await renderComposer({ usage: SAMPLE_USAGE });
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "15",
    );
    expect(screen.getByText("15% used")).toBeInTheDocument();
  });

  it("添加附件后渲染 chip 与缺口提示文案", async () => {
    dialogMocks.open.mockResolvedValue("/tmp/report.txt");
    const user = userEvent.setup();
    await renderComposer();
    await user.click(screen.getByRole("button", { name: "Add attachment" }));
    await waitFor(() => {
      expect(screen.getByText("report.txt")).toBeInTheDocument();
    });
    expect(
      screen.getByText(
        "Attachments are saved but will not be sent with messages yet.",
      ),
    ).toBeInTheDocument();
  });

  it("点击 chip 移除按钮删除附件", async () => {
    dialogMocks.open.mockResolvedValue("/tmp/report.txt");
    const user = userEvent.setup();
    await renderComposer();
    await user.click(screen.getByRole("button", { name: "Add attachment" }));
    await waitFor(() => {
      expect(screen.getByText("report.txt")).toBeInTheDocument();
    });
    await user.click(
      screen.getByRole("button", { name: "Remove attachment report.txt" }),
    );
    await waitFor(() => {
      expect(screen.queryByText("report.txt")).not.toBeInTheDocument();
    });
  });

  it("发送失败时内联显示错误", async () => {
    sendAgentMessageMock.mockRejectedValueOnce(new Error("网络中断"));
    const user = userEvent.setup();
    await renderComposer();
    const textarea = screen.getByRole("textbox", { name: "Message input" });
    await user.type(textarea, "再试");
    await user.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => {
      expect(screen.getByText("网络中断")).toBeInTheDocument();
    });
  });

  it("模型加载失败时内联显示非运行中以外的错误", async () => {
    listAgentModelsMock.mockRejectedValueOnce(new Error("后端不可达"));
    await renderComposer();
    await waitFor(() => {
      expect(
        screen.getByText(/Model load failed: 后端不可达/),
      ).toBeInTheDocument();
    });
  });

  it("模型来源请求失败时显示真实错误而不是退化为 Codex 标签", async () => {
    listAgentModelsMock.mockRejectedValueOnce(
      new Error("当前 Session 没有运行中的结构化会话。"),
    );
    await renderComposer();
    await waitFor(() => {
      expect(listAgentModelsMock).toHaveBeenCalled();
    });
    expect(
      screen.getByText(
        /Model load failed: 当前 Session 没有运行中的结构化会话/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText("Current model type"),
    ).not.toBeInTheDocument();
  });

  it("渲染无可见文字标签的模型与 Think 选择器", async () => {
    await renderComposer();
    expect(
      screen.getByRole("combobox", { name: "Select model" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("combobox", { name: "Think mode" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Think")).not.toBeInTheDocument();
    expect(screen.queryByText("模型")).not.toBeInTheDocument();
  });

  it("Think 模式展示模型声明的超高档位且不提供关闭选项", async () => {
    const user = userEvent.setup();
    await renderComposer({ currentModelId: "gpt-5" });

    await user.click(screen.getByRole("combobox", { name: "Think mode" }));

    expect(await screen.findByText("X-High")).toBeInTheDocument();
    expect(screen.queryByText("关闭")).not.toBeInTheDocument();
  });

  it("Think 模式为 max / ultra 档位展示本地化标签", async () => {
    const user = userEvent.setup();
    listAgentModelsMock.mockResolvedValueOnce({
      capabilities: {
        modelTypeLabel: "Codex",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: true,
        supportsModes: true,
        supportsTuiResume: false,
      },
      models: [
        {
          modelId: "gpt-6-astra",
          displayName: "GPT-6-Astra",
          isDefault: true,
          defaultReasoningEffort: "low",
          supportedReasoningEfforts: [
            "low",
            "medium",
            "high",
            "xhigh",
            "max",
            "ultra",
          ],
        },
      ],
    });

    await renderComposer();
    await user.click(screen.getByRole("combobox", { name: "Think mode" }));

    expect(await screen.findByText("Max")).toBeInTheDocument();
    expect(screen.getByText("Ultra")).toBeInTheDocument();
    expect(screen.queryByText("max")).not.toBeInTheDocument();
    expect(screen.queryByText("ultra")).not.toBeInTheDocument();
  });

  it("模型选中值优先展示 displayName 并悬停提示实际 modelId", async () => {
    await renderComposer({ currentModelId: "gpt-5" });
    const trigger = screen.getByRole("combobox", { name: "Select model" });
    expect(trigger).toHaveTextContent("GPT-5");
    expect(trigger).toHaveAttribute("title", "gpt-5");
  });

  it("模型选中值无 displayName 时展示发给 LLM 的 wireModel 并悬停提示配置名", async () => {
    listAgentModelsMock.mockResolvedValueOnce({
      capabilities: {
        modelTypeLabel: "Grok",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: false,
        supportsModes: false,
        supportsTuiResume: false,
      },
      models: [
        {
          modelId: "my-model",
          wireModel: "grok-4.7",
          isDefault: true,
          supportedReasoningEfforts: [],
        },
      ],
    });

    await renderComposer({ currentModelId: "my-model" });

    const trigger = screen.getByRole("combobox", { name: "Select model" });
    expect(trigger).toHaveTextContent("grok-4.7");
    expect(trigger).toHaveAttribute("title", "my-model");
    expect(screen.queryByText("my-model")).not.toBeInTheDocument();
  });

  it("只读模型标签优先展示 displayName 并悬停提示真实模型名（第三方网关）", async () => {
    listAgentModelsMock.mockResolvedValueOnce({
      isReadOnly: true,
      capabilities: {
        modelTypeLabel: "Claude",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: false,
        supportsModes: false,
        supportsTuiResume: false,
      },
      models: [
        {
          modelId: "claude-opus-4-1-20250805",
          displayName: "Opus 4.1",
          isDefault: true,
          supportedReasoningEfforts: [],
        },
      ],
    });

    await renderComposer();

    const label = screen.getByLabelText("Current model type");
    expect(label).toHaveTextContent("Opus 4.1");
    expect(label).toHaveAttribute("title", "claude-opus-4-1-20250805");
  });

  it("当前模型未知时优先显示列表里的默认模型", async () => {
    listAgentModelsMock.mockResolvedValueOnce({
      capabilities: {
        modelTypeLabel: "Codex",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: true,
        supportsModes: true,
        supportsTuiResume: false,
      },
      models: [
        {
          modelId: "gpt-5.5",
          displayName: "GPT-5.5",
          isDefault: true,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
        },
        {
          modelId: "gpt-5",
          displayName: "GPT-5",
          isDefault: false,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
        },
      ],
    });

    await renderComposer();

    expect(
      screen.getByRole("combobox", { name: "Select model" }),
    ).toHaveTextContent("GPT-5.5");
  });

  it("Claude 也请求模型列表并展示模型选择器（Think 仍不展示）", async () => {
    listAgentModelsMock.mockResolvedValue({
      capabilities: {
        modelTypeLabel: "Claude",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: false,
        supportsModes: false,
        supportsTuiResume: false,
      },
      models: [
        {
          modelId: "gpt-5",
          displayName: "GPT-5",
          isDefault: true,
          supportedReasoningEfforts: [],
        },
      ],
    });
    await renderComposer();
    // Claude 现在也会展示模型：canShowModel=true，会请求模型列表。
    expect(listAgentModelsMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
    });
    // 模型区域展示（mock 返回非空 + isReadOnly 默认 false → 可切换下拉）。
    expect(
      screen.getByRole("combobox", { name: "Select model" }),
    ).toBeInTheDocument();
    // Think 模式 Claude 不支持，仍不展示。
    expect(screen.queryByText("Think")).not.toBeInTheDocument();
    // 发送按钮仍渲染。
    expect(
      screen.getByRole("button", { name: "Send message" }),
    ).toBeInTheDocument();
  });

  it("running 且有可提交文本时停止与发送同时存在", async () => {
    const user = userEvent.setup();
    await renderComposer({ turnStatus: "running" });
    expect(
      screen.getByRole("button", { name: "Cancel current task" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Send message" }),
    ).not.toBeInTheDocument();

    await user.type(
      screen.getByRole("textbox", { name: "Message input" }),
      "追问一句",
    );
    expect(
      screen.getByRole("button", { name: "Cancel current task" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
  });

  it("running 时发送入队，已排队提示可取消且不停止当前 Turn", async () => {
    const user = userEvent.setup();
    await renderComposer({ turnStatus: "running" });
    await user.type(
      screen.getByRole("textbox", { name: "Message input" }),
      "先排队",
    );
    await user.click(screen.getByRole("button", { name: "Send message" }));

    expect(sendAgentMessageMock).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Message input" })).toHaveValue(
      "",
    );
    expect(screen.getByText("Queued")).toBeInTheDocument();
    expect(screen.getByText("先排队")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Cancel queued follow-up" }),
    );
    expect(screen.queryByText("Queued")).not.toBeInTheDocument();
    expect(cancelAgentTurnMock).not.toHaveBeenCalled();
  });

  it("支持 OpenCode/Grok 模型列表展示（含 Free/Paid 标识）并触发 setAgentModel 切换", async () => {
    const user = userEvent.setup();
    listAgentModelsMock.mockResolvedValueOnce({
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "OpenCode",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: false,
        supportsModes: false,
        supportsTuiResume: true,
      },
      models: [
        {
          modelId: "opencode/big-pickle",
          displayName: "Big Pickle",
          isDefault: true,
          supportedReasoningEfforts: [],
          costTier: "free",
        },
        {
          modelId: "openai/gpt-5",
          displayName: "GPT-5",
          isDefault: false,
          supportedReasoningEfforts: [],
          costTier: "paid",
        },
      ],
    });

    await renderComposer({ currentModelId: null });

    const btn = screen.getByRole("combobox", { name: "Select model" });
    expect(btn).toHaveTextContent("Big Pickle");
    expect(btn).toHaveAttribute("title", "opencode/big-pickle");
    await user.click(btn);
    const paidOption = await screen.findByRole("option", { name: /GPT-5/ });
    expect(paidOption).toHaveTextContent("Paid");
    expect(paidOption).toHaveAttribute("title", "openai/gpt-5");
    const freeOption = screen.getByRole("option", { name: /Big Pickle/ });
    expect(freeOption).toHaveTextContent("Free");

    await user.click(paidOption);
    await waitFor(() => {
      expect(setAgentModelMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
        modelId: "openai/gpt-5",
      });
    });
  });

  it("Session 态双栏选择器复用显式传入的 agentProfiles，同 Agent 可搜切模型，不同 Agent 锁定不可跨切", async () => {
    const user = userEvent.setup();
    render(
      <AgentComposer
        projectId={1}
        sessionId={10}
        turnStatus="idle"
        usage={null}
        currentModelId="gpt-5"
        agentProfileId={101}
        agentProfileName="Codex Main"
        agentType="codex"
        agentProfiles={[
          {
            id: 102,
            name: "Claude Code",
            agentType: "claude",
            displayOrder: 1,
          },
          { id: 101, name: "Codex Main", agentType: "codex", displayOrder: 0 },
        ]}
      />,
    );

    const trigger = await screen.findByRole("combobox", {
      name: "Select model",
    });
    expect(trigger).toHaveTextContent("Codex Main");
    expect(trigger).toHaveTextContent("GPT-5");
    expect(trigger).toHaveAttribute("title", "gpt-5");

    await user.click(trigger);
    expect(profileMocks.listVisibleEnabledAgentProfiles).not.toHaveBeenCalled();

    const lockedClaude = screen.getByRole("button", { name: "Claude Code" });
    expect(lockedClaude).toHaveAttribute("aria-disabled", "true");
    expect(lockedClaude).toHaveAttribute(
      "title",
      "Cross-agent handoff is planned; switch models within the current agent",
    );
    await user.click(lockedClaude);
    expect(setAgentModelMock).not.toHaveBeenCalled();

    const search = screen.getByRole("searchbox", { name: "Search models" });
    await user.type(search, "gpt-4o");
    const gpt4oOption = screen.getByRole("option", { name: "GPT-4o" });
    expect(gpt4oOption).toHaveAttribute("title", "gpt-4o");
    await user.click(gpt4oOption);
    await waitFor(() => {
      expect(setAgentModelMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
        modelId: "gpt-4o",
      });
    });
  });

  it("未传 agentProfiles 时首次打开按需加载多 Profile，其他 Agent 标 aria-disabled 且关闭重开不重复请求", async () => {
    const user = userEvent.setup();
    profileMocks.listVisibleEnabledAgentProfiles.mockResolvedValue([
      {
        id: 103,
        name: "OpenCode",
        agentType: "opencode",
        scope: "global",
        projectId: null,
        displayMode: "json",
        enabled: true,
        displayOrder: 2,
      },
      {
        id: 101,
        name: "Codex Main",
        agentType: "codex",
        scope: "project",
        projectId: 1,
        displayMode: "json",
        enabled: true,
        displayOrder: 0,
      },
      {
        id: 102,
        name: "Claude Code",
        agentType: "claude",
        scope: "global",
        projectId: null,
        displayMode: "json",
        enabled: true,
        displayOrder: 1,
      },
    ]);

    render(
      <AgentComposer
        projectId={1}
        sessionId={10}
        turnStatus="idle"
        usage={null}
        currentModelId="gpt-5"
        agentProfileId={101}
        agentProfileName="Codex Main"
        agentType="codex"
      />,
    );

    const trigger = await screen.findByRole("combobox", {
      name: "Select model",
    });
    expect(profileMocks.listVisibleEnabledAgentProfiles).not.toHaveBeenCalled();

    await user.click(trigger);
    await waitFor(() => {
      expect(
        profileMocks.listVisibleEnabledAgentProfiles,
      ).toHaveBeenCalledTimes(1);
    });
    expect(profileMocks.listVisibleEnabledAgentProfiles).toHaveBeenCalledWith(
      1,
    );

    const agentGroup = screen.getByRole("group", { name: "Agents" });
    await waitFor(() => {
      expect(
        within(agentGroup)
          .getAllByRole("button")
          .map((btn) => btn.textContent?.trim()),
      ).toEqual(["Codex Main", "Claude Code", "OpenCode"]);
    });

    const codexBtn = within(agentGroup).getByRole("button", {
      name: "Codex Main",
    });
    const claudeBtn = within(agentGroup).getByRole("button", {
      name: "Claude Code",
    });
    const opencodeBtn = within(agentGroup).getByRole("button", {
      name: "OpenCode",
    });
    expect(codexBtn).toHaveAttribute("aria-current", "true");
    expect(codexBtn).not.toHaveAttribute("aria-disabled", "true");
    expect(claudeBtn).toHaveAttribute("aria-disabled", "true");
    expect(opencodeBtn).toHaveAttribute("aria-disabled", "true");

    // 关闭并再次打开选择器，不重复触发 listVisibleEnabledAgentProfiles。
    await user.click(trigger);
    await waitFor(() => {
      expect(
        screen.queryByRole("searchbox", { name: "Search models" }),
      ).not.toBeInTheDocument();
    });

    await user.click(trigger);
    await screen.findByRole("searchbox", { name: "Search models" });
    expect(
      within(screen.getByRole("group", { name: "Agents" }))
        .getAllByRole("button")
        .map((btn) => btn.textContent?.trim()),
    ).toEqual(["Codex Main", "Claude Code", "OpenCode"]);
    expect(profileMocks.listVisibleEnabledAgentProfiles).toHaveBeenCalledTimes(
      1,
    );
  });

  it("未传 agentProfiles 时打开选择器按需加载列表，加载失败静默回退单 Agent 且不阻塞切换", async () => {
    const user = userEvent.setup();
    profileMocks.listVisibleEnabledAgentProfiles.mockRejectedValueOnce(
      new Error("profiles unavailable"),
    );

    await renderComposer({ currentModelId: "gpt-5" });
    expect(profileMocks.listVisibleEnabledAgentProfiles).not.toHaveBeenCalled();

    await user.click(screen.getByRole("combobox", { name: "Select model" }));
    await waitFor(() => {
      expect(profileMocks.listVisibleEnabledAgentProfiles).toHaveBeenCalledWith(
        1,
      );
    });
    expect(screen.queryByText(/profiles unavailable/)).not.toBeInTheDocument();

    // 省略可选 props（agentProfiles/agentProfileId/agentProfileName/agentType/allowCustomModelInput）
    // 默认仍允许输入自定义模型 ID 并调用 setAgentModel。
    const search = screen.getByRole("searchbox", { name: "Search models" });
    await user.type(search, "custom-session-model{Enter}");
    await waitFor(() => {
      expect(setAgentModelMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
        modelId: "custom-session-model",
      });
    });
  });

  it("点击刷新按钮时有 agentProfileId 走 listAgentProfileModels(forceRefresh)，省略则重拉 listAgentModels", async () => {
    const user = userEvent.setup();
    const withProfile = render(
      <AgentComposer
        projectId={1}
        sessionId={10}
        turnStatus="idle"
        usage={null}
        agentProfileId={101}
        agentProfileName="Codex Main"
        agentType="codex"
        agentProfiles={[
          { id: 101, name: "Codex Main", agentType: "codex", displayOrder: 0 },
        ]}
      />,
    );
    await waitFor(() => {
      expect(listAgentModelsMock).toHaveBeenCalledTimes(1);
    });

    await user.click(screen.getByRole("combobox", { name: "Select model" }));
    await user.click(screen.getByRole("button", { name: "Refresh models" }));
    await waitFor(() => {
      expect(listAgentProfileModelsMock).toHaveBeenCalledWith({
        projectId: 1,
        agentProfileId: 101,
        forceRefresh: true,
      });
    });
    withProfile.unmount();

    listAgentModelsMock.mockClear();
    listAgentProfileModelsMock.mockClear();
    clearAgentModelsCacheForTest();
    await renderComposer({ currentModelId: "gpt-5" });
    expect(listAgentModelsMock).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("combobox", { name: "Select model" }));
    await user.click(screen.getByRole("button", { name: "Refresh models" }));
    await waitFor(() => {
      expect(listAgentModelsMock).toHaveBeenCalledTimes(2);
    });
    expect(listAgentProfileModelsMock).not.toHaveBeenCalled();
  });

  it("传入 allowCustomModelInput={false} 时搜索未命中 ID 不展示自定义行且回车不触发 setAgentModel", async () => {
    const user = userEvent.setup();
    render(
      <AgentComposer
        projectId={1}
        sessionId={10}
        turnStatus="idle"
        usage={null}
        currentModelId="gpt-5"
        allowCustomModelInput={false}
      />,
    );

    const trigger = await screen.findByRole("combobox", {
      name: "Select model",
    });
    await user.click(trigger);

    const search = screen.getByRole("searchbox", { name: "Search models" });
    await user.type(search, "nonexistent-custom-model");
    expect(
      screen.queryByRole("option", { name: /nonexistent-custom-model/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Custom")).not.toBeInTheDocument();
    expect(screen.getByText("No matching models")).toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(setAgentModelMock).not.toHaveBeenCalled();
    expect(
      screen.getByRole("searchbox", { name: "Search models" }),
    ).toBeInTheDocument();
  });

  it("传入自定义 onRefreshModels 时点击刷新优先调用该回调，不走默认 listAgentProfileModels / listAgentModels", async () => {
    const user = userEvent.setup();
    const onRefreshModels = vi.fn();

    render(
      <AgentComposer
        projectId={1}
        sessionId={10}
        turnStatus="idle"
        usage={null}
        currentModelId="gpt-5"
        agentProfileId={101}
        agentProfileName="Codex Main"
        agentType="codex"
        agentProfiles={[
          { id: 101, name: "Codex Main", agentType: "codex", displayOrder: 0 },
        ]}
        onRefreshModels={onRefreshModels}
      />,
    );

    await waitFor(() => {
      expect(listAgentModelsMock).toHaveBeenCalledTimes(1);
    });
    listAgentModelsMock.mockClear();
    listAgentProfileModelsMock.mockClear();

    await user.click(screen.getByRole("combobox", { name: "Select model" }));
    await user.click(screen.getByRole("button", { name: "Refresh models" }));

    expect(onRefreshModels).toHaveBeenCalledTimes(1);
    expect(listAgentProfileModelsMock).not.toHaveBeenCalled();
    expect(listAgentModelsMock).not.toHaveBeenCalled();
  });

  it("门控隔离：capabilities.canShowModel === false 时不渲染模型触发器也不渲染只读标签", async () => {
    listAgentModelsMock.mockResolvedValueOnce({
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "Codex",
        canShowModel: false,
        supportsModelSwitching: true,
        supportsReasoningEffort: false,
        supportsModes: false,
        supportsTuiResume: false,
      },
      models: [
        {
          modelId: "gpt-5",
          displayName: "GPT-5",
          isDefault: true,
          supportedReasoningEfforts: [],
        },
      ],
    });

    await renderComposer({ currentModelId: "gpt-5" });
    expect(
      screen.queryByRole("combobox", { name: "Select model" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("Current model type"),
    ).not.toBeInTheDocument();
  });

  it.each([
    {
      label: "isReadOnly=true",
      isReadOnly: true,
      supportsModelSwitching: true,
    },
    {
      label: "supportsModelSwitching=false",
      isReadOnly: false,
      supportsModelSwitching: false,
    },
  ])(
    "门控隔离：capabilities.canShowModel === false 且 $label 时同样不渲染模型触发器与只读标签",
    async ({ isReadOnly, supportsModelSwitching }) => {
      listAgentModelsMock.mockResolvedValueOnce({
        isReadOnly,
        capabilities: {
          modelTypeLabel: "Claude",
          canShowModel: false,
          supportsModelSwitching,
          supportsReasoningEffort: false,
          supportsModes: false,
          supportsTuiResume: false,
        },
        models: [
          {
            modelId: "claude-opus-4-1",
            displayName: "Opus 4.1",
            isDefault: true,
            supportedReasoningEfforts: [],
          },
        ],
      });

      await renderComposer({ currentModelId: "claude-opus-4-1" });
      expect(
        screen.queryByRole("combobox", { name: "Select model" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByLabelText("Current model type"),
      ).not.toBeInTheDocument();
    },
  );

  it("门控隔离：capabilities.supportsModelSwitching === false 时走只读展示而非可切触发器", async () => {
    listAgentModelsMock.mockResolvedValueOnce({
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "Claude",
        canShowModel: true,
        supportsModelSwitching: false,
        supportsReasoningEffort: false,
        supportsModes: false,
        supportsTuiResume: false,
      },
      models: [
        {
          modelId: "claude-sonnet-4-5",
          displayName: "Claude Sonnet 4.5",
          isDefault: true,
          supportedReasoningEfforts: [],
        },
      ],
    });

    await renderComposer({ currentModelId: "claude-sonnet-4-5" });
    expect(
      screen.queryByRole("combobox", { name: "Select model" }),
    ).not.toBeInTheDocument();
    const el = screen.getByLabelText("Current model type");
    expect(el).toHaveTextContent("Claude Sonnet 4.5");
    expect(el).toHaveAttribute("title", "claude-sonnet-4-5");
  });

  it("门控隔离：isModelReadOnly === true 时即使支持切换也仅展示只读标签", async () => {
    listAgentModelsMock.mockResolvedValueOnce({
      isReadOnly: true,
      capabilities: {
        modelTypeLabel: "Claude",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: false,
        supportsModes: false,
        supportsTuiResume: false,
      },
      models: [
        {
          modelId: "claude-opus-4-1",
          displayName: "Opus 4.1",
          isDefault: true,
          supportedReasoningEfforts: [],
        },
      ],
    });

    await renderComposer({ currentModelId: "claude-opus-4-1" });
    expect(
      screen.queryByRole("combobox", { name: "Select model" }),
    ).not.toBeInTheDocument();
    const el = screen.getByLabelText("Current model type");
    expect(el).toHaveTextContent("Opus 4.1");
    expect(el).toHaveAttribute("title", "claude-opus-4-1");
  });

  it("门控隔离：isReadOnly === true 时模型触发器处于禁用状态", async () => {
    render(
      <AgentComposer
        projectId={1}
        sessionId={10}
        turnStatus="idle"
        usage={null}
        currentModelId="gpt-5"
        isReadOnly
      />,
    );

    const trigger = await screen.findByRole("combobox", {
      name: "Select model",
    });
    expect(trigger).toBeDisabled();
  });
});

// 回归：排队 chip nowrap 曾撑宽 composer 导致右侧终止按钮被裁切；jsdom 无布局引擎，故锁定 CSS 契约。
describe("composer 宽度契约", () => {
  it("声明 min-width: 0，避免长排队正文顶宽 grid 轨道", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/shared/styles/composer.css"),
      "utf8",
    );
    const rule = css.match(/\.agents-composer\s*\{[^}]+\}/)?.[0];
    expect(rule).toBeDefined();
    expect(rule).toMatch(/min-width:\s*0/);
  });
});

describe("ComposerAttachments", () => {
  const sampleAttachment: ComposerAttachment = {
    id: "att-1",
    displayName: "report.txt",
    kind: "text",
    savedPath: "/data/agent-attachments/1/report.txt",
    status: "saved",
  };

  it("省略 showSavedHint 时默认展示 attachmentsSavedHint 提示", () => {
    render(
      <ComposerAttachments
        attachments={[sampleAttachment]}
        onRemove={vi.fn()}
      />,
    );

    expect(screen.getByText("report.txt")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Attachments are saved but will not be sent with messages yet.",
      ),
    ).toBeInTheDocument();
  });

  it("showSavedHint={false} 时不渲染 attachmentsSavedHint 提示", () => {
    const { container } = render(
      <ComposerAttachments
        attachments={[sampleAttachment]}
        onRemove={vi.fn()}
        showSavedHint={false}
      />,
    );

    expect(screen.getByText("report.txt")).toBeInTheDocument();
    expect(
      container.querySelector(".agents-composer__attachments-hint"),
    ).toBeNull();
    expect(
      screen.queryByText(
        "Attachments are saved but will not be sent with messages yet.",
      ),
    ).not.toBeInTheDocument();
  });
});

function createTestSkill(
  name: string,
  overrides: Partial<AgentSkillRecord> = {},
): AgentSkillRecord {
  return {
    name,
    path: `/repo/.agents/skills/${name}/SKILL.md`,
    agentType: "codex",
    scope: "project",
    projectId: 1,
    sourceRoot: "/repo/.agents/skills",
    description: `${name} skill description`,
    userInvocable: true,
    disableModelInvocation: false,
    overridesGlobal: false,
    ...overrides,
  };
}

function createTestSlashCommand(
  name: string,
  overrides: Partial<AgentSlashCommand> = {},
): AgentSlashCommand {
  return {
    name,
    description: `${name} command`,
    inputHint: null,
    source: "built_in",
    ...overrides,
  };
}

describe("AgentComposer 触发补全菜单与刷新集成", () => {
  it("省略 workspacePath 时默认传 null；传入 workspacePath 时精准透传给 Skill 与 Slash Command 查询", async () => {
    const { rerender } = render(
      <AgentComposer
        projectId={1}
        sessionId={10}
        agentType="codex"
        agentProfileId={7}
        turnStatus="idle"
        usage={null}
      />,
    );

    await waitFor(() => {
      expect(skillCommandMocks.listAgentSkills).toHaveBeenCalledWith({
        agentType: "codex",
        projectId: 1,
        workspacePath: null,
      });
    });
    expect(skillCommandMocks.listAgentSlashCommands).not.toHaveBeenCalled();

    const input = screen.getByRole("textbox", { name: "Message input" });
    fireEvent.change(input, {
      target: { value: "/", selectionStart: 1, selectionEnd: 1 },
    });

    await waitFor(() => {
      expect(skillCommandMocks.listAgentSlashCommands).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
        agentProfileId: 7,
        workspacePath: null,
      });
    });

    rerender(
      <AgentComposer
        projectId={1}
        sessionId={10}
        agentType="codex"
        agentProfileId={7}
        workspacePath="/repo/.worktrees/wt-1"
        turnStatus="idle"
        usage={null}
      />,
    );

    await waitFor(() => {
      expect(skillCommandMocks.listAgentSkills).toHaveBeenCalledWith({
        agentType: "codex",
        projectId: 1,
        workspacePath: "/repo/.worktrees/wt-1",
      });
      expect(skillCommandMocks.listAgentSlashCommands).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
        agentProfileId: 7,
        workspacePath: "/repo/.worktrees/wt-1",
      });
    });
  });

  it("门控隔离：isReadOnly={true} 时不请求 Skill/命令且输入触发词不打开菜单", async () => {
    render(
      <AgentComposer
        projectId={1}
        sessionId={10}
        agentType="codex"
        turnStatus="idle"
        usage={null}
        isReadOnly
      />,
    );

    await waitFor(() => {
      expect(listAgentModelsMock).toHaveBeenCalled();
    });

    const input = screen.getByRole("textbox", { name: "Message input" });
    expect(input).toBeDisabled();
    expect(skillCommandMocks.listAgentSkills).not.toHaveBeenCalled();
    expect(skillCommandMocks.listAgentSlashCommands).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("支持 $ Skill 刷新、Enter 选词插入不发消息，随后再 Enter 正常提交", async () => {
    skillCommandMocks.listAgentSkills
      .mockResolvedValueOnce({
        skills: [createTestSkill("tdd")],
        globalStatus: "ready",
        projectStatus: "ready",
        lastError: null,
      })
      .mockResolvedValueOnce({
        skills: [createTestSkill("tdd"), createTestSkill("review-pr")],
        globalStatus: "ready",
        projectStatus: "ready",
        lastError: null,
      });
    skillCommandMocks.refreshAgentSkills.mockResolvedValueOnce({
      changedCount: 1,
    });

    render(
      <AgentComposer
        projectId={1}
        sessionId={10}
        agentType="codex"
        workspacePath="/repo/.worktrees/wt-2"
        turnStatus="idle"
        usage={null}
      />,
    );

    const input = (await screen.findByPlaceholderText(
      "Type a message, $ for skills, / for native commands",
    )) as HTMLTextAreaElement;

    fireEvent.change(input, {
      target: { value: "please $", selectionStart: 8, selectionEnd: 8 },
    });

    await screen.findByRole("option", { name: /\$tdd/ });

    const refreshBtn = screen.getByRole("button", { name: "Refresh skills" });
    fireEvent.mouseDown(refreshBtn);
    fireEvent.click(refreshBtn);

    await waitFor(() => {
      expect(skillCommandMocks.refreshAgentSkills).toHaveBeenCalledWith({
        projectId: 1,
        workspacePath: "/repo/.worktrees/wt-2",
      });
      expect(
        screen.getByRole("option", { name: /\$review-pr/ }),
      ).toBeInTheDocument();
    });
    expect(sendAgentMessageMock).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(sendAgentMessageMock).not.toHaveBeenCalled();
    expect(input.value).toBe("please $tdd ");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(sendAgentMessageMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
        message: "please $tdd",
        attachments: [],
      });
    });
  });

  it("支持 / 原生命令 Tab 插入，且 IME 合成中不打开菜单也不触发发送", async () => {
    skillCommandMocks.listAgentSlashCommands.mockResolvedValue({
      commands: [createTestSlashCommand("review", { inputHint: "[target]" })],
      availability: "ready",
    });

    render(
      <AgentComposer
        projectId={1}
        sessionId={10}
        agentType="codex"
        turnStatus="idle"
        usage={null}
      />,
    );

    const input = screen.getByRole("textbox", {
      name: "Message input",
    }) as HTMLTextAreaElement;

    expect(skillCommandMocks.listAgentSlashCommands).not.toHaveBeenCalled();

    fireEvent.compositionStart(input);
    fireEvent.change(input, {
      target: { value: "/re", selectionStart: 3, selectionEnd: 3 },
    });
    expect(skillCommandMocks.listAgentSlashCommands).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(sendAgentMessageMock).not.toHaveBeenCalled();

    fireEvent.compositionEnd(input, {
      target: { value: "/re", selectionStart: 3, selectionEnd: 3 },
    });
    await waitFor(() => {
      expect(skillCommandMocks.listAgentSlashCommands).toHaveBeenCalled();
    });
    await screen.findByRole("option", { name: /\/review/ });

    fireEvent.keyDown(input, { key: "Tab" });
    expect(input.value).toBe("/review ");
    expect(sendAgentMessageMock).not.toHaveBeenCalled();
  });
});
