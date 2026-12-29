const WORKFLOW_RUN_PREFIX_RE = /^run:(\d+):/;
const WORKFLOW_DIRECTIVE_NODE_ID_RE = /^run:(\d+):directive:(\d+):round:(\d+)$/;

/**
 * 构造工作流节点会话的 `workflowRunNodeId`（对齐 Rust `dispatch.rs`）：
 * `run:<runId>:node:<nodeId>:attempt:<attempt>`。
 */
export function formatWorkflowNodeRunTag(
  runId: number,
  nodeId: string,
  attempt: number,
): string {
  return `run:${runId}:node:${nodeId}:attempt:${attempt}`;
}

/**
 * 从工作流节点或 directive 子会话的 `workflowRunNodeId`（`run:<id>:...`）中解析所属 Run ID。
 */
export function parseWorkflowRunId(
  workflowRunNodeId: string | null,
): number | null {
  if (!workflowRunNodeId) {
    return null;
  }
  const match = WORKFLOW_RUN_PREFIX_RE.exec(workflowRunNodeId);
  return match ? Number.parseInt(match[1], 10) : null;
}

/**
 * 从 directive 子会话 `workflowRunNodeId`（`run:<runId>:directive:<memberId>:round:<round>`，
 * 对齐 Rust `directive_service.rs` 与 `directive_tools_handler.rs`）中解析 round。
 */
export function parseDirectiveRoundFromWorkflowNodeId(
  workflowRunNodeId: string | null,
): number | null {
  if (!workflowRunNodeId) {
    return null;
  }
  const match = WORKFLOW_DIRECTIVE_NODE_ID_RE.exec(workflowRunNodeId);
  return match ? Number.parseInt(match[3], 10) : null;
}
