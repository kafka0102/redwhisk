import { Bot, GitBranch, MessageSquare, Pencil, Users } from "lucide-react";
import { memo, useState, type MouseEvent, type ReactElement } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
} from "@/components/ui/context-menu";
import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import { formatSessionStatusLabel } from "../../features/agents/agent-session-formatters";
import {
  EMPTY_EXECUTION_ATTENTION_CONTEXT,
  type ExecutionAttentionContext,
} from "../../features/agents/single-window/execution-attention";
import {
  resolveExecutionCardViewModel,
  type ExecutionDisplayMeta,
  type ExecutionKind,
} from "../../features/agents/single-window/execution-card-model";
import {
  formatAgentTypeLabel,
  getAgentAbbr,
  getAgentLogoSrc,
} from "../../shared/agents/agent-visuals";
import { useI18n } from "../../shared/i18n/i18n";
import type { ProjectSummary } from "../app";
import { SidebarSessionTitleEditor } from "./single-window-sidebar-session-edit";
import { formatRelativeSessionTime } from "./single-window-types";

export interface SingleWindowSidebarSessionRowProps {
  session: AgentSessionListItem;
  project?: ProjectSummary;
  executionMeta?: ExecutionDisplayMeta;
  attentionContext?: ExecutionAttentionContext;
  hasUnreadAttention?: boolean;
  isActive: boolean;
  onSelectSession: (session: AgentSessionListItem) => void;
  onRenameSession?: (sessionId: number, title: string) => Promise<void>;
}

const EXECUTION_KIND_META: Record<
  ExecutionKind,
  { Icon: typeof Users; labelKey: string }
> = {
  team: { Icon: Users, labelKey: "singleWindow.executionKindTeam" },
  agent: { Icon: Bot, labelKey: "singleWindow.executionKindAgent" },
  chat: { Icon: MessageSquare, labelKey: "singleWindow.executionKindChat" },
};

function hasOptionalSessionId(
  set: ReadonlySet<number> | undefined,
  sessionId: number,
): boolean {
  return set ? set.has(sessionId) : false;
}

function getUnreadSoftConfirmState(
  set: ReadonlySet<number> | undefined,
  sessionId: number,
): boolean | null {
  return set ? set.has(sessionId) : null;
}

function hasSameSessionAttention(
  sessionId: number,
  prevAttention: ExecutionAttentionContext,
  nextAttention: ExecutionAttentionContext,
): boolean {
  if (prevAttention === nextAttention) {
    return true;
  }
  return (
    prevAttention.pendingPermissionSessionIds.has(sessionId) ===
      nextAttention.pendingPermissionSessionIds.has(sessionId) &&
    hasOptionalSessionId(
      prevAttention.externalWaitingConfirmSessionIds,
      sessionId,
    ) ===
      hasOptionalSessionId(
        nextAttention.externalWaitingConfirmSessionIds,
        sessionId,
      ) &&
    getUnreadSoftConfirmState(
      prevAttention.unreadSoftConfirmSessionIds,
      sessionId,
    ) ===
      getUnreadSoftConfirmState(
        nextAttention.unreadSoftConfirmSessionIds,
        sessionId,
      )
  );
}

function areSessionRowPropsEqual(
  prevProps: SingleWindowSidebarSessionRowProps,
  nextProps: SingleWindowSidebarSessionRowProps,
): boolean {
  return (
    prevProps.session === nextProps.session &&
    prevProps.project === nextProps.project &&
    prevProps.executionMeta === nextProps.executionMeta &&
    Boolean(prevProps.hasUnreadAttention) ===
      Boolean(nextProps.hasUnreadAttention) &&
    prevProps.isActive === nextProps.isActive &&
    prevProps.onSelectSession === nextProps.onSelectSession &&
    prevProps.onRenameSession === nextProps.onRenameSession &&
    hasSameSessionAttention(
      nextProps.session.sessionId,
      prevProps.attentionContext ?? EMPTY_EXECUTION_ATTENTION_CONTEXT,
      nextProps.attentionContext ?? EMPTY_EXECUTION_ATTENTION_CONTEXT,
    )
  );
}

