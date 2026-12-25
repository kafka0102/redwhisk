import type {
  WorkspaceCommitChangedFile,
  WorkspaceChangedFile,
  WorkspaceFileContent,
} from "./session-workspace-commands";
import type { WorkspaceDiffTab } from "../../../shared/workspace/diff-viewer";
import type { MultiDiffViewState } from "../../../shared/workspace/multi-diff-types";

export interface SessionWorkspaceFile {
  fileName: string;
  filePath: string;
}

export interface SessionWorkspaceFileTab extends SessionWorkspaceFile {
  content: WorkspaceFileContent | null;
  isLoading: boolean;
  errorMessage: string | null;
  needsRehydrate?: boolean;
}

/** Session 变更类 tab：单文件 diff 与提交全部更改互斥共用同一槽位。 */
export type SessionWorkspaceChangeTab =
  | SessionWorkspaceSingleFileChangeTab
  | SessionWorkspaceMultiDiffChangeTab;

export interface SessionWorkspaceSingleFileChangeTab extends WorkspaceDiffTab {
  mode: "file";
  change: WorkspaceChangedFile | WorkspaceCommitChangedFile;
  commitHash?: string | null;
  needsRehydrate?: boolean;
}

export interface SessionWorkspaceMultiDiffChangeTab {
  mode: "multi";
  /** 短 hash + 空格 + 提交主题行（UI 层 CSS 截断过长文本）。 */
  label: string;
  commitHash: string;
  multiDiff: MultiDiffViewState;
  needsRehydrate?: boolean;
}

export type SessionWorkspaceToolTabKind =
  | `terminal:${number}`
  | `browser:${number}`;
export type SessionWorkspaceSubagentTabKind = `subagent:${string}`;
export type SessionWorkspaceMemberTabKind = `member:${number}`;
export type SessionWorkspaceTabKind =
  | "session"
  | "file"
  | "changes"
  | SessionWorkspaceToolTabKind
  | SessionWorkspaceSubagentTabKind
  | SessionWorkspaceMemberTabKind;
export type SessionSidePanelTab =
  | "issue"
  | "changes"
  | "files"
  | "members"
  | "subagent";

export interface SidePanelTabAvailability {
  hasMembersPanel: boolean;
  hasSubagentsPanel: boolean;
}

/**
 * 右侧栏有效 Tab 回落唯一真源：
 * - `members` 无成员面板时回落 `issue`；
 * - `subagent` 无 Subagent 面板时优先回落 `members`，否则回落 `issue`；
 * - 其余原样返回。
 */
export function resolveEffectiveSidePanelTab(
  tab: SessionSidePanelTab,
  availability: SidePanelTabAvailability,
): SessionSidePanelTab {
  if (tab === "members" && !availability.hasMembersPanel) {
    return "issue";
  }
  if (tab === "subagent" && !availability.hasSubagentsPanel) {
    return availability.hasMembersPanel ? "members" : "issue";
  }
  return tab;
}

const SUBAGENT_TAB_PREFIX = "subagent:";
const MEMBER_TAB_PREFIX = "member:";

export function makeMemberWorkspaceTab(
  sessionId: number,
): SessionWorkspaceMemberTabKind {
  return `${MEMBER_TAB_PREFIX}${sessionId}`;
}

export function isMemberWorkspaceTab(
  tab: SessionWorkspaceTabKind | null | undefined,
): tab is SessionWorkspaceMemberTabKind {
  if (typeof tab !== "string" || !tab.startsWith(MEMBER_TAB_PREFIX)) {
    return false;
  }
  const rawId = tab.slice(MEMBER_TAB_PREFIX.length);
  return rawId === "0" || /^[1-9]\d*$/.test(rawId);
}

export function parseMemberTabSessionId(
  tab: SessionWorkspaceTabKind | null | undefined,
): number | null {
  if (!isMemberWorkspaceTab(tab)) {
    return null;
  }
  const parsed = Number(tab.slice(MEMBER_TAB_PREFIX.length));
  return Number.isSafeInteger(parsed) ? parsed : null;
}

const TEAM_SUBAGENT_KEY_RE = /^session:([1-9]\d*):(.+)$/;

export interface ParsedSubagentTabTarget {
  sourceSessionId: number | null;
  subagentId: string;
}

export function makeTeamSubagentKey(
  sourceSessionId: number,
  subagentId: string,
): string {
  return `session:${sourceSessionId}:${subagentId}`;
}

export function parseSubagentTabTarget(
  rawKey: string,
): ParsedSubagentTabTarget {
  const match = TEAM_SUBAGENT_KEY_RE.exec(rawKey);
  if (!match) {
    return { sourceSessionId: null, subagentId: rawKey };
  }
  const parsedId = Number(match[1]);
  if (!Number.isSafeInteger(parsedId)) {
    return { sourceSessionId: null, subagentId: rawKey };
  }
  return { sourceSessionId: parsedId, subagentId: match[2] };
}

export function toSubagentWorkspaceTab(
  subagentId: string,
): SessionWorkspaceSubagentTabKind {
  return `${SUBAGENT_TAB_PREFIX}${subagentId}`;
}

export function isSubagentWorkspaceTab(
  tab: SessionWorkspaceTabKind | null | undefined,
): tab is SessionWorkspaceSubagentTabKind {
  return (
    typeof tab === "string" &&
    tab.startsWith(SUBAGENT_TAB_PREFIX) &&
    tab.length > SUBAGENT_TAB_PREFIX.length
  );
}

export function getSubagentIdFromWorkspaceTab(
  tab: SessionWorkspaceTabKind | null | undefined,
): string | null {
  if (!isSubagentWorkspaceTab(tab)) {
    return null;
  }
  return tab.slice(SUBAGENT_TAB_PREFIX.length);
}

/**
 * 组装提交级变更 tab 标签：`短 hash +（摘要态）摘要标识 + 空格 + 主题行`；
 * 无主题时省略主题行。`viewTag` 为已本地化的摘要标识（变更摘要态才传入），
 * 使标签能看出进入的是摘要视图。
 */
export function formatCommitChangeTabLabel(
  shortHash: string,
  message: string,
  viewTag?: string | null,
): string {
  const subject = message.trim();
  const label = viewTag ? `${shortHash} ${viewTag}` : shortHash;
  return subject.length > 0 ? `${label} ${subject}` : label;
}

export function isSingleFileChangeTab(
  tab: SessionWorkspaceChangeTab | null | undefined,
): tab is SessionWorkspaceSingleFileChangeTab {
  return tab?.mode === "file";
}

export function isMultiDiffChangeTab(
  tab: SessionWorkspaceChangeTab | null | undefined,
): tab is SessionWorkspaceMultiDiffChangeTab {
  return tab?.mode === "multi";
}

export function getChangeTabLabel(tab: SessionWorkspaceChangeTab): string {
  return tab.mode === "multi" ? tab.label : tab.fileName;
}
