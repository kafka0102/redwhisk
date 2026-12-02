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

export interface TerminalSurfaceReturnScrollController {
  getWriter: () => TerminalViewStateWriter;
  handleTerminalScroll: (reportedViewportY?: number) => void;
  reconcileReturnViewport: () => void;
  handleActiveChange: (
    wasActive: boolean,
    isActive: boolean,
    previousScrollToBottomOnReturn: boolean | undefined,
  ) => void;
  handleWindowFocusChange: (
    wasFocused: boolean,
    isFocused: boolean,
    previousScrollToBottomOnReturn: boolean | undefined,
  ) => void;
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
  refreshLiveVisibility: () => Promise<void>;
  dispose: () => void;
}

export function createTerminalSurfaceReturnScrollController(
  deps: TerminalSurfaceReturnScrollControllerDeps,
): TerminalSurfaceReturnScrollController {
  const writer =
    deps.writer ?? createTerminalViewStateWriter(deps.viewStateKey);
  let isReconciling = false;
  let hasLatchedWhileUnfocused = false;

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
    handleActiveChange: (
      wasActive,
      isActive,
      previousScrollToBottomOnReturn,
    ) => {
      if (wasActive && !isActive) {
        if (canPersistActiveSurface()) {
          persistSnapshot(previousScrollToBottomOnReturn);
        }
        deps.onSyncHiddenVisibility();
        void deps.pipeline.becomeHidden();
        return;
      }
      if (!wasActive && isActive) {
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
        return;
      }
      if (!wasFocused && isFocused) {
        hasLatchedWhileUnfocused = false;
        if (
          deps.isTerminalVisible() &&
          deps.pipeline.hasLoaded() &&
          deps.pipeline.getPhase() !== "catchingUp"
        ) {
          reconcileReturnViewport();
        }
      }
    },
    handleVisibilityHidden: () => {
      if (canPersistActiveSurface()) {
        persistSnapshot(deps.readScrollToBottomOnReturn());
      }
    },
    handleVisibilityVisible: () => {
      hasLatchedWhileUnfocused = false;
    },
    handleDispose: (wasDesiredVisible) => {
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

  const refreshLiveVisibility = async (): Promise<void> => {
    if (options.isDisposed()) {
      return;
    }

    const shouldBeVisible = isTerminalVisible();
    // 无论 live 订阅是否变化，都按可见性对齐 WebGL：
    // 隐藏实例必须卸下 addon，否则会继续占用跨 Terminal 共享的字形 atlas。
    options.webglSession?.setActive(shouldBeVisible);
    options.statusPoll.sync(shouldBeVisible);

    if (!isOutputSubscribed || shouldBeVisible === desiredVisible) {
      return;
    }
    desiredVisible = shouldBeVisible;

    if (shouldBeVisible) {
      controller.handleVisibilityVisible();
      await options.pipeline.becomeVisible();
      return;
    }

    controller.handleVisibilityHidden();
    await options.pipeline.becomeHidden();
  };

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
      desiredVisible = false;
      options.webglSession?.setActive(false);
      options.statusPoll.sync(false);
    },
    onSyncVisibleVisibility: () => {
      if (!isOutputSubscribed) {
        return;
      }
      options.syncSize();
      void refreshLiveVisibility();
    },
  });

  const disposeScroll = options.terminal.onScroll((reportedViewportY) => {
    controller.handleTerminalScroll(reportedViewportY);
  });

  const resizeObserver =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
          options.syncSize();
          void refreshLiveVisibility();
        });
  resizeObserver?.observe(options.host);

  const handleWindowResize = () => {
    options.syncSize();
    void refreshLiveVisibility();
  };
  window.addEventListener("resize", handleWindowResize);

  const handleVisibilityChange = () => {
    // 休眠恢复：GPU 纹理常已失效。clearTextureAtlas 不够时，整实例 recreate WebGL。
    if (
      document.visibilityState === "visible" &&
      options.isActiveRef.current &&
      isLayoutVisible()
    ) {
      options.webglSession?.setActive(true);
      options.webglSession?.recreate();
    } else if (document.visibilityState === "hidden") {
      options.webglSession?.setActive(false);
    }
    void refreshLiveVisibility();
  };
  document.addEventListener("visibilitychange", handleVisibilityChange);

  // 鼠标划过会触发局部重绘，用户常靠此「暂时看清」；主动 heal 把整屏纹理拉回。
  const handlePointerEnter = () => {
    if (!isTerminalVisible()) {
      return;
    }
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
      const wasDesiredVisible = desiredVisible;
      desiredVisible = false;
      controller.handleDispose(wasDesiredVisible);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      options.host.removeEventListener("pointerenter", handlePointerEnter);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", handleWindowResize);
      disposeScroll.dispose();
    },
  };
}

export function useTerminalSurfaceReturnScroll({
  isActive,
  isWindowFocused,
  scrollToBottomOnReturn,
}: {
  isActive: boolean;
  isWindowFocused: boolean;
  scrollToBottomOnReturn: boolean | undefined;
}): {
  controllerRef: RefObject<TerminalSurfaceReturnScrollController | null>;
  isActiveRef: RefObject<boolean>;
  isWindowFocusedRef: RefObject<boolean>;
  scrollToBottomOnReturnRef: RefObject<boolean | undefined>;
} {
  const controllerRef = useRef<TerminalSurfaceReturnScrollController | null>(
    null,
  );
  const isActiveRef = useRef(isActive);
  const isWindowFocusedRef = useRef(isWindowFocused);
  const scrollToBottomOnReturnRef = useRef(scrollToBottomOnReturn);
  const previousActiveStateRef = useRef({
    isActive,
    scrollToBottomOnReturn,
  });
  const previousFocusStateRef = useRef({
    isWindowFocused,
    scrollToBottomOnReturn,
  });

  useLayoutEffect(() => {
    isActiveRef.current = isActive;
    scrollToBottomOnReturnRef.current = scrollToBottomOnReturn;
    const previous = previousActiveStateRef.current;
    previousActiveStateRef.current = {
      isActive,
      scrollToBottomOnReturn,
    };
    controllerRef.current?.handleActiveChange(
      previous.isActive,
      isActive,
      previous.scrollToBottomOnReturn,
    );
  }, [isActive, scrollToBottomOnReturn]);

  useLayoutEffect(() => {
    isWindowFocusedRef.current = isWindowFocused;
    const previous = previousFocusStateRef.current;
    previousFocusStateRef.current = {
      isWindowFocused,
      scrollToBottomOnReturn,
    };
    controllerRef.current?.handleWindowFocusChange(
      previous.isWindowFocused,
      isWindowFocused,
      previous.scrollToBottomOnReturn,
    );
  }, [isWindowFocused, scrollToBottomOnReturn]);

  return {
    controllerRef,
    isActiveRef,
    isWindowFocusedRef,
    scrollToBottomOnReturnRef,
  };
}
