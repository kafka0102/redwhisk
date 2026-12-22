import { FileText, Folder, GitBranch, Layers, Users } from "lucide-react";
import type { ReactElement } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import {
  shouldShowSubagentSidePanelTab,
  type SubagentDisplayItem,
} from "../message-stream/subagent-roster";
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
  const hasMembersPanel = executionKind === "team" || teamMembers.length > 0;
  const hasSubagentsPanel = shouldShowSubagentSidePanelTab(subagents);
  const activeMembersCount = teamMembers.filter(
    (member) =>
      member.status === "running" || member.status === "waiting_approval",
  ).length;
  const activeSubagentsCount = subagents.filter(
    (item) => item.status === "running",
  ).length;

  const issueLabel = hasLinkedIssue
    ? t("agentsFeature.railIssueInfo")
    : t("agentsFeature.railExecutionInfo");
  const filesLabel = t("agentsFeature.railFiles");
  const changesLabel = t("agentsFeature.railChanges");
  const membersLabel = t("agentsFeature.railTeamMembers");
  const subagentsLabel = t("agentsFeature.railSubagents");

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
      {hasMembersPanel ? (
        <button
          aria-label={membersLabel}
          aria-pressed={isOpen && activeTab === "members"}
          className="right-rail__btn"
          data-rail-tab="members"
          title={membersLabel}
          type="button"
          onClick={() => onSelectTab("members")}
        >
          <Users aria-hidden="true" size={16} strokeWidth={1.8} />
          {activeMembersCount > 0 ? (
            <span className="right-rail__badge">{activeMembersCount}</span>
          ) : null}
        </button>
      ) : null}
      {hasSubagentsPanel ? (
        <button
          aria-label={subagentsLabel}
          aria-pressed={isOpen && activeTab === "subagent"}
          className="right-rail__btn"
          data-rail-tab="subagent"
          title={subagentsLabel}
          type="button"
          onClick={() => onSelectTab("subagent")}
        >
          <Layers aria-hidden="true" size={16} strokeWidth={1.8} />
          {activeSubagentsCount > 0 ? (
            <span className="right-rail__badge">{activeSubagentsCount}</span>
          ) : null}
        </button>
      ) : null}
    </nav>
  );
}
