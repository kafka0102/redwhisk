import type { ReactElement } from "react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { useI18n } from "../../../../shared/i18n/i18n";
import type { TeamCollabDirectiveMember } from "./team-collab-types";

export interface TeamCollabMentionMenuProps {
  members: readonly TeamCollabDirectiveMember[];
  highlightedIndex: number;
  onHighlightIndex: (index: number) => void;
  onSelectMember: (member: TeamCollabDirectiveMember) => void;
}

/**
 * 悬浮在 Composer 输入框上方的 `@成员` 指令补全菜单，展示团队成员与 Leader 徽标。
 */
export function TeamCollabMentionMenu({
  members,
  highlightedIndex,
  onHighlightIndex,
  onSelectMember,
}: TeamCollabMentionMenuProps): ReactElement {
  const { t } = useI18n();
  const title = t("agentsFeature.workflowRun.composerMentionMenuTitle");

  return (
    <div className="agents-composer__trigger-menu">
      <div className="agents-composer__trigger-header">
        <span className="agents-composer__trigger-title">{title}</span>
      </div>

      {members.length === 0 ? (
        <p className="agents-composer__trigger-empty" role="status">
          {t("agentsFeature.workflowRun.composerMentionEmpty")}
        </p>
      ) : (
        <div
          className="agents-composer__trigger-list"
          role="listbox"
          aria-label={title}
        >
          {members.map((member, index) => {
            const isSelected = index === highlightedIndex;
            return (
              <button
                key={member.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                className={cn(
                  "agents-composer__trigger-item",
                  isSelected && "agents-composer__trigger-item--active",
                )}
                onMouseEnter={() => onHighlightIndex(index)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  onSelectMember(member);
                }}
              >
                <span className="agents-composer__trigger-item-main">
                  <span
                    className="tf-mention-avatar"
                    style={{ background: member.avatarColor }}
                    aria-hidden="true"
                  >
                    {member.abbr}
                  </span>
                  <span className="agents-composer__trigger-item-name">
                    @{member.name}
                  </span>
                </span>
                {member.isLeader ? (
                  <Badge variant="secondary" className="text-[10.5px]">
                    {t("agentsFeature.workflowRun.composerMentionLeaderBadge")}
                  </Badge>
                ) : null}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
