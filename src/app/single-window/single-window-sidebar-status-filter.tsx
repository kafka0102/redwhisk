import { Eye, Layers, Play, type LucideIcon } from "lucide-react";
import type { ReactElement } from "react";

import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type {
  ExecutionActiveFilter,
  ExecutionSessionCounts,
} from "../../features/agents/single-window/execution-attention";
import { useI18n } from "../../shared/i18n/i18n";
import { formatStatusTabCount } from "./single-window-types";

export interface SingleWindowSidebarStatusFilterProps {
  activeFilter: ExecutionActiveFilter;
  activeExpanded: boolean;
  counts: Pick<
    ExecutionSessionCounts,
    "all" | "running" | "review" | "confirm"
  >;
  onSelectFilter: (filter: ExecutionActiveFilter) => void;
  onOpenWhenCollapsed: () => void;
}

const ACTIVE_FILTERS: ReadonlyArray<{
  key: ExecutionActiveFilter;
  labelKey: string;
  Icon: LucideIcon;
}> = [
  { key: "all", labelKey: "agentsFeature.singleWindowTabAll", Icon: Layers },
  {
    key: "running",
    labelKey: "agentsFeature.singleWindowTabRunning",
    Icon: Play,
  },
  {
    key: "review",
    labelKey: "agentsFeature.singleWindowTabReview",
    Icon: Eye,
  },
];

/**
 * 侧栏活跃会话三态图标筛选标签栏（全部 / 运行中 / Review，悬停与聚焦提示含精确数量）。
 */
export function SingleWindowSidebarStatusFilter({
  activeFilter,
  activeExpanded,
  counts,
  onSelectFilter,
  onOpenWhenCollapsed,
}: SingleWindowSidebarStatusFilterProps): ReactElement {
  const { t } = useI18n();

  return (
    <TooltipProvider>
      <div
        role="tablist"
        aria-label={t("singleWindow.statusTabsAriaLabel")}
        className="sw-status-tabs"
      >
        {ACTIVE_FILTERS.map(({ key, labelKey, Icon }) => {
          const exactCount = counts[key];
          const label = t(labelKey);
          const tabAccessibleLabel = `${label} (${exactCount})`;
          const isSelected = activeExpanded && activeFilter === key;
          const isDanger = key === "review" && counts.confirm > 0;

          return (
            <Tooltip key={key}>
              <TooltipTrigger
                role="tab"
                aria-selected={isSelected}
                aria-label={tabAccessibleLabel}
                className={`sw-status-tab${isSelected ? " is-active" : ""}`}
                onClick={() => {
                  if (!activeExpanded) {
                    onOpenWhenCollapsed();
                  }
                  onSelectFilter(key);
                }}
              >
                <Icon aria-hidden="true" size={14} strokeWidth={1.9} />
                <span
                  className={`sw-status-tab__count${
                    isDanger ? " tab-count--danger" : ""
                  }`}
                >
                  {formatStatusTabCount(exactCount)}
                </span>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {tabAccessibleLabel}
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
    </TooltipProvider>
  );
}
