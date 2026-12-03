// 浮在终端壳层右下角的圆形滚动跳转按钮；贴底或无足够历史时不渲染。

import { ArrowDown, ArrowUp } from "lucide-react";

import { useI18n } from "../../shared/i18n/i18n";
import type { TerminalScrollNavTarget } from "./terminal-scroll-nav";

interface TerminalScrollNavButtonProps {
  navTarget: TerminalScrollNavTarget;
  onJump: (target: Exclude<TerminalScrollNavTarget, "hidden">) => void;
}

export function TerminalScrollNavButton({
  navTarget,
  onJump,
}: TerminalScrollNavButtonProps) {
  const { t } = useI18n();
  if (navTarget === "hidden") {
    return null;
  }

  return (
    <button
      type="button"
      className="terminal-surface-shell__nav"
      aria-label={
        navTarget === "to-bottom"
          ? t("agentsFeature.scrollToBottom")
          : t("agentsFeature.scrollToTop")
      }
      onMouseDown={(event) => {
        // 阻止点击按钮时抢走 xterm 隐藏 textarea 的输入焦点。
        event.preventDefault();
      }}
      onClick={() => {
        onJump(navTarget);
      }}
    >
      {navTarget === "to-bottom" ? (
        <ArrowDown aria-hidden="true" size={16} strokeWidth={2} />
      ) : (
        <ArrowUp aria-hidden="true" size={16} strokeWidth={2} />
      )}
    </button>
  );
}
