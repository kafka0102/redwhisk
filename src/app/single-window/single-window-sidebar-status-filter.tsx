import type { ReactElement } from "react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import type { ExecutionActiveFilter } from "../../features/agents/single-window/execution-attention";
import { useI18n } from "../../shared/i18n/i18n";
import {
  applySelectedStatusFilter,
  formatStatusTabCount,
} from "./single-window-types";

export interface SingleWindowSidebarStatusFilterProps {
  activeFilter: ExecutionActiveFilter;
  activeExpanded: boolean;
  counts: Record<ExecutionActiveFilter, number>;
  onSelectFilter: (filter: ExecutionActiveFilter) => void;
  onOpenWhenCollapsed: () => void;
}

const ACTIVE_FILTERS: ReadonlyArray<{
  key: ExecutionActiveFilter;
  labelKey: string;
}> = [
  { key: "all", labelKey: "agentsFeature.singleWindowTabAll" },
  { key: "confirm", labelKey: "agentsFeature.singleWindowTabConfirm" },
  { key: "running", labelKey: "agentsFeature.singleWindowTabRunning" },
];

const ACTIVE_FILTER_LABEL_KEYS: Record<ExecutionActiveFilter, string> = {
  all: "agentsFeature.singleWindowTabAll",
  confirm: "agentsFeature.singleWindowTabConfirm",
  running: "agentsFeature.singleWindowTabRunning",
};

/**
 * 侧栏活跃会话三态筛选下拉框（名称后附带数量，展开菜单更宽以避免截断）。
 */
export function SingleWindowSidebarStatusFilter({
  activeFilter,
  activeExpanded,
  counts,
  onSelectFilter,
  onOpenWhenCollapsed,
}: SingleWindowSidebarStatusFilterProps): ReactElement {
  const { t } = useI18n();
  const activeExactCount = counts[activeFilter];
  const activeLabel = t(ACTIVE_FILTER_LABEL_KEYS[activeFilter]);
  const activeDisplayCount = formatStatusTabCount(activeExactCount);
  const activeTitle = `${activeLabel}(${activeExactCount})`;

  return (
    <div className="sw-status-filter">
      <Select<ExecutionActiveFilter>
        value={activeFilter}
        onValueChange={(nextValue) =>
          applySelectedStatusFilter(nextValue, onSelectFilter)
        }
        onOpenChange={(open) => {
          if (open && !activeExpanded) {
            onOpenWhenCollapsed();
          }
        }}
      >
        <SelectTrigger
          aria-label={t("singleWindow.statusTabsAriaLabel")}
          title={activeTitle}
          size="sm"
          className={`sw-status-select-trigger${activeExpanded ? " is-active" : ""}`}
        >
          <span data-slot="select-value" className="sw-status-select-value">
            <span className="sw-status-select-value__text">
              {activeLabel}(
              <span
                className={`sw-status-select-count${
                  activeFilter === "confirm" && activeExactCount > 0
                    ? " tab-count--danger"
                    : ""
                }`}
              >
                {activeDisplayCount}
              </span>
              )
            </span>
          </span>
        </SelectTrigger>
        <SelectContent
          align="start"
          alignItemWithTrigger={false}
          className="sw-status-select-content"
        >
          {ACTIVE_FILTERS.map(({ key, labelKey }) => {
            const exactCount = counts[key];
            const label = t(labelKey);
            const displayCount = formatStatusTabCount(exactCount);
            return (
              <SelectItem
                key={key}
                value={key}
                title={`${label}(${exactCount})`}
                className="sw-status-select-item"
              >
                <span className="sw-status-select-item__text">
                  {label}(
                  <span
                    className={`sw-status-select-count${
                      key === "confirm" && exactCount > 0
                        ? " tab-count--danger"
                        : ""
                    }`}
                  >
                    {displayCount}
                  </span>
                  )
                </span>
              </SelectItem>
            );
          })}
        </SelectContent>
      </Select>
    </div>
  );
}
