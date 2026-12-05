import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import type { ProjectLabelRecord } from "./settings-commands";
import { LabelsSettingsPanel } from "./settings-labels-panel";

function makeLabel(overrides: Partial<ProjectLabelRecord>): ProjectLabelRecord {
  return {
    id: 1,
    name: "bug",
    scope: "global",
    projectId: null,
    color: "#E11D48",
    workflowSkill: null,
    del: 0,
    ...overrides,
  };
}

describe("LabelsSettingsPanel", () => {
  it("省略 allProjectLabels 时仍通过 labels 中的项目级同名标签识别全局标签覆盖态", async () => {
    const user = userEvent.setup();
    const projectBug = makeLabel({
      id: 201,
      name: "bug",
      scope: "project",
      projectId: 1,
      color: "#3B82F6",
    });
    const globalBug = makeLabel({
      id: 101,
      name: "bug",
      scope: "global",
      projectId: null,
    });
    const globalDocs = makeLabel({
      id: 102,
      name: "docs",
      scope: "global",
      projectId: null,
      color: "#10B981",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <LabelsSettingsPanel
          addForm={null}
          deletingLabelId={null}
          editingLabel={null}
          errorMessage={null}
          labels={[projectBug, globalBug, globalDocs]}
          loadState="ready"
          projectId={1}
          onAddFormChange={vi.fn()}
          onDeleteLabel={vi.fn()}
          onEditingLabelChange={vi.fn()}
          onLabelSaved={vi.fn()}
          onOpenSkillsMenu={vi.fn()}
        />
      </I18nProvider>,
    );

    const rows = screen.getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    // 第 1 行：project bug（不被覆盖）
    expect(rows[0]).not.toHaveClass("bg-muted/50");
    // 第 2 行：global bug（与同名 project bug 冲突 -> 覆盖态）
    expect(rows[1]).toHaveClass("bg-muted/50");
    // 第 3 行：global docs（无同名 project 标签 -> 非覆盖态）
    expect(rows[2]).not.toHaveClass("bg-muted/50");

    const globalBugButton = rows[1]?.querySelector("button");
    expect(globalBugButton).not.toBeNull();
    await user.hover(globalBugButton ?? document.body);
    expect(
      await screen.findByText(
        "该标签被项目级同名标签覆盖，在本项目中不会被使用。",
      ),
    ).toBeInTheDocument();
  });

  it("显式传入 allProjectLabels 时，仅渲染全局标签仍保留同名覆盖态", async () => {
    const user = userEvent.setup();
    const projectBug = makeLabel({
      id: 201,
      name: "bug",
      scope: "project",
      projectId: 1,
      color: "#3B82F6",
    });
    const globalBug = makeLabel({
      id: 101,
      name: "bug",
      scope: "global",
      projectId: null,
    });
    const globalDocs = makeLabel({
      id: 102,
      name: "docs",
      scope: "global",
      projectId: null,
      color: "#10B981",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <LabelsSettingsPanel
          addForm={null}
          allProjectLabels={[projectBug]}
          deletingLabelId={null}
          editingLabel={null}
          errorMessage={null}
          labels={[globalBug, globalDocs]}
          loadState="ready"
          projectId={1}
          onAddFormChange={vi.fn()}
          onDeleteLabel={vi.fn()}
          onEditingLabelChange={vi.fn()}
          onLabelSaved={vi.fn()}
          onOpenSkillsMenu={vi.fn()}
        />
      </I18nProvider>,
    );

    const rows = screen.getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveClass("bg-muted/50");
    expect(rows[1]).not.toHaveClass("bg-muted/50");

    const globalBugButton = rows[0]?.querySelector("button");
    expect(globalBugButton).not.toBeNull();
    await user.hover(globalBugButton ?? document.body);
    expect(
      await screen.findByText(
        "该标签被项目级同名标签覆盖，在本项目中不会被使用。",
      ),
    ).toBeInTheDocument();
  });
});
