import type { Terminal } from "@xterm/xterm";
import { useCallback, useEffect, useRef, type RefObject } from "react";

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
  readScrollToBottomOnReturn: () => boolean | undefined;
  onSyncHiddenVisibility: () => void;
  onSyncVisibleVisibility: () => void;
}

export interface TerminalConfirmReturnScroll {
  token: number;
  onConsumed: (token: number) => void;
}

export interface TerminalSurfaceReturnScrollController {
  getWriter: () => TerminalViewStateWriter;
  handleTerminalScroll: (reportedViewportY?: number) => void;
  reconcileReturnViewport: () => void;
  isTerminalVisible: () => boolean;
  canApplyConfirmReturnScroll: () => boolean;
  handleActiveChange: (
    wasActive: boolean,
    isActive: boolean,
    previousScrollToBottomOnReturn: boolean | undefined,
  ) => void;
  handleWindowFocusChange: (
    wasFocused: boolean,
    isFocused: boolean,
    previousScrollToBottomOnReturn: boolean | undefined,
  ) => boolean;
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
  scrollToBottomOnReturnRef: RefObject<boolean | undefined>;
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
  let hasLatchedWhileUnfocused = false;
  let isVisibleRestorePending = false;

  const persistSnapshot = (
    wasTurnRunning: boolean | undefined,
    reportedViewportY = deps.terminal.buffer.active.viewportY,
  ) => {
    const { width, height } = deps.readHostSize();
    persistMeasuredTerminalViewport({
      viewKey: deps.viewStateKey,
      sequence: deps.pipeline.getLatestSequence(),
      reportedViewportY,
      hostWidth: width,
      hostHeight: height,
      wasTurnRunning,
      writer,
    });
  };

  const canPersistActiveSurface = (): boolean =>
    deps.pipeline.hasLoaded() &&
    deps.pipeline.getPhase() !== "catchingUp" &&
    (deps.isWindowFocused() || !hasLatchedWhileUnfocused);

  const reconcileReturnViewport = (): void => {
    isReconciling = true;
    try {
      reconcileTerminalReturnViewport({
        terminal: deps.terminal,
        viewKey: deps.viewStateKey,
        restoreSequence: deps.pipeline.getLatestSequence(),
        scrollToBottom: deps.readScrollToBottomOnReturn(),
        writer,
      });
    } finally {
      isReconciling = false;
    }
  };

