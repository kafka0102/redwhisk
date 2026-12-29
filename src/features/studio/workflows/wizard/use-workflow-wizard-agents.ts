import { useCallback, useMemo, useRef, useState, type RefObject } from "react";

import { normalizeSkillAgentType } from "../../../../shared/agent-skills/saved-agent-skill-display";
import { getDisplayModeDefaults } from "../../../../shared/agents/agent-display-mode";
import type { AgentType } from "../../../../shared/agents/agent-type";
import {
  saveAgentProfile,
  testAgentCommand,
  type AgentCommandCheckResult,
  type AgentDisplayMode,
  type AgentProfileRecord,
} from "../../../../shared/commands/agent-profile-commands";
import { getCommandErrorMessage } from "../../../../shared/commands/command-error";
import {
  discoverLocalAgentClis,
  type AgentProfileProbeStatus,
  type DiscoveredLocalAgentCli,
} from "../../../../shared/commands/studio-agent-commands";
import type { WorkflowTemplateSuiteNode } from "../../../../shared/commands/workflow-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { pickRecommendedProfileForNode } from "./workflow-wizard-utils";

export function upsertWizardRecordById<T extends { id: number }>(
  list: readonly T[],
  record: T,
): T[] {
  const index = list.findIndex((item) => item.id === record.id);
  if (index === -1) return [...list, record];
  const next = [...list];
  next[index] = record;
  return next;
}

export function buildWizardProbeMap(
  statuses: readonly AgentProfileProbeStatus[],
): Map<number, AgentProfileProbeStatus> {
  return new Map(statuses.map((status) => [status.profileId, status]));
}

export function buildRecommendedAssignments(
  nodes: readonly WorkflowTemplateSuiteNode[],
  profiles: readonly AgentProfileRecord[],
  probeByProfileId: ReadonlyMap<number, AgentProfileProbeStatus>,
): Record<string, number | undefined> {
  const next: Record<string, number | undefined> = {};
  for (const node of nodes) {
    if (node.nodeType === "script") continue;
    const picked = pickRecommendedProfileForNode(
      profiles,
      probeByProfileId,
      node.recommendedAgentType,
    );
    if (picked) next[node.id] = picked.id;
  }
  return next;
}

function applyProfileToAssignments(
  current: Readonly<Record<string, number | undefined>>,
  enabledNodes: readonly WorkflowTemplateSuiteNode[],
  profiles: readonly AgentProfileRecord[],
  added: AgentProfileRecord,
): Record<string, number | undefined> {
  const profileById = new Map(profiles.map((item) => [item.id, item]));
  const addedType = normalizeSkillAgentType(added.agentType);
  const next: Record<string, number | undefined> = { ...current };
  for (const node of enabledNodes) {
    if (node.nodeType === "script") continue;
    const assignedId = next[node.id];
    const assigned =
      assignedId === undefined ? undefined : profileById.get(assignedId);
    const wantsAdded =
      node.recommendedAgentType !== null &&
      normalizeSkillAgentType(node.recommendedAgentType) === addedType;
    const matchesAdded =
      assigned !== undefined &&
      normalizeSkillAgentType(assigned.agentType) === addedType;
    if (!assigned?.enabled || (wantsAdded && !matchesAdded)) {
      next[node.id] = added.id;
    }
  }
  return next;
}

interface UseWorkflowWizardAgentsOptions {
  initialProfiles: readonly AgentProfileRecord[];
  enabledNodes: readonly WorkflowTemplateSuiteNode[];
  disposedRef: RefObject<boolean>;
  onProfileAdded: (
    nextProfiles: readonly AgentProfileRecord[],
    updater: (
      current: Readonly<Record<string, number | undefined>>,
    ) => Record<string, number | undefined>,
  ) => void;
}

