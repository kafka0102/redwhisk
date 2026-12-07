import { GitBranch, Globe, Plus, Terminal, X } from "lucide-react";
import type { ReactNode } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../../components/ui";
import { SessionFileViewer } from "./session-file-viewer";
import {
  useSessionChangeDiffMarkdownPreviewCleanup,
  useSessionFileReadingPositionCleanup,
} from "./use-session-file-reading-position-cleanup";
import { SessionChangeDiff } from "./session-change-diff";
import { useI18n } from "../../../shared/i18n/i18n";
import type {
  AgentSessionStatus,
  AgentType,
  IssueStatus,
} from "../agent-session-commands";
import { SessionDisplayModeSwitch } from "./session-display-mode-switch";
import { getAgentLogoSrc } from "../agent-visuals";
import { MultiDiffViewer } from "../../../shared/workspace/multi-diff-viewer";
import type { SubagentStatus } from "../message-stream/message-stream-types";
import { getSubagentStatusDotClass } from "../message-stream/subagent-roster";
import type {
  SessionWorkspaceChangeTab,
  SessionWorkspaceFileTab,
  SessionWorkspaceSubagentTabKind,
  SessionWorkspaceTabKind,
  SessionWorkspaceToolTabKind,
} from "./session-workspace-types";
import {
  getChangeTabLabel,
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

interface SessionWorkspaceTabsProps {
  activeTab: SessionWorkspaceTabKind;
  changeTab: SessionWorkspaceChangeTab | null;
  fileTab: SessionWorkspaceFileTab | null;
  projectId: number;
  sessionId: number;
  workspacePath?: string | null;
  sessionAgentType: AgentType;
  sessionDisplayMode?: "json" | "tui";
  sessionIssueStatus?: IssueStatus | null;
  sessionStatus?: AgentSessionStatus;
  sessionContent: ReactNode;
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
  sessionDisplayMode,
  sessionIssueStatus,
  sessionStatus,
  sessionContent,
  subagentTabs = [],
  toolTabs,
  singleRowTopbar = false,
  rightActions,
  onCloseTab,
  onCreateBrowserTab,
  onCreateTerminalTab,
  onSelectTab,
}: SessionWorkspaceTabsProps) {
  const { messages } = useI18n();
  const selectedTab = getSelectedTab(
    activeTab,
    fileTab,
    changeTab,
    toolTabs,
    subagentTabs,
  );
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

  const displayModeSwitchNode =
    sessionDisplayMode && sessionStatus ? (
      <SessionDisplayModeSwitch
        agentType={sessionAgentType}
        displayMode={sessionDisplayMode}
        issueStatus={sessionIssueStatus ?? null}
        projectId={projectId}
        sessionId={sessionId}
        sessionStatus={sessionStatus}
      />
    ) : null;

  const tabListNode = (
    <div className="session-workspace-tabs__list" role="tablist">
      <button
        aria-selected={selectedTab === "session"}
        className="session-workspace-tabs__tab"
        role="tab"
        type="button"
        onClick={() => onSelectTab("session")}
      >
        <img
          alt=""
          aria-hidden="true"
          className="session-workspace-tabs__agent-icon"
          src={getAgentLogoSrc(sessionAgentType)}
        />
        {messages.agentsFeature.sessionTab}
      </button>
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
      {singleRowTopbar ? null : displayModeSwitchNode}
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
          <div
            className="session-workspace-tabs__right-actions"
            data-tauri-drag-region="false"
          >
            {displayModeSwitchNode}
            {rightActions}
          </div>
        </div>
      ) : (
        tabListNode
      )}
      <div className="session-workspace-tabs__content" role="tabpanel">
        {/* 常驻渲染所有 tab 内容，用 hidden 属性切换显隐。
            避免条件渲染导致切 tab 时 AgentSessionView / xterm / iframe 卸载重挂载，
            这是切 tab 主线程卡顿的根因（违反 agent-development-rules.md L153/L225
            「不得卸载结构化消息流」）。 */}
        {sessionContent ? (
          <div
            className="session-workspace-tabs__pane"
            hidden={selectedTab !== "session"}
          >
            {sessionContent}
          </div>
        ) : null}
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
            <SessionFileViewer
              projectId={projectId}
              sessionId={sessionId}
              tab={fileTab}
              workspacePath={workspacePath}
            />
          </div>
        ) : null}
        {changeTab ? (
          <div
            className="session-workspace-tabs__pane"
            hidden={selectedTab !== "changes"}
          >
            {changeTab.mode === "multi" ? (
              <MultiDiffViewer
                key={changeTab.commitHash}
                state={changeTab.multiDiff}
              />
            ) : (
              <SessionChangeDiff
                key={`${changeTab.commitHash ?? "worktree"}:${changeTab.filePath}`}
                projectId={projectId}
                sessionId={sessionId}
                tab={changeTab}
                workspacePath={workspacePath}
              />
            )}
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

function getSelectedTab(
  activeTab: SessionWorkspaceTabKind,
  fileTab: SessionWorkspaceFileTab | null,
  changeTab: SessionWorkspaceChangeTab | null,
  toolTabs: SessionWorkspaceToolTab[],
  subagentTabs: SessionWorkspaceSubagentTab[],
): SessionWorkspaceTabKind {
  if (activeTab === "file" && fileTab) {
    return "file";
  }

  if (activeTab === "changes" && changeTab) {
    return "changes";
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
