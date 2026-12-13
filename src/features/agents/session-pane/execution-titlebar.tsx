import { Bot, MessageSquare, Pencil, Users } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import type { ExecutionKind } from "../single-window/execution-card-model";

export interface ExecutionTitlebarLinkedIssue {
  issueId: number;
  issueNumber: number;
}

export interface ExecutionTitlebarProps {
  executionKind: ExecutionKind;
  title: string;
  teamName?: string | null;
  linkedIssue?: ExecutionTitlebarLinkedIssue | null;
  canRename?: boolean;
  isRenaming?: boolean;
  dragRegion?: boolean;
  actions?: ReactNode;
  onOpenIssue?: (issueId: number) => void;
  onRequestRename?: () => void;
}

const EXECUTION_KIND_META: Record<
  ExecutionKind,
  { Icon: typeof Users; labelKey: string }
> = {
  team: { Icon: Users, labelKey: "singleWindow.executionKindTeam" },
  agent: { Icon: Bot, labelKey: "singleWindow.executionKindAgent" },
  chat: { Icon: MessageSquare, labelKey: "singleWindow.executionKindChat" },
};

/**
 * 中区执行工作区独立纯标题行：
 * 左侧呈现三色形态图标、纯实际标题（不含模型名）、可选小队徽章与可点击 `#ID` Issue 跳转按钮；
 * 右侧承接统一拆分动作按钮与下拉菜单。
 */
export function ExecutionTitlebar({
  executionKind,
  title,
  teamName = null,
  linkedIssue = null,
  canRename = false,
  isRenaming = false,
  dragRegion = false,
  actions,
  onOpenIssue,
  onRequestRename,
}: ExecutionTitlebarProps): ReactElement {
  const { t } = useI18n();
  const { Icon: KindIcon, labelKey } = EXECUTION_KIND_META[executionKind];
  const kindLabel = t(labelKey);
  const trimmedTeamName = teamName?.trim() || null;

  return (
    <div
      className="exec-titlebar"
      data-tauri-drag-region={dragRegion ? "deep" : undefined}
    >
      <div className="exec-titlebar__left">
        <span
          aria-label={kindLabel}
          className={`exec-kind-ico exec-kind-ico--${executionKind}`}
          title={kindLabel}
        >
          <KindIcon aria-hidden="true" size={14} strokeWidth={1.9} />
        </span>

        {canRename && onRequestRename ? (
          <button
            aria-label={t("agentsFeature.editSessionTitle")}
            className="exec-titlebar__title-btn"
            data-tauri-drag-region={dragRegion ? "false" : undefined}
            disabled={isRenaming}
            title={t("agentsFeature.editSessionTitle")}
            type="button"
            onClick={onRequestRename}
          >
            <strong className="exec-titlebar__title">{title}</strong>
            <Pencil
              aria-hidden="true"
              className="exec-titlebar__rename-ico"
              size={12}
              strokeWidth={1.8}
            />
          </button>
        ) : (
          <strong className="exec-titlebar__title">{title}</strong>
        )}

        {trimmedTeamName ? (
          <span className="exec-titlebar__badge">{trimmedTeamName}</span>
        ) : null}

        {linkedIssue ? (
          <button
            aria-label={`#${linkedIssue.issueNumber} ${t("agentsFeature.viewIssueDetail")}`}
            className="exec-titlebar__issue-link"
            data-tauri-drag-region={dragRegion ? "false" : undefined}
            title={t("agentsFeature.viewIssueDetail")}
            type="button"
            onClick={() => onOpenIssue?.(linkedIssue.issueId)}
          >
            {`#${linkedIssue.issueNumber}`}
          </button>
        ) : null}
      </div>

      {actions ? (
        <div
          className="exec-titlebar__right"
          data-tauri-drag-region={dragRegion ? "false" : undefined}
        >
          {actions}
        </div>
      ) : null}
    </div>
  );
}
