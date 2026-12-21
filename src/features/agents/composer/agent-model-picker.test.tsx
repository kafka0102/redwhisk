import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { AgentModelPicker } from "./agent-model-picker";
import {
  buildSessionPickerAgents,
  FALLBACK_AGENT_PROFILE_ID,
  inferAgentTypeFromLabel,
  type AgentModelPickerAgentOption,
  type AgentModelPickerModelOption,
} from "./agent-model-picker-types";

const SAMPLE_AGENTS: AgentModelPickerAgentOption[] = [
  { id: 20, name: "OpenCode", agentType: "opencode", displayOrder: 2 },
  { id: 10, name: "Codex CLI", agentType: "codex", displayOrder: 0 },
  { id: 15, name: "Claude Code", agentType: "claude", displayOrder: 1 },
];

const CODEX_MODELS: AgentModelPickerModelOption[] = [
  {
    modelId: "gpt-5.3-codex",
    displayName: "GPT-5.3 Codex",
    isDefault: true,
  },
  {
    modelId: "alias-grok",
    wireModel: "grok-4.7",
    displayName: "Grok Wire",
  },
];

const OPENCODE_MODELS: AgentModelPickerModelOption[] = [
  {
    modelId: "opencode/big-pickle",
    displayName: "Big Pickle",
    isDefault: true,
    costTier: "free",
  },
  {
    modelId: "openai/gpt-5",
    displayName: "GPT-5",
    costTier: "paid",
  },
];