export function useWorkflowWizardAgents({
  initialProfiles,
  enabledNodes,
  disposedRef,
  onProfileAdded,
}: UseWorkflowWizardAgentsOptions) {
  const { t } = useI18n();
  const [profiles, setProfiles] = useState<AgentProfileRecord[]>(() => [
    ...initialProfiles,
  ]);
  const [probeStatuses, setProbeStatuses] = useState<AgentProfileProbeStatus[]>(
    [],
  );
  const [unconfiguredClis, setUnconfiguredClis] = useState<
    DiscoveredLocalAgentCli[]
  >([]);
  const [isRecheckingClis, setIsRecheckingClis] = useState(false);
  const [manual, setManual] = useState({
    testResult: null as AgentCommandCheckResult | null,
    testError: null as string | null,
    agentError: null as string | null,
  });

  const probeEpochRef = useRef(0);
  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;

  const probeByProfileId = useMemo(
    () => buildWizardProbeMap(probeStatuses),
    [probeStatuses],
  );

  const applyDiscovery = useCallback(
    (
      statuses: AgentProfileProbeStatus[],
      discovered: DiscoveredLocalAgentCli[],
    ) => {
      setProbeStatuses(statuses);
      setUnconfiguredClis(discovered);
    },
    [],
  );

  const recheckLocalClis = useCallback(async () => {
    const epoch = ++probeEpochRef.current;
    const isCurrent = () =>
      !disposedRef.current && probeEpochRef.current === epoch;
    setIsRecheckingClis(true);
    try {
      const response = await discoverLocalAgentClis();
      if (!isCurrent()) return;
      applyDiscovery(response.profileStatuses, response.unconfiguredClis);
    } finally {
      if (isCurrent()) setIsRecheckingClis(false);
    }
  }, [applyDiscovery, disposedRef]);

  const saveWizardProfile = useCallback(
    async (input: {
      agentType: AgentType;
      name: string;
      command: string;
      displayMode: AgentDisplayMode;
    }): Promise<AgentProfileRecord | null> => {
      setManual((curr) => ({ ...curr, agentError: null }));
      try {
        const saved = await saveAgentProfile({
          name: input.name.trim(),
          agentType: input.agentType,
          command: input.command.trim(),
          scope: "global",
          projectId: null,
          mode: "full-access",
          dangerous: true,
          defaultSkill: "",
          promptTemplate: "",
          displayMode: input.displayMode,
          enabled: true,
        });
        if (disposedRef.current) return null;
        const nextProfiles = upsertWizardRecordById(profilesRef.current, saved);
        profilesRef.current = nextProfiles;
        setProfiles(nextProfiles);
        onProfileAdded(nextProfiles, (curr) =>
          applyProfileToAssignments(curr, enabledNodes, nextProfiles, saved),
        );
        return saved;
      } catch (error: unknown) {
        if (!disposedRef.current) {
          setManual((curr) => ({
            ...curr,
            agentError: getCommandErrorMessage(error, t),
          }));
        }
        return null;
      }
    },
    [disposedRef, enabledNodes, onProfileAdded, t],
  );

  const addDiscoveredCli = useCallback(
    async (cli: DiscoveredLocalAgentCli) => {
      const saved = await saveWizardProfile({
        agentType: cli.agentType,
        name: cli.displayName,
        command: cli.command,
        displayMode: getDisplayModeDefaults(cli.agentType).defaultMode,
      });
      if (!saved) return null;
      setUnconfiguredClis((curr) =>
        curr.filter(
          (item) =>
            item.agentType !== cli.agentType || item.command !== cli.command,
        ),
      );
      setProbeStatuses((curr) => [
        ...curr.filter((item) => item.profileId !== saved.id),
        {
          profileId: saved.id,
          available: true,
          version: cli.version,
          errorMessage: null,
        },
      ]);
      return saved;
    },
    [saveWizardProfile],
  );

  const testManualAgentCommand = useCallback(
    async (input: { agentType: AgentType; command: string }) => {
      setManual((curr) => ({ ...curr, testResult: null, testError: null }));
      try {
        const result = await testAgentCommand(input);
        if (disposedRef.current) return null;
        setManual((curr) => ({ ...curr, testResult: result }));
        return result;
      } catch (error: unknown) {
        if (!disposedRef.current) {
          setManual((curr) => ({
            ...curr,
            testError: getCommandErrorMessage(error, t),
          }));
        }
        return null;
      }
    },
    [disposedRef, t],
  );

  const createManualAgent = useCallback(
    (input: {
      agentType: AgentType;
      name: string;
      command: string;
      displayMode: AgentDisplayMode;
    }) => saveWizardProfile(input),
    [saveWizardProfile],
  );

  return {
    profiles,
    profilesRef,
    probeByProfileId,
    unconfiguredClis,
    isRecheckingClis,
    manualTestResult: manual.testResult,
    manualTestError: manual.testError,
    manualAgentError: manual.agentError,
    applyDiscovery,
    recheckLocalClis,
    addDiscoveredCli,
    testManualAgentCommand,
    createManualAgent,
  };
}
