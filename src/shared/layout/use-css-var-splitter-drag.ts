import {
  useCallback,
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";

export type SplitterDragDirection = "ltr" | "rtl";

export interface UseCssVarSplitterDragOptions<
  T extends HTMLElement = HTMLElement,
> {
  containerRef: RefObject<T | null>;
  cssVarName: string;
  width: number;
  minWidth: number;
  maxWidth: number;
  step: number;
  direction: SplitterDragDirection;
  homeWidth?: number;
  endWidth?: number;
  onCommitWidth: (width: number) => void;
}

export interface UseCssVarSplitterDragResult {
  handleMouseDown: (event: ReactMouseEvent) => void;
  handleKeyDown: (event: ReactKeyboardEvent) => void;
}

interface ActiveSplitterDragState {
  startX: number;
  startWidth: number;
  latestWidth: number;
}

function clampSplitterWidth(
  width: number,
  minWidth: number,
  maxWidth: number,
): number {
  return Math.min(maxWidth, Math.max(minWidth, width));
}

/**
 * 共享 CSS 变量分栏拖拽 hook：拖拽期间仅经单槽 rAF 写入容器 CSS 变量，
 * 零 React state 提交；仅在 mouseup / window.blur / 组件卸载时提交一次最终宽度。
 */
export function useCssVarSplitterDrag<T extends HTMLElement = HTMLElement>(
  options: UseCssVarSplitterDragOptions<T>,
): UseCssVarSplitterDragResult {
  const {
    containerRef,
    cssVarName,
    width,
    minWidth,
    maxWidth,
    step,
    direction,
    homeWidth,
    endWidth,
    onCommitWidth,
  } = options;

  const latestOptionsRef = useRef(options);
  const latestWidthRef = useRef(clampSplitterWidth(width, minWidth, maxWidth));
  const dragStateRef = useRef<ActiveSplitterDragState | null>(null);
  const rafIdRef = useRef<number | null>(null);

  useEffect(() => {
    latestOptionsRef.current = {
      containerRef,
      cssVarName,
      width,
      minWidth,
      maxWidth,
      step,
      direction,
      homeWidth,
      endWidth,
      onCommitWidth,
    };
    latestWidthRef.current = clampSplitterWidth(width, minWidth, maxWidth);
  }, [
    containerRef,
    cssVarName,
    direction,
    endWidth,
    homeWidth,
    maxWidth,
    minWidth,
    onCommitWidth,
    step,
    width,
  ]);

  const applyCssVarWidth = useCallback((targetWidth: number) => {
    const { containerRef: ref, cssVarName: varName } = latestOptionsRef.current;
    ref.current?.style.setProperty(varName, `${targetWidth}px`);
  }, []);

  const commitAndClearDrag = useCallback(() => {
    const dragState = dragStateRef.current;
    if (!dragState) {
      return;
    }
    dragStateRef.current = null;
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    applyCssVarWidth(dragState.latestWidth);
    window.document.body.style.cursor = "";
    window.document.body.style.userSelect = "";
    latestWidthRef.current = dragState.latestWidth;
    latestOptionsRef.current.onCommitWidth(dragState.latestWidth);
  }, [applyCssVarWidth]);

  useEffect(() => {
    function handleMouseMove(event: MouseEvent) {
      const dragState = dragStateRef.current;
      if (!dragState) {
        return;
      }
      const {
        direction: currentDirection,
        minWidth: currentMinWidth,
        maxWidth: currentMaxWidth,
      } = latestOptionsRef.current;
      const sign = currentDirection === "rtl" ? -1 : 1;
      const nextWidth = clampSplitterWidth(
        dragState.startWidth + sign * (event.clientX - dragState.startX),
        currentMinWidth,
        currentMaxWidth,
      );
      dragState.latestWidth = nextWidth;

      if (rafIdRef.current === null) {
        rafIdRef.current = window.requestAnimationFrame(() => {
          rafIdRef.current = null;
          applyCssVarWidth(dragState.latestWidth);
        });
      }
    }

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", commitAndClearDrag);
    window.addEventListener("blur", commitAndClearDrag);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", commitAndClearDrag);
      window.removeEventListener("blur", commitAndClearDrag);
      commitAndClearDrag();
    };
  }, [applyCssVarWidth, commitAndClearDrag]);

  const handleMouseDown = useCallback((event: ReactMouseEvent) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    const startWidth = latestWidthRef.current;
    dragStateRef.current = {
      startX: event.clientX,
      startWidth,
      latestWidth: startWidth,
    };
    window.document.body.style.cursor = "col-resize";
    window.document.body.style.userSelect = "none";
  }, []);

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent) => {
      const {
        direction: currentDirection,
        minWidth: currentMinWidth,
        maxWidth: currentMaxWidth,
        step: currentStep,
        homeWidth: currentHomeWidth,
        endWidth: currentEndWidth,
        onCommitWidth: commitWidth,
      } = latestOptionsRef.current;
      const sign = currentDirection === "rtl" ? -1 : 1;
      let targetWidth: number | null = null;

      if (event.key === "ArrowLeft") {
        targetWidth = latestWidthRef.current - sign * currentStep;
      } else if (event.key === "ArrowRight") {
        targetWidth = latestWidthRef.current + sign * currentStep;
      } else if (event.key === "Home" && currentHomeWidth !== undefined) {
        targetWidth = currentHomeWidth;
      } else if (event.key === "End" && currentEndWidth !== undefined) {
        targetWidth = currentEndWidth;
      }

      if (targetWidth === null) {
        return;
      }

      event.preventDefault();
      const nextWidth = clampSplitterWidth(
        targetWidth,
        currentMinWidth,
        currentMaxWidth,
      );
      latestWidthRef.current = nextWidth;
      applyCssVarWidth(nextWidth);
      commitWidth(nextWidth);
    },
    [applyCssVarWidth],
  );

  return {
    handleMouseDown,
    handleKeyDown,
  };
}