describe("AgentModelPicker", () => {
  it("渲染触发器显示 Agent 图标、名称与优先 wireModel 的模型 ID，并按 displayOrder 排序左栏", async () => {
    const user = userEvent.setup();

    render(
      <AgentModelPicker
        mode="draft"
        agents={SAMPLE_AGENTS}
        selectedAgentId={10}
        selectedModelId="alias-grok"
        models={CODEX_MODELS}
        onSelect={vi.fn()}
      />,
    );

    const trigger = screen.getByRole("combobox", { name: "Select model" });
    expect(trigger).toHaveTextContent("Codex CLI");
    expect(trigger).toHaveTextContent("Grok Wire");
    expect(trigger).not.toHaveTextContent("alias-grok");
    expect(trigger).toHaveAttribute("title", "alias-grok");
    expect(trigger.querySelector("img")).not.toBeNull();

    await user.click(trigger);

    const agentGroup = screen.getByRole("group", { name: "Agents" });
    const agentButtons = within(agentGroup).getAllByRole("button");
    expect(agentButtons.map((btn) => btn.textContent?.trim())).toEqual([
      "Codex CLI",
      "Claude Code",
      "OpenCode",
    ]);

    // 确认无 costTier 时不渲染成本筛选胶囊，且未传 onRefresh 时不渲染刷新按钮，且不渲染底部提示。
    expect(screen.queryByRole("button", { name: "Free" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh models" })).toBeNull();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Switch agent and model freely for a new draft"),
    ).not.toBeInTheDocument();
  });

  it("Draft 态支持跨 Agent 切换目录、costTier 筛选、刷新按钮与自定义模型 ID 回车/点击选中", async () => {
    const user = userEvent.setup();
    const onActiveAgentChange = vi.fn();
    const onSelect = vi.fn();
    const onRefresh = vi.fn();

    const { rerender } = render(
      <AgentModelPicker
        mode="draft"
        agents={SAMPLE_AGENTS}
        activeAgentId={10}
        selectedAgentId={10}
        selectedModelId="gpt-5.3-codex"
        models={CODEX_MODELS}
        onActiveAgentChange={onActiveAgentChange}
        onSelect={onSelect}
        onRefresh={onRefresh}
      />,
    );

    await user.click(screen.getByRole("combobox", { name: "Select model" }));
    await user.click(screen.getByRole("button", { name: "OpenCode" }));
    expect(onActiveAgentChange).toHaveBeenCalledWith(20);

    // 模拟父组件受控切换右栏目录为 OpenCode 模型（含 costTier）。
    rerender(
      <AgentModelPicker
        mode="draft"
        agents={SAMPLE_AGENTS}
        activeAgentId={20}
        selectedAgentId={10}
        selectedModelId="gpt-5.3-codex"
        models={OPENCODE_MODELS}
        onActiveAgentChange={onActiveAgentChange}
        onSelect={onSelect}
        onRefresh={onRefresh}
      />,
    );

    // costTier 存在时显示 All / Free / Paid 筛选胶囊并生效，切回 All 恢复全部模型。
    const allFilter = screen.getByRole("button", { name: "All" });
    const freeFilter = screen.getByRole("button", { name: "Free" });
    const paidFilter = screen.getByRole("button", { name: "Paid" });
    expect(allFilter).toHaveAttribute("aria-pressed", "true");
    expect(freeFilter).toHaveAttribute("aria-pressed", "false");
    expect(paidFilter).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByRole("option", { name: /Big Pickle/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /GPT-5/ })).toBeInTheDocument();

    await user.click(freeFilter);
    expect(freeFilter).toHaveAttribute("aria-pressed", "true");
    expect(allFilter).toHaveAttribute("aria-pressed", "false");
    expect(paidFilter).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByRole("option", { name: /Big Pickle/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: /GPT-5/ }),
    ).not.toBeInTheDocument();

    await user.click(paidFilter);
    expect(paidFilter).toHaveAttribute("aria-pressed", "true");
    expect(allFilter).toHaveAttribute("aria-pressed", "false");
    expect(freeFilter).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("option", { name: /GPT-5/ })).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: /Big Pickle/ }),
    ).not.toBeInTheDocument();

    await user.click(allFilter);
    expect(allFilter).toHaveAttribute("aria-pressed", "true");
    expect(freeFilter).toHaveAttribute("aria-pressed", "false");
    expect(paidFilter).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByRole("option", { name: /Big Pickle/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /GPT-5/ })).toBeInTheDocument();

    // 点击刷新触发 onRefresh(activeAgentId)。
    await user.click(screen.getByRole("button", { name: "Refresh models" }));
    expect(onRefresh).toHaveBeenCalledWith(20);

    // 搜索不存在的模型 ID 出现自定义行，按 Enter 选中并关闭 Popover。
    const search = screen.getByRole("searchbox", { name: "Search models" });
    await user.type(search, "custom-x-1");
    expect(
      screen.getByRole("option", { name: /custom-x-1/ }),
    ).toHaveTextContent("Custom");

    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledWith(20, "custom-x-1");
    expect(
      screen.queryByRole("searchbox", { name: "Search models" }),
    ).not.toBeInTheDocument();
  });

  it("Draft 态省略 activeAgentId 时内部管理浏览态，点击自定义行选中并关闭", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();

    render(
      <AgentModelPicker
        mode="draft"
        agents={SAMPLE_AGENTS}
        selectedAgentId={10}
        selectedModelId="gpt-5.3-codex"
        models={CODEX_MODELS}
        onSelect={onSelect}
      />,
    );

    await user.click(screen.getByRole("combobox", { name: "Select model" }));
    await user.click(screen.getByRole("button", { name: "Claude Code" }));

    const search = screen.getByRole("searchbox", { name: "Search models" });
    await user.type(search, "claude-custom-9");
    await user.click(screen.getByRole("option", { name: /claude-custom-9/ }));
    expect(onSelect).toHaveBeenCalledWith(15, "claude-custom-9");
  });

  it("精确匹配已有 modelId 或 wireModel 时不显示自定义行，allowCustomInput=false 禁止自定义", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();

    const { rerender } = render(
      <AgentModelPicker
        mode="draft"
        agents={SAMPLE_AGENTS}
        selectedAgentId={10}
        selectedModelId="gpt-5.3-codex"
        models={CODEX_MODELS}
        onSelect={onSelect}
      />,
    );

    await user.click(screen.getByRole("combobox", { name: "Select model" }));
    const search = screen.getByRole("searchbox", { name: "Search models" });
    await user.type(search, "GROK-4.7");
    expect(screen.queryByText("Custom")).not.toBeInTheDocument();

    // 精确匹配已有 displayName 时同样不应出现自定义行。
    await user.clear(search);
    await user.type(search, "  grok wire  ");
    expect(screen.queryByText("Custom")).not.toBeInTheDocument();

    // 关闭自定义输入后，输入未知模型显示无匹配，按 Enter 不触发 onSelect。
    rerender(
      <AgentModelPicker
        mode="draft"
        agents={SAMPLE_AGENTS}
        selectedAgentId={10}
        selectedModelId="gpt-5.3-codex"
        models={CODEX_MODELS}
        allowCustomInput={false}
        onSelect={onSelect}
      />,
    );
    await user.clear(search);
    await user.type(search, "nonexistent-model{Enter}");
    expect(screen.queryByText("Custom")).not.toBeInTheDocument();
    expect(screen.getByText("No matching models")).toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("仅按 modelId 精确匹配时不显示自定义行，且缺省或 null displayName 的模型可安全搜索与去重", async () => {
    const user = userEvent.setup();
    const modelsWithoutDisplayName: AgentModelPickerModelOption[] = [
      {
        modelId: "no-display-omitted",
      },
      {
        modelId: "no-display-null",
        wireModel: "wire-null-display",
        displayName: null,
      },
      ...CODEX_MODELS,
    ];

    render(
      <AgentModelPicker
        mode="draft"
        agents={SAMPLE_AGENTS}
        selectedAgentId={10}
        selectedModelId="gpt-5.3-codex"
        models={modelsWithoutDisplayName}
        onSelect={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("combobox", { name: "Select model" }));
    const search = screen.getByRole("searchbox", { name: "Search models" });

    // 仅命中 idMatch（wireModel 与 displayName 均不相等）时不出自定义行。
    await user.type(search, "ALIAS-GROK");
    expect(screen.queryByText("Custom")).not.toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Grok Wire" }),
    ).toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "gpt-5.3-codex");
    expect(screen.queryByText("Custom")).not.toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "GPT-5.3 Codex" }),
    ).toBeInTheDocument();

    // displayName 省略或为 null 时搜索与精确匹配均不崩溃。
    await user.clear(search);
    await user.type(search, "no-display-omitted");
    expect(screen.queryByText("Custom")).not.toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "no-display-omitted" }),
    ).toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "no-display-null");
    expect(screen.queryByText("Custom")).not.toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "wire-null-display" }),
    ).toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "custom-after-null");
    expect(
      screen.getByRole("option", { name: /custom-after-null/ }),
    ).toHaveTextContent("Custom");
  });

  it("Session 态当前 Agent 可搜索切换模型，不同 Agent 标 aria-disabled 且带 Handoff 规划中提示", async () => {
    const user = userEvent.setup();
    const onActiveAgentChange = vi.fn();
    const onSelect = vi.fn();

    render(
      <AgentModelPicker
        mode="session"
        agents={SAMPLE_AGENTS}
        selectedAgentId={10}
        selectedModelId="gpt-5.3-codex"
        models={CODEX_MODELS}
        onActiveAgentChange={onActiveAgentChange}
        onSelect={onSelect}
      />,
    );

    await user.click(screen.getByRole("combobox", { name: "Select model" }));

    const currentAgentBtn = screen.getByRole("button", { name: "Codex CLI" });
    expect(currentAgentBtn).not.toHaveAttribute("aria-disabled", "true");
    expect(currentAgentBtn).toHaveAttribute("aria-current", "true");

    const lockedClaudeBtn = screen.getByRole("button", { name: "Claude Code" });
    expect(lockedClaudeBtn).toHaveAttribute("aria-disabled", "true");
    expect(lockedClaudeBtn).toHaveAttribute(
      "title",
      "Cross-agent handoff is planned; switch models within the current agent",
    );

    await user.click(lockedClaudeBtn);
    expect(onActiveAgentChange).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();

    // 通过 displayName 搜索过滤并选择同 Agent 下的另一模型，选项附实际 ID tooltip 且回调传 modelId。
    const search = screen.getByRole("searchbox", { name: "Search models" });
    await user.type(search, "Grok Wire");
    const grokOption = screen.getByRole("option", { name: "Grok Wire" });
    expect(grokOption).toHaveAttribute("title", "alias-grok");
    await user.click(grokOption);
    expect(onSelect).toHaveBeenCalledWith(10, "alias-grok");
  });

  it("支持加载中、错误提示、空态、disabled 与中文双语文案渲染", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <AgentModelPicker
          mode="session"
          agents={SAMPLE_AGENTS}
          selectedAgentId={20}
          selectedModelId={null}
          models={[]}
          isLoading
          onSelect={onSelect}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("combobox", { name: "选择模型" }));
    expect(screen.getByText("正在加载模型...")).toBeInTheDocument();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(
      screen.queryByText(
        "当前会话仅支持切换同智能体模型（跨智能体 Handoff 规划中）",
      ),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <AgentModelPicker
          mode="session"
          agents={SAMPLE_AGENTS}
          selectedAgentId={20}
          selectedModelId={null}
          models={[]}
          isLoading={false}
          errorMessage="网络超时"
          onSelect={onSelect}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("模型加载失败：网络超时")).toBeInTheDocument();
    expect(screen.getByText("暂无可选模型")).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <AgentModelPicker
          mode="session"
          agents={SAMPLE_AGENTS}
          selectedAgentId={20}
          selectedModelId="opencode/big-pickle"
          models={OPENCODE_MODELS}
          disabled
          onSelect={onSelect}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("combobox", { name: "选择模型" })).toBeDisabled();
  });

  it("isReadOnly=true 时保留查看但禁用模型项并禁止自定义输入", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();

    render(
      <AgentModelPicker
        mode="draft"
        agents={SAMPLE_AGENTS}
        selectedAgentId={10}
        selectedModelId="gpt-5.3-codex"
        models={CODEX_MODELS}
        isReadOnly
        onSelect={onSelect}
      />,
    );

    await user.click(screen.getByRole("combobox", { name: "Select model" }));
    const option = screen.getByRole("option", { name: "Grok Wire" });
    expect(option).toBeDisabled();
    await user.click(option);
    expect(onSelect).not.toHaveBeenCalled();

    const search = screen.getByRole("searchbox", { name: "Search models" });
    await user.type(search, "custom-blocked{Enter}");
    expect(screen.queryByText("Custom")).not.toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("Draft 态浏览其他 Agent 目录时触发器不因同 modelId 的其他 wireModel 发生跳变", () => {
    const otherAgentModels: AgentModelPickerModelOption[] = [
      {
        modelId: "alias-grok",
        wireModel: "opencode-other-wire",
        displayName: "OpenCode Same ID",
      },
      ...OPENCODE_MODELS,
    ];

    const { rerender } = render(
      <AgentModelPicker
        mode="draft"
        agents={SAMPLE_AGENTS}
        activeAgentId={10}
        selectedAgentId={10}
        selectedModelId="alias-grok"
        models={CODEX_MODELS}
        onSelect={vi.fn()}
      />,
    );

    const trigger = screen.getByRole("combobox", { name: "Select model" });
    expect(trigger).toHaveTextContent("Codex CLI");
    expect(trigger).toHaveTextContent("Grok Wire");
    expect(trigger).toHaveAttribute("title", "alias-grok");

    rerender(
      <AgentModelPicker
        mode="draft"
        agents={SAMPLE_AGENTS}
        activeAgentId={20}
        selectedAgentId={10}
        selectedModelId="alias-grok"
        models={otherAgentModels}
        onSelect={vi.fn()}
      />,
    );

    expect(trigger).toHaveTextContent("Codex CLI");
    expect(trigger).toHaveTextContent("alias-grok");
    expect(trigger).not.toHaveAttribute("title");
    expect(trigger).not.toHaveTextContent("opencode-other-wire");
    expect(trigger).not.toHaveTextContent("OpenCode Same ID");
  });
});

