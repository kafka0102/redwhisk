import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { WorkflowNodeConfig } from "../../../shared/commands/workflow-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { selectShadcnOption } from "../../../test/select-helpers";
import { StudioWorkflowNodePrimitiveFields } from "./studio-workflow-node-primitive-fields";
import {
  createDefaultWorkflowNode,
  getWorkflowGateEvidenceModeLabel,
  workflowDraftToSaveInput,
  type WorkflowDraft,
} from "./workflow-draft-utils";

function makeNode(
  overrides: Partial<WorkflowNodeConfig> = {},
): WorkflowNodeConfig {
  return {
    id: "nd-dev",
    name: "开发实现",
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

describe("StudioWorkflowNodePrimitiveFields — 门禁凭证配置 (AC-15)", () => {
  it("agent 节点使用 shadcn Select 渲染 gateEvidenceMode（默认 auto，禁原生 <select>）与可选 preSubmitCheckCommand 输入框", async () => {
    const user = userEvent.setup();
    const onUpdateNode = vi.fn();

    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowNodePrimitiveFields
          node={makeNode()}
          teamMembers={[]}
          modelsEntry={undefined}
          onUpdateNode={onUpdateNode}
          onRefreshModels={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(container.querySelector("select")).toBeNull();
    const modeSelect = screen.getByRole("combobox", {
      name: "提交前门禁凭证检查",
    });
    expect(modeSelect).toHaveTextContent("自动（开发节点）");

    await selectShadcnOption(user, screen, "提交前门禁凭证检查", "强制检查");
    expect(onUpdateNode).toHaveBeenCalledWith({ gateEvidenceMode: "required" });

    await selectShadcnOption(user, screen, "提交前门禁凭证检查", "禁用");
    expect(onUpdateNode).toHaveBeenCalledWith({ gateEvidenceMode: "disabled" });

    const cmdInput = screen.getByLabelText("自定义提交前检查命令（可选）");
    expect(cmdInput).toHaveValue("");
    await user.type(cmdInput, "bash scripts/check.sh");
    expect(onUpdateNode).toHaveBeenLastCalledWith({
      preSubmitCheckCommand: expect.any(String),
    });

    rerender(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowNodePrimitiveFields
          node={makeNode({
            gateEvidenceMode: "required",
            preSubmitCheckCommand: "bash scripts/check.sh",
          })}
          teamMembers={[]}
          modelsEntry={undefined}
          onUpdateNode={onUpdateNode}
          onRefreshModels={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("combobox", { name: "提交前门禁凭证检查" }),
    ).toHaveTextContent("强制检查");
    const filledInput = screen.getByLabelText("自定义提交前检查命令（可选）");
    expect(filledInput).toHaveValue("bash scripts/check.sh");

    await user.clear(filledInput);
    expect(onUpdateNode).toHaveBeenCalledWith({ preSubmitCheckCommand: null });
  });

  it("非 agent 节点（interactive / script / approval / sub_workflow / child_issues）不渲染门禁凭证配置", () => {
    const nonAgentTypes: WorkflowNodeConfig["nodeType"][] = [
      "interactive",
      "script",
      "approval",
      "sub_workflow",
      "child_issues",
    ];
    for (const nodeType of nonAgentTypes) {
      const { unmount } = render(
        <I18nProvider fixedLocale="zh">
          <StudioWorkflowNodePrimitiveFields
            node={makeNode({ nodeType })}
            teamMembers={[]}
            modelsEntry={undefined}
            onUpdateNode={vi.fn()}
            onRefreshModels={vi.fn()}
          />
        </I18nProvider>,
      );
      expect(
        screen.queryByRole("combobox", { name: "提交前门禁凭证检查" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByLabelText("自定义提交前检查命令（可选）"),
      ).not.toBeInTheDocument();
      unmount();
    }
  });

  it("英文 locale 下正常渲染门禁配置文案", () => {
    render(
      <I18nProvider fixedLocale="en">
        <StudioWorkflowNodePrimitiveFields
          node={makeNode({ gateEvidenceMode: "disabled" })}
          teamMembers={[]}
          modelsEntry={undefined}
          onUpdateNode={vi.fn()}
          onRefreshModels={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("combobox", { name: "Pre-submit Gate Evidence Check" }),
    ).toHaveTextContent("Disabled");
    expect(
      screen.getByLabelText("Custom Pre-submit Check Command (optional)"),
    ).toBeInTheDocument();
  });
});

describe("workflow-draft-utils — 门禁凭证字段规范化 (AC-15)", () => {
  it("默认节点含 gateEvidenceMode=auto 与 preSubmitCheckCommand=null；保存时 trim 且空串转 null", () => {
    const created = createDefaultWorkflowNode("默认", null, []);
    expect(created.gateEvidenceMode).toBe("auto");
    expect(created.preSubmitCheckCommand).toBeNull();

    const draft: WorkflowDraft = {
      id: 10,
      name: "交付流",
      defaultTeamId: 1,
      templateKey: null,
      isDefault: false,
      nodes: [
        makeNode({
          id: "n1",
          preSubmitCheckCommand: "   bash scripts/custom.sh   ",
          gateEvidenceMode: "required",
        }),
        makeNode({
          id: "n2",
          preSubmitCheckCommand: "   ",
          gateEvidenceMode: undefined,
        }),
        makeNode({
          id: "n3",
          preSubmitCheckCommand: undefined,
          gateEvidenceMode: "auto",
        }),
      ],
    };

    const saved = workflowDraftToSaveInput(draft);
    expect(saved.nodes?.[0].gateEvidenceMode).toBe("required");
    expect(saved.nodes?.[0].preSubmitCheckCommand).toBe(
      "bash scripts/custom.sh",
    );
    expect(saved.nodes?.[1].gateEvidenceMode).toBe("auto");
    expect(saved.nodes?.[1].preSubmitCheckCommand).toBeNull();
    expect(saved.nodes?.[2].gateEvidenceMode).toBe("auto");
    expect(saved.nodes?.[2].preSubmitCheckCommand).toBeNull();

    const echo = (key: string) => key;
    expect(getWorkflowGateEvidenceModeLabel(echo, "auto")).toBe(
      "studio.workflows.gateEvidenceModeAuto",
    );
    expect(getWorkflowGateEvidenceModeLabel(echo, "required")).toBe(
      "studio.workflows.gateEvidenceModeRequired",
    );
    expect(getWorkflowGateEvidenceModeLabel(echo, "disabled")).toBe(
      "studio.workflows.gateEvidenceModeDisabled",
    );
  });
});
