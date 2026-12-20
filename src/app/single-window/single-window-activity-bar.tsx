import {
  Bolt,
  Bot,
  Code2,
  GitBranch,
  Kanban,
  LayoutGrid,
  Terminal,
  type LucideIcon,
} from "lucide-react";
import { memo, type ReactElement } from "react";

import { useI18n } from "../../shared/i18n/i18n";
import type { SingleWindowPrimaryView } from "./single-window-types";

export interface SingleWindowActivityBarProps {
  activeView: SingleWindowPrimaryView;
  onSelectPrimaryView: (view: SingleWindowPrimaryView) => void;
  executionAttentionCount?: number;
}

const PRIMARY_ITEMS: ReadonlyArray<{
  key: Exclude<SingleWindowPrimaryView, "settings">;
  Icon: LucideIcon;
  labelKey: string;
}> = [
  { key: "issues", Icon: Kanban, labelKey: "app.issues" },
  { key: "sessions", Icon: Bot, labelKey: "app.sessions" },
  { key: "code", Icon: Code2, labelKey: "agentsFeature.codeTab" },
  { key: "changes", Icon: GitBranch, labelKey: "app.changes" },
  { key: "terminals", Icon: Terminal, labelKey: "app.terminals" },
  { key: "studio", Icon: LayoutGrid, labelKey: "app.studio" },
];

/** 单窗口最左 48px 竖向主导航栏：6 大功能图标 + 弹性空白 + 分割线 + 沉底设置按钮。 */
export const SingleWindowActivityBar = memo(function SingleWindowActivityBar({
  activeView,
  onSelectPrimaryView,
  executionAttentionCount = 0,
}: SingleWindowActivityBarProps): ReactElement {
  const { t } = useI18n();
  const normalizedAttentionCount =
    Number.isFinite(executionAttentionCount) && executionAttentionCount > 0
      ? Math.floor(executionAttentionCount)
      : 0;
  const attentionBadgeText =
    normalizedAttentionCount > 99 ? "99+" : String(normalizedAttentionCount);

  return (
    <nav
      className="activity-bar"
      aria-label={t("singleWindow.primaryNavAriaLabel")}
    >
      <div className="activity-bar__activities">
        {PRIMARY_ITEMS.map(({ key, Icon, labelKey }) => {
          const label = t(labelKey);
          const showAttentionBadge =
            key === "sessions" && normalizedAttentionCount > 0;
          return (
            <button
              key={key}
              type="button"
              className="activity-bar__button"
              aria-label={label}
              title={label}
              aria-pressed={activeView === key}
              onClick={() => onSelectPrimaryView(key)}
            >
              <Icon aria-hidden="true" size={18} strokeWidth={1.8} />
              {showAttentionBadge ? (
                <span className="activity-bar__badge">
                  {attentionBadgeText}
                </span>
              ) : null}
            </button>
          );
        })}
        <div className="activity-bar__spacer" aria-hidden="true" />
        <div className="activity-bar__divider" aria-hidden="true" />
        <button
          type="button"
          className="activity-bar__button activity-bar__button--settings"
          aria-label={t("app.settings")}
          title={t("app.settings")}
          aria-pressed={activeView === "settings"}
          onClick={() => onSelectPrimaryView("settings")}
        >
          <Bolt aria-hidden="true" size={18} strokeWidth={1.8} />
        </button>
      </div>
    </nav>
  );
});