describe("buildSessionPickerAgents", () => {
  it("省略 agentProfileId 时按 agentType 或 inferAgentTypeFromLabel(fallbackLabel) 匹配已有 Profile", () => {
    const byExplicitType = buildSessionPickerAgents({
      agentProfiles: SAMPLE_AGENTS,
      agentType: "claude",
    });
    expect(byExplicitType.currentAgentId).toBe(15);
    expect(byExplicitType.agents.map((agent) => agent.id)).toEqual([
      10, 15, 20,
    ]);

    const byFallbackLabel = buildSessionPickerAgents({
      agentProfiles: SAMPLE_AGENTS,
      fallbackLabel: "OpenCode",
    });
    expect(byFallbackLabel.currentAgentId).toBe(20);
    expect(byFallbackLabel.agents.map((agent) => agent.id)).toEqual([
      10, 15, 20,
    ]);

    expect(inferAgentTypeFromLabel("Claude Code")).toBe("claude");
    expect(inferAgentTypeFromLabel("DeepSeek Harness")).toBe("deepseek");
    expect(inferAgentTypeFromLabel("Unknown Provider")).toBe("codex");
    expect(inferAgentTypeFromLabel(null)).toBe("codex");
  });

  it("当前 Profile 不在启用列表（按 ID 或类型均未命中）时兜底补项并置于当前选中", () => {
    const missingById = buildSessionPickerAgents({
      agentProfiles: SAMPLE_AGENTS,
      agentProfileId: 999,
      agentProfileName: "Disabled Grok",
      agentType: "grok",
    });
    expect(missingById.currentAgentId).toBe(999);
    expect(missingById.agents[0]).toEqual({
      id: 999,
      name: "Disabled Grok",
      agentType: "grok",
      displayOrder: -1,
    });
    expect(missingById.agents.slice(1).map((agent) => agent.id)).toEqual([
      10, 15, 20,
    ]);

    const missingByType = buildSessionPickerAgents({
      agentProfiles: SAMPLE_AGENTS,
      agentType: "grok",
    });
    expect(missingByType.currentAgentId).toBe(FALLBACK_AGENT_PROFILE_ID);
    expect(missingByType.agents[0]).toEqual({
      id: FALLBACK_AGENT_PROFILE_ID,
      name: "Grok",
      agentType: "grok",
      displayOrder: -1,
    });
    expect(missingByType.agents.slice(1).map((agent) => agent.id)).toEqual([
      10, 15, 20,
    ]);
  });

  it("省略 agentProfileName 时依次回退 formatAgentTypeLabel(agentType)、fallbackLabel 与默认类型文案", () => {
    const fromAgentType = buildSessionPickerAgents({
      agentProfileId: 88,
      agentType: "opencode",
      fallbackLabel: "Ignored Label",
    });
    expect(fromAgentType).toEqual({
      currentAgentId: 88,
      agents: [
        {
          id: 88,
          name: "OpenCode",
          agentType: "opencode",
          displayOrder: 0,
        },
      ],
    });

    const fromFallbackLabel = buildSessionPickerAgents({
      fallbackLabel: "Custom Gateway",
    });
    expect(fromFallbackLabel).toEqual({
      currentAgentId: FALLBACK_AGENT_PROFILE_ID,
      agents: [
        {
          id: FALLBACK_AGENT_PROFILE_ID,
          name: "Custom Gateway",
          agentType: "codex",
          displayOrder: 0,
        },
      ],
    });

    const allOmitted = buildSessionPickerAgents({});
    expect(allOmitted).toEqual({
      currentAgentId: FALLBACK_AGENT_PROFILE_ID,
      agents: [
        {
          id: FALLBACK_AGENT_PROFILE_ID,
          name: "Codex",
          agentType: "codex",
          displayOrder: 0,
        },
      ],
    });
  });
});

