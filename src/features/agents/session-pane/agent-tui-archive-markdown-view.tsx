import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type UIEvent,
} from "react";

import { AgentMarkdown } from "../message-stream/agent-markdown";
import type { SessionFileLinks } from "../message-stream/session-file-links";
import { readAgentSessionTerminal } from "../agent-session-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { useWindowFocus } from "../../../shared/window/use-window-focus";
import {
  jsonArchiveReviewCards,
  prepareTuiArchiveMarkdownForRender,
  splitReviewCards,
  type JsonArchiveReviewCard,
} from "./agent-tui-archive-path";
import { ReviewCards } from "./archive-review-cards";
import {
  createArchiveReviewScrollWriter,
  readArchiveReviewScrollOffset,
  writeArchiveReviewScrollOffset,
  type ArchiveReviewScrollWriter,
} from "./archive-review-scroll-state";
import {
  computeOffsetRestoreResult,
  readScrollContainerMetrics,
} from "../message-stream/return-scroll-geometry";
import { useScrollNav } from "../message-stream/scroll-nav";
import { ScrollNavButton } from "../message-stream/scroll-nav-button";
import { markProgrammaticScroll } from "./programmatic-scroll-guard";

interface AgentTuiArchiveMarkdownViewProps {
  projectId: number;
  sessionId: number;
  isActive?: boolean;
  sessionFileLinks?: SessionFileLinks;
}

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; markdown: string }
  | { kind: "cards"; cards: JsonArchiveReviewCard[] }
  | { kind: "empty" }
  | { kind: "error"; message: string };

/**
 * TUI Issue 完成归档回看：读磁盘快照并用 AgentMarkdown 渲染（对齐 JSON 富文本）。
 * 不挂 xterm，不自动 resume。
 */
