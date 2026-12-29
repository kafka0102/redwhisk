import type { Terminal } from "@xterm/xterm";
import { useLayoutEffect, useRef, type RefObject } from "react";

import {
  createTerminalViewStateWriter,
  type TerminalViewStateWriter,
} from "../../shared/terminal/terminal-view-state";
import {
  persistMeasuredTerminalViewport,
  reconcileTerminalReturnViewport,
  type TerminalViewportTarget,
} from "./terminal-history-writer";
import { healTerminalViewport } from "./terminal-surface-live-handlers";
import type {
  TerminalLivePhase,
  TerminalLivePipeline,
} from "./terminal-live-pipeline";
import { shouldFitTerminalHost } from "./terminal-surface-size";
import { createTerminalVisibilityFrameScheduler } from "./terminal-visibility-frame";

export interface TerminalReturnScrollPipeline {
  getPhase: () => TerminalLivePhase;
  getLatestSequence: () => number;
  hasLoaded: () => boolean;
  becomeHidden: () => Promise<void>;
}

export interface TerminalSurfaceReturnScrollControllerDeps {
  viewStateKey: string;
  writer?: TerminalViewStateWriter;
  terminal: TerminalViewportTarget;
  pipeline: TerminalReturnScrollPipeline;
  readHostSize: () => { width: number; height: number };
  isTerminalVisible: () => boolean;
  isWindowFocused: () => boolean;
  isRestorePending?: () => boolean;
  onSyncHiddenVisibility: () => void;
  onSyncVisibleVisibility: () => void;
}

export interface TerminalSurfaceReturnScrollController {
  getWriter: () => TerminalViewStateWriter;
  handleTerminalScroll: (reportedViewportY?: number) => void;
  reconcileReturnViewport: () => void;
  isTerminalVisible: () => boolean;
  canReconcileReturnViewport: () => boolean;
  handleActiveChange: (wasActive: boolean, isActive: boolean) => void;
  handleWindowFocusChange: (wasFocused: boolean, isFocused: boolean) => void;
  handleVisibilityHidden: () => void;
  handleVisibilityVisible: () => void;
  handleDispose: (wasDesiredVisible: boolean) => void;
}

export interface AttachTerminalVisibilityOptions {
  host: HTMLElement;
  terminal: Terminal;
  pipeline: TerminalLivePipeline;
  viewStateKey: string;
  writer: TerminalViewStateWriter;
  webglSession: {
    setActive: (active: boolean) => void;
    recreate: () => void;
  } | null;
  statusPoll: { sync: (active: boolean) => void };
  isDisposed: () => boolean;
  isActiveRef: RefObject<boolean>;
  isWindowFocusedRef: RefObject<boolean>;
  syncSize: () => void;
}

export interface AttachedTerminalVisibility {
  controller: TerminalSurfaceReturnScrollController;
  isTerminalVisible: () => boolean;
  markOutputSubscribed: () => void;
  refreshLiveVisibility: (options?: { deferWebgl?: boolean }) => Promise<void>;
  dispose: () => void;
}