describe("AgentModelPicker AC-2 & AC-3", () => {
  it("AC-2: 未传 activeAgentId 时切换左栏 Agent 后未选模型直接关闭，重开应重新定位到已选中的 Agent", async () => {
    const user = userEvent.setup();

    render(
      <I18nProvider fixedLocale="en">
        <AgentModelPicker
          mode="draft"
          agents={SAMPLE_AGENTS}
          selectedAgentId={10}
          selectedModelId="gpt-5.3-codex"
          models={CODEX_MODELS}
          onSelect={vi.fn()}
        />
      </I18nProvider>,
    );

    const trigger = screen.getByRole("combobox", { name: "Select model" });
    await user.click(trigger);

    const agentGroup = screen.getByRole("group", { name: "Agents" });
    const codexBtn = within(agentGroup).getByRole("button", {
      name: "Codex CLI",
    });
    const openCodeBtn = within(agentGroup).getByRole("button", {
      name: "OpenCode",
    });
    expect(codexBtn).toHaveAttribute("aria-current", "true");
    expect(
      codexBtn.querySelector(".agent-model-picker__active-dot"),
    ).not.toBeNull();
    expect(openCodeBtn).not.toHaveAttribute("aria-current", "true");

    await user.click(openCodeBtn);
    expect(openCodeBtn).toHaveAttribute("aria-current", "true");
    expect(codexBtn).not.toHaveAttribute("aria-current", "true");

    await user.keyboard("{Escape}");
    await user.click(trigger);

    const reopenedGroup = screen.getByRole("group", { name: "Agents" });
    const reopenedCodexBtn = within(reopenedGroup).getByRole("button", {
      name: "Codex CLI",
    });
    const reopenedOpenCodeBtn = within(reopenedGroup).getByRole("button", {
      name: "OpenCode",
    });
    expect(reopenedCodexBtn).toHaveAttribute("aria-current", "true");
    expect(
      reopenedCodexBtn.querySelector(".agent-model-picker__active-dot"),
    ).not.toBeNull();
    expect(reopenedOpenCodeBtn).not.toHaveAttribute("aria-current", "true");
  });

  it("AC-2 隔离反例: 未传 activeAgentId 且关闭期间 selectedAgentId prop 变更，重开时定位到最新 selectedAgentId", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();

    const { rerender } = render(
      <I18nProvider fixedLocale="en">
        <AgentModelPicker
          mode="draft"
          agents={SAMPLE_AGENTS}
          selectedAgentId={10}
          selectedModelId="gpt-5.3-codex"
          models={CODEX_MODELS}
          onSelect={onSelect}
        />
      </I18nProvider>,
    );

    const trigger = screen.getByRole("combobox", { name: "Select model" });
    await user.click(trigger);
    await user.keyboard("{Escape}");

    rerender(
      <I18nProvider fixedLocale="en">
        <AgentModelPicker
          mode="draft"
          agents={SAMPLE_AGENTS}
          selectedAgentId={20}
          selectedModelId="opencode/big-pickle"
          models={OPENCODE_MODELS}
          onSelect={onSelect}
        />
      </I18nProvider>,
    );

    await user.click(trigger);
    const reopenedGroup = screen.getByRole("group", { name: "Agents" });
    const openCodeBtn = within(reopenedGroup).getByRole("button", {
      name: "OpenCode",
    });
    expect(openCodeBtn).toHaveAttribute("aria-current", "true");
    expect(
      openCodeBtn.querySelector(".agent-model-picker__active-dot"),
    ).not.toBeNull();
  });

  it("AC-3: mode='draft' 与 mode='session' 均不再渲染底部 footer 提示节点与文案", async () => {
    const user = userEvent.setup();

    const draftView = render(
      <I18nProvider fixedLocale="en">
        <AgentModelPicker
          mode="draft"
          agents={SAMPLE_AGENTS}
          selectedAgentId={10}
          selectedModelId="gpt-5.3-codex"
          models={CODEX_MODELS}
          onSelect={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("combobox", { name: "Select model" }));
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Switch agent and model freely for a new draft"),
    ).not.toBeInTheDocument();
    draftView.unmount();

    render(
      <I18nProvider fixedLocale="en">
        <AgentModelPicker
          mode="session"
          agents={SAMPLE_AGENTS}
          selectedAgentId={10}
          selectedModelId="gpt-5.3-codex"
          models={CODEX_MODELS}
          onSelect={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("combobox", { name: "Select model" }));
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });
});
