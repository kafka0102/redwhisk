import { useEffect, useMemo, useRef } from "react";

import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import {
  buildAttentionSnapshotInput,
  serializeAttentionSnapshotSignature,
} from "../../features/agents/single-window/attention-snapshot";
import {
  EMPTY_EXECUTION_ATTENTION_CONTEXT,
  type ExecutionActiveNodeMeta,
  type ExecutionAttentionContext,
} from "../../features/agents/single-window/execution-attention";
import type { SingleWindowProjectScope } from "../../features/agents/single-window/single-window-session-grouping";
import { syncAttentionSnapshot } from "../../shared/commands/attention-commands";
import type { WorkflowRunDetail } from "../../shared/commands/workflow-run-commands";

export interface UseAttentionHubSyncOptions {
  projects: readonly { id: number; hiddenInAll?: boolean }[];
  sessions: readonly AgentSessionListItem[];
  projectScope: SingleWindowProjectScope;
  attentionContext?: ExecutionAttentionContext;
  executionMetaBySessionId?: Readonly<
    Record<number, ExecutionActiveNodeMeta & { stageLabel?: string | null }>
  >;
  runsByDisplaySessionId?: Readonly<Record<number, WorkflowRunDetail>>;
  externalWaitingConfirmSessionIds?: ReadonlySet<number>;
  softUnreadSyntheticIds?: ReadonlySet<number>;
  completedSoftTriggerSessionIds?: ReadonlySet<number>;
}

/**
 * 将主窗口双口径注意力快照签名去重后同步至后端 AttentionHub；
 * 同步失败时静默处理，不阻断主窗口渲染。
 */
export function useAttentionHubSync({
  projects,
  sessions,
  projectScope,
  attentionContext = EMPTY_EXECUTION_ATTENTION_CONTEXT,
  executionMetaBySessionId,
  runsByDisplaySessionId,
  externalWaitingConfirmSessionIds,
  softUnreadSyntheticIds,
  completedSoftTriggerSessionIds,
}: UseAttentionHubSyncOptions): void {
  const lastSignatureRef = useRef<string | null>(null);
  const hiddenProjectIds = useMemo(
    () => new Set(projects.filter((p) => p.hiddenInAll).map((p) => p.id)),
    [projects],
  );
  const input = useMemo(
    () =>
      buildAttentionSnapshotInput({
        sessions,
        projectScope,
        hiddenProjectIds,
        attentionContext,
        executionMetaBySessionId,
        runsByDisplaySessionId,
        externalWaitingConfirmSessionIds,
        softUnreadSyntheticIds,
        completedSoftTriggerSessionIds,
      }),
    [
      attentionContext,
      completedSoftTriggerSessionIds,
      executionMetaBySessionId,
      externalWaitingConfirmSessionIds,
      hiddenProjectIds,
      projectScope,
      runsByDisplaySessionId,
      sessions,
      softUnreadSyntheticIds,
    ],
  );

  useEffect(() => {
    const signature = serializeAttentionSnapshotSignature(input);
    if (lastSignatureRef.current === signature) {
      return;
    }
    lastSignatureRef.current = signature;
    void syncAttentionSnapshot(input).catch(() => {
      // 同步失败静默处理，不阻断渲染。
    });
  }, [input]);
}
