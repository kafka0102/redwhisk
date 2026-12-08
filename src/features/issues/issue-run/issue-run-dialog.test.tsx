import type { ComponentProps } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getLastUsedAgentLaunch } from "../../../shared/commands/agent-launch-preference-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { openShadcnSelect } from "../../../test/select-helpers";
import {
  getIssueWorktreeStatus,
  getProjectGitBranches,
  startAgentSession,
} from "../issue-commands";
import { getIssueDetail } from "../issue-detail/issue-detail-commands";
import { IssueRunDialog } from "./issue-run-dialog";

const {
  listAgentProfilesMock,
  listSavedAgentSkillsMock,
  listAgentSessionsMock,
  resumeAgentSessionMock,
  listAgentProfileModelsMock,
} = vi.hoisted(() => ({
  listAgentProfilesMock: vi.fn(),
  listSavedAgentSkillsMock: vi.fn(),
  listAgentSessionsMock: vi.fn(),
  resumeAgentSessionMock: vi.fn(),
  listAgentProfileModelsMock: vi.fn(),
}));

vi.mock("../../../shared/commands/agent-launch-preference-commands", () => ({
  getLastUsedAgentLaunch: vi.fn(),
}));

vi.mock("../issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../issue-commands")>();
  return {
    ...actual,
    getIssueWorktreeStatus: vi.fn(),
    getProjectGitBranches: vi.fn(),
    startAgentSession: vi.fn(),
  };
});

vi.mock("../issue-detail/issue-detail-commands", () => ({
  getIssueDetail: vi.fn(),
}));

vi.mock("../../settings/settings-commands", () => ({
  listAgentProfiles: listAgentProfilesMock,
  listSavedAgentSkills: listSavedAgentSkillsMock,
}));

vi.mock("../../agents/agent-session-commands", () => ({
  listAgentSessions: listAgentSessionsMock,
  resumeAgentSession: resumeAgentSessionMock,
  listAgentProfileModels: listAgentProfileModelsMock,
}));

const getLastUsedLaunchMock = vi.mocked(getLastUsedAgentLaunch);
const getBranchesMock = vi.mocked(getProjectGitBranches);
const getWorktreeStatusMock = vi.mocked(getIssueWorktreeStatus);
const startAgentSessionMock = vi.mocked(startAgentSession);
const getIssueDetailMock = vi.mocked(getIssueDetail);

const CODEX_PROFILE = {
  id: 101,
  name: "Codex",
  agentType: "codex" as const,
  scope: "project" as const,
  projectId: 1,
  displayMode: "json" as const,
  command: "codex",
  mode: "",
  dangerous: false,
  defaultSkill: "",
  promptTemplate: "",
  del: 0,
  enabled: true,
  displayOrder: 0,
};

const OPENCODE_PROFILE = {
  id: 102,
  name: "OpenCode",
  agentType: "opencode" as const,
  scope: "global" as const,
  projectId: null,
  displayMode: "tui" as const,
  command: "opencode",
  mode: "",
  dangerous: false,
  defaultSkill: "",
  promptTemplate: "",
  del: 0,
  enabled: true,
  displayOrder: 1,
};

const CLAUDE_PROFILE = {
  id: 103,
  name: "Claude",
  agentType: "claude" as const,
  scope: "global" as const,
  projectId: null,
  displayMode: "json" as const,
  command: "claude",
  mode: "",
  dangerous: false,
  defaultSkill: "",
  promptTemplate: "",
  del: 0,
  enabled: true,
  displayOrder: 2,
};

const BASE_ISSUE: ComponentProps<typeof IssueRunDialog>["issue"] = {
  id: 11,
  number: 7,
  title: "Remember launch",
  description: "Ensure IssueRunDialog applies global launch preference",
  status: "backlog",
  linkedSessionId: null,
  linkedSessionAgentProfileId: null,
  labels: [],
  attachments: [],
};

