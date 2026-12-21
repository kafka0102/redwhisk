import { X } from "lucide-react";
import { useState, type ReactElement } from "react";

import { useI18n } from "../../shared/i18n/i18n";
import type { FileTreeEntryDeleteInput } from "../../shared/workspace/file-tree-panel";
import {
  WorkspacePathContextMenu,
  type WorkspacePathContextMenuTabActions,
  type WorkspacePathContextMenuTarget,
} from "../../shared/workspace/workspace-path-context-menu";
import type { CodeFileTab } from "./code-workspace-cache";

interface CodeTabMenuPosition {
  filePath: string;
  x: number;
  y: number;
}

interface ResolvedCodeTabMenuState {
  index: number;
  tab: CodeFileTab;
  target: WorkspacePathContextMenuTarget;
}

export interface CodeTabBarProps {
  activePath: string | null;
  tabs: readonly CodeFileTab[];
  workspacePath: string | null;
  onActivateTab: (filePath: string) => void;
  onCloseTabs: (filePaths: readonly string[]) => void;
  onDeleteTab?: (input: FileTreeEntryDeleteInput) => void;
}

function resolveCodeTabMenuState(
  tabs: readonly CodeFileTab[],
  menu: CodeTabMenuPosition | null,
): ResolvedCodeTabMenuState | null {
  if (menu === null) {
    return null;
  }
  const index = tabs.findIndex((tab) => tab.filePath === menu.filePath);
  if (index < 0) {
    return null;
  }
  const tab = tabs[index];
  return {
    index,
    tab,
    target: {
      displayName: tab.fileName,
      kind: "file",
      relativePath: tab.filePath,
      x: menu.x,
      y: menu.y,
    },
  };
}

export function CodeTabBar({
  activePath,
  tabs,
  workspacePath,
  onActivateTab,
  onCloseTabs,
  onDeleteTab,
}: CodeTabBarProps): ReactElement {
  const { messages } = useI18n();
  const [menu, setMenu] = useState<CodeTabMenuPosition | null>(null);
  const menuState = resolveCodeTabMenuState(tabs, menu);
  const menuTargetPath = menuState?.tab.filePath ?? null;

  if (menu !== null && menuState === null) {
    setMenu(null);
  }

  const tabActions: WorkspacePathContextMenuTabActions | null = menuState
    ? {
        onClose: () => onCloseTabs([menuState.tab.filePath]),
        closeOthers: {
          disabled: tabs.length <= 1,
          onTrigger: () =>
            onCloseTabs(
              tabs
                .filter((item) => item.filePath !== menuState.tab.filePath)
                .map((item) => item.filePath),
            ),
        },
        closeToRight: {
          disabled: menuState.index >= tabs.length - 1,
          onTrigger: () =>
            onCloseTabs(
              tabs.slice(menuState.index + 1).map((item) => item.filePath),
            ),
        },
        onCloseAll: () => onCloseTabs(tabs.map((item) => item.filePath)),
      }
    : null;

  const deleteAction =
    menuState && onDeleteTab
      ? {
          onDelete: () =>
            onDeleteTab({
              displayName: menuState.tab.fileName,
              kind: "file",
              relativePath: menuState.tab.filePath,
            }),
        }
      : null;

  return (
    <>
      <div className="code-workspace__tabs" role="tablist">
        {tabs.map((tab) => (
          <button
            key={tab.filePath}
            aria-selected={activePath === tab.filePath}
            className={
              tab.filePath === menuTargetPath
                ? "code-workspace__tab code-workspace__tab--menu-target"
                : "code-workspace__tab"
            }
            role="tab"
            type="button"
            onClick={() => onActivateTab(tab.filePath)}
            onContextMenu={(event) => {
              event.preventDefault();
              setMenu({
                filePath: tab.filePath,
                x: event.clientX,
                y: event.clientY,
              });
            }}
          >
            <span>{tab.fileName}</span>
            {tab.isDirty ? (
              <span
                aria-label={messages.agentsFeature.fileTabUnsaved}
                className="code-workspace__tab-dirty"
              />
            ) : null}
            <X
              aria-label={messages.agentsFeature.closeTab(tab.fileName)}
              size={13}
              onClick={(event) => {
                event.stopPropagation();
                onCloseTabs([tab.filePath]);
              }}
            />
          </button>
        ))}
      </div>
      <WorkspacePathContextMenu
        deleteAction={deleteAction}
        tabActions={tabActions}
        target={menuState?.target ?? null}
        workspacePath={workspacePath}
        onClose={() => setMenu(null)}
      />
    </>
  );
}
