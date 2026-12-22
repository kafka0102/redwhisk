import { useCallback, useEffect, useMemo } from "react";

import type { useI18n } from "../../../shared/i18n/i18n";
import type { AgentSessionListItem } from "../agent-session-commands";
import { useSessionSubagentsState } from "../session-pane/use-session-subagents-state";
import type { TeamMemberCardItem } from "../session-side-panel/session-team-members-panel";
import type {
  SessionWorkspaceMemberTab,
  SessionWorkspaceSubagentTab,
} from "../session-workspace/session-workspace-tabs";
import {
  getSubagentIdFromWorkspaceTab,
  makeMemberWorkspaceTab,
  makeTeamSubagentKey,
  parseSubagentTabTarget,
  toSubagentWorkspaceTab,
  type SessionWorkspaceTabKind,
} from "../session-workspace/session-workspace-types";
import type { useSessionWorkspaceCache } from "../session-workspace/use-session-workspace-cache";
import { TeamSubagentTabHost } from "../workflow-run/team-subagent-tab-host";
import {
  useSingleWindowMemberTabState,
  type MemberTabRenderer,
} from "./single-window-sessions-pane-props";
import {
  resolveTeamMemberOwnerMeta,
  resolveTeamSubagentContext,
} from "./team-subagent-context";

type WorkspaceCache = Pick<
  ReturnType<typeof useSessionWorkspaceCache>,
  | "activeWorkspaceTab"
  | "sidePanelTab"
  | "openSubagentTabForSession"
  | "selectWorkspaceTabForSession"
  | "openFilePathForSession"
> & {
  openSubagentIds?: readonly string[];
};

const EMPTY_SUBAGENT_TABS: SessionWorkspaceSubagentTab[] = [];

export interface ActiveTeamSubagentTarget {
  sourceSessionId: number;
  subagentId: string;
}

export interface UseTeamSubagentWorkspaceInput {
  isTeamMode: boolean;
  currentSessionId: number | null;
  explicitSwitchLabel: string | null | undefined;
  memberTabsBySessionId?: Readonly<Record<number, SessionWorkspaceMemberTab[]>>;
  renderMemberTabContent?: MemberTabRenderer;
  teamMembers?: readonly TeamMemberCardItem[];
  requestedMemberTab?: {
    displaySessionId: number;
    memberSessionId: number;
    seq: number;
  } | null;
  onOpenMemberTab?: (displayId: number, memberId: number) => void;
  sessionsById: ReadonlyMap<number, AgentSessionListItem>;
  isActivityVisible: boolean;
  workspaceCache: WorkspaceCache;
  t: ReturnType<typeof useI18n>["t"];
}

/**
 * 封装小队模式下的 Subagent 上下文解析、花名册状态订阅、成员 Tab 解析与跨会话独立 Tab 构建，
 * 复用既有 `openSubagentIds` 缓存并在真实 / 合成 / TUI 宿主间统一打开与返回行为。
 */
