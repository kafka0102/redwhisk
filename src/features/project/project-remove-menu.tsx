import { Ellipsis } from "lucide-react";
import { useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";
import { ProjectRemoveConfirmDialog } from "../../shared/project/project-remove-confirm-dialog";
import { deleteProject, removeProjectFromList } from "./project-commands";

interface ProjectRemoveMenuProps {
  projectId: number;
  projectName?: string;
  messagesSource: "projectHome" | "projectSwitcher";
  onRemoved: () => Promise<void>;
  onOpenInCurrentWindow: () => Promise<void>;
  onOpenInNewWindow: () => Promise<void>;
  onError?: (message: string) => void;
}

export function ProjectRemoveMenu({
  messagesSource,
  onError,
  onOpenInCurrentWindow,
  onOpenInNewWindow,
  onRemoved,
  projectId,
  projectName = "",
}: ProjectRemoveMenuProps) {
  const { t } = useI18n();
  const [isBusy, setIsBusy] = useState(false);
  const [dialogState, setDialogState] = useState<{
    open: boolean;
    defaultPurgeHistory: boolean;
  }>({
    open: false,
    defaultPurgeHistory: false,
  });
  const ns = messagesSource;

  async function runAction(action: () => Promise<void>) {
    setIsBusy(true);
    try {
      await action();
    } catch (error: unknown) {
      onError?.(getCommandErrorMessage(error, t));
    } finally {
      setIsBusy(false);
    }
  }

  async function handleConfirmRemove(purgeHistory: boolean) {
    setIsBusy(true);
    try {
      if (purgeHistory) {
        await deleteProject({ projectId });
      } else {
        await removeProjectFromList({ projectId });
      }
      await onRemoved();
    } catch (error: unknown) {
      onError?.(getCommandErrorMessage(error, t));
      throw error;
    } finally {
      setIsBusy(false);
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={t(`${ns}.moreActions`)}
          className="project-item-more"
          disabled={isBusy}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onPointerDown={(event) => {
            event.stopPropagation();
          }}
        >
          <Ellipsis aria-hidden="true" size={16} strokeWidth={1.9} />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="project-item-more__menu"
          onClick={(event) => {
            event.stopPropagation();
          }}
        >
          <DropdownMenuItem
            disabled={isBusy}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              void runAction(onOpenInCurrentWindow);
            }}
          >
            {t(`${ns}.openInCurrentWindow`)}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={isBusy}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              void runAction(onOpenInNewWindow);
            }}
          >
            {t(`${ns}.openInNewWindow`)}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={isBusy}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setDialogState({ open: true, defaultPurgeHistory: false });
            }}
          >
            {t(`${ns}.removeFromList`)}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={isBusy}
            variant="destructive"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setDialogState({ open: true, defaultPurgeHistory: true });
            }}
          >
            {t(`${ns}.deleteProject`)}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ProjectRemoveConfirmDialog
        open={dialogState.open}
        projectName={projectName}
        defaultPurgeHistory={dialogState.defaultPurgeHistory}
        onOpenChange={(open) => {
          setDialogState((current) => ({ ...current, open }));
        }}
        onConfirm={handleConfirmRemove}
      />
    </>
  );
}
