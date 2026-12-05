import { LoaderCircle, Pencil } from "lucide-react";
import { useState, type MouseEvent, type ReactElement } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
} from "@/components/ui/context-menu";
import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import {
  formatSessionTitle,
  shouldShowRunningSpinner,
} from "../../features/agents/agent-session-formatters";
import { formatAgentTypeLabel } from "../../features/agents/agent-visuals";
import { useI18n } from "../../shared/i18n/i18n";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import type { ProjectSummary } from "../app";
import { SidebarSessionTitleEditor } from "./single-window-sidebar-session-edit";
import { formatRelativeSessionTime } from "./single-window-types";

export interface SingleWindowSidebarSessionRowProps {
  session: AgentSessionListItem;
  project?: ProjectSummary;
  isActive: boolean;
  isAllScope: boolean;
  onSelectSession: (session: AgentSessionListItem) => void;
  onRenameSession?: (sessionId: number, title: string) => Promise<void>;
}

export function SingleWindowSidebarSessionRow({
  session,
  project,
  isActive,
  isAllScope,
  onSelectSession,
  onRenameSession,
}: SingleWindowSidebarSessionRowProps): ReactElement {
  const { t } = useI18n();
  const canRename = session.issueId === null && onRenameSession !== undefined;
  const [isEditing, setIsEditing] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(
    null,
  );

  const projectName = project?.name ?? session.projectName;
  const projectColor = getProjectIconColor({
    id: session.projectId,
    name: projectName,
    path: project?.path ?? session.workingDir,
  });
  const agentName =
    session.agentProfileName.trim() || formatAgentTypeLabel(session.agentType);
  const timeLabel = formatRelativeSessionTime(
    session.lastActiveAt || session.startedAt,
    t,
  );
  const displayTitle = formatSessionTitle(session);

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
          <span className="sw-session-row-top">
            <span className="sw-session-title">{displayTitle}</span>
            {shouldShowRunningSpinner(session) ? (
              <LoaderCircle
                aria-hidden="true"
                size={12}
                strokeWidth={2}
                className="sw-session-running-spinner"
              />
            ) : session.status === "running" ? (
              <span
                aria-hidden="true"
                className="sw-status-dot sw-status-dot--running"
              />
            ) : null}
          </span>
          <span className="sw-session-meta">
            {isAllScope ? (
              <>
                <span
                  className="sw-proj-chip"
                  data-testid="session-project-chip"
                >
                  <span
                    aria-hidden="true"
                    className="sw-project-dot"
                    style={{ backgroundColor: projectColor }}
                  />
                  <span className="sw-proj-chip__name">{projectName}</span>
                </span>
                <span aria-hidden="true">·</span>
              </>
            ) : null}
            <span className="sw-session-agent">{agentName}</span>
            {timeLabel ? (
              <span className="sw-session-time">{timeLabel}</span>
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
