import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentProfileForm } from "./agent-profile-form";
import { I18nProvider } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";
import {
  detectCodexCommand,
  saveAgentProfile,
  testAgentCommand,
  type AgentProfileRecord,
} from "./settings-commands";
import {
  openShadcnSelect,
  selectShadcnOption,
} from "../../test/select-helpers";

vi.mock("./settings-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./settings-commands")>();
  return {
    ...actual,
    detectCodexCommand: vi.fn(),
    saveAgentProfile: vi.fn(),
    testAgentCommand: vi.fn(),
  };
});

vi.mock("../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const detectCodexCommandMock = vi.mocked(detectCodexCommand);
const saveAgentProfileMock = vi.mocked(saveAgentProfile);
const testAgentCommandMock = vi.mocked(testAgentCommand);
const toastSuccessMock = vi.mocked(toast.success);
const toastErrorMock = vi.mocked(toast.error);

function buildProfile(
  overrides: Partial<AgentProfileRecord> = {},
): AgentProfileRecord {
  return {
    id: 1,
    name: "Codex",
    agentType: "codex",
    command: "/usr/local/bin/codex",
    scope: "global",
    projectId: null,
    mode: "full-access",
    dangerous: true,
    defaultSkill: "",
    promptTemplate: "",
    del: 0,
    displayMode: "json",
    enabled: true,
    displayOrder: 1,
    ...overrides,
  };
}

function renderForm(props: Parameters<typeof AgentProfileForm>[0]) {
  return render(
    <I18nProvider fixedLocale="zh">
      <AgentProfileForm {...props} />
    </I18nProvider>,
  );
}

describe("AgentProfileForm", () => {
  beforeEach(() => {
    detectCodexCommandMock.mockReset();
    saveAgentProfileMock.mockReset();
    testAgentCommandMock.mockReset();
    toastSuccessMock.mockReset();
    toastErrorMock.mockReset();
    detectCodexCommandMock.mockResolvedValue({ command: "codex" });
    testAgentCommandMock.mockResolvedValue({ command: "codex" });
  });

  it("defaults a new profile to the scope with remaining capacity", () => {
    renderForm({
      mode: "create",
      scope: "global",
      projectId: 1,
      scopeProfileCounts: { global: 30, project: 29 },
      onCancel: () => {},
      onSaved: () => {},
    });

    expect(screen.getByRole("combobox", { name: "范围" })).toHaveValue("项目");
    expect(
      screen.queryByText("每个范围最多可保存 30 个智能体配置。"),
    ).not.toBeInTheDocument();
  });

  it("blocks creating another profile in a full scope", () => {
    renderForm({
      mode: "create",
      scope: "global",
      projectId: 1,
      scopeProfileCounts: { global: 30, project: 30 },
      onCancel: () => {},
      onSaved: () => {},
    });

    expect(
      screen.getByRole("alert", {
        name: "设置状态",
      }),
    ).toHaveTextContent("每个范围最多可保存 30 个智能体配置。");
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  });

  it("locks global scope and blocks creation when projectId is null and global scope is full", async () => {
    const user = userEvent.setup();
    renderForm({
      mode: "create",
      scope: "global",
      projectId: null,
      scopeProfileCounts: { global: 30, project: 0 },
      onCancel: () => {},
      onSaved: () => {},
    });

    expect(screen.getByRole("combobox", { name: "范围" })).toHaveValue("全局");
    expect(
      screen.getByRole("alert", {
        name: "设置状态",
      }),
    ).toHaveTextContent("每个范围最多可保存 30 个智能体配置。");

    await user.type(screen.getByLabelText("智能体配置名称"), "Overflow Agent");
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  });

  it("keeps editing a profile in its full scope available", () => {
    renderForm({
      mode: "edit",
      scope: "global",
      projectId: 1,
      profile: buildProfile(),
      scopeProfileCounts: { global: 30, project: 30 },
      onCancel: () => {},
      onSaved: () => {},
    });

    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled();
  });

  describe("agentType select", () => {
    it("renders exactly the five visible agentType options", async () => {
      const user = userEvent.setup();
      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      await openShadcnSelect(user, screen, "智能体类型");

      expect(
        (await screen.findAllByRole("option")).map(
          (option) => option.textContent,
        ),
      ).toEqual(["Codex", "Claude Code", "OpenCode", "Grok", "Antigravity"]);
    });
  });

  describe("displayMode field", () => {
    it("defaults to json and shows switch UI for codex", async () => {
      const user = userEvent.setup();
      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      // 切换控件可见 → trigger 存在
      const trigger = screen.getByRole("combobox", { name: "展示形式" });
      expect(trigger).toHaveTextContent("JSON");

      // 可切到 TUI
      await selectShadcnOption(user, screen, "展示形式", "TUI");
      expect(trigger).toHaveTextContent("TUI");
    });

    it("defaults to json and shows switch UI for opencode", async () => {
      const user = userEvent.setup();
      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      await selectShadcnOption(user, screen, "智能体类型", "OpenCode");

      const trigger = screen.getByRole("combobox", { name: "展示形式" });
      expect(trigger).toHaveTextContent("JSON");

      await selectShadcnOption(user, screen, "展示形式", "TUI");
      expect(trigger).toHaveTextContent("TUI");
    });

    it("defaults to json and shows switch UI for grok", async () => {
      const user = userEvent.setup();
      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      await selectShadcnOption(user, screen, "智能体类型", "Grok");

      const trigger = screen.getByRole("combobox", { name: "展示形式" });
      expect(trigger).toHaveTextContent("JSON");

      await selectShadcnOption(user, screen, "展示形式", "TUI");
      expect(trigger).toHaveTextContent("TUI");
    });

    it("defaults to json and shows switch UI for antigravity", async () => {
      const user = userEvent.setup();
      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      await selectShadcnOption(user, screen, "智能体类型", "Antigravity");

      const trigger = screen.getByRole("combobox", { name: "展示形式" });
      expect(trigger).toHaveTextContent("JSON");

      await selectShadcnOption(user, screen, "展示形式", "TUI");
      expect(trigger).toHaveTextContent("TUI");
    });

    it("preserves tui when switching codex→opencode→codex", async () => {
      const user = userEvent.setup();
      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      // 默认 codex/json，切到 tui
      await selectShadcnOption(user, screen, "展示形式", "TUI");
      // 列表收起后 trigger 显示 TUI
      expect(
        screen.getByRole("combobox", { name: "展示形式" }),
      ).toHaveTextContent("TUI");

      // 切到 opencode：保留 tui，仍可切换
      await selectShadcnOption(user, screen, "智能体类型", "OpenCode");
      expect(
        screen.getByRole("combobox", { name: "展示形式" }),
      ).toHaveTextContent("TUI");

      // 切回 codex → 仍可切，值仍为 tui
      await selectShadcnOption(user, screen, "智能体类型", "Codex");
      expect(
        screen.getByRole("combobox", { name: "展示形式" }),
      ).toHaveTextContent("TUI");
    });
  });

  describe("enabled field", () => {
    it("defaults to enabled Yes", () => {
      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      expect(
        screen.getByRole("combobox", { name: "是否启用" }),
      ).toHaveTextContent("是");
    });

    it("can be toggled to No", async () => {
      const user = userEvent.setup();
      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      await selectShadcnOption(user, screen, "是否启用", "否");
      expect(
        screen.getByRole("combobox", { name: "是否启用" }),
      ).toHaveTextContent("否");
    });
  });

  describe("name validation", () => {
    it("shows error and disables submit when name exceeds 20 chars", async () => {
      const user = userEvent.setup();
      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      const nameInput = screen.getByLabelText("智能体配置名称");
      // 21 字符超长
      await user.type(nameInput, "a".repeat(21));

      expect(
        screen.getByText("智能体名称不能超过 20 个字符。"),
      ).toBeInTheDocument();

      const submit = screen.getByRole("button", { name: "保存" });
      expect(submit).toBeDisabled();
    });

    it("accepts 20 char name and submits successfully", async () => {
      const user = userEvent.setup();
      saveAgentProfileMock.mockResolvedValue(buildProfile());

      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      const nameInput = screen.getByLabelText("智能体配置名称");
      await user.type(nameInput, "a".repeat(20));

      const commandInput = screen.getByLabelText("智能体命令");
      await user.type(commandInput, "codex");

      const submit = screen.getByRole("button", { name: "保存" });
      expect(submit).not.toBeDisabled();

      await user.click(submit);

      await waitFor(() => {
        expect(saveAgentProfileMock).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("edit mode prefill", () => {
    it("prefills displayMode and enabled from profile", () => {
      renderForm({
        mode: "edit",
        scope: "global",
        projectId: null,
        profile: buildProfile({
          agentType: "claude",
          displayMode: "tui",
          enabled: false,
        }),
        onCancel: () => {},
        onSaved: () => {},
      });

      expect(
        screen.getByRole("combobox", { name: "展示形式" }),
      ).toHaveTextContent("TUI");
      expect(
        screen.getByRole("combobox", { name: "是否启用" }),
      ).toHaveTextContent("否");
    });

    it("prefills switchable tui display for grok profile", () => {
      renderForm({
        mode: "edit",
        scope: "global",
        projectId: null,
        profile: buildProfile({
          agentType: "grok",
          displayMode: "tui",
        }),
        onCancel: () => {},
        onSaved: () => {},
      });

      expect(
        screen.getByRole("combobox", { name: "展示形式" }),
      ).toHaveTextContent("TUI");
    });
  });

  describe("submit payload", () => {
    it("passes form displayMode and enabled to saveAgentProfile", async () => {
      const user = userEvent.setup();
      saveAgentProfileMock.mockResolvedValue(buildProfile());

      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      await user.type(screen.getByLabelText("智能体配置名称"), "Codex");
      await user.type(screen.getByLabelText("智能体命令"), "codex");

      // 改 displayMode 为 tui、enabled 为否
      await selectShadcnOption(user, screen, "展示形式", "TUI");
      await selectShadcnOption(user, screen, "是否启用", "否");

      await user.click(screen.getByRole("button", { name: "保存" }));

      await waitFor(() => {
        expect(saveAgentProfileMock).toHaveBeenCalledWith(
          expect.objectContaining({
            displayMode: "tui",
            enabled: false,
          }),
        );
      });
    });

    it("passes default json + enabled form value for opencode", async () => {
      const user = userEvent.setup();
      saveAgentProfileMock.mockResolvedValue(
        buildProfile({ agentType: "opencode", displayMode: "json" }),
      );

      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      await user.type(screen.getByLabelText("智能体配置名称"), "OpenCode");
      await user.type(screen.getByLabelText("智能体命令"), "opencode");

      await selectShadcnOption(user, screen, "智能体类型", "OpenCode");

      await user.click(screen.getByRole("button", { name: "保存" }));

      await waitFor(() => {
        expect(saveAgentProfileMock).toHaveBeenCalledWith(
          expect.objectContaining({
            agentType: "opencode",
            displayMode: "json",
            enabled: true,
          }),
        );
      });
    });

    it("can save switched tui displayMode for opencode", async () => {
      const user = userEvent.setup();
      saveAgentProfileMock.mockResolvedValue(
        buildProfile({ agentType: "opencode", displayMode: "tui" }),
      );

      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      await user.type(screen.getByLabelText("智能体配置名称"), "OpenCode");
      await user.type(screen.getByLabelText("智能体命令"), "opencode");

      await selectShadcnOption(user, screen, "智能体类型", "OpenCode");
      await selectShadcnOption(user, screen, "展示形式", "TUI");

      await user.click(screen.getByRole("button", { name: "保存" }));

      await waitFor(() => {
        expect(saveAgentProfileMock).toHaveBeenCalledWith(
          expect.objectContaining({
            agentType: "opencode",
            displayMode: "tui",
            enabled: true,
          }),
        );
      });
    });

    it("can save switched tui displayMode for grok", async () => {
      const user = userEvent.setup();
      saveAgentProfileMock.mockResolvedValue(
        buildProfile({ agentType: "grok", displayMode: "tui" }),
      );

      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      await user.type(screen.getByLabelText("智能体配置名称"), "Grok");
      await user.type(screen.getByLabelText("智能体命令"), "grok");

      await selectShadcnOption(user, screen, "智能体类型", "Grok");
      // 默认 json；可切到 tui 并保存。
      await selectShadcnOption(user, screen, "展示形式", "TUI");

      await user.click(screen.getByRole("button", { name: "保存" }));

      await waitFor(() => {
        expect(saveAgentProfileMock).toHaveBeenCalledWith(
          expect.objectContaining({
            agentType: "grok",
            displayMode: "tui",
            enabled: true,
          }),
        );
      });
    });

    it("can save default json displayMode for antigravity", async () => {
      const user = userEvent.setup();
      saveAgentProfileMock.mockResolvedValue(
        buildProfile({
          agentType: "antigravity",
          command: "agy",
          displayMode: "json",
        }),
      );

      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      await user.type(screen.getByLabelText("智能体配置名称"), "Antigravity");
      const commandInput = await screen.findByLabelText("智能体命令");
      await user.clear(commandInput);
      await user.type(commandInput, "agy");

      await selectShadcnOption(user, screen, "智能体类型", "Antigravity");
      await user.click(screen.getByRole("button", { name: "保存" }));

      await waitFor(() => {
        expect(saveAgentProfileMock).toHaveBeenCalledWith(
          expect.objectContaining({
            agentType: "antigravity",
            command: "agy",
            displayMode: "json",
            enabled: true,
          }),
        );
      });
    });
  });

  it("keeps the scope field inside the scrollable body above the footer", () => {
    renderForm({
      mode: "edit",
      scope: "global",
      projectId: null,
      profile: buildProfile({ name: "OpenCode", agentType: "opencode" }),
      onCancel: () => {},
      onSaved: () => {},
    });

    const dialog = screen.getByRole("dialog", { name: "编辑智能体" });
    const body = dialog.querySelector(".agent-dialog__body");
    const footer = dialog.querySelector(".issue-dialog__footer");
    const scopeField = screen.getByRole("combobox", { name: "范围" });

    expect(body).not.toBeNull();
    expect(footer).not.toBeNull();
    expect(body).toContainElement(scopeField);
    expect(
      body!.compareDocumentPosition(footer!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("locks agent dialog body scroll contract so max-height cannot cover fields", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/shared/styles/settings.css"),
      "utf8",
    );
    const rule = css.match(/\.agent-dialog__body\s*\{[^}]+\}/)?.[0];
    expect(rule).toBeDefined();
    expect(rule).toMatch(/min-height:\s*0/);
    expect(rule).toMatch(/overflow-y:\s*auto/);
  });

  describe("command sync and identity verification", () => {
    it("updates command when switching agentType in create mode without calling detectCodexCommand", async () => {
      const user = userEvent.setup();
      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      const commandInput = screen.getByLabelText("智能体命令");
      expect(commandInput).toHaveValue("codex");
      expect(detectCodexCommandMock).not.toHaveBeenCalled();

      await selectShadcnOption(user, screen, "智能体类型", "Claude Code");
      expect(commandInput).toHaveValue("claude");

      await selectShadcnOption(user, screen, "智能体类型", "OpenCode");
      expect(commandInput).toHaveValue("opencode");

      await selectShadcnOption(user, screen, "智能体类型", "Grok");
      expect(commandInput).toHaveValue("grok");

      await selectShadcnOption(user, screen, "智能体类型", "Antigravity");
      expect(commandInput).toHaveValue("agy");
    });

    it("sends selected agentType to testAgentCommand and shows mismatch alert when command belongs to another agent", async () => {
      const user = userEvent.setup();
      testAgentCommandMock.mockRejectedValue({
        code: "AGENT_COMMAND_UNAVAILABLE",
        message: "Agent command is unavailable.",
        reason: "agentCommandTypeMismatch",
        details: [
          {
            "@type": "AgentCommandCheck",
            expectedAgentType: "opencode",
            detectedAgentType: "codex",
            versionOutput: "codex-cli 0.172.0",
          },
        ],
      });

      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      await selectShadcnOption(user, screen, "智能体类型", "OpenCode");
      const commandInput = screen.getByLabelText("智能体命令");
      await user.clear(commandInput);
      await user.type(commandInput, "codex");

      await user.click(screen.getByRole("button", { name: "测试" }));

      expect(testAgentCommandMock).toHaveBeenCalledWith({
        agentType: "opencode",
        command: "codex",
      });
      const alert = await screen.findByRole("alert", {
        name: "命令测试结果",
      });
      expect(alert).toHaveTextContent("OpenCode");
      expect(alert).toHaveTextContent("Codex");
      expect(alert).toHaveTextContent("codex-cli 0.172.0");
      expect(toastErrorMock).toHaveBeenCalledWith(
        expect.stringContaining("OpenCode"),
      );
      expect(toastErrorMock).toHaveBeenCalledWith(
        expect.stringContaining("Codex"),
      );
    });

    it("displays verified agent type and version output after test passes and clears feedback when editing", async () => {
      const user = userEvent.setup();
      testAgentCommandMock.mockResolvedValue({
        command: "/opt/bin/opencode",
        detectedAgentType: "opencode",
        versionOutput: "opencode v2.4.1",
      });

      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      await selectShadcnOption(user, screen, "智能体类型", "OpenCode");
      await user.click(screen.getByRole("button", { name: "测试" }));

      expect(testAgentCommandMock).toHaveBeenCalledWith({
        agentType: "opencode",
        command: "opencode",
      });

      const status = await screen.findByRole("status", {
        name: "命令测试结果",
      });
      expect(status).toHaveTextContent("OpenCode");
      expect(status).toHaveTextContent("opencode v2.4.1");
      expect(toastSuccessMock).toHaveBeenCalledWith(
        expect.stringContaining("OpenCode"),
      );
      expect(toastSuccessMock).toHaveBeenCalledWith(
        expect.stringContaining("opencode v2.4.1"),
      );

      await user.type(screen.getByLabelText("智能体命令"), " --auto");
      expect(
        screen.queryByRole("status", { name: "命令测试结果" }),
      ).not.toBeInTheDocument();
    });

    it("falls back to command name when versionOutput is omitted", async () => {
      const user = userEvent.setup();
      testAgentCommandMock.mockResolvedValue({
        command: "/opt/bin/opencode",
        detectedAgentType: "opencode",
      });

      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      await selectShadcnOption(user, screen, "智能体类型", "OpenCode");
      await user.click(screen.getByRole("button", { name: "测试" }));

      const status = await screen.findByRole("status", {
        name: "命令测试结果",
      });
      expect(status).toHaveTextContent("已验证为 OpenCode（opencode）");
      expect(toastSuccessMock).toHaveBeenCalledWith(
        "已验证为 OpenCode（opencode）",
      );
    });

    it("ignores stale in-flight test result after switching agentType", async () => {
      const user = userEvent.setup();
      let resolvePendingTest:
        | ((value: {
            command: string;
            detectedAgentType: "codex";
            versionOutput: string;
          }) => void)
        | undefined;
      testAgentCommandMock.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolvePendingTest = resolve;
          }),
      );

      renderForm({
        mode: "create",
        scope: "global",
        projectId: null,
        onCancel: () => {},
        onSaved: () => {},
      });

      await user.click(screen.getByRole("button", { name: "测试" }));
      await selectShadcnOption(user, screen, "智能体类型", "OpenCode");

      resolvePendingTest?.({
        command: "codex",
        detectedAgentType: "codex",
        versionOutput: "codex-cli 0.172.0",
      });

      await waitFor(() => {
        expect(screen.getByLabelText("智能体命令")).toHaveValue("opencode");
      });
      expect(
        screen.queryByRole("status", { name: "命令测试结果" }),
      ).not.toBeInTheDocument();
      expect(toastSuccessMock).not.toHaveBeenCalled();
    });

    it("updates command when switching agentType in edit mode", async () => {
      const user = userEvent.setup();
      renderForm({
        mode: "edit",
        scope: "global",
        projectId: null,
        profile: buildProfile({
          agentType: "codex",
          command: "codex",
        }),
        onCancel: () => {},
        onSaved: () => {},
      });

      const commandInput = screen.getByLabelText("智能体命令");
      expect(commandInput).toHaveValue("codex");

      await selectShadcnOption(user, screen, "智能体类型", "Antigravity");
      expect(commandInput).toHaveValue("agy");
    });
  });
});
