import { GitBranch, Globe, Plus, Terminal, Users, X } from "lucide-react";
import { Suspense, type ReactNode } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../../components/ui";
import {
  LazyMultiDiffViewer,
  LazySessionChangeDiff,
  LazySessionFileViewer,
} from "./session-workspace-lazy-views";
import {
  useSessionChangeDiffMarkdownPreviewCleanup,
  useSessionFileReadingPositionCleanup,
} from "./use-session-file-reading-position-cleanup";
import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentType } from "../agent-session-commands";
import { getAgentLogoSrc } from "../agent-visuals";
import type { SubagentStatus } from "../message-stream/message-stream-types";
import { getSubagentStatusDotClass } from "../message-stream/subagent-roster";
import type { ExecutionKind } from "../single-window/execution-card-model";
import type {
  SessionWorkspaceChangeTab,
  SessionWorkspaceFileTab,
  SessionWorkspaceMemberTabKind,
  SessionWorkspaceSubagentTabKind,
  SessionWorkspaceTabKind,
  SessionWorkspaceToolTabKind,
} from "./session-workspace-types";
import {
  getChangeTabLabel,
  isMemberWorkspaceTab,
  isSubagentWorkspaceTab,
} from "./session-workspace-types";

export interface SessionWorkspaceToolTab {
  id: SessionWorkspaceToolTabKind;
  content: ReactNode;
  kind: "terminal" | "browser";
  label: string;
}

export interface SessionWorkspaceSubagentTab {
  id: SessionWorkspaceSubagentTabKind;
  subagentId: string;
  label: string;
  isRunning: boolean;
  status?: SubagentStatus;
  content: ReactNode;
}

export type SessionWorkspaceMemberTabStatus =
  | "running"
  | "waiting_approval"
  | "completed"
  | "stopped";

export interface SessionWorkspaceMemberTab {
  id: SessionWorkspaceMemberTabKind;
  sessionId: number;
  label: string;
  status: SessionWorkspaceMemberTabStatus;
  content: ReactNode;
}

interface SessionWorkspaceTabsProps {
  activeTab: SessionWorkspaceTabKind;
  changeTab: SessionWorkspaceChangeTab | null;
  fileTab: SessionWorkspaceFileTab | null;
  projectId: number;
  sessionId: number;
  workspacePath?: string | null;
  sessionAgentType: AgentType;
  executionKind?: ExecutionKind;
  sessionContent: ReactNode;
  teamCollabContent?: ReactNode;
  memberTabs?: SessionWorkspaceMemberTab[];
  subagentTabs?: SessionWorkspaceSubagentTab[];
  toolTabs: SessionWorkspaceToolTab[];
  singleRowTopbar?: boolean;
  rightActions?: ReactNode;
  onCloseTab: (tab: Exclude<SessionWorkspaceTabKind, "session">) => void;
  onCreateBrowserTab: () => void;
  onCreateTerminalTab: () => void;
  onSelectTab: (tab: SessionWorkspaceTabKind) => void;
}