export function AgentTuiArchiveMarkdownView({
  projectId,
  sessionId,
  isActive = true,
  sessionFileLinks,
}: AgentTuiArchiveMarkdownViewProps) {
  const { messages } = useI18n();
  const isWindowFocused = useWindowFocus();
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [trackedKey, setTrackedKey] = useState(
    () => `${projectId}:${sessionId}`,
  );
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const { navTarget, measureNav, handleScroll } = useScrollNav(scrollRef);
  const sessionKey = `${projectId}:${sessionId}`;
  // session 切换时在 render 阶段同步重置（避免 effect 内同步 setState）。
  if (trackedKey !== sessionKey) {
    setTrackedKey(sessionKey);
    setState({ kind: "loading" });
  }
  const isContentReady = state.kind === "ready" || state.kind === "cards";
  const writer = useMemo(
    () => createArchiveReviewScrollWriter(sessionId),
    [sessionId],
  );
  const [initialPendingOffset] = useState(() =>
    readArchiveReviewScrollOffset(sessionId),
  );
  const pendingOffsetRef = useRef<number | null>(initialPendingOffset);
  const previousSessionKeyRef = useRef(sessionKey);
  const previousActiveRef = useRef(isActive);
  const previousFocusedRef = useRef(isWindowFocused);
  const hasLatchedWhileUnfocusedRef = useRef(false);
  const latestStateRef = useRef({
    sessionId,
    writer,
    isActive,
    isContentReady,
    isWindowFocused,
  });
  const rafIdRef = useRef<number | null>(null);
  const runScheduledRef = useRef<() => void>(() => undefined);

  const cancelScheduledFrame = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const scheduleFrame = useCallback(() => {
    if (rafIdRef.current !== null) {
      return;
    }
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null;
      runScheduledRef.current();
    });
  }, []);

  const rememberScrollOffset = useCallback(
    (targetWriter: ArchiveReviewScrollWriter) => {
      const node = scrollRef.current;
      // 零高度（hidden / display:none）时浏览器会将 scrollTop 报成 0，不得覆写已记录位置。
      if (!node || node.clientHeight <= 0) {
        return;
      }
      writeArchiveReviewScrollOffset(targetWriter, node.scrollTop);
    },
    [],
  );

  const applyPendingRestoreOrMeasureNav = useCallback(() => {
    const node = scrollRef.current;
    if (!node) {
      return;
    }
    const { scrollHeight, clientHeight, scrollTop } =
      readScrollContainerMetrics(node);
    const pendingOffset = pendingOffsetRef.current;
    if (pendingOffset !== null && clientHeight > 0) {
      const { effectiveScrollTop, isSatisfied } = computeOffsetRestoreResult({
        offset: pendingOffset,
        scrollHeight,
        clientHeight,
      });
      markProgrammaticScroll(node);
      node.scrollTop = effectiveScrollTop;
      if (isSatisfied) {
        pendingOffsetRef.current = null;
      }
      measureNav({
        scrollHeight,
        clientHeight,
        scrollTop: effectiveScrollTop,
      });
      return;
    }
    measureNav({ scrollHeight, clientHeight, scrollTop });
  }, [measureNav]);

  useEffect(() => {
    runScheduledRef.current = applyPendingRestoreOrMeasureNav;
  }, [applyPendingRestoreOrMeasureNav]);

  useEffect(() => {
    const sessionChanged = previousSessionKeyRef.current !== sessionKey;
    const wasActive = previousActiveRef.current;
    latestStateRef.current = {
      sessionId,
      writer,
      isActive,
      isContentReady,
      isWindowFocused,
    };

    if (sessionChanged) {
      previousSessionKeyRef.current = sessionKey;
      previousActiveRef.current = isActive;
      hasLatchedWhileUnfocusedRef.current = false;
      pendingOffsetRef.current = readArchiveReviewScrollOffset(sessionId);
      if (scrollRef.current) {
        markProgrammaticScroll(scrollRef.current);
        scrollRef.current.scrollTop = 0;
      }
      if (isActive) {
        scheduleFrame();
      } else {
        cancelScheduledFrame();
      }
      return;
    }

    previousActiveRef.current = isActive;
    if (wasActive && !isActive) {
      cancelScheduledFrame();
      if (
        isContentReady &&
        pendingOffsetRef.current === null &&
        !hasLatchedWhileUnfocusedRef.current
      ) {
        rememberScrollOffset(writer);
      }
      return;
    }

    if (!isActive) {
      return;
    }

    if (!wasActive) {
      hasLatchedWhileUnfocusedRef.current = false;
      pendingOffsetRef.current = readArchiveReviewScrollOffset(sessionId);
    }

    scheduleFrame();
  }, [
    applyPendingRestoreOrMeasureNav,
    cancelScheduledFrame,
    isActive,
    isContentReady,
    isWindowFocused,
    rememberScrollOffset,
    scheduleFrame,
    sessionId,
    sessionKey,
    state,
    writer,
  ]);

  useEffect(() => {
    latestStateRef.current.isWindowFocused = isWindowFocused;
    const wasFocused = previousFocusedRef.current;
    previousFocusedRef.current = isWindowFocused;
    if (wasFocused && !isWindowFocused) {
      if (isActive && isContentReady && pendingOffsetRef.current === null) {
        rememberScrollOffset(writer);
        hasLatchedWhileUnfocusedRef.current = true;
      }
      return;
    }
    if (!wasFocused && isWindowFocused) {
      hasLatchedWhileUnfocusedRef.current = false;
      if (isActive) {
        pendingOffsetRef.current = readArchiveReviewScrollOffset(sessionId);
        if (isContentReady) {
          scheduleFrame();
        }
      }
    }
  }, [
    isActive,
    isContentReady,
    isWindowFocused,
    rememberScrollOffset,
    scheduleFrame,
    sessionId,
    writer,
  ]);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node || typeof ResizeObserver === "undefined") {
      return;
    }
    let previousHeight = node.clientHeight;
    const observer = new ResizeObserver(() => {
      const nextHeight = node.clientHeight;
      const becameVisible = previousHeight === 0 && nextHeight > 0;
      const becameHidden = previousHeight > 0 && nextHeight === 0;
      previousHeight = nextHeight;
      if (becameHidden) {
        cancelScheduledFrame();
        return;
      }
      const latest = latestStateRef.current;
      if (!latest.isActive || !latest.isContentReady || nextHeight <= 0) {
        return;
      }
      if (becameVisible) {
        pendingOffsetRef.current = readArchiveReviewScrollOffset(
          latest.sessionId,
        );
      }
      if (pendingOffsetRef.current !== null) {
        scheduleFrame();
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [cancelScheduledFrame, scheduleFrame]);

  useEffect(
    () => () => {
      cancelScheduledFrame();
      const latest = latestStateRef.current;
      if (
        latest.isActive &&
        latest.isContentReady &&
        latest.isWindowFocused &&
        pendingOffsetRef.current === null
      ) {
        rememberScrollOffset(latest.writer);
      }
    },
    [cancelScheduledFrame, rememberScrollOffset],
  );

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const result = await readAgentSessionTerminal({
          projectId,
          sessionId,
        });
        if (cancelled) {
          return;
        }
        const jsonCards = jsonArchiveReviewCards(result.snapshot);
        if (jsonCards != null) {
          if (jsonCards.length === 0) {
            setState({ kind: "empty" });
            return;
          }
          setState({ kind: "cards", cards: jsonCards });
          return;
        }
        const markdown = prepareTuiArchiveMarkdownForRender(result.snapshot);
        if (markdown.trim() === "") {
          setState({ kind: "empty" });
          return;
        }
        setState({ kind: "ready", markdown });
      } catch (error) {
        if (cancelled) {
          return;
        }
        const message =
          error instanceof Error
            ? error.message
            : messages.agentsFeature.tuiArchiveLoadFailed;
        setState({ kind: "error", message });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [messages.agentsFeature.tuiArchiveLoadFailed, projectId, sessionId]);

  function handleScrollEvent(event: UIEvent<HTMLDivElement>) {
    const node = event.currentTarget;
    handleScroll(node);
    if (
      !isActive ||
      !isWindowFocused ||
      !isContentReady ||
      pendingOffsetRef.current !== null ||
      node.clientHeight <= 0
    ) {
      return;
    }
    writeArchiveReviewScrollOffset(writer, node.scrollTop);
  }

  return (
    <div
      className="agent-tui-archive-markdown"
      aria-label={messages.agentsFeature.tuiArchiveView}
    >
      <div
        ref={scrollRef}
        className="agent-tui-archive-markdown__scroll"
        onScroll={handleScrollEvent}
      >
        {state.kind === "loading" ? (
          <p className="agent-tui-archive-markdown__status" role="status">
            {messages.agentsFeature.tuiArchiveLoading}
          </p>
        ) : null}
        {state.kind === "empty" ? (
          <p className="agent-tui-archive-markdown__status" role="status">
            {messages.agentsFeature.tuiArchiveEmpty}
          </p>
        ) : null}
        {state.kind === "error" ? (
          <p className="agent-tui-archive-markdown__status" role="alert">
            {state.message}
          </p>
        ) : null}
        {state.kind === "cards" ? (
          <ReviewCards
            cards={state.cards}
            sessionFileLinks={sessionFileLinks}
          />
        ) : null}
        {state.kind === "ready" ? (
          <ReadyArchive
            markdown={state.markdown}
            sessionFileLinks={sessionFileLinks}
          />
        ) : null}
      </div>
      <ScrollNavButton navTarget={navTarget} scrollRef={scrollRef} />
    </div>
  );
}

function ReadyArchive({
  markdown,
  sessionFileLinks,
}: {
  markdown: string;
  sessionFileLinks?: SessionFileLinks;
}) {
  const cards = splitReviewCards(markdown);
  if (cards == null) {
    return (
      <div className="agent-tui-archive-markdown__body">
        <AgentMarkdown>{markdown}</AgentMarkdown>
      </div>
    );
  }
  return <ReviewCards cards={cards} sessionFileLinks={sessionFileLinks} />;
}
