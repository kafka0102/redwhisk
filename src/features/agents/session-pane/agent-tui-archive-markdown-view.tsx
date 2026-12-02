import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type UIEvent,
} from "react";

import { AgentMarkdown } from "../message-stream/agent-markdown";
import { readAgentSessionTerminal } from "../agent-session-commands";
import { ExpandableText } from "../expandable-text";
import { useI18n } from "../../../shared/i18n/i18n";
import { useWindowFocus } from "../../../shared/window/use-window-focus";
import {
  jsonArchiveReviewCards,
  prepareTuiArchiveMarkdownForRender,
  TUI_ARCHIVE_READ_MAX_BYTES,
  type JsonArchiveReviewCard,
} from "./agent-tui-archive-path";
import {
  createArchiveReviewScrollWriter,
  readArchiveReviewScrollOffset,
  writeArchiveReviewScrollOffset,
  type ArchiveReviewScrollWriter,
} from "./archive-review-scroll-state";
import { useScrollNav } from "../message-stream/scroll-nav";
import { ScrollNavButton } from "../message-stream/scroll-nav-button";

interface AgentTuiArchiveMarkdownViewProps {
  projectId: number;
  sessionId: number;
  isActive?: boolean;
}

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; markdown: string }
  | { kind: "cards"; cards: JsonArchiveReviewCard[] }
  | { kind: "empty" }
  | { kind: "error"; message: string };

type ReviewCard = JsonArchiveReviewCard;

const ARCHIVE_USER_MESSAGE_MAX_LINES = 5;

/** 连续 `›` 行是一张用户卡；其余行直到下一个 `›` 是一张结论卡。无标记则整篇 Markdown。 */
function splitReviewCards(markdown: string): ReviewCard[] | null {
  const lines = markdown.split("\n");
  if (!lines.some((line) => line.startsWith("›"))) {
    return null;
  }
  const cards: ReviewCard[] = [];
  let index = 0;
  while (index < lines.length) {
    if (lines[index] === "") {
      index += 1;
      continue;
    }
    if (lines[index]?.startsWith("›")) {
      const userLines: string[] = [];
      while (index < lines.length && lines[index]?.startsWith("›")) {
        const line = lines[index] ?? "";
        const body = line.startsWith("› ") ? line.slice(2) : line.slice(1);
        userLines.push(body);
        index += 1;
      }
      cards.push({ kind: "user", text: userLines.join("\n") });
      continue;
    }
    const conclusionLines: string[] = [];
    while (index < lines.length && !lines[index]?.startsWith("›")) {
      conclusionLines.push(lines[index] ?? "");
      index += 1;
    }
    while (conclusionLines[0] === "") {
      conclusionLines.shift();
    }
    while (conclusionLines[conclusionLines.length - 1] === "") {
      conclusionLines.pop();
    }
    if (conclusionLines.length > 0) {
      cards.push({ kind: "assistant", text: conclusionLines.join("\n") });
    }
  }
  return cards;
}

function ReviewCards({ cards }: { cards: ReviewCard[] }) {
  return (
    <div className="agent-tui-archive-markdown__body">
      {cards.map((card, index) => (
        <ReviewCardView key={`${card.kind}-${index}`} card={card} />
      ))}
    </div>
  );
}

function ReviewCardView({ card }: { card: ReviewCard }) {
  const { messages } = useI18n();
  if (card.kind === "user") {
    return (
      <article className="agents-message__entry agents-message__entry--user">
        <div className="agents-message__bubble agents-message__bubble--user">
          <ExpandableText
            className="agents-message__text"
            text={card.text}
            maxLines={ARCHIVE_USER_MESSAGE_MAX_LINES}
            expandLabel={messages.agentsFeature.expandUserMessage}
            collapseLabel={messages.agentsFeature.collapseUserMessage}
          />
        </div>
      </article>
    );
  }
  if (card.kind === "error") {
    return (
      <article className="agents-message__entry agents-message__entry--error">
        <div className="agents-message__error">
          <p>{card.text}</p>
        </div>
      </article>
    );
  }
  return (
    <article className="agents-message__entry agents-message__entry--assistant">
      <div className="agents-message__bubble agents-message__bubble--assistant">
        <AgentMarkdown>{card.text}</AgentMarkdown>
      </div>
    </article>
  );
}

/**
 * TUI Issue 完成归档回看：读磁盘快照并用 AgentMarkdown 渲染（对齐 JSON 富文本）。
 * 不挂 xterm，不自动 resume。
 */
export function AgentTuiArchiveMarkdownView({
  projectId,
  sessionId,
  isActive = true,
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

  const applyPendingRestore = useCallback(() => {
    const node = scrollRef.current;
    const pendingOffset = pendingOffsetRef.current;
    if (!node || pendingOffset === null || node.clientHeight <= 0) {
      return;
    }
    node.scrollTop = pendingOffset;
    if (node.scrollTop >= pendingOffset) {
      pendingOffsetRef.current = null;
    }
    measureNav();
  }, [measureNav]);

  useLayoutEffect(() => {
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
        scrollRef.current.scrollTop = 0;
      }
      if (isActive && isContentReady) {
        applyPendingRestore();
      }
      return;
    }

    previousActiveRef.current = isActive;
    if (wasActive && !isActive) {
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

    if (isContentReady) {
      applyPendingRestore();
    }
  }, [
    applyPendingRestore,
    isActive,
    isContentReady,
    isWindowFocused,
    rememberScrollOffset,
    sessionId,
    sessionKey,
    state,
    writer,
  ]);

  useLayoutEffect(() => {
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
          applyPendingRestore();
        }
      }
    }
  }, [
    applyPendingRestore,
    isActive,
    isContentReady,
    isWindowFocused,
    rememberScrollOffset,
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
        applyPendingRestore();
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [applyPendingRestore]);

  useEffect(
    () => () => {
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
    [rememberScrollOffset],
  );

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const result = await readAgentSessionTerminal({
          projectId,
          sessionId,
          maxBytes: TUI_ARCHIVE_READ_MAX_BYTES,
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

  // 归档内容异步填充，等 DOM 提交后再测量按钮方向；随状态变化重测。
  useEffect(() => {
    const id = requestAnimationFrame(measureNav);
    return () => cancelAnimationFrame(id);
  }, [measureNav, state]);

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
        {state.kind === "cards" ? <ReviewCards cards={state.cards} /> : null}
        {state.kind === "ready" ? (
          <ReadyArchive markdown={state.markdown} />
        ) : null}
      </div>
      <ScrollNavButton navTarget={navTarget} scrollRef={scrollRef} />
    </div>
  );
}

function ReadyArchive({ markdown }: { markdown: string }) {
  const cards = splitReviewCards(markdown);
  if (cards == null) {
    return (
      <div className="agent-tui-archive-markdown__body">
        <AgentMarkdown>{markdown}</AgentMarkdown>
      </div>
    );
  }
  return <ReviewCards cards={cards} />;
}
