import {
  Bolt,
  Bot,
  Code2,
  GitBranch,
  Kanban,
  Terminal,
  type LucideIcon,
} from "lucide-react";
import type { ReactElement } from "react";

import { useI18n } from "../../shared/i18n/i18n";
import type { SingleWindowPrimaryView } from "./single-window-types";

export interface SingleWindowActivityBarProps {
  activeView: SingleWindowPrimaryView;
  hasPendingRestart: boolean;
  onSelectPrimaryView: (view: SingleWindowPrimaryView) => void;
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
];

/** 单窗口最左 48px 竖向主导航栏：5 大功能图标 + 分割线 + 紧跟终端下方的设置按钮。 */
export function SingleWindowActivityBar({
  activeView,
  hasPendingRestart,
  onSelectPrimaryView,
}: SingleWindowActivityBarProps): ReactElement {
  const { t } = useI18n();
  const settingsTooltip = hasPendingRestart
    ? t("settings.unified.pendingRestartTooltip")
    : t("app.settings");

  return (
    <nav
      className="activity-bar"
      aria-label={t("singleWindow.primaryNavAriaLabel")}
    >
      <div className="activity-bar__activities">
        {PRIMARY_ITEMS.map(({ key, Icon, labelKey }) => {
          const label = t(labelKey);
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
            </button>
          );
        })}
        <div className="activity-bar__divider" aria-hidden="true" />
        <button
          type="button"
          className="activity-bar__button activity-bar__button--settings"
          aria-label={t("app.settings")}
          title={settingsTooltip}
          aria-pressed={activeView === "settings"}
          onClick={() => onSelectPrimaryView("settings")}
        >
          <Bolt aria-hidden="true" size={18} strokeWidth={1.8} />
          {hasPendingRestart ? (
            <span
              aria-hidden="true"
              className="activity-bar__pending-dot"
              data-testid="settings-pending-restart-dot"
            />
          ) : null}
        </button>
      </div>
    </nav>
  );
}