  const canApplyConfirmReturnScroll = (): boolean =>
    !isVisibleRestorePending &&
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
        !deps.isWindowFocused() ||
        !deps.pipeline.hasLoaded() ||
        deps.pipeline.getPhase() === "catchingUp"
      ) {
        return;
      }
      const nextViewportY =
        typeof reportedViewportY === "number"
          ? reportedViewportY
          : deps.terminal.buffer.active.viewportY;
      persistSnapshot(deps.readScrollToBottomOnReturn(), nextViewportY);
    },
    reconcileReturnViewport,
    isTerminalVisible: deps.isTerminalVisible,
    canApplyConfirmReturnScroll,
    handleActiveChange: (
      wasActive,
      isActive,
      previousScrollToBottomOnReturn,
    ) => {
      if (wasActive && !isActive) {
        isVisibleRestorePending = false;
        if (canPersistActiveSurface()) {
          persistSnapshot(previousScrollToBottomOnReturn);
        }
        deps.onSyncHiddenVisibility();
        void deps.pipeline.becomeHidden();
        return;
      }
      if (!wasActive && isActive) {
        isVisibleRestorePending = true;
        hasLatchedWhileUnfocused = false;
        deps.onSyncVisibleVisibility();
      }
    },
    handleWindowFocusChange: (
      wasFocused,
      isFocused,
      previousScrollToBottomOnReturn,
    ) => {
      if (wasFocused && !isFocused) {
        if (
          deps.isTerminalVisible() &&
          deps.pipeline.hasLoaded() &&
          deps.pipeline.getPhase() !== "catchingUp"
        ) {
          persistSnapshot(previousScrollToBottomOnReturn);
          hasLatchedWhileUnfocused = true;
        }
        return false;
      }
      if (!wasFocused && isFocused) {
        hasLatchedWhileUnfocused = false;
        if (canApplyConfirmReturnScroll()) {
          reconcileReturnViewport();
          return true;
        }
      }
      return false;
    },
    handleVisibilityHidden: () => {
      isVisibleRestorePending = false;
      if (canPersistActiveSurface()) {
        persistSnapshot(deps.readScrollToBottomOnReturn());
      }
    },
    handleVisibilityVisible: () => {
      isVisibleRestorePending = false;
      hasLatchedWhileUnfocused = false;
    },
    handleDispose: (wasDesiredVisible) => {
      isVisibleRestorePending = false;
      if (wasDesiredVisible && canPersistActiveSurface()) {
        persistSnapshot(deps.readScrollToBottomOnReturn());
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
    readScrollToBottomOnReturn: () => options.scrollToBottomOnReturnRef.current,
    onSyncHiddenVisibility: () => {
      visibilityScheduler.cancel();
      desiredVisible = false;
      options.webglSession?.setActive(false);
      options.statusPoll.sync(false);
    },
    onSyncVisibleVisibility: () => {
      if (isOutputSubscribed) visibilityScheduler.scheduleVisibleRestore();
    },
  });

  const disposeScroll = options.terminal.onScroll((reportedViewportY) => {
    controller.handleTerminalScroll(reportedViewportY);
  });

  const syncAfterResize = () => {
    if (isTerminalVisible()) {
      visibilityScheduler.scheduleVisibleRestore();
      return;
    }
    visibilityScheduler.cancel();
    options.syncSize();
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
  scrollToBottomOnReturn,
  confirmReturnScroll,
}: {
  isActive: boolean;
  isWindowFocused: boolean;
  scrollToBottomOnReturn: boolean | undefined;
  confirmReturnScroll?: TerminalConfirmReturnScroll | null;
}): {
  controllerRef: RefObject<TerminalSurfaceReturnScrollController | null>;
  isActiveRef: RefObject<boolean>;
  isWindowFocusedRef: RefObject<boolean>;
  scrollToBottomOnReturnRef: RefObject<boolean | undefined>;
  consumeConfirmReturnScroll: (meta: { scrolledToBottom: boolean }) => void;
  handleConfirmReturnScrollRequest: (
    confirm: TerminalConfirmReturnScroll | null | undefined,
  ) => void;
} {
  const effectiveScrollToBottomOnReturn = confirmReturnScroll
    ? true
    : scrollToBottomOnReturn;
  const controllerRef = useRef<TerminalSurfaceReturnScrollController | null>(
    null,
  );
  const isActiveRef = useRef(isActive);
  const isWindowFocusedRef = useRef(isWindowFocused);
  const scrollToBottomOnReturnRef = useRef(effectiveScrollToBottomOnReturn);
  const confirmReturnScrollRef = useRef<
    TerminalConfirmReturnScroll | null | undefined
  >(confirmReturnScroll);
  const lastConsumedConfirmTokenRef = useRef<number | null>(null);
  const previousActiveStateRef = useRef({
    isActive,
    scrollToBottomOnReturn: effectiveScrollToBottomOnReturn,
  });
  const previousFocusStateRef = useRef({
    isWindowFocused,
    scrollToBottomOnReturn: effectiveScrollToBottomOnReturn,
  });

  const consumeConfirmReturnScroll = useCallback(
    (meta: { scrolledToBottom: boolean }) => {
      const pending = confirmReturnScrollRef.current;
      if (!pending || lastConsumedConfirmTokenRef.current === pending.token) {
        return;
      }
      const controller = controllerRef.current;
      if (!controller?.isTerminalVisible()) {
        return;
      }
      if (!meta.scrolledToBottom) {
        controller.reconcileReturnViewport();
      }
      lastConsumedConfirmTokenRef.current = pending.token;
      pending.onConsumed(pending.token);
    },
    [],
  );

  const handleConfirmReturnScrollRequest = useCallback(
    (confirm: TerminalConfirmReturnScroll | null | undefined) => {
      if (!confirm || lastConsumedConfirmTokenRef.current === confirm.token) {
        return;
      }
      const controller = controllerRef.current;
      if (!controller?.canApplyConfirmReturnScroll()) {
        return;
      }
      controller.reconcileReturnViewport();
      consumeConfirmReturnScroll({ scrolledToBottom: true });
    },
    [consumeConfirmReturnScroll],
  );

  useEffect(() => {
    confirmReturnScrollRef.current = confirmReturnScroll;
    scrollToBottomOnReturnRef.current = effectiveScrollToBottomOnReturn;
  }, [confirmReturnScroll, effectiveScrollToBottomOnReturn]);

  useEffect(() => {
    isActiveRef.current = isActive;
    const previous = previousActiveStateRef.current;
    previousActiveStateRef.current = {
      isActive,
      scrollToBottomOnReturn: effectiveScrollToBottomOnReturn,
    };
    controllerRef.current?.handleActiveChange(
      previous.isActive,
      isActive,
      previous.scrollToBottomOnReturn,
    );
  }, [isActive, effectiveScrollToBottomOnReturn]);

  useEffect(() => {
    isWindowFocusedRef.current = isWindowFocused;
    const previous = previousFocusStateRef.current;
    previousFocusStateRef.current = {
      isWindowFocused,
      scrollToBottomOnReturn: effectiveScrollToBottomOnReturn,
    };
    if (
      controllerRef.current?.handleWindowFocusChange(
        previous.isWindowFocused,
        isWindowFocused,
        previous.scrollToBottomOnReturn,
      )
    ) {
      consumeConfirmReturnScroll({ scrolledToBottom: true });
    }
  }, [
    consumeConfirmReturnScroll,
    isWindowFocused,
    effectiveScrollToBottomOnReturn,
  ]);

  useEffect(() => {
    handleConfirmReturnScrollRequest(confirmReturnScroll);
  }, [confirmReturnScroll, handleConfirmReturnScrollRequest]);

  return {
    controllerRef,
    isActiveRef,
    isWindowFocusedRef,
    scrollToBottomOnReturnRef,
    consumeConfirmReturnScroll,
    handleConfirmReturnScrollRequest,
  };
}
