import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetAgentProfileModelsMemoryCacheForTests,
  writeCachedProfileModels,
} from "../../../shared/agent-models/agent-profile-models-cache-store";
import type { AgentTeamRecord } from "../../../shared/commands/agent-team-commands";
import { invokeCommand } from "../../../shared/commands/command-client";
import type { ListAgentModelsResult } from "../../../shared/commands/standalone-agent-session-commands";
import type {
  WorkflowDefinitionRecord,
  WorkflowNodeConfig,
} from "../../../shared/commands/workflow-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { StudioWorkflowsPanel } from "./studio-workflows-panel";

vi.mock("../../../shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

vi.mock("../../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const invokeCommandMock = vi.mocked(invokeCommand);

function makeNode(
  overrides: Partial<WorkflowNodeConfig> = {},
): WorkflowNodeConfig {
  return {
    id: "nd-1",
    name: "节点 1",
    nodeType: "agent",
    enabled: true,
    optional: false,
    rejectToNodeId: null,
    maxReworks: 1,
    reportMode: "card",
    instruction: "说明",
    teamMemberId: 101,
    modelOverride: null,
    requireConfirmAfter: false,
    command: "",
    timeoutSec: 300,
    approvalChecklist: "",
    subWorkflowId: null,
    ...overrides,
  };
}

function makeCachedModels(modelId: string): ListAgentModelsResult {
  return {
    models: [
      {
        modelId,
        isDefault: false,
        supportedReasoningEfforts: [],
      },
    ],
    isReadOnly: false,
    capabilities: {
      modelTypeLabel: "Model",
      canShowModel: true,
      supportsModelSwitching: true,
      supportsReasoningEffort: false,
      supportsModes: false,
      supportsTuiResume: false,
    },
  };
}

function setupWorkflowBackend(
  nodes: WorkflowNodeConfig[],
  handleListModels: (forceRefresh: boolean) => Promise<ListAgentModelsResult>,
) {
  const workflow: WorkflowDefinitionRecord = {
    id: 1,
    name: "四原语检查流",
    defaultTeamId: 1,
    templateKey: "fullstack",
    isDefault: true,
    nodes,
    boundProjectNames: [],
    createdAt: 1,
    updatedAt: 1,
  };
  const teams: AgentTeamRecord[] = [
    {
      id: 1,
      name: "默认研发小队",
      description: "",
      isDefault: true,
      enableLeader: false,
      leaderMemberId: null,
      maxDispatchRounds: 6,
      members: [
        {
          id: 101,
          teamId: 1,
          name: "架构师",
          abbr: "架",
          avatarColor: "#2563eb",
          summary: "",
          agentProfileId: 10,
          defaultModel: "claude-sonnet-4-6",
          toolPermission: "read_only",
          instructions: "",
          sortOrder: 0,
          requiredSkillIds: [],
          availableSkillIds: [],
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      createdAt: 1,
      updatedAt: 1,
    },
  ];

  invokeCommandMock.mockImplementation(async (command, args) => {
    switch (command) {
      case "list_workflow_definitions":
        return { workflows: [workflow] };
      case "list_workflow_templates":
        return { templates: [] };
      case "list_agent_teams":
        return { teams };
      case "list_agent_profiles":
        return {
          profiles: [
            {
              id: 10,
              name: "Claude Architect",
              agentType: "claude",
              command: "claude",
              scope: "global",
              projectId: null,
              mode: "default",
              dangerous: false,
              defaultSkill: "",
              promptTemplate: "",
              del: 0,
              displayMode: "json",
              enabled: true,
              displayOrder: 0,
            },
          ],
        };
      case "list_agent_profile_models": {
        const input = (args as { input?: { forceRefresh?: boolean } })?.input;
        return handleListModels(Boolean(input?.forceRefresh));
      }
      default:
        return undefined;
    }
  });
}

describe("StudioWorkflows 节点模型 SWR 持久化缓存与保旧回退", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("冷启动无缓存打开节点配置，自动加载模型失败时静默不报红", async () => {
    const user = userEvent.setup();
    setupWorkflowBackend(
      [makeNode({ id: "n-cold", name: "冷启动节点" })],
      async () => {
        throw new Error("wf cold models failed");
      },
    );

    render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看工作流 四原语检查流" }),
    );
    await user.click(screen.getByRole("combobox", { name: "模型覆盖" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "刷新模型" })).toBeEnabled();
    });
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "list_agent_profile_models",
      {
        input: { projectId: null, agentProfileId: 10, forceRefresh: false },
      },
    );
    expect(screen.queryByText(/wf cold models failed/)).toBeNull();
    expect(screen.queryByText(/模型加载失败/)).toBeNull();
    expect(screen.getByText("暂无可选模型")).toBeInTheDocument();
  });

  it("重启后复用持久化缓存立即展示旧模型且无加载占位，后台刷新失败静默保旧，主动刷新失败保旧显错", async () => {
    const user = userEvent.setup();
    writeCachedProfileModels(10, makeCachedModels("cached-wf-model"));
    resetAgentProfileModelsMemoryCacheForTests();

    let rejectBackground!: (reason: Error) => void;
    let rejectManual!: (reason: Error) => void;

    setupWorkflowBackend(
      [makeNode({ id: "n-swr", name: "缓存复用节点" })],
      (forceRefresh) => {
        if (!forceRefresh) {
          return new Promise((_resolve, reject) => {
            rejectBackground = reject;
          });
        }
        return new Promise((_resolve, reject) => {
          rejectManual = reject;
        });
      },
    );

    render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看工作流 四原语检查流" }),
    );
    await user.click(screen.getByRole("combobox", { name: "模型覆盖" }));

    // 后台刷新挂起期间，立即展示持久化缓存模型且不出现加载占位
    expect(
      screen.getByRole("option", { name: "cached-wf-model" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("正在加载模型...")).toBeNull();
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "list_agent_profile_models",
      {
        input: { projectId: null, agentProfileId: 10, forceRefresh: false },
      },
    );

    // 后台自动刷新失败：静默不报红，旧模型仍保留
    await act(async () => {
      rejectBackground(new Error("wf bg refresh failed"));
      await Promise.resolve();
    });
    expect(screen.queryByText(/wf bg refresh failed/)).toBeNull();
    expect(screen.queryByText(/模型加载失败/)).toBeNull();
    expect(
      screen.getByRole("option", { name: "cached-wf-model" }),
    ).toBeInTheDocument();

    // 主动点击「刷新模型」失败：保留旧模型并展示错误提示
    await user.click(screen.getByRole("button", { name: "刷新模型" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "list_agent_profile_models",
        {
          input: { projectId: null, agentProfileId: 10, forceRefresh: true },
        },
      );
    });
    await act(async () => {
      rejectManual(new Error("wf manual refresh failed"));
      await Promise.resolve();
    });
    expect(
      await screen.findByText("模型加载失败：wf manual refresh failed"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "cached-wf-model" }),
    ).toBeInTheDocument();
  });
});