export const SingleWindowSidebarSessionRow = memo(
  function SingleWindowSidebarSessionRow({
    session,
    project,
    executionMeta,
    attentionContext = EMPTY_EXECUTION_ATTENTION_CONTEXT,
    hasUnreadAttention = false,
    isActive,
    onSelectSession,
    onRenameSession,
  }: SingleWindowSidebarSessionRowProps): ReactElement {
    const { messages, t } = useI18n();
    const canRename = session.issueId === null && onRenameSession !== undefined;
    const [isEditing, setIsEditing] = useState(false);
    const [failedLogoSrc, setFailedLogoSrc] = useState<string | null>(null);
    const [menuAnchor, setMenuAnchor] = useState<{
      x: number;
      y: number;
    } | null>(null);

    const viewModel = resolveExecutionCardViewModel({
      session,
      projectName: project?.name,
      executionMeta,
      attentionContext,
    });
    const timeLabel = formatRelativeSessionTime(
      session.lastActiveAt || session.startedAt,
      t,
    );
    const statusLabel = formatSessionStatusLabel(messages, session);
    const { Icon: KindIcon, labelKey: kindLabelKey } =
      EXECUTION_KIND_META[viewModel.kind];
    const kindLabel = t(kindLabelKey);

    const agentName =
      viewModel.agentType === session.agentType &&
      session.agentProfileName.trim()
        ? session.agentProfileName.trim()
        : formatAgentTypeLabel(viewModel.agentType);
    const logoSrc = getAgentLogoSrc(viewModel.agentType);
    const showAgentLogo = Boolean(logoSrc) && failedLogoSrc !== logoSrc;
    const agentAbbr = getAgentAbbr(viewModel.agentType, agentName);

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
            initialTitle={viewModel.title}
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
            className={`sw-session-item exec-item${isActive ? " is-active" : ""}${
              hasUnreadAttention ? " exec-item--attention" : ""
            }`}
            onClick={() => onSelectSession(session)}
            onContextMenu={handleContextMenu}
            onDoubleClick={beginEdit}
          >
            <span className="sw-session-row-project exec-item__row1">
              <span
                className={`exec-kind-ico exec-kind-ico--${viewModel.kind}`}
                title={kindLabel}
              >
                <KindIcon aria-hidden="true" size={13} strokeWidth={1.9} />
              </span>
              <span
                className="sw-session-project-name exec-item__proj"
                data-testid="session-project-name"
              >
                {viewModel.projectName}
              </span>
              {timeLabel ? (
                <span className="sw-session-time exec-item__time">
                  {timeLabel}
                </span>
              ) : null}
            </span>

            <span className="sw-session-row-title exec-item__row2">
              <span className="sw-session-dot-slot exec-dot-slot">
                <span
                  aria-label={messages.agentsFeature.sessionStatus(statusLabel)}
                  className={`sw-session-status-dot exec-dot exec-dot--${viewModel.statusTone}`}
                />
              </span>
              <span className="sw-session-title exec-item__title">
                {viewModel.title}
              </span>
            </span>

            <span className="sw-session-meta exec-item__row3">
              <span className="exec-item__left-meta">
                {showAgentLogo ? (
                  <span className="agent-brand-ico" title={agentName}>
                    <img
                      alt={agentName}
                      className="sw-session-agent-logo"
                      src={logoSrc}
                      onError={() => setFailedLogoSrc(logoSrc)}
                    />
                  </span>
                ) : (
                  <span
                    aria-label={agentName}
                    className="agent-mini-ico"
                    title={agentName}
                  >
                    {agentAbbr}
                  </span>
                )}
                {viewModel.kind === "team" && viewModel.stageLabel ? (
                  <span className="exec-item__stage">
                    {viewModel.stageLabel}
                  </span>
                ) : null}
                {viewModel.kind === "team" &&
                viewModel.stageLabel &&
                viewModel.worktreeLabel ? (
                  <span aria-hidden="true" className="exec-item__sep">
                    ·
                  </span>
                ) : null}
                {viewModel.worktreeLabel ? (
                  <span
                    className="sw-session-meta-branch exec-item__wt"
                    title={viewModel.fullWorktreeBranch}
                  >
                    <GitBranch
                      aria-hidden="true"
                      size={11}
                      strokeWidth={1.8}
                      className="sw-session-meta-branch-icon"
                    />
                    <span className="sw-session-meta-branch-name">
                      {viewModel.worktreeLabel}
                    </span>
                  </span>
                ) : null}
              </span>
              {viewModel.issueBadge ? (
                <span className="sw-session-meta-issue exec-item__issue-id">
                  {viewModel.issueBadge}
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
  },
  areSessionRowPropsEqual,
);
