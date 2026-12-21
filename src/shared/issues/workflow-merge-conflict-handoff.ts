import { dispatchWorkflowDirective } from "../commands/workflow-directive-commands";
import {
  getWorkflowRun,
  type WorkflowRunDetail,
} from "../commands/workflow-run-commands";

export type WorkflowMergeConflictTarget =
  | { kind: "leader" }
  | { kind: "member"; memberId: number };

export type WorkflowMergeConflictDispatchResult =
  | {
      handled: true;
      runId: number;
      displaySessionId: number;
      directiveSessionId: number;
    }
  | { handled: false };

function hasEffectiveAgentProfile(
  entry: WorkflowRunDetail["run"]["snapshot"]["execution"]["members"][number],
): boolean {
  return entry.member.agentProfileId != null;
}

/**
 * 为工作流合并冲突自动合并选择 Directive 目标成员：
 * 1. 启用 Leader 且具备有效 agentProfileId → leader（派发时 targetMemberId = null）；
 * 2. 否则按 nodeOrder DESC 遍历非 skipped 节点，取末位具备有效 agentProfileId 的成员；
 * 3. 否则取快照执行成员中首个具备有效 agentProfileId 的成员；
 * 4. 全部不可用返回 null。
 */
export function resolveWorkflowMergeConflictTargetMemberId(
  detail: WorkflowRunDetail,
): WorkflowMergeConflictTarget | null {
  const { team, members } = detail.run.snapshot.execution;
  if (team.enableLeader && team.leaderMemberId != null) {
    const leader = members.find(
      (entry) => entry.member.id === team.leaderMemberId,
    );
    if (leader && hasEffectiveAgentProfile(leader)) {
      return { kind: "leader" };
    }
  }

  const nodesDesc = [...detail.nodes].sort((a, b) => b.nodeOrder - a.nodeOrder);
  for (const node of nodesDesc) {
    if (node.status === "skipped" || node.teamMemberId == null) {
      continue;
    }
    const entry = members.find(
      (member) => member.member.id === node.teamMemberId,
    );
    if (entry && hasEffectiveAgentProfile(entry)) {
      return { kind: "member", memberId: entry.member.id };
    }
  }

  const fallback = members.find(hasEffectiveAgentProfile);
  if (fallback) {
    return { kind: "member", memberId: fallback.member.id };
  }

  return null;
}

/**
 * 将合并冲突自动合并指令派发为工作流 Directive（显式抛错不吞错）。
 * 仅在 Run 已取消或无任何可用成员时返回 `{ handled: false }` 供调用方回退。
 */
export async function tryDispatchWorkflowMergeConflictDirective(input: {
  runId: number;
  prompt: string;
}): Promise<WorkflowMergeConflictDispatchResult> {
  const detail = await getWorkflowRun({ runId: input.runId });
  if (detail.run.status === "cancelled") {
    return { handled: false };
  }
  const target = resolveWorkflowMergeConflictTargetMemberId(detail);
  if (!target) {
    return { handled: false };
  }
  const response = await dispatchWorkflowDirective({
    runId: input.runId,
    targetMemberId: target.kind === "leader" ? null : target.memberId,
    prompt: input.prompt,
  });
  return {
    handled: true,
    runId: input.runId,
    displaySessionId: detail.run.anchorSessionId ?? -detail.run.id,
    directiveSessionId: response.sessionId,
  };
}