export function createTerminalSurfaceReturnScrollController(
  deps: TerminalSurfaceReturnScrollControllerDeps,
): TerminalSurfaceReturnScrollController {
  const writer =
    deps.writer ?? createTerminalViewStateWriter(deps.viewStateKey);
  let isReconciling = false;

  const persistSnapshot = (
    reportedViewportY = deps.terminal.buffer.active.viewportY,
  ) => {
    const { width, height } = deps.readHostSize();
    persistMeasuredTerminalViewport({
      viewKey: deps.viewStateKey,
      sequence: deps.pipeline.getLatestSequence(),
      reportedViewportY,
      baseY: deps.terminal.buffer.active.baseY,
      hostWidth: width,
      hostHeight: height,
      writer,
    });
  };

  const canPersistActiveSurface = (): boolean =>
    deps.pipeline.hasLoaded() && deps.pipeline.getPhase() !== "catchingUp";

  const reconcileReturnViewport = (): void => {
    isReconciling = true;
    try {
      reconcileTerminalReturnViewport({
        terminal: deps.terminal,
        viewKey: deps.viewStateKey,
        restoreSequence: deps.pipeline.getLatestSequence(),
        writer,
      });
    } finally {
      isReconciling = false;
    }
  };

  const canReconcileReturnViewport = (): boolean =>
    !deps.isRestorePending?.() &&
    deps.isTerminalVisible() &&
    deps.isWindowFocused() &&
    deps.pipeline.hasLoaded() &&
    deps.pipeline.getPhase() !== "catchingUp";

  return {
    getWriter: () => writer,
    handleTerminalScroll: (reportedViewportY) => {
      if (
        isReconciling ||
        !deps.isTerminalVisible() ||
        !deps.pipeline.hasLoaded() ||
        deps.pipeline.getPhase() === "catchingUp"
      ) {
        return;
      }
      const nextViewportY =
        typeof reportedViewportY === "number"
          ? reportedViewportY
          : deps.terminal.buffer.active.viewportY;
      persistSnapshot(nextViewportY);
    },
    reconcileReturnViewport,
    isTerminalVisible: deps.isTerminalVisible,
    canReconcileReturnViewport,
    handleActiveChange: (wasActive, isActive) => {
      if (wasActive && !isActive) {
        if (canPersistActiveSurface()) {
          persistSnapshot();
        }
        deps.onSyncHiddenVisibility();
        void deps.pipeline.becomeHidden();
        return;
      }
      if (!wasActive && isActive) {
        deps.onSyncVisibleVisibility();
      }
    },
    handleWindowFocusChange: (wasFocused, isFocused) => {
      if (wasFocused && !isFocused) {
        if (deps.isTerminalVisible() && canPersistActiveSurface()) {
          persistSnapshot();
        }
        return;
      }
      if (!wasFocused && isFocused && canReconcileReturnViewport()) {
        reconcileReturnViewport();
      }
    },
    handleVisibilityHidden: () => {
      if (canPersistActiveSurface()) {
        persistSnapshot();
      }
    },
    handleVisibilityVisible: () => {},
    handleDispose: (wasDesiredVisible) => {
      if (wasDesiredVisible && canPersistActiveSurface()) {
        persistSnapshot();
      }
    },
  };
}

