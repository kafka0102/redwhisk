import type { ReactElement } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "../../components/ui/context-menu";
import { useI18n } from "../i18n/i18n";

export interface FileTreeBlankContextMenuPasteAction {
  canPaste: boolean;
  onPaste: () => void;
}

export interface FileTreeBlankContextMenuProps {
  anchor: { x: number; y: number };
  pasteAction?: FileTreeBlankContextMenuPasteAction | null;
  onCreateDirectory: () => void;
  onCreateFile: () => void;
  onClose: () => void;
}

export function FileTreeBlankContextMenu({
  anchor,
  pasteAction,
  onCreateDirectory,
  onCreateFile,
  onClose,
}: FileTreeBlankContextMenuProps): ReactElement {
  const { t } = useI18n();

  return (
    <ContextMenu
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <ContextMenuContent anchor={anchor}>
        <ContextMenuItem onClick={onCreateFile}>
          {t("agentsFeature.newFile")}
        </ContextMenuItem>
        <ContextMenuItem onClick={onCreateDirectory}>
          {t("agentsFeature.newFolder")}
        </ContextMenuItem>
        {pasteAction ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              disabled={!pasteAction.canPaste}
              onClick={pasteAction.onPaste}
            >
              {t("agentsFeature.paste")}
            </ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}
