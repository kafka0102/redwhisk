import { act, render, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { invokeCommand } from "../../../shared/commands/command-client";
import type { AgentTeamRecord } from "../../../shared/commands/agent-team-commands";
import type {
  WorkflowDefinitionRecord,
  WorkflowNodeConfig,
} from "../../../shared/commands/workflow-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { StudioWorkflowsPanel } from "./studio-workflows-panel";
import { useStudioWorkflows } from "./use-studio-workflows";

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
    name: "步骤一",
    nodeType: "agent",
    enabled: true,
    optional: false,
    rejectToNodeId: null,
    maxReworks: 1,
    reportMode: "card",
    instruction: "",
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

function makeTeams(): AgentTeamRecord[] {
  return [
    {
      id: 1,
      name: "研发小队",
      description: "",
      isDefault: true,
      enableLeader: false,
      leaderMemberId: null,
      maxDispatchRounds: 6,
      members: [
        {
          id: 101,
          teamId: 1,
          name: "成员甲",
          abbr: "甲",
          avatarColor: "#2563eb",
          summary: "",
          agentProfileId: 10,
          defaultModel: null,
          toolPermission: "read_write",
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
}

describe("StudioWorkflows Hook 异步卸载与代际竞态防护", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("初始加载、reload、create、save、duplicate、setDefault 卸载与代际失效互不污染状态", async () => {
    let resolveList!: (val: { workflows: WorkflowDefinitionRecord[] }) => void;
    let rejectList!: (err: Error) => void;

    invokeCommandMock.mockResolvedValue(undefined);
    invokeCommandMock.mockImplementation(async (command) => {
      if (command === "list_workflow_definitions") {
        return new Promise((resolve) => {
          resolveList = resolve as typeof resolveList;
        });
      }
      return undefined;
    });
    const v1 = render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );
    v1.unmount();
    await act(async () => {
      resolveList({ workflows: [] });
    });

    invokeCommandMock.mockImplementation(async (command) => {
      if (command === "list_workflow_definitions") {
        return new Promise((_r, reject) => {
          rejectList = reject as typeof rejectList;
        });
      }
      return undefined;
    });
    const v2 = render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel />
      </I18nProvider>,
    );
    v2.unmount();
    await act(async () => {
      rejectList(new Error("unmounted load error"));
    });

    const teams = makeTeams();
    const emptyNodeWf: WorkflowDefinitionRecord = {
      id: 9,
      name: "空节点流",
      defaultTeamId: 1,
      templateKey: null,
      isDefault: false,
      nodes: [],
      boundProjectNames: [],
      createdAt: 1,
      updatedAt: 1,
    };

    let resolveReload!: (val: {
      workflows: WorkflowDefinitionRecord[];
    }) => void;
    let resolveCreate!: (val: WorkflowDefinitionRecord) => void;
    let resolveDup!: (val: WorkflowDefinitionRecord) => void;
    let resolveDefault!: (val: WorkflowDefinitionRecord) => void;
    let resolveSave!: (val: WorkflowDefinitionRecord) => void;
    let hangReload = false;

    invokeCommandMock.mockImplementation(async (command) => {
      switch (command) {
        case "list_workflow_definitions":
          if (hangReload) {
            return new Promise((resolve) => {
              resolveReload = resolve as typeof resolveReload;
            });
          }
          return { workflows: [emptyNodeWf] };
        case "list_workflow_templates":
          return { templates: [] };
        case "list_agent_teams":
          return { teams };
        case "list_agent_profiles":
          return { profiles: [] };
        case "create_workflow_from_template":
          return new Promise<WorkflowDefinitionRecord>((resolve) => {
            resolveCreate = resolve;
          });
        case "duplicate_workflow_definition":
          return new Promise<WorkflowDefinitionRecord>((resolve) => {
            resolveDup = resolve;
          });
        case "set_default_workflow_definition":
          return new Promise<WorkflowDefinitionRecord>((resolve) => {
            resolveDefault = resolve;
          });
        case "save_workflow_definition":
          return new Promise<WorkflowDefinitionRecord>((resolve) => {
            resolveSave = resolve;
          });
        default:
          return undefined;
      }
    });

    const emptyUi = render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel pendingTarget={{ workflowId: 9, nonce: 7 }} />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(emptyUi.getByRole("textbox", { name: "工作流名称" })).toHaveValue(
        "空节点流",
      );
    });
    emptyUi.unmount();

    const hook = renderHook(() =>
      useStudioWorkflows({ pendingTarget: { workflowId: 9, nonce: 7 } }),
    );
    await waitFor(() => expect(hook.result.current.draft?.id).toBe(9));
    hook.rerender();

    // duplicate / setDefault 期间 backToList 触发代际失效
    act(() => {
      void hook.result.current.duplicateWorkflow(9);
      void hook.result.current.setDefaultWorkflow(9);
      hook.result.current.backToList();
    });
    await act(async () => {
      resolveDup({ ...emptyNodeWf, id: 19 });
      resolveDefault({ ...emptyNodeWf, isDefault: true });
    });

    // 挂起 create / duplicate / setDefault / reload 后卸载（resolve 分支）
    hangReload = true;
    void hook.result.current.createWorkflow({
      templateKey: "blank",
      name: "",
      defaultTeamId: 1,
    });
    void hook.result.current.duplicateWorkflow(9);
    void hook.result.current.setDefaultWorkflow(9);
    void hook.result.current.reload();
    hook.unmount();
    await act(async () => {
      resolveCreate(emptyNodeWf);
      resolveDup({ ...emptyNodeWf, id: 29 });
      resolveDefault({ ...emptyNodeWf, isDefault: true });
      resolveReload({ workflows: [emptyNodeWf] });
    });

    // save 挂起后卸载 + save 返回替换后节点 id 回退
    hangReload = false;
    const wfWithNode: WorkflowDefinitionRecord = {
      ...emptyNodeWf,
      id: 10,
      nodes: [makeNode({ id: "old-id", name: "旧节点" })],
    };
    invokeCommandMock.mockImplementation(async (command) => {
      switch (command) {
        case "list_workflow_definitions":
          return { workflows: [wfWithNode] };
        case "list_workflow_templates":
          return { templates: [] };
        case "list_agent_teams":
          return { teams };
        case "list_agent_profiles":
          return { profiles: [] };
        case "save_workflow_definition":
          return new Promise<WorkflowDefinitionRecord>((resolve) => {
            resolveSave = resolve;
          });
        default:
          return undefined;
      }
    });

    // save 挂起期间 backToList 触发代际失效，不回写草稿与节点选中状态
    const hookSaveEpoch = renderHook(() => useStudioWorkflows());
    await waitFor(() =>
      expect(hookSaveEpoch.result.current.loadState).toBe("ready"),
    );
    act(() => hookSaveEpoch.result.current.openWorkflowDetail(10));
    act(() => {
      void hookSaveEpoch.result.current.saveCurrentWorkflow();
      hookSaveEpoch.result.current.backToList();
    });
    await act(async () => {
      resolveSave(wfWithNode);
    });
    expect(hookSaveEpoch.result.current.viewMode).toBe("list");
    expect(hookSaveEpoch.result.current.draft).toBeNull();
    hookSaveEpoch.unmount();

    const hookSave = renderHook(() => useStudioWorkflows());
    await waitFor(() =>
      expect(hookSave.result.current.loadState).toBe("ready"),
    );
    act(() => hookSave.result.current.openWorkflowDetail(10));
    act(() => {
      void hookSave.result.current.saveCurrentWorkflow();
    });
    hookSave.unmount();
    await act(async () => {
      resolveSave(wfWithNode);
    });

    // reload 挂起后卸载（reject 分支）与 save 返回新节点 id
    const hookFallback = renderHook(() => useStudioWorkflows());
    await waitFor(() =>
      expect(hookFallback.result.current.loadState).toBe("ready"),
    );
    act(() => hookFallback.result.current.openWorkflowDetail(10));
    act(() => {
      void hookFallback.result.current.saveCurrentWorkflow();
    });
    await act(async () => {
      resolveSave({
        ...wfWithNode,
        nodes: [makeNode({ id: "new-id", name: "新节点" })],
      });
    });
    expect(hookFallback.result.current.selectedNode?.id).toBe("new-id");

    invokeCommandMock.mockImplementation(async (command) => {
      if (command === "list_workflow_definitions") {
        return new Promise((_r, reject) => {
          rejectList = reject as typeof rejectList;
        });
      }
      return undefined;
    });
    void hookFallback.result.current.reload();
    hookFallback.unmount();
    await act(async () => {
      rejectList(new Error("late reload fail"));
    });
  });
});