function makeModelsResult(
  models: Array<{ modelId: string; isDefault?: boolean }>,
) {
  return {
    models: models.map((item) => ({
      modelId: item.modelId,
      isDefault: item.isDefault ?? false,
      supportedReasoningEfforts: [],
    })),
    isReadOnly: false,
    capabilities: {
      modelTypeLabel: "Model",
      canShowModel: true,
      supportsModelSwitching: true,
      supportsReasoningEffort: true,
      supportsModes: true,
      supportsTuiResume: true,
    },
  };
}

describe("IssueRunDialog AC-8", () => {
  beforeEach(() => {
    getLastUsedLaunchMock.mockReset();
    getBranchesMock.mockReset();
    getWorktreeStatusMock.mockReset();
    startAgentSessionMock.mockReset();
    getIssueDetailMock.mockReset();
    listAgentProfilesMock.mockReset();
    listSavedAgentSkillsMock.mockReset();
    listAgentSessionsMock.mockReset();
    resumeAgentSessionMock.mockReset();
    listAgentProfileModelsMock.mockReset();

    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: null,
      modelId: null,
    });
    listAgentProfilesMock.mockImplementation(
      async ({ scope }: { scope: "project" | "global" }) => ({
        profiles:
          scope === "project"
            ? [CODEX_PROFILE]
            : [OPENCODE_PROFILE, CLAUDE_PROFILE],
      }),
    );
    listSavedAgentSkillsMock.mockResolvedValue({ skills: [] });
    listAgentSessionsMock.mockResolvedValue({ sessions: [] });
    getBranchesMock.mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main", "develop"],
    });
    getWorktreeStatusMock.mockResolvedValue({
      exists: false,
      canDelete: false,
      workspacePath: null,
      workspaceBranch: null,
    });
    getIssueDetailMock.mockRejectedValue(new Error("no detail"));
    listAgentProfileModelsMock.mockImplementation(
      async ({ agentProfileId }: { agentProfileId: number }) => {
        if (agentProfileId === OPENCODE_PROFILE.id) {
          return makeModelsResult([
            { modelId: "opencode-default", isDefault: true },
            { modelId: "opencode-paid", isDefault: false },
          ]);
        }
        return makeModelsResult([
          { modelId: "codex-default", isDefault: true },
          { modelId: "codex-alt", isDefault: false },
        ]);
      },
    );
    startAgentSessionMock.mockResolvedValue({
      issueId: BASE_ISSUE.id,
      sessionId: 901,
    });
  });

  it("prioritizes global rememberedLaunch over recent issue session, and submits remembered model without UI change", async () => {
    const user = userEvent.setup();
    listAgentSessionsMock.mockResolvedValue({
      sessions: [
        {
          sessionId: 50,
          issueId: 9,
          agentProfileId: CODEX_PROFILE.id,
          workspaceMode: "worktree",
          startedAt: 5000,
          lastActiveAt: 5000,
          closedAt: 6000,
        },
      ],
    });
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_PROFILE.id,
      modelId: "opencode-paid",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={BASE_ISSUE}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "运行 Issue #7" });
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "智能体配置" }),
      ).toHaveTextContent("OpenCode");
      expect(
        within(dialog).getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("opencode-paid");
    });

    expect(
      within(dialog).getByRole("status", { name: "运行状态" }),
    ).toBeEmptyDOMElement();

    await user.click(within(dialog).getByRole("button", { name: "开始" }));

    await waitFor(() => {
      expect(startAgentSessionMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 1,
          issueId: BASE_ISSUE.id,
          agentProfileId: OPENCODE_PROFILE.id,
          model: "opencode-paid",
        }),
      );
    });
  });

  it("falls back to recent issue session when remembered agent is unavailable, and falls back silently when model is missing", async () => {
    const user = userEvent.setup();
    listAgentSessionsMock.mockResolvedValue({
      sessions: [
        {
          sessionId: 40,
          issueId: 8,
          agentProfileId: CODEX_PROFILE.id,
          workspaceMode: "current_branch",
          startedAt: 4000,
          closedAt: null,
        },
        {
          sessionId: 50,
          issueId: 9,
          agentProfileId: CLAUDE_PROFILE.id,
          workspaceMode: "worktree",
          startedAt: 5000,
          lastActiveAt: 7000,
          closedAt: null,
        },
        {
          sessionId: 51,
          issueId: 10,
          agentProfileId: OPENCODE_PROFILE.id,
          workspaceMode: "worktree",
          startedAt: 5000,
          lastActiveAt: 7000,
          closedAt: null,
        },
      ],
    });
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: 999,
      modelId: "opencode-paid",
    });

    const { unmount } = render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={BASE_ISSUE}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "运行 Issue #7" });
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "智能体配置" }),
      ).toHaveTextContent("OpenCode");
      expect(
        within(dialog).getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("opencode-default");
    });

    unmount();

    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_PROFILE.id,
      modelId: "deleted-model",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={BASE_ISSUE}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const nextDialog = await screen.findByRole("dialog", {
      name: "运行 Issue #7",
    });
    await waitFor(() => {
      expect(
        within(nextDialog).getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("opencode-default");
    });
    expect(
      within(nextDialog).getByRole("status", { name: "运行状态" }),
    ).toBeEmptyDOMElement();

    await user.click(within(nextDialog).getByRole("button", { name: "开始" }));

    await waitFor(() => {
      expect(startAgentSessionMock).toHaveBeenCalledTimes(1);
    });
    expect(startAgentSessionMock.mock.calls[0]?.[0]?.model).toBeUndefined();
  });

  it("keeps completed issue locked to linkedSessionAgentProfileId despite rememberedLaunch", async () => {
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_PROFILE.id,
      modelId: "opencode-paid",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={{
            ...BASE_ISSUE,
            status: "completed",
            linkedSessionId: 88,
            linkedSessionAgentProfileId: CODEX_PROFILE.id,
          }}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "运行 Issue #7" });
    await waitFor(() => {
      const agentSelect = within(dialog).getByRole("combobox", {
        name: "智能体配置",
      });
      expect(agentSelect).toHaveTextContent("Codex");
      expect(agentSelect).toBeDisabled();
    });
  });

  it("clears shouldSubmitModel when switching agent and does not re-apply remembered model when switching back", async () => {
    const user = userEvent.setup();
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_PROFILE.id,
      modelId: "opencode-paid",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={BASE_ISSUE}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "运行 Issue #7" });
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("opencode-paid");
    });

    await openShadcnSelect(user, within(dialog), "智能体配置");
    await user.click(await screen.findByRole("option", { name: /Codex/ }));

    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("codex-default");
    });

    await openShadcnSelect(user, within(dialog), "智能体配置");
    await user.click(await screen.findByRole("option", { name: /OpenCode/ }));

    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("opencode-default");
    });

    await user.click(within(dialog).getByRole("button", { name: "开始" }));

    await waitFor(() => {
      expect(startAgentSessionMock).toHaveBeenCalledTimes(1);
    });
    expect(startAgentSessionMock.mock.calls[0]?.[0]?.model).toBeUndefined();
  });

  it("degrades silently when getLastUsedAgentLaunch rejects", async () => {
    getLastUsedLaunchMock.mockRejectedValue(new Error("read failed"));

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={BASE_ISSUE}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "运行 Issue #7" });
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "智能体配置" }),
      ).toHaveTextContent("Codex");
      expect(
        within(dialog).getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("codex-default");
    });
    expect(
      within(dialog).getByRole("status", { name: "运行状态" }),
    ).toBeEmptyDOMElement();
  });

  it("handles empty visible profiles gracefully without throwing", async () => {
    listAgentProfilesMock.mockResolvedValue({ profiles: [] });
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_PROFILE.id,
      modelId: "opencode-paid",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueRunDialog
          issue={BASE_ISSUE}
          projectId={1}
          onClose={vi.fn()}
          onStarted={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "运行 Issue #7" });
    await waitFor(() => {
      expect(
        within(dialog).getByRole("status", { name: "运行状态" }),
      ).toHaveTextContent("未找到可用于当前智能体类型的智能体配置。");
    });
    expect(within(dialog).getByRole("button", { name: "开始" })).toBeDisabled();
  });
});
