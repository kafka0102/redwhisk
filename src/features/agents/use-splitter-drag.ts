import { useRef, useState } from "react";

import { SIDEBAR_RESIZE_STEP } from "../../shared/layout/sidebar-width";
import { useCssVarSplitterDrag } from "../../shared/layout/use-css-var-splitter-drag";

export const SESSION_SIDE_PANEL_DEFAULT_WIDTH = 400;
export const SESSION_SIDE_PANEL_MIN_WIDTH = 240;
export const SESSION_SIDE_PANEL_MAX_WIDTH = 560;

/**
 * single-window-sessions-pane 右侧栏 splitter 的 drag-resize。
 */
export function useSplitterDrag() {
  const [sessionSidePanelWidth, setSessionSidePanelWidth] = useState(
    SESSION_SIDE_PANEL_DEFAULT_WIDTH,
  );
  const containerRef = useRef<HTMLElement | null>(null);

  const {
    handleMouseDown: handleSidePanelSplitterMouseDown,
    handleKeyDown: handleSidePanelSplitterKeyDown,
  } = useCssVarSplitterDrag({
    containerRef,
    cssVarName: "--session-side-panel-width",
    width: sessionSidePanelWidth,
    minWidth: SESSION_SIDE_PANEL_MIN_WIDTH,
    maxWidth: SESSION_SIDE_PANEL_MAX_WIDTH,
    step: SIDEBAR_RESIZE_STEP,
    direction: "rtl",
    homeWidth: SESSION_SIDE_PANEL_DEFAULT_WIDTH,
    endWidth: SESSION_SIDE_PANEL_MAX_WIDTH,
    onCommitWidth: setSessionSidePanelWidth,
  });

  return {
    containerRef,
    sessionSidePanelWidth,
    handleSidePanelSplitterMouseDown,
    handleSidePanelSplitterKeyDown,
  };
}
