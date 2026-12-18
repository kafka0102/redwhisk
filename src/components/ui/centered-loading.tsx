import { LoaderCircle } from "lucide-react";
import type { ReactElement } from "react";

import { cn } from "@/lib/utils";

export interface CenteredLoadingProps {
  /** 无障碍状态标签（供屏幕阅读器与 role="status" 识别，不作为可见文本渲染）。 */
  label: string;
  /** 布局模式：fill（默认撑满父容器居中）、overlay（覆盖定位父容器居中）、compact（紧凑分区居中）。 */
  variant?: "fill" | "overlay" | "compact";
  className?: string;
}

/** 居中加载指示器：仅渲染旋转图标与无障碍状态标签，不在页面角落显示加载文本。 */
export function CenteredLoading({
  label,
  variant = "fill",
  className,
}: CenteredLoadingProps): ReactElement {
  return (
    <div
      aria-label={label}
      className={cn(
        "centered-loading",
        variant === "overlay" && "centered-loading--overlay",
        variant === "compact" && "centered-loading--compact",
        className,
      )}
      role="status"
    >
      <LoaderCircle
        aria-hidden="true"
        className="centered-loading__spinner"
        size={variant === "compact" ? 16 : 20}
        strokeWidth={2}
      />
    </div>
  );
}
