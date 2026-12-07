import { GitBranch, Pencil } from "lucide-react";
import { useState, type MouseEvent, type ReactElement } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
} from "@/components/ui/context-menu";
import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import {
  formatSessionStatusLabel,
  formatSessionTitle,
  getSessionStatusTone,
  resolveSessionBranchName,
} from "../../features/agents/agent-session-formatters";
import {
  formatAgentTypeLabel,
  getAgentLogoSrc,
} from "../../features/agents/agent-visuals";
import { useI18n } from "../../shared/i18n/i18n";
import type { ProjectSummary } from "../app";
import { SingleWindowProjectIcon } from "./single-window-project-icon";
import { SidebarSessionTitleEditor } from "./single-window-sidebar-session-edit";
import { formatRelativeSessionTime } from "./single-window-types";

export interface SingleWindowSidebarSessionRowProps {
  session: AgentSessionListItem;
  project?: ProjectSummary;
  projectIconDataUri?: string | null;
  isActive: boolean;
  onSelectSession: (session: AgentSessionListItem) => void;
  onRenameSession?: (sessionId: number, title: string) => Promise<void>;
}

export function SingleWindowSidebarSessionRow({
  session,
  project,
  projectIconDataUri = null,
  isActive,
  onSelectSession,
  onRenameSession,
}: SingleWindowSidebarSessionRowProps): ReactElement {
  const { messages, t } = useI18n();
  const canRename = session.issueId === null && onRenameSession !== undefined;
  const [isEditing, setIsEditing] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(
    null,
  );

  const projectName = project?.name ?? session.projectName;
  const agentName =
    session.agentProfileName.trim() || formatAgentTypeLabel(session.agentType);
  const timeLabel = formatRelativeSessionTime(
    session.lastActiveAt || session.startedAt,
    t,
  );
  const displayTitle = formatSessionTitle(session);
  const statusTone = getSessionStatusTone(session);
  const statusLabel = formatSessionStatusLabel(messages, session);
  const branchName = resolveSessionBranchName(session);

  function beginEdit() {
    if (!canRename) {
      return;
    }
    setMenuAnchor(null);
    setIsEditing(true);
  }

  function handleContextMenu(event: MouseEvent<HTMLButtonElement>) {
    if (!canRename) {
      return;
    }
    event.preventDefault();
    setMenuAnchor({ x: event.clientX, y: event.clientY });
  }

  return (
    <div role="listitem">
      {isEditing && canRename ? (
        <SidebarSessionTitleEditor
          initialTitle={displayTitle}
          isActive={isActive}
          onCancel={() => setIsEditing(false)}
          onCommit={async (nextTitle) => {
            await onRenameSession(session.sessionId, nextTitle);
            setIsEditing(false);
          }}
        />
      ) : (
        <button
          type="button"
          aria-pressed={isActive}
          className={`sw-session-item${isActive ? " is-active" : ""}`}
          onClick={() => onSelectSession(session)}
          onContextMenu={handleContextMenu}
          onDoubleClick={beginEdit}
        >
          <span className="sw-session-row-project">
            <SingleWindowProjectIcon
              projectName={projectName}
              iconDataUri={projectIconDataUri}
            />
            <span
              className="sw-session-project-name"
              data-testid="session-project-name"
            >
              {projectName}
            </span>
            {timeLabel ? (
              <span className="sw-session-time">{timeLabel}</span>
            ) : null}
          </span>
          <span className="sw-session-row-title">
            <span className="sw-session-dot-slot">
              <span
                aria-label={messages.agentsFeature.sessionStatus(statusLabel)}
                className={`sw-session-status-dot sw-session-status-dot--${statusTone}`}
              />
            </span>
            <span className="sw-session-title">{displayTitle}</span>
          </span>
          <span className="sw-session-meta">
            <img
              alt={agentName}
              title={agentName}
              className="sw-session-agent-logo"
              src={getAgentLogoSrc(session.agentType)}
            />
            {session.issueNumber != null ? (
              <span className="sw-session-meta-issue">
                {`#${session.issueNumber}`}
              </span>
            ) : null}
            {branchName ? (
              <span className="sw-session-meta-branch">
                <GitBranch
                  aria-hidden="true"
                  size={11}
                  strokeWidth={1.8}
                  className="sw-session-meta-branch-icon"
                />
                <span className="sw-session-meta-branch-name">
                  {branchName}
                </span>
              </span>
            ) : null}
          </span>
        </button>
      )}

      {canRename ? (
        <ContextMenu
          open={menuAnchor !== null}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) {
              setMenuAnchor(null);
            }
          }}
        >
          <ContextMenuContent anchor={menuAnchor}>
            <ContextMenuItem onClick={beginEdit}>
              <Pencil aria-hidden="true" size={13} strokeWidth={1.8} />
              {t("singleWindow.sessionRenameAction")}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      ) : null}
    </div>
  );
}