export function useTeamSubagentWorkspace({
  isTeamMode,
  currentSessionId,
  explicitSwitchLabel,
  memberTabsBySessionId,
  renderMemberTabContent,
  teamMembers,
  requestedMemberTab,
  onOpenMemberTab,
  sessionsById,
  isActivityVisible,
  workspaceCache,
  t,
}: UseTeamSubagentWorkspaceInput) {
  const rawMemberTabs =
    currentSessionId !== null
      ? memberTabsBySessionId?.[currentSessionId]
      : undefined;
  const {
    activeWorkspaceTab,
    sidePanelTab,
    openSubagentIds,
    openSubagentTabForSession,
    selectWorkspaceTabForSession,
    openFilePathForSession,
  } = workspaceCache;

  useEffect(() => {
    if (!requestedMemberTab) {
      return;
    }
    selectWorkspaceTabForSession(
      requestedMemberTab.displaySessionId,
      makeMemberWorkspaceTab(requestedMemberTab.memberSessionId),
    );
  }, [requestedMemberTab, selectWorkspaceTabForSession]);

  const handleOpenDockMemberTab = useCallback(
    (member: TeamMemberCardItem) => {
      if (currentSessionId !== null && member.sessionId != null) {
        onOpenMemberTab?.(currentSessionId, member.sessionId);
        selectWorkspaceTabForSession(
          currentSessionId,
          makeMemberWorkspaceTab(member.sessionId),
        );
      }
    },
    [currentSessionId, onOpenMemberTab, selectWorkspaceTabForSession],
  );

  const teamSubagentContext = useMemo(
    () =>
      resolveTeamSubagentContext({
        isTeamMode,
        currentSessionId,
        activeWorkspaceTab,
        teamMembers,
        sessionsById,
      }),
    [
      activeWorkspaceTab,
      currentSessionId,
      isTeamMode,
      sessionsById,
      teamMembers,
    ],
  );

  const subagents = useSessionSubagentsState({
    currentSessionId,
    targetSessionId: teamSubagentContext.targetSessionId,
    activeWorkspaceTab,
    sidePanelTab,
    openSubagentTabForSession,
    hasTeamAgentsPanel: isTeamMode,
  });

  const handleOpenTeamSubagentTab = useMemo(
    () =>
      currentSessionId === null
        ? undefined
        : (sourceSessionId: number, subagentId: string) => {
            openSubagentTabForSession(
              currentSessionId,
              makeTeamSubagentKey(sourceSessionId, subagentId),
            );
          },
    [currentSessionId, openSubagentTabForSession],
  );

  const handleOpenDrawerSubagentTab = useCallback(
    (subagentId: string) => {
      if (currentSessionId === null) {
        return;
      }
      if (!isTeamMode) {
        openSubagentTabForSession(currentSessionId, subagentId);
        return;
      }
      const targetSid = teamSubagentContext.targetSessionId;
      if (targetSid !== null && targetSid > 0) {
        openSubagentTabForSession(
          currentSessionId,
          makeTeamSubagentKey(targetSid, subagentId),
        );
      }
    },
    [
      currentSessionId,
      isTeamMode,
      openSubagentTabForSession,
      teamSubagentContext.targetSessionId,
    ],
  );

  const rawActiveSubagentKey =
    getSubagentIdFromWorkspaceTab(activeWorkspaceTab);
  const activeTeamSubagentTarget =
    useMemo<ActiveTeamSubagentTarget | null>(() => {
      if (!isTeamMode || rawActiveSubagentKey === null) {
        return null;
      }
      const parsed = parseSubagentTabTarget(rawActiveSubagentKey);
      if (parsed.sourceSessionId === null) {
        return null;
      }
      return {
        sourceSessionId: parsed.sourceSessionId,
        subagentId: parsed.subagentId,
      };
    }, [isTeamMode, rawActiveSubagentKey]);

  const handleOpenMemberFilePath = useMemo(
    () =>
      currentSessionId === null
        ? undefined
        : (memberSessionId: number, filePath: string) =>
            openFilePathForSession(currentSessionId, filePath, memberSessionId),
    [currentSessionId, openFilePathForSession],
  );

  const { subagentsBySessionId } = subagents;
  const extraSubagentTabs = useMemo<SessionWorkspaceSubagentTab[]>(() => {
    if (
      !isTeamMode ||
      currentSessionId === null ||
      !openSubagentIds ||
      openSubagentIds.length === 0
    ) {
      return EMPTY_SUBAGENT_TABS;
    }
    const tabs: SessionWorkspaceSubagentTab[] = [];
    for (const rawKey of openSubagentIds) {
      const parsed = parseSubagentTabTarget(rawKey);
      if (parsed.sourceSessionId === null) {
        continue;
      }
      const sourceSessionId = parsed.sourceSessionId;
      const sourceSession = sessionsById.get(sourceSessionId) ?? null;
      const member = teamMembers?.find((m) => m.sessionId === sourceSessionId);
      const ownerMeta = resolveTeamMemberOwnerMeta(member, sourceSession);
      const subagent =
        subagentsBySessionId[sourceSessionId]?.find(
          (item) => item.subagentId === parsed.subagentId,
        ) ?? null;
      const tabId = toSubagentWorkspaceTab(rawKey);
      const hasOpenMemberTab =
        rawMemberTabs?.some((tab) => tab.sessionId === sourceSessionId) ??
        false;
      const backTab: SessionWorkspaceTabKind = hasOpenMemberTab
        ? makeMemberWorkspaceTab(sourceSessionId)
        : "session";

      tabs.push({
        id: tabId,
        subagentId: rawKey,
        label: subagent?.title ?? parsed.subagentId,
        status: subagent?.status ?? "ended",
        isRunning: subagent?.isRunning ?? false,
        content: (
          <TeamSubagentTabHost
            agentLabel={ownerMeta.ownerLabel}
            isActive={isActivityVisible && activeWorkspaceTab === tabId}
            sourceSession={sourceSession}
            sourceSessionId={sourceSessionId}
            subagent={subagent}
            subagentId={parsed.subagentId}
            onBackToMain={() =>
              selectWorkspaceTabForSession(currentSessionId, backTab)
            }
            onOpenFilePath={handleOpenMemberFilePath}
          />
        ),
      });
    }
    return tabs.length > 0 ? tabs : EMPTY_SUBAGENT_TABS;
  }, [
    activeWorkspaceTab,
    currentSessionId,
    handleOpenMemberFilePath,
    isActivityVisible,
    isTeamMode,
    openSubagentIds,
    rawMemberTabs,
    selectWorkspaceTabForSession,
    sessionsById,
    subagentsBySessionId,
    teamMembers,
  ]);

  const { activeMemberSessionId, memberTabs, memberSwitchMeta } =
    useSingleWindowMemberTabState({
      selectedSessionId: currentSessionId,
      activeWorkspaceTab,
      activeSubagentTarget: activeTeamSubagentTarget,
      isActivityVisible,
      explicitSwitchLabel,
      memberTabsBySessionId,
      renderMemberTabContent,
      openFilePathForSession,
      onOpenSubagentTab: handleOpenTeamSubagentTab,
      onSessionSubagentsChange: subagents.handleSessionSubagentsChange,
      sessionsById,
      t,
    });

  return {
    teamSubagentContext,
    subagents,
    extraSubagentTabs,
    activeMemberSessionId,
    memberTabs,
    memberSwitchMeta,
    handleOpenDockMemberTab,
    handleOpenDrawerSubagentTab,
  };
}
