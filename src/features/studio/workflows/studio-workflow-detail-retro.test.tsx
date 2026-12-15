import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentTeamRecord } from "../../../shared/commands/agent-team-commands";
import { listProjects } from "../../../shared/commands/project-management-commands";
import type { WorkflowNodeConfig } from "../../../shared/commands/workflow-commands";
import { listRetroReports } from "../../../shared/commands/workflow-eval-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { StudioWorkflowDetail } from "./studio-workflow-detail";
import type { WorkflowDraft } from "./workflow-draft-utils";

vi.mock("../../../shared/commands/workflow-eval-commands", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../shared/commands/workflow-eval-commands")
    >();
  return {
    ...actual,
    listRetroReports: vi.fn(),
    generateRetroReport: vi.fn(),
    launchRetroDeepDiveSession: vi.fn(),
  };
});

vi.mock(
  "../../../shared/commands/project-management-commands",
  async (orig) => {
    const actual =
      await orig<
        typeof import("../../../shared/commands/project-management-commands")
      >();
    return {
      ...actual,
      listProjects: vi.fn(),
    };
  },
);

const listRetroReportsMock = vi.mocked(listRetroReports);
const listProjectsMock = vi.mocked(listProjects);

function makeStudioDraft(): WorkflowDraft {
  const node: WorkflowNodeConfig = {
    id: "nd-1",
    name: "实现节点",
    nodeType: "agent",
    enabled: true,
    optional: false,
    rejectToNodeId: null,
    maxReworks: 1,
    reportMode: "comment",
    instruction: "完成改动",
    teamMemberId: 11,
    modelOverride: null,
    requireConfirmAfter: false,
    command: "",
    timeoutSec: 300,
    approvalChecklist: "",
    subWorkflowId: null,
  };
  return {
    id: 5,
    name: "标准交付流",
    templateKey: null,
    defaultTeamId: 1,
    isDefault: false,
    nodes: [node],
  };
}

function makeTeam(): AgentTeamRecord {
  return {
    id: 1,
    name: "后端小队",
    description: "",
    isDefault: true,
    enableLeader: true,
    leaderMemberId: 11,
    maxDispatchRounds: 6,
    members: [],
    createdAt: 1,
    updatedAt: 1,
  };
}

function wrapI18n(ui: React.ReactElement) {
  return render(<I18nProvider fixedLocale="zh">{ui}</I18nProvider>);
}

beforeEach(() => {
  listRetroReportsMock.mockReset().mockResolvedValue({ reports: [] });
  listProjectsMock.mockReset().mockResolvedValue({ projects: [] });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("StudioWorkflowDetail — 跨 Run Retro 聚合入口", () => {
  it("省略 activeProjectId 时仍可打开聚合 Retro 并展示项目选择器", async () => {
    const user = userEvent.setup();
    listProjectsMock.mockResolvedValue({
      projects: [{ id: 9, name: "Project Nine" }] as never,
    });

    wrapI18n(
      <StudioWorkflowDetail
        draft={makeStudioDraft()}
        selectedTeam={makeTeam()}
        selectedNode={makeStudioDraft().nodes[0] ?? null}
        selectedNodeIndex={0}
        teams={[makeTeam()]}
        visibleProfiles={[]}
        modelsByProfileId={{}}
        isDirty={false}
        isSaving={false}
        isMutating={false}
        actionErrorMessage={null}
        onBack={vi.fn()}
        onChangeName={vi.fn()}
        onChangeDefaultTeam={vi.fn()}
        onSetDefault={vi.fn()}
        onDuplicate={vi.fn()}
        onRequestDelete={vi.fn()}
        onSave={vi.fn()}
        onSelectNode={vi.fn()}
        onUpdateNode={vi.fn()}
        onAppendNode={vi.fn()}
        onReorderNodes={vi.fn()}
        onRequestRemoveNode={vi.fn()}
        onRefreshModels={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "跨 Run Retro 复盘" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByRole("combobox", { name: "目标项目" }),
    ).toBeInTheDocument();
  });

  it("传入 activeProjectId 时点开跨 Run 聚合 Retro 弹窗并传 workflowDefinitionId", async () => {
    const user = userEvent.setup();
    listProjectsMock.mockResolvedValue({
      projects: [{ id: 3, name: "Alpha" }] as never,
    });

    wrapI18n(
      <StudioWorkflowDetail
        draft={makeStudioDraft()}
        selectedTeam={makeTeam()}
        selectedNode={makeStudioDraft().nodes[0] ?? null}
        selectedNodeIndex={0}
        teams={[makeTeam()]}
        visibleProfiles={[]}
        modelsByProfileId={{}}
        isDirty={false}
        isSaving={false}
        isMutating={false}
        actionErrorMessage={null}
        activeProjectId={3}
        onBack={vi.fn()}
        onChangeName={vi.fn()}
        onChangeDefaultTeam={vi.fn()}
        onSetDefault={vi.fn()}
        onDuplicate={vi.fn()}
        onRequestDelete={vi.fn()}
        onSave={vi.fn()}
        onSelectNode={vi.fn()}
        onUpdateNode={vi.fn()}
        onAppendNode={vi.fn()}
        onReorderNodes={vi.fn()}
        onRequestRemoveNode={vi.fn()}
        onRefreshModels={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "跨 Run Retro 复盘" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/标准交付流/)).toBeInTheDocument();
    expect(listRetroReportsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 3,
        workflowDefinitionId: 5,
        runId: null,
      }),
    );
  });
});
