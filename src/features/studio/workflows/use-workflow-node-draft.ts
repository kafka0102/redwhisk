import {
  useCallback,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import type { AgentTeamRecord } from "../../../shared/commands/agent-team-commands";
import type { WorkflowNodeConfig } from "../../../shared/commands/workflow-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { toast } from "../../../shared/toast";
import {
  clearInvalidNodeMembersForTeam,
  createDefaultWorkflowNode,
  removeWorkflowNodeAt,
  reorderWorkflowNodes,
  type WorkflowDraft,
} from "./workflow-draft-utils";

interface UseWorkflowNodeDraftOptions {
  draft: WorkflowDraft | null;
  setDraft: Dispatch<SetStateAction<WorkflowDraft | null>>;
  teams: readonly AgentTeamRecord[];
}

export function useWorkflowNodeDraft({
  draft,
  setDraft,
  teams,
}: UseWorkflowNodeDraftOptions) {
  const { t } = useI18n();
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const updateDraftField = useCallback(
    (updater: (current: WorkflowDraft) => WorkflowDraft) => {
      setDraft((prev) => (prev ? updater(prev) : null));
    },
    [setDraft],
  );

  const selectedTeam = useMemo(
    () =>
      draft
        ? (teams.find((team) => team.id === draft.defaultTeamId) ?? null)
        : null,
    [draft, teams],
  );

  const selectedNode = useMemo(() => {
    if (!draft || draft.nodes.length === 0) return null;
    return (
      draft.nodes.find((node) => node.id === selectedNodeId) ?? draft.nodes[0]
    );
  }, [draft, selectedNodeId]);

  const selectedNodeIndex = useMemo(() => {
    if (!draft || !selectedNode) return -1;
    return draft.nodes.findIndex((node) => node.id === selectedNode.id);
  }, [draft, selectedNode]);

  const selectedNodeMemberProfileId = useMemo(() => {
    const member = selectedTeam?.members.find(
      (item) => item.id === selectedNode?.teamMemberId,
    );
    return member?.agentProfileId ?? null;
  }, [selectedNode?.teamMemberId, selectedTeam]);

  const changeDefaultTeam = useCallback(
    (teamId: number) => {
      const targetTeam = teams.find((team) => team.id === teamId);
      const validMemberIds = new Set(
        (targetTeam?.members ?? []).map((member) => member.id),
      );
      updateDraftField((curr) => ({
        ...curr,
        defaultTeamId: teamId,
        nodes: clearInvalidNodeMembersForTeam(curr.nodes, validMemberIds),
      }));
    },
    [teams, updateDraftField],
  );

  const updateNode = useCallback(
    (nodeId: string, patch: Partial<WorkflowNodeConfig>) => {
      updateDraftField((curr) => ({
        ...curr,
        nodes: curr.nodes.map((node) =>
          node.id === nodeId ? { ...node, ...patch } : node,
        ),
      }));
    },
    [updateDraftField],
  );

  const appendNode = useCallback(() => {
    if (!draft) return;
    const team = teams.find((item) => item.id === draft.defaultTeamId);
    const defaultMemberId = team?.members[0]?.id ?? null;
    const newNode = createDefaultWorkflowNode(
      t("studio.workflows.defaultNodeName"),
      defaultMemberId,
      draft.nodes,
    );
    updateDraftField((curr) => ({
      ...curr,
      nodes: [...curr.nodes, newNode],
    }));
    setSelectedNodeId(newNode.id);
    toast.success(t("studio.workflows.nodeAddedToast"));
  }, [draft, t, teams, updateDraftField]);

  const reorderNodes = useCallback(
    (fromIndex: number, toIndex: number) => {
      if (!draft || fromIndex === toIndex) return;
      const previewResult = reorderWorkflowNodes(
        draft.nodes,
        fromIndex,
        toIndex,
      );
      updateDraftField((curr) => ({
        ...curr,
        nodes: reorderWorkflowNodes(curr.nodes, fromIndex, toIndex).nodes,
      }));
      if (previewResult.clearedRejectCount > 0) {
        toast.success(
          t("studio.workflows.reorderedWithClearedReject", {
            count: previewResult.clearedRejectCount,
          }),
        );
      } else {
        toast.success(t("studio.workflows.reorderedToast"));
      }
    },
    [draft, t, updateDraftField],
  );

  const removeNodeFromDraft = useCallback(
    (nodeId: string) => {
      if (!draft || draft.nodes.length <= 1) return;
      const fallbackId = draft.nodes.find((node) => node.id !== nodeId)!.id;
      updateDraftField((curr) => ({
        ...curr,
        nodes: removeWorkflowNodeAt(curr.nodes, nodeId),
      }));
      setSelectedNodeId((curr) => (curr === nodeId ? fallbackId : curr));
      toast.success(t("studio.workflows.nodeRemovedToast"));
    },
    [draft, t, updateDraftField],
  );

  return {
    selectedNodeId,
    setSelectedNodeId,
    updateDraftField,
    selectedTeam,
    selectedNode,
    selectedNodeIndex,
    selectedNodeMemberProfileId,
    changeDefaultTeam,
    updateNode,
    appendNode,
    reorderNodes,
    removeNodeFromDraft,
  };
}
