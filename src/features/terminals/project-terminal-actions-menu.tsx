import type { ReactElement } from "react";
import { CircleMinus, Ellipsis, Plus, RotateCcw, Trash2 } from "lucide-react";

import { buttonVariants } from "@/components/ui/button-variants";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useI18n } from "@/shared/i18n/i18n";

export interface ProjectTerminalActionsMenuProps {
  ariaLabel: string;
  hasTerminals: boolean;
  disabled?: boolean;
  className?: string;
  onAdd: () => void;
  onReset: () => void;
  onRemove?: () => void;
  onClear: () => void;
}

/** 项目终端分组头部的更多操作下拉菜单（添加 / 重置 / 可选移除 / 清空）。 */
export function ProjectTerminalActionsMenu({
  ariaLabel,
  hasTerminals,
  disabled = false,
  className,
  onAdd,
  onReset,
  onRemove,
  onClear,
}: ProjectTerminalActionsMenuProps): ReactElement {
  const { t } = useI18n();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={ariaLabel}
        className={cn(
          buttonVariants({ variant: "ghost", size: "icon" }),
          className,
        )}
        disabled={disabled}
        type="button"
      >
        <Ellipsis aria-hidden="true" size={14} strokeWidth={2} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40 whitespace-nowrap">
        <DropdownMenuItem onClick={onAdd}>
          <Plus aria-hidden="true" size={14} strokeWidth={2} />
          <span>{t("terminalsWorkspace.addTerminalAction")}</span>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onReset}>
          <RotateCcw aria-hidden="true" size={14} strokeWidth={2} />
          <span>{t("terminalsWorkspace.resetTerminalsAction")}</span>
        </DropdownMenuItem>
        {onRemove ? (
          <DropdownMenuItem disabled={!hasTerminals} onClick={onRemove}>
            <CircleMinus aria-hidden="true" size={14} strokeWidth={2} />
            <span>{t("terminalsWorkspace.removeTerminalsAction")}</span>
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={!hasTerminals}
          variant="destructive"
          onClick={onClear}
        >
          <Trash2 aria-hidden="true" size={14} strokeWidth={2} />
          <span>{t("terminalsWorkspace.clearTerminalsAction")}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
