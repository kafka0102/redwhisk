import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { filterVisibleAgentProfiles } from "../../../shared/agents/agent-profile-visibility";
import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import {
  listAgentTeams,
  type AgentTeamRecord,
} from "../../../shared/commands/agent-team-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { listAgentProfiles } from "../../../shared/commands/standalone-agent-session-commands";
import {
  createWorkflowFromTemplate,
  deleteWorkflowDefinition,
  duplicateWorkflowDefinition,
  listWorkflowDefinitions,
  listWorkflowTemplates,
  saveWorkflowDefinition,
  setDefaultWorkflowDefinition,
  type CreateWorkflowFromWizardResult,
  type WorkflowDefinitionRecord,
  type WorkflowTemplateDescriptor,
} from "../../../shared/commands/workflow-commands";
import { useAgentProfileModelsCache } from "../../../shared/agent-models/use-agent-profile-models-cache";
import { useGuardedDetailSession } from "../../../shared/hooks/use-guarded-detail-session";
import { useI18n } from "../../../shared/i18n/i18n";
import { toast } from "../../../shared/toast";
import type { StudioWorkflowTarget } from "../studio-types";
import { useWorkflowNodeDraft } from "./use-workflow-node-draft";
import {
  serializeWorkflowDraft,
  validateWorkflowDraftErrorKey,
  workflowDraftToSaveInput,
  workflowRecordToDraft,
  type WorkflowDraft,
} from "./workflow-draft-utils";

export type WorkflowViewMode = "list" | "detail" | "create";

function mergeRecordById<T extends { id: number }>(
  items: readonly T[],
  next: T,
): T[] {
  const exists = items.some((item) => item.id === next.id);
  return exists
    ? items.map((item) => (item.id === next.id ? next : item))
    : [...items, next];
}

interface UseStudioWorkflowsOptions {
  pendingTarget?: StudioWorkflowTarget | null;
  onConsumePendingTarget?: () => void;
}

async function fetchWorkflowsCatalog() {
  const [workflowsRes, templatesRes, teamsRes, profilesRes] = await Promise.all(
    [
      listWorkflowDefinitions(),
      listWorkflowTemplates().catch(() => ({ templates: [] })),
      listAgentTeams().catch(() => ({ teams: [] })),
      listAgentProfiles({ scope: "global", projectId: null }).catch(() => ({
        profiles: [],
      })),
    ],
  );
  return {
    workflows: workflowsRes.workflows,
    templates: templatesRes.templates,
    teams: teamsRes.teams,
    visibleProfiles: filterVisibleAgentProfiles(profilesRes.profiles),
  };
}

