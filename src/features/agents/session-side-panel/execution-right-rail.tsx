import { FileText, Folder, GitBranch, Layers, Users } from "lucide-react";
import type { ReactElement } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import type { SessionSidePanelTab } from "../session-workspace/session-workspace-types";
import type { ExecutionKind } from "../single-window/execution-card-model";
import type { TeamMemberCardItem } from "./session-subagent-panel";

export interface ExecutionRightRailProps {
  activeTab: SessionSidePanelTab | null;
  isOpen: boolean;
  changesCount: number;
  executionKind?: ExecutionKind;
  subagents?: readonly SubagentDisplayItem[];
  teamMembers?: readonly TeamMemberCardItem[];
  hasLinkedIssue?: boolean;
  onSelectTab: (tab: SessionSidePanelTab) => void;
}

/**
 * 最右侧固定 38px 窄工具栏：依次提供任务信息、代码目录、变更及条件显示的小队成员/Subagent 抽屉入口。
 */
export function ExecutionRightRail({
  activeTab,
  isOpen,
  changesCount,
  executionKind,
  subagents = [],
  teamMembers = [],
  hasLinkedIssue = false,
  onSelectTab,
}: ExecutionRightRailProps): ReactElement {
  const { t } = useI18n();
  const isTeam = executionKind === "team";
  const showAgentsButton =
    isTeam || subagents.length > 0 || teamMembers.length > 0;
  const activeAgentsCount =
    teamMembers.length > 0
      ? teamMembers.filter(
          (member) =>
            member.status === "running" || member.status === "waiting_approval",
        ).length
      : subagents.filter((item) => item.status === "running").length;

  const issueLabel = hasLinkedIssue
    ? t("agentsFeature.railIssueInfo")
    : t("agentsFeature.railExecutionInfo");
  const filesLabel = t("agentsFeature.railFiles");
  const changesLabel = t("agentsFeature.railChanges");
  const agentsLabel = isTeam
    ? t("agentsFeature.railTeamMembers")
    : t("agentsFeature.railSubagents");

  return (
    <nav
      aria-label={t("agentsFeature.railNavLabel")}
      className="exec-right-rail"
    >
      <button
        aria-label={issueLabel}
        aria-pressed={isOpen && activeTab === "issue"}
        className="right-rail__btn"
        data-rail-tab="issue"
        title={issueLabel}
        type="button"
        onClick={() => onSelectTab("issue")}
      >
        <FileText aria-hidden="true" size={16} strokeWidth={1.8} />
      </button>
      <button
        aria-label={filesLabel}
        aria-pressed={isOpen && activeTab === "files"}
        className="right-rail__btn"
        data-rail-tab="files"
        title={filesLabel}
        type="button"
        onClick={() => onSelectTab("files")}
      >
        <Folder aria-hidden="true" size={16} strokeWidth={1.8} />
      </button>
      <button
        aria-label={changesLabel}
        aria-pressed={isOpen && activeTab === "changes"}
        className="right-rail__btn"
        data-rail-tab="changes"
        title={changesLabel}
        type="button"
        onClick={() => onSelectTab("changes")}
      >
        <GitBranch aria-hidden="true" size={16} strokeWidth={1.8} />
        {changesCount > 0 ? (
          <span className="right-rail__badge">{changesCount}</span>
        ) : null}
      </button>
      {showAgentsButton ? (
        <button
          aria-label={agentsLabel}
          aria-pressed={isOpen && activeTab === "subagent"}
          className="right-rail__btn"
          data-rail-tab="subagent"
          title={agentsLabel}
          type="button"
          onClick={() => onSelectTab("subagent")}
        >
          {isTeam ? (
            <Users aria-hidden="true" size={16} strokeWidth={1.8} />
          ) : (
            <Layers aria-hidden="true" size={16} strokeWidth={1.8} />
          )}
          {activeAgentsCount > 0 ? (
            <span className="right-rail__badge">{activeAgentsCount}</span>
          ) : null}
        </button>
      ) : null}
    </nav>
  );
}