export function attachTerminalVisibilityAndReturnScroll(
  options: AttachTerminalVisibilityOptions,
): AttachedTerminalVisibility {
  let desiredVisible = false;
  let isOutputSubscribed = false;

  const isLayoutVisible = (): boolean =>
    shouldFitTerminalHost(options.host.offsetWidth, options.host.offsetHeight);

  const isDocumentVisible = (): boolean =>
    typeof document === "undefined" || document.visibilityState === "visible";

  const isTerminalVisible = (): boolean =>
    options.isActiveRef.current && isLayoutVisible() && isDocumentVisible();

  const refreshLiveVisibility = async (refreshOptions?: {
    deferWebgl?: boolean;
  }): Promise<void> => {
    if (options.isDisposed()) return;
    const shouldBeVisible = isTerminalVisible();
    // 隐藏实例必须同步卸下 WebGL，否则会继续占用跨 Terminal 共享的字形 atlas。
    if (!shouldBeVisible || !refreshOptions?.deferWebgl) {
      options.webglSession?.setActive(shouldBeVisible);
    }
    options.statusPoll.sync(shouldBeVisible);
    if (!isOutputSubscribed || shouldBeVisible === desiredVisible) return;
    desiredVisible = shouldBeVisible;
    if (shouldBeVisible) {
      controller.handleVisibilityVisible();
      await options.pipeline.becomeVisible();
      return;
    }
    controller.handleVisibilityHidden();
    await options.pipeline.becomeHidden();
  };

  const visibilityScheduler = createTerminalVisibilityFrameScheduler({
    onMeasureAndShow: () => {
      if (options.isDisposed() || !isTerminalVisible()) return false;
      options.syncSize();
      void refreshLiveVisibility({ deferWebgl: true });
      return isTerminalVisible();
    },
    onActivateWebgl: ({ recreateWebgl }) => {
      if (options.isDisposed() || !isTerminalVisible()) return;
      options.webglSession?.setActive(true);
      if (recreateWebgl) options.webglSession?.recreate();
    },
  });

  const controller = createTerminalSurfaceReturnScrollController({
    viewStateKey: options.viewStateKey,
    writer: options.writer,
    terminal: options.terminal,
    pipeline: options.pipeline,
    readHostSize: () => ({
      width: options.host.offsetWidth,
      height: options.host.offsetHeight,
    }),
    isTerminalVisible,
    isWindowFocused: () => options.isWindowFocusedRef.current,
    isRestorePending: visibilityScheduler.isMeasurePending,
    onSyncHiddenVisibility: () => {
      visibilityScheduler.cancel();
      desiredVisible = false;
      options.webglSession?.setActive(false);
      options.statusPoll.sync(false);
    },
    onSyncVisibleVisibility: () => {
      visibilityScheduler.cancel();
      if (!isOutputSubscribed) return;
      options.syncSize();
      void refreshLiveVisibility();
    },
  });

  const disposeScroll = options.terminal.onScroll((reportedViewportY) => {
    controller.handleTerminalScroll(reportedViewportY);
  });

  const syncAfterResize = () => {
    if (!isTerminalVisible()) visibilityScheduler.cancel();
    options.syncSize();
    if (visibilityScheduler.isPending()) return;
    void refreshLiveVisibility();
  };
  const resizeObserver =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(syncAfterResize);
  resizeObserver?.observe(options.host);
  window.addEventListener("resize", syncAfterResize);

  const handleVisibilityChange = () => {
    if (
      document.visibilityState === "visible" &&
      options.isActiveRef.current &&
      isLayoutVisible()
    ) {
      visibilityScheduler.scheduleVisibleRestore({ recreateWebgl: true });
      return;
    }
    if (document.visibilityState === "hidden") {
      visibilityScheduler.cancel();
      options.webglSession?.setActive(false);
    }
    void refreshLiveVisibility();
  };
  document.addEventListener("visibilitychange", handleVisibilityChange);

  // 鼠标划过会触发局部重绘，用户常靠此「暂时看清」；主动 heal 把整屏纹理拉回。
  const handlePointerEnter = () => {
    if (!isTerminalVisible()) return;
    healTerminalViewport(options.terminal);
  };
  options.host.addEventListener("pointerenter", handlePointerEnter);

  return {
    controller,
    isTerminalVisible,
    markOutputSubscribed: () => {
      isOutputSubscribed = true;
    },
    refreshLiveVisibility,
    dispose: () => {
      visibilityScheduler.cancel();
      const wasDesiredVisible = desiredVisible;
      desiredVisible = false;
      controller.handleDispose(wasDesiredVisible);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      options.host.removeEventListener("pointerenter", handlePointerEnter);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", syncAfterResize);
      disposeScroll.dispose();
    },
  };
}

export function useTerminalSurfaceReturnScroll({
  isActive,
  isWindowFocused,
}: {
  isActive: boolean;
  isWindowFocused: boolean;
}): {
  controllerRef: RefObject<TerminalSurfaceReturnScrollController | null>;
  isActiveRef: RefObject<boolean>;
  isWindowFocusedRef: RefObject<boolean>;
} {
  const controllerRef = useRef<TerminalSurfaceReturnScrollController | null>(
    null,
  );
  const isActiveRef = useRef(isActive);
  const isWindowFocusedRef = useRef(isWindowFocused);
  const previousActiveRef = useRef(isActive);
  const previousFocusedRef = useRef(isWindowFocused);

  useLayoutEffect(() => {
    isActiveRef.current = isActive;
    const wasActive = previousActiveRef.current;
    previousActiveRef.current = isActive;
    controllerRef.current?.handleActiveChange(wasActive, isActive);
  }, [isActive]);

  useLayoutEffect(() => {
    isWindowFocusedRef.current = isWindowFocused;
    const wasFocused = previousFocusedRef.current;
    previousFocusedRef.current = isWindowFocused;
    controllerRef.current?.handleWindowFocusChange(wasFocused, isWindowFocused);
  }, [isWindowFocused]);

  return {
    controllerRef,
    isActiveRef,
    isWindowFocusedRef,
  };
}