export function useStudioWorkflows({
  pendingTarget = null,
  onConsumePendingTarget,
}: UseStudioWorkflowsOptions = {}) {
  const { t } = useI18n();
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [loadErrorMessage, setLoadErrorMessage] = useState<string | null>(null);
  const [actionErrorMessage, setActionErrorMessage] = useState<string | null>(
    null,
  );
  const [workflows, setWorkflows] = useState<WorkflowDefinitionRecord[]>([]);
  const [templates, setTemplates] = useState<WorkflowTemplateDescriptor[]>([]);
  const [teams, setTeams] = useState<AgentTeamRecord[]>([]);
  const [visibleProfiles, setVisibleProfiles] = useState<AgentProfileRecord[]>(
    [],
  );
  const [viewMode, setViewMode] = useState<WorkflowViewMode>("list");
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<number | null>(
    null,
  );
  const [draft, setDraft] = useState<WorkflowDraft | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isMutating, setIsMutating] = useState(false);

  const lastConsumedNonceRef = useRef<number | null>(null);
  const {
    isMountedRef,
    invalidateSession,
    isCurrentSession,
    runGuardedPendingAction,
  } = useGuardedDetailSession();
  const { modelsByProfileId, ensureProfileModels } =
    useAgentProfileModelsCache();

  const nodeDraft = useWorkflowNodeDraft({ draft, setDraft, teams });
  const {
    setSelectedNodeId,
    updateDraftField,
    selectedNode,
    selectedNodeMemberProfileId,
    ...restNodeDraft
  } = nodeDraft;

  const enterWorkflowDetail = useCallback(
    (workflow: WorkflowDefinitionRecord) => {
      invalidateSession();
      const nextDraft = workflowRecordToDraft(workflow);
      setSelectedWorkflowId(workflow.id);
      setDraft(nextDraft);
      setSelectedNodeId(nextDraft.nodes[0]?.id ?? null);
      setViewMode("detail");
      setActionErrorMessage(null);
    },
    [invalidateSession, setSelectedNodeId],
  );

  const applyLoadedCatalog = useCallback(
    (catalog: Awaited<ReturnType<typeof fetchWorkflowsCatalog>>) => {
      setWorkflows(catalog.workflows);
      setTemplates(catalog.templates);
      setTeams(catalog.teams);
      setVisibleProfiles(catalog.visibleProfiles);
      setLoadErrorMessage(null);
      setLoadState("ready");
    },
    [],
  );

  const loadData = useCallback(async () => {
    setLoadState("loading");
    setLoadErrorMessage(null);
    try {
      const catalog = await fetchWorkflowsCatalog();
      if (!isMountedRef.current) return;
      applyLoadedCatalog(catalog);
    } catch (error: unknown) {
      if (!isMountedRef.current) return;
      setLoadErrorMessage(getCommandErrorMessage(error, t));
      setLoadState("error");
    }
  }, [applyLoadedCatalog, isMountedRef, t]);

  useEffect(() => {
    let cancelled = false;
    void fetchWorkflowsCatalog()
      .then((catalog) => {
        if (cancelled) return;
        applyLoadedCatalog(catalog);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadErrorMessage(getCommandErrorMessage(error, t));
        setLoadState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [applyLoadedCatalog, t]);

  useEffect(() => {
    if (loadState !== "ready" || !pendingTarget) return;
    if (lastConsumedNonceRef.current === pendingTarget.nonce) return;
    const timer = window.setTimeout(() => {
      lastConsumedNonceRef.current = pendingTarget.nonce;
      const target = workflows.find(
        (workflow) => workflow.id === pendingTarget.workflowId,
      );
      if (target) {
        enterWorkflowDetail(target);
      }
      onConsumePendingTarget?.();
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [
    enterWorkflowDetail,
    loadState,
    onConsumePendingTarget,
    pendingTarget,
    workflows,
  ]);

  useEffect(() => {
    if (viewMode !== "detail" || selectedNodeMemberProfileId === null) {
      return;
    }
    void ensureProfileModels(selectedNodeMemberProfileId, false);
  }, [ensureProfileModels, selectedNodeMemberProfileId, viewMode]);

  const savedWorkflow = useMemo(
    () =>
      workflows.find((workflow) => workflow.id === selectedWorkflowId) ?? null,
    [selectedWorkflowId, workflows],
  );

  const isDirty = useMemo(() => {
    if (!draft || !savedWorkflow) return false;
    return (
      serializeWorkflowDraft(draft) !==
      serializeWorkflowDraft(workflowRecordToDraft(savedWorkflow))
    );
  }, [draft, savedWorkflow]);

  const openWorkflowDetail = useCallback(
    (workflowId: number) => {
      const target = workflows.find((workflow) => workflow.id === workflowId);
      if (target) enterWorkflowDetail(target);
    },
    [enterWorkflowDetail, workflows],
  );

  const backToList = useCallback(() => {
    invalidateSession();
    setViewMode("list");
    setDraft(null);
    setSelectedNodeId(null);
    setActionErrorMessage(null);
  }, [invalidateSession, setSelectedNodeId]);

  const openCreateWizard = useCallback(() => {
    invalidateSession();
    setViewMode("create");
    setDraft(null);
    setSelectedNodeId(null);
    setActionErrorMessage(null);
  }, [invalidateSession, setSelectedNodeId]);

  const closeCreateWizard = useCallback(() => {
    backToList();
  }, [backToList]);

  const completeWizardCreation = useCallback(
    (result: CreateWorkflowFromWizardResult) => {
      setTeams((prev) => mergeRecordById(prev, result.team));
      setWorkflows((prev) => mergeRecordById(prev, result.workflow));
      enterWorkflowDetail(result.workflow);
      toast.success(t("studio.workflows.wizard.createSuccess"));
    },
    [enterWorkflowDetail, t],
  );

  const completeGenericCreation = useCallback(
    (created: WorkflowDefinitionRecord) => {
      setWorkflows((prev) => mergeRecordById(prev, created));
      enterWorkflowDetail(created);
      toast.success(t("studio.workflows.createSuccess"));
    },
    [enterWorkflowDetail, t],
  );

  const createWorkflow = useCallback(
    async (input: {
      templateKey: string;
      name: string;
      defaultTeamId: number;
    }): Promise<WorkflowDefinitionRecord> => {
      const created = await createWorkflowFromTemplate({
        templateKey: input.templateKey,
        name: input.name.trim() || null,
        defaultTeamId: input.defaultTeamId,
      });
      if (!isMountedRef.current) return created;
      setWorkflows((prev) => [...prev, created]);
      enterWorkflowDetail(created);
      toast.success(t("studio.workflows.createSuccess"));
      return created;
    },
    [enterWorkflowDetail, isMountedRef, t],
  );

  const runGuardedAction = useCallback(
    (
      setPending: (pending: boolean) => void,
      action: (requestEpoch: number) => Promise<void>,
    ) => runGuardedPendingAction(setPending, setActionErrorMessage, action),
    [runGuardedPendingAction],
  );

  const saveCurrentWorkflow = useCallback(async () => {
    const activeDraft = draft!;
    setActionErrorMessage(null);
    const validationKey = validateWorkflowDraftErrorKey(activeDraft, workflows);
    if (validationKey) {
      setActionErrorMessage(t(validationKey));
      return;
    }

    const activeNodeId = selectedNode!.id;
    await runGuardedAction(setIsSaving, async (requestEpoch) => {
      const saved = await saveWorkflowDefinition(
        workflowDraftToSaveInput(activeDraft),
      );
      if (!isMountedRef.current) return;
      setWorkflows((prev) =>
        prev.map((workflow) => (workflow.id === saved.id ? saved : workflow)),
      );
      if (!isCurrentSession(requestEpoch)) return;
      const nextDraft = workflowRecordToDraft(saved);
      setDraft(nextDraft);
      const preserved = nextDraft.nodes.find(
        (node) => node.id === activeNodeId,
      );
      setSelectedNodeId((preserved ?? nextDraft.nodes[0]).id);
      toast.success(t("studio.workflows.saveSuccess"));
    });
  }, [
    draft,
    isCurrentSession,
    isMountedRef,
    runGuardedAction,
    selectedNode,
    setSelectedNodeId,
    t,
    workflows,
  ]);

  const duplicateWorkflow = useCallback(
    (workflowId: number) =>
      runGuardedAction(setIsMutating, async (requestEpoch) => {
        const duplicated = await duplicateWorkflowDefinition({
          id: workflowId,
        });
        if (!isMountedRef.current) return;
        setWorkflows((prev) => [...prev, duplicated]);
        if (!isCurrentSession(requestEpoch)) return;
        enterWorkflowDetail(duplicated);
        toast.success(t("studio.workflows.duplicateSuccess"));
      }),
    [enterWorkflowDetail, isCurrentSession, isMountedRef, runGuardedAction, t],
  );

  const setDefaultWorkflow = useCallback(
    (workflowId: number) =>
      runGuardedAction(setIsMutating, async (requestEpoch) => {
        const updated = await setDefaultWorkflowDefinition({ id: workflowId });
        if (!isMountedRef.current) return;
        setWorkflows((prev) =>
          prev.map((workflow) =>
            workflow.id === updated.id
              ? updated
              : { ...workflow, isDefault: false },
          ),
        );
        if (!isCurrentSession(requestEpoch)) return;
        updateDraftField((curr) => ({ ...curr, isDefault: true }));
        toast.success(t("studio.workflows.setDefaultSuccess"));
      }),
    [isCurrentSession, isMountedRef, runGuardedAction, t, updateDraftField],
  );

  const confirmDeleteWorkflow = useCallback(
    async (workflowId: number) => {
      await deleteWorkflowDefinition({ id: workflowId });
      toast.success(t("studio.workflows.deleteSuccess"));
      if (selectedWorkflowId === workflowId) {
        invalidateSession();
        setViewMode("list");
        setDraft(null);
        setSelectedNodeId(null);
        setSelectedWorkflowId(null);
      }
      await loadData();
    },
    [invalidateSession, loadData, selectedWorkflowId, setSelectedNodeId, t],
  );

  return {
    loadState,
    loadErrorMessage,
    actionErrorMessage,
    workflows,
    templates,
    teams,
    visibleProfiles,
    viewMode,
    draft,
    selectedNode,
    isDirty,
    isSaving,
    isMutating,
    modelsByProfileId,
    reload: loadData,
    openWorkflowDetail,
    backToList,
    openCreateWizard,
    closeCreateWizard,
    completeWizardCreation,
    completeGenericCreation,
    createWorkflow,
    saveCurrentWorkflow,
    duplicateWorkflow,
    setDefaultWorkflow,
    confirmDeleteWorkflow,
    updateDraftField,
    setSelectedNodeId,
    refreshProfileModels: (profileId: number) =>
      ensureProfileModels(profileId, true),
    ...restNodeDraft,
  };
}
