import { ChevronLeft } from "lucide-react";
import type { JSX } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useI18n } from "../i18n/i18n";

export interface BackButtonProps {
  label?: string;
  disabled?: boolean;
  className?: string;
  title?: string;
  onClick: () => void;
}

/** 全站二级页统一「返回」按钮：ChevronLeft 图标 + 可见纯文案。 */
export function BackButton({
  label,
  disabled = false,
  className,
  title,
  onClick,
}: BackButtonProps): JSX.Element {
  const { t } = useI18n();
  const text = label ?? t("common.back");
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={disabled}
      className={cn("gap-1", className)}
      title={title}
      onClick={onClick}
    >
      <ChevronLeft aria-hidden="true" className="size-3.5 shrink-0" />
      <span>{text}</span>
    </Button>
  );
}
