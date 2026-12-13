import { getEffortLevelMeta } from "./effort-level-meta";

const SIGNAL_BAR_INDICES = [1, 2, 3, 4] as const;

export interface EffortSignalIconProps {
  level: string | null | undefined;
  className?: string;
}

/**
 * 推理等级 4 格渐进信号柱图标：
 * `low`=1 柱（灰）、`medium`=2 柱（蓝）、`high`=3 柱（绿）、`xhigh`/`max`/`ultra`=4 柱（紫）。
 */
export function EffortSignalIcon({ level, className }: EffortSignalIconProps) {
  const meta = getEffortLevelMeta(level);
  const rootClassName = className
    ? `effort-ico effort-ico--${meta.tone} ${className}`
    : `effort-ico effort-ico--${meta.tone}`;

  return (
    <span
      className={rootClassName}
      aria-hidden="true"
      data-effort-level={level ?? ""}
    >
      {SIGNAL_BAR_INDICES.map((barIndex) => {
        const isActive = barIndex <= meta.bars;
        return (
          <span
            key={barIndex}
            className={`effort-ico__bar effort-ico__bar--${barIndex}${isActive ? " is-active" : ""}`}
          />
        );
      })}
    </span>
  );
}
