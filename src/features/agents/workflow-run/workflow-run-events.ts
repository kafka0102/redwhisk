export {
  WORKFLOW_NODE_UPDATED_EVENT,
  WORKFLOW_PROGRESS_EVENT,
  WORKFLOW_RUN_UPDATED_EVENT,
  type WorkflowNodeUpdatedEvent,
  type WorkflowProgressEvent,
  type WorkflowRunEventRecord,
  type WorkflowRunEventType,
  type WorkflowRunUpdatedEvent,
  type WorkflowSteerDeliveryMode,
} from "../../../shared/commands/workflow-run-commands";

export function isWorkflowRunEventForProject(
  event: { projectId: number },
  projectId: number | null | undefined,
): boolean {
  return projectId == null || event.projectId === projectId;
}