export function SessionWorkspaceTabs({
  activeTab,
  changeTab,
  fileTab,
  projectId,
  sessionId,
  workspacePath = null,
  sessionAgentType,
  executionKind,
  sessionContent,
  teamCollabContent,
  memberTabs = [],
  subagentTabs = [],
  toolTabs,
  singleRowTopbar = false,
  rightActions,
  onCloseTab,
  onCreateBrowserTab,
  onCreateTerminalTab,
  onSelectTab,
}: SessionWorkspaceTabsProps) {
  const { messages, t } = useI18n();
  const selectedTab = getSelectedTab(
    activeTab,
    fileTab,
    changeTab,
    toolTabs,
    subagentTabs,
    memberTabs,
  );
  const isTeamExecution = executionKind === "team";
  const primaryTabLabel = isTeamExecution
    ? t("agentsFeature.teamCollabTab")
    : singleRowTopbar || executionKind !== undefined
      ? t("agentsFeature.mainSessionTab")
      : messages.agentsFeature.sessionTab;
  const primarySessionContent = isTeamExecution
    ? (teamCollabContent ?? sessionContent)
    : sessionContent;
  useSessionFileReadingPositionCleanup(
    projectId,
    sessionId,
    fileTab?.filePath ?? null,
  );
  const activeSingleFileChangePath =
    changeTab?.mode === "file" ? changeTab.filePath : null;
  const activeSingleFileChangeCommitHash =
    changeTab?.mode === "file" ? (changeTab.commitHash ?? null) : null;
  useSessionChangeDiffMarkdownPreviewCleanup(
    projectId,
    sessionId,
    activeSingleFileChangePath,
    activeSingleFileChangeCommitHash,
  );

  const tabListNode = (
    <div className="session-workspace-tabs__list" role="tablist">
      <button
        aria-selected={selectedTab === "session"}
        className="session-workspace-tabs__tab"
        role="tab"
        type="button"
        onClick={() => onSelectTab("session")}
      >
        {isTeamExecution ? (
          <Users
            aria-hidden="true"
            className="session-workspace-tabs__team-icon"
            size={14}
            strokeWidth={1.9}
          />
        ) : (
          <img
            alt=""
            aria-hidden="true"
            className="session-workspace-tabs__agent-icon"
            src={getAgentLogoSrc(sessionAgentType)}
          />
        )}
        {primaryTabLabel}
      </button>
      {memberTabs.map((tab) => (
        <ClosableWorkspaceTab
          key={tab.id}
          closeLabel={messages.agentsFeature.closeTab(tab.label)}
          disableDragRegion={singleRowTopbar}
          icon={
            <span
              aria-hidden="true"
              className={getMemberStatusDotClass(tab.status)}
            />
          }
          label={tab.label}
          selected={selectedTab === tab.id}
          tab={tab.id}
          onCloseTab={onCloseTab}
          onSelectTab={onSelectTab}
        />
      ))}
      {subagentTabs.map((tab) => (
        <ClosableWorkspaceTab
          key={tab.id}
          closeLabel={messages.agentsFeature.closeTab(tab.label)}
          disableDragRegion={singleRowTopbar}
          icon={
            <span
              aria-hidden="true"
              className={getSubagentStatusDotClass(
                tab.status ?? (tab.isRunning ? "running" : "ended"),
              )}
            />
          }
          label={tab.label}
          selected={selectedTab === tab.id}
          tab={tab.id}
          onCloseTab={onCloseTab}
          onSelectTab={onSelectTab}
        />
      ))}
      {toolTabs.map((tab) => (
        <ClosableWorkspaceTab
          key={tab.id}
          closeLabel={messages.agentsFeature.closeTab(tab.label)}
          disableDragRegion={singleRowTopbar}
          icon={
            tab.kind === "terminal" ? (
              <Terminal aria-hidden="true" size={14} strokeWidth={1.8} />
            ) : (
              <Globe aria-hidden="true" size={14} strokeWidth={1.8} />
            )
          }
          label={tab.label}
          selected={selectedTab === tab.id}
          tab={tab.id}
          onCloseTab={onCloseTab}
          onSelectTab={onSelectTab}
        />
      ))}
      {fileTab ? (
        <ClosableWorkspaceTab
          closeLabel={messages.agentsFeature.closeTab(fileTab.fileName)}
          disableDragRegion={singleRowTopbar}
          label={fileTab.fileName}
          selected={selectedTab === "file"}
          tab="file"
          onCloseTab={onCloseTab}
          onSelectTab={onSelectTab}
        />
      ) : null}
      {changeTab ? (
        <ClosableWorkspaceTab
          closeLabel={messages.agentsFeature.closeTab(
            getChangeTabLabel(changeTab),
          )}
          disableDragRegion={singleRowTopbar}
          icon={<GitBranch aria-hidden="true" size={14} strokeWidth={1.8} />}
          label={getChangeTabLabel(changeTab)}
          selected={selectedTab === "changes"}
          tab="changes"
          onCloseTab={onCloseTab}
          onSelectTab={onSelectTab}
        />
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={messages.agentsFeature.addSessionTool}
          className="session-workspace-tabs__add"
        >
          <Plus aria-hidden="true" size={14} strokeWidth={2} />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="session-workspace-tabs__menu"
        >
          <DropdownMenuItem onClick={onCreateTerminalTab}>
            <Terminal aria-hidden="true" size={14} strokeWidth={1.8} />
            {messages.agentsFeature.terminalTool}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onCreateBrowserTab}>
            <Globe aria-hidden="true" size={14} strokeWidth={1.8} />
            {messages.agentsFeature.browserTool}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  return (
    <div
      className={
        singleRowTopbar
          ? "session-workspace-tabs session-workspace-tabs--single-row"
          : "session-workspace-tabs"
      }
    >
      {singleRowTopbar ? (
        <div
          className="session-workspace-tabs__topbar"
          data-tauri-drag-region="deep"
        >
          {tabListNode}
          {rightActions ? (
            <div
              className="session-workspace-tabs__right-actions"
              data-tauri-drag-region="false"
            >
              {rightActions}
            </div>
          ) : null}
        </div>
      ) : (
        tabListNode
      )}
      <div className="session-workspace-tabs__content" role="tabpanel">
        {/* 常驻渲染所有 tab 内容，用 hidden 属性切换显隐。
            避免条件渲染导致切 tab 时 AgentSessionView / xterm / iframe 卸载重挂载，
            这是切 tab 主线程卡顿的根因（违反 agent-development-rules.md L153/L225
            「不得卸载结构化消息流」）。 */}
        {primarySessionContent ? (
          <div
            className="session-workspace-tabs__pane"
            hidden={selectedTab !== "session"}
          >
            {primarySessionContent}
          </div>
        ) : null}
        {memberTabs.map((tab) => (
          <div
            key={tab.id}
            className="session-workspace-tabs__pane"
            hidden={selectedTab !== tab.id}
          >
            {tab.content}
          </div>
        ))}
        {subagentTabs.map((tab) => (
          <div
            key={tab.id}
            className="session-workspace-tabs__pane"
            hidden={selectedTab !== tab.id}
          >
            {tab.content}
          </div>
        ))}
        {toolTabs.map((tab) => (
          <div
            key={tab.id}
            className="session-workspace-tabs__pane"
            hidden={selectedTab !== tab.id}
          >
            {tab.content}
          </div>
        ))}
        {fileTab ? (
          <div
            className="session-workspace-tabs__pane"
            hidden={selectedTab !== "file"}
          >
            <Suspense fallback={null}>
              <LazySessionFileViewer
                projectId={projectId}
                sessionId={sessionId}
                tab={fileTab}
                workspacePath={workspacePath}
              />
            </Suspense>
          </div>
        ) : null}
        {changeTab ? (
          <div
            className="session-workspace-tabs__pane"
            hidden={selectedTab !== "changes"}
          >
            <Suspense fallback={null}>
              {changeTab.mode === "multi" ? (
                <LazyMultiDiffViewer
                  key={changeTab.commitHash}
                  state={changeTab.multiDiff}
                />
              ) : (
                <LazySessionChangeDiff
                  key={`${changeTab.commitHash ?? "worktree"}:${changeTab.filePath}`}
                  projectId={projectId}
                  sessionId={sessionId}
                  tab={changeTab}
                  workspacePath={workspacePath}
                />
              )}
            </Suspense>
          </div>
        ) : null}
      </div>
    </div>
  );
}

interface ClosableWorkspaceTabProps {
  closeLabel: string;
  disableDragRegion?: boolean;
  icon?: ReactNode;
  label: string;
  selected: boolean;
  tab: Exclude<SessionWorkspaceTabKind, "session">;
  onCloseTab: (tab: Exclude<SessionWorkspaceTabKind, "session">) => void;
  onSelectTab: (tab: SessionWorkspaceTabKind) => void;
}

function ClosableWorkspaceTab({
  closeLabel,
  disableDragRegion = false,
  icon,
  label,
  selected,
  tab,
  onCloseTab,
  onSelectTab,
}: ClosableWorkspaceTabProps) {
  return (
    <span
      className={`session-workspace-tabs__closable-tab${
        selected ? " session-workspace-tabs__closable-tab--selected" : ""
      }`}
      data-tauri-drag-region={disableDragRegion ? "false" : undefined}
    >
      <button
        aria-selected={selected}
        className="session-workspace-tabs__tab"
        role="tab"
        type="button"
        onClick={() => onSelectTab(tab)}
      >
        {icon}
        <span className="session-workspace-tabs__label">{label}</span>
      </button>
      <button
        aria-label={closeLabel}
        className="session-workspace-tabs__close"
        type="button"
        onClick={() => onCloseTab(tab)}
      >
        <X aria-hidden="true" size={13} strokeWidth={1.8} />
      </button>
    </span>
  );
}

function getMemberStatusDotClass(
  status: SessionWorkspaceMemberTabStatus,
): string {
  switch (status) {
    case "waiting_approval":
      return "exec-dot exec-dot--confirm";
    case "running":
      return "exec-dot exec-dot--running";
    case "completed":
      return "exec-dot exec-dot--done";
    case "stopped":
      return "exec-dot exec-dot--stopped";
  }
}

function getSelectedTab(
  activeTab: SessionWorkspaceTabKind,
  fileTab: SessionWorkspaceFileTab | null,
  changeTab: SessionWorkspaceChangeTab | null,
  toolTabs: SessionWorkspaceToolTab[],
  subagentTabs: SessionWorkspaceSubagentTab[],
  memberTabs: SessionWorkspaceMemberTab[],
): SessionWorkspaceTabKind {
  if (activeTab === "file" && fileTab) {
    return "file";
  }

  if (activeTab === "changes" && changeTab) {
    return "changes";
  }

  if (
    isMemberWorkspaceTab(activeTab) &&
    memberTabs.some((tab) => tab.id === activeTab)
  ) {
    return activeTab;
  }

  if (
    isSubagentWorkspaceTab(activeTab) &&
    subagentTabs.some((tab) => tab.id === activeTab)
  ) {
    return activeTab;
  }

  if (toolTabs.some((tab) => tab.id === activeTab)) {
    return activeTab;
  }

  return "session";
}
