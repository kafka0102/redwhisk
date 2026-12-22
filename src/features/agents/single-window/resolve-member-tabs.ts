import { useMemo, type ReactNode } from "react";

import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import type { SessionWorkspaceMemberTab } from "../session-workspace/session-workspace-tabs";

export interface MemberTabRenderContext {
  isActive: boolean;
  activeSubagentId?: string | null;
  onOpenFilePath: (sessionId: number, filePath: string) => void;
  onOpenSubagentTab?: (sourceSessionId: number, subagentId: string) => void;
  onSessionSubagentsChange?: (
    sessionId: number,
    subagents: SubagentDisplayItem[],
  ) => void;
}

export type MemberTabRenderer = (
  memberSessionId: number,
  context: MemberTabRenderContext,
) => ReactNode;

type ActiveSubagentTarget = { sourceSessionId: number; subagentId: string };

type OpenFilePathForSessionFn = (
  targetSessionId: number,
  filePath: string,
  readSessionId?: number | null,
) => void;

interface CachedResolvedMemberTab {
  isActive: boolean;
  activeSubagentId: string | null;
  onOpenFilePath: MemberTabRenderContext["onOpenFilePath"];
  onOpenSubagentTab?: MemberTabRenderContext["onOpenSubagentTab"];
  onSessionSubagentsChange?: MemberTabRenderContext["onSessionSubagentsChange"];
  renderMemberTabContent: MemberTabRenderer;
  resolvedTab: SessionWorkspaceMemberTab;
}

const resolvedMemberTabCache = new WeakMap<
  SessionWorkspaceMemberTab,
  CachedResolvedMemberTab
>();

const openFilePathCallbackCache = new WeakMap<
  OpenFilePathForSessionFn,
  Map<number, MemberTabRenderContext["onOpenFilePath"]>
>();

function getStableMemberOpenFilePath(
  openFilePathForSession: OpenFilePathForSessionFn,
  selectedSessionId: number,
): MemberTabRenderContext["onOpenFilePath"] {
  let bySessionId = openFilePathCallbackCache.get(openFilePathForSession);
  if (!bySessionId) {
    bySessionId = new Map();
    openFilePathCallbackCache.set(openFilePathForSession, bySessionId);
  }
  let callback = bySessionId.get(selectedSessionId);
  if (!callback) {
    callback = (memberSessionId: number, filePath: string) => {
      openFilePathForSession(selectedSessionId, filePath, memberSessionId);
    };
    bySessionId.set(selectedSessionId, callback);
  }
  return callback;
}

export interface ResolveMemberTabsOptions {
  selectedSessionId: number | null;
  activeMemberSessionId: number | null;
  activeSubagentTarget?: ActiveSubagentTarget | null;
  isActivityVisible: boolean;
  renderMemberTabContent?: MemberTabRenderer;
  openFilePathForSession: OpenFilePathForSessionFn;
  onOpenSubagentTab?: MemberTabRenderContext["onOpenSubagentTab"];
  onSessionSubagentsChange?: MemberTabRenderContext["onSessionSubagentsChange"];
}

export function resolveMemberTabsForPane(
  input: ResolveMemberTabsOptions & {
    memberTabs: SessionWorkspaceMemberTab[] | undefined;
  },
): SessionWorkspaceMemberTab[] | undefined {
  const { memberTabs, renderMemberTabContent, selectedSessionId } = input;
  if (selectedSessionId === null || !memberTabs || !renderMemberTabContent) {
    return memberTabs;
  }
  const onOpenFilePath = getStableMemberOpenFilePath(
    input.openFilePathForSession,
    selectedSessionId,
  );
  return memberTabs.map((tab) => {
    const isActive =
      input.isActivityVisible && input.activeMemberSessionId === tab.sessionId;
    const tabActiveSubagentId =
      input.activeSubagentTarget?.sourceSessionId === tab.sessionId
        ? input.activeSubagentTarget.subagentId
        : null;
    const cached = resolvedMemberTabCache.get(tab);
    if (
      cached &&
      cached.isActive === isActive &&
      cached.activeSubagentId === tabActiveSubagentId &&
      cached.onOpenFilePath === onOpenFilePath &&
      cached.onOpenSubagentTab === input.onOpenSubagentTab &&
      cached.onSessionSubagentsChange === input.onSessionSubagentsChange &&
      cached.renderMemberTabContent === renderMemberTabContent
    ) {
      return cached.resolvedTab;
    }
    const resolvedTab: SessionWorkspaceMemberTab = {
      ...tab,
      content: renderMemberTabContent(tab.sessionId, {
        isActive,
        activeSubagentId: tabActiveSubagentId,
        onOpenFilePath,
        onOpenSubagentTab: input.onOpenSubagentTab,
        onSessionSubagentsChange: input.onSessionSubagentsChange,
      }),
    };
    resolvedMemberTabCache.set(tab, {
      isActive,
      activeSubagentId: tabActiveSubagentId,
      onOpenFilePath,
      onOpenSubagentTab: input.onOpenSubagentTab,
      onSessionSubagentsChange: input.onSessionSubagentsChange,
      renderMemberTabContent,
      resolvedTab,
    });
    return resolvedTab;
  });
}

export function useResolvedMemberTabs(
  input: ResolveMemberTabsOptions & {
    memberTabsBySessionId?: Readonly<
      Record<number, SessionWorkspaceMemberTab[]>
    >;
  },
): SessionWorkspaceMemberTab[] | undefined {
  const {
    selectedSessionId,
    memberTabsBySessionId,
    activeMemberSessionId,
    activeSubagentTarget,
    isActivityVisible,
    renderMemberTabContent,
    openFilePathForSession,
    onOpenSubagentTab,
    onSessionSubagentsChange,
  } = input;
  const rawMemberTabs =
    selectedSessionId !== null
      ? memberTabsBySessionId?.[selectedSessionId]
      : undefined;

  return useMemo(
    () =>
      resolveMemberTabsForPane({
        selectedSessionId,
        memberTabs: rawMemberTabs,
        activeMemberSessionId,
        activeSubagentTarget,
        isActivityVisible,
        renderMemberTabContent,
        openFilePathForSession,
        onOpenSubagentTab,
        onSessionSubagentsChange,
      }),
    [
      activeMemberSessionId,
      activeSubagentTarget,
      isActivityVisible,
      onOpenSubagentTab,
      onSessionSubagentsChange,
      openFilePathForSession,
      rawMemberTabs,
      renderMemberTabContent,
      selectedSessionId,
    ],
  );
}
