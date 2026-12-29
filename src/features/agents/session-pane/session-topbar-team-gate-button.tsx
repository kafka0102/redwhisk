import { ChevronDown, Ellipsis } from "lucide-react";
import type { ReactElement, ReactNode, RefObject } from "react";

import type { SessionTopbarSplitControlConfig } from "./session-topbar-menu-model";

export interface SessionTopbarTeamGateButtonProps {
  splitMainConfig: SessionTopbarSplitControlConfig | null;
  showOverflowMenuButton: boolean;
  isMenuOpen: boolean;
  isActionBusy: boolean;
  isOverflowDisabled: boolean;
  statusOptionsLabel: string;
  sessionActionsLabel: string;
  menuContainerRef: RefObject<HTMLDivElement | null>;
  menuDropdownNode: ReactNode;
  onToggleMenu: () => void;
}

/** 渲染顶栏主操作 Split 按钮（含小队失败重试/门禁批准）或已完成态溢出菜单按钮。 */
export function SessionTopbarTeamGateButton({
  splitMainConfig,
  showOverflowMenuButton,
  isMenuOpen,
  isActionBusy,
  isOverflowDisabled,
  statusOptionsLabel,
  sessionActionsLabel,
  menuContainerRef,
  menuDropdownNode,
  onToggleMenu,
}: SessionTopbarTeamGateButtonProps): ReactElement {
  return (
    <>
      {splitMainConfig ? (
        <div className="agents-session-toolbar__split-action">
          <button
            className="agents-session-toolbar__action agents-session-toolbar__action--split-main"
            disabled={isActionBusy}
            type="button"
            onClick={splitMainConfig.onMainClick}
          >
            {splitMainConfig.label}
          </button>
          {splitMainConfig.showToggle ? (
            <div
              ref={menuContainerRef}
              className="agents-session-toolbar__split-menu"
            >
              <button
                aria-expanded={isMenuOpen}
                aria-haspopup="menu"
                aria-label={statusOptionsLabel}
                className="agents-session-toolbar__action agents-session-toolbar__action--split-toggle"
                disabled={isActionBusy}
                type="button"
                onClick={onToggleMenu}
              >
                <ChevronDown aria-hidden="true" size={14} strokeWidth={1.9} />
              </button>
              {menuDropdownNode}
            </div>
          ) : null}
        </div>
      ) : null}

      {showOverflowMenuButton ? (
        <div
          ref={menuContainerRef}
          className="agents-session-toolbar__split-menu"
        >
          <button
            aria-expanded={isMenuOpen}
            aria-haspopup="menu"
            aria-label={sessionActionsLabel}
            className="agents-session-toolbar__icon-action"
            disabled={isOverflowDisabled}
            type="button"
            onClick={onToggleMenu}
          >
            <Ellipsis aria-hidden="true" size={16} strokeWidth={1.9} />
          </button>
          {menuDropdownNode}
        </div>
      ) : null}
    </>
  );
}
