import { X } from "lucide-react";
import type { MouseEvent, ReactElement, ReactNode } from "react";

import type { SessionWorkspaceTabKind } from "./session-workspace-types";

export interface ClosableWorkspaceTabProps {
  closeLabel: string;
  disableDragRegion?: boolean;
  icon?: ReactNode;
  isMenuTarget?: boolean;
  label: string;
  selected: boolean;
  tab: Exclude<SessionWorkspaceTabKind, "session">;
  onCloseTab: (tab: Exclude<SessionWorkspaceTabKind, "session">) => void;
  onContextMenu?: (event: MouseEvent<HTMLElement>) => void;
  onSelectTab: (tab: SessionWorkspaceTabKind) => void;
}

export function ClosableWorkspaceTab({
  closeLabel,
  disableDragRegion = false,
  icon,
  isMenuTarget = false,
  label,
  selected,
  tab,
  onCloseTab,
  onContextMenu,
  onSelectTab,
}: ClosableWorkspaceTabProps): ReactElement {
  const className = [
    "session-workspace-tabs__closable-tab",
    selected ? "session-workspace-tabs__closable-tab--selected" : "",
    isMenuTarget ? "session-workspace-tabs__closable-tab--menu-target" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <span
      className={className}
      data-tauri-drag-region={disableDragRegion ? "false" : undefined}
    >
      <button
        aria-selected={selected}
        className="session-workspace-tabs__tab"
        role="tab"
        type="button"
        onClick={() => onSelectTab(tab)}
        onContextMenu={onContextMenu}
      >
        {icon}
        <span className="session-workspace-tabs__label">{label}</span>
      </button>
      <button
        aria-label={closeLabel}
        className="session-workspace-tabs__close"
        type="button"
        onClick={() => onCloseTab(tab)}
      >
        <X aria-hidden="true" size={13} strokeWidth={1.8} />
      </button>
    </span>
  );
}
