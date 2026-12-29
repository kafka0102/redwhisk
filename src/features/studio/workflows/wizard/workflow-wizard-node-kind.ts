import type { WorkflowNodeType } from "../../../../shared/commands/workflow-commands";
import type { useI18n } from "../../../../shared/i18n/i18n";

export function getWizardNodeKindLabel(
  nodeType: WorkflowNodeType,
  t: ReturnType<typeof useI18n>["t"],
): string {
  switch (nodeType) {
    case "interactive":
      return t("studio.workflows.nodeKindInteractive");
    case "agent":
      return t("studio.workflows.nodeKindAgent");
    case "script":
      return t("studio.workflows.nodeKindScript");
    case "approval":
      return t("studio.workflows.nodeKindApproval");
    case "sub_workflow":
      return t("studio.workflows.nodeKindSubWorkflow");
    case "child_issues":
      return t("studio.workflows.nodeKindChildIssues");
  }
}
