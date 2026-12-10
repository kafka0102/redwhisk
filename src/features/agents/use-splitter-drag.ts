import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";

import { SIDEBAR_RESIZE_STEP } from "../../shared/layout/sidebar-width";

export const SESSION_SIDE_PANEL_DEFAULT_WIDTH = 400;
export const SESSION_SIDE_PANEL_MIN_WIDTH = 240;
export const SESSION_SIDE_PANEL_MAX_WIDTH = 560;

function clampSessionSidePanelWidth(width: number) {
  return Math.min(
    SESSION_SIDE_PANEL_MAX_WIDTH,
    Math.max(SESSION_SIDE_PANEL_MIN_WIDTH, width),
  );
}

interface SplitterDragState {
  startWidth: number;
  startX: number;
}

/**
 * single-window-sessions-pane 右侧栏 splitter 的 drag-resize。
 */
export function useSplitterDrag() {
  const [sessionSidePanelWidth, setSessionSidePanelWidth] = useState(
    SESSION_SIDE_PANEL_DEFAULT_WIDTH,
  );
  const sidePanelDragStateRef = useRef<SplitterDragState | null>(null);

  useEffect(() => {
    function handleMouseMove(event: MouseEvent) {
      const sidePanelDragState = sidePanelDragStateRef.current;
      if (sidePanelDragState) {
        const deltaX = event.clientX - sidePanelDragState.startX;
        const nextWidth = clampSessionSidePanelWidth(
          sidePanelDragState.startWidth - deltaX,
        );
        setSessionSidePanelWidth(nextWidth);
      }
    }

    function handleMouseUp() {
      sidePanelDragStateRef.current = null;
      window.document.body.style.cursor = "";
      window.document.body.style.userSelect = "";
    }

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
      window.document.body.style.cursor = "";
      window.document.body.style.userSelect = "";
    };
  }, []);

  const handleSidePanelSplitterMouseDown = useCallback(
    (event: ReactMouseEvent) => {
      if (event.button !== 0) {
        return;
      }

      event.preventDefault();
      sidePanelDragStateRef.current = {
        startWidth: sessionSidePanelWidth,
        startX: event.clientX,
      };
      window.document.body.style.cursor = "col-resize";
      window.document.body.style.userSelect = "none";
    },
    [sessionSidePanelWidth],
  );

  const handleSidePanelSplitterKeyDown = useCallback(
    (event: ReactKeyboardEvent) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setSessionSidePanelWidth((currentWidth) =>
          clampSessionSidePanelWidth(currentWidth + SIDEBAR_RESIZE_STEP),
        );
      }

      if (event.key === "ArrowRight") {
        event.preventDefault();
        setSessionSidePanelWidth((currentWidth) =>
          clampSessionSidePanelWidth(currentWidth - SIDEBAR_RESIZE_STEP),
        );
      }

      if (event.key === "Home") {
        event.preventDefault();
        setSessionSidePanelWidth(SESSION_SIDE_PANEL_DEFAULT_WIDTH);
      }

      if (event.key === "End") {
        event.preventDefault();
        setSessionSidePanelWidth(SESSION_SIDE_PANEL_MAX_WIDTH);
      }
    },
    [],
  );

  return {
    sessionSidePanelWidth,
    handleSidePanelSplitterMouseDown,
    handleSidePanelSplitterKeyDown,
  };
}
