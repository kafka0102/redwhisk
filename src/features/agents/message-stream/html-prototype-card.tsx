import { ExternalLink, FileCode2, Maximize2, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import { useAppPreferences, useI18n } from "../../../shared/i18n/i18n";
import { openHtmlInBrowser } from "../../../shared/workspace/open-html-in-browser";
import { readProjectWorktreeFile } from "../../../shared/workspace/workspace-commands";
import {
  buildSandboxedHtmlSrcDoc,
  clampHtmlPreviewHeight,
  createInlineHtmlCardKey,
  HTML_PREVIEW_DEFAULT_HEIGHT,
  HTML_PREVIEW_HEIGHT_MESSAGE_TYPE,
  HTML_PREVIEW_IFRAME_SANDBOX,
} from "./html-prototype-utils";
import { useMessageStreamActive } from "./message-stream-active-context";
import type { SessionFileLinks } from "./session-file-links";

export type HtmlPrototypeSource =
  | {
      kind: "workspace";
      filePath: string;
      sessionFileLinks: SessionFileLinks;
    }
  | {
      kind: "inline";
      html: string;
      title?: string;
    };

export interface HtmlPrototypeCardProps {
  source: HtmlPrototypeSource;
}

type WorkspaceLoadResult =
  | { kind: "loaded"; html: string }
  | { kind: "unavailable" }
  | { kind: "error" };

function fileBasename(filePath: string): string {
  const segments = filePath.split(/[\\/]/);
  return segments[segments.length - 1] || filePath;
}

function formatWorkspaceRequestKey(
  source: Extract<HtmlPrototypeSource, { kind: "workspace" }>,
): string {
  return `${source.sessionFileLinks.projectId}:${source.sessionFileLinks.sessionId}:${source.sessionFileLinks.workspacePath ?? ""}:${source.filePath}`;
}

interface HtmlPrototypeFullscreenDialogProps {
  title: string;
  srcDoc: string;
  onClose: () => void;
}

export function HtmlPrototypeFullscreenDialog({
  title,
  srcDoc,
  onClose,
}: HtmlPrototypeFullscreenDialogProps) {
  const { t } = useI18n();

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  return (
    <div
      className="agents-message__html-dialog-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="agents-message__html-dialog-panel"
      >
        <div className="agents-message__html-dialog-head">
          <h3 className="agents-message__html-dialog-title">{title}</h3>
          <button
            type="button"
            className="agents-message__html-card-btn"
            aria-label={t("agentsFeature.htmlPreviewClose")}
            onClick={onClose}
          >
            <X aria-hidden="true" size={14} strokeWidth={1.8} />
          </button>
        </div>
        <div className="agents-message__html-dialog-body">
          <iframe
            className="agents-message__html-dialog-iframe"
            sandbox={HTML_PREVIEW_IFRAME_SANDBOX}
            srcDoc={srcDoc}
            title={title}
          />
        </div>
      </div>
    </div>
  );
}

export function HtmlPrototypeCard({ source }: HtmlPrototypeCardProps) {
  const { t } = useI18n();
  const { theme } = useAppPreferences();
  const isActive = useMessageStreamActive();
  const frameId = useId();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const loadedRequestKeyRef = useRef<string | null>(null);
  const [heightState, setHeightState] = useState<{
    key: string;
    height: number;
  } | null>(null);
  const [isFullscreenOpen, setIsFullscreenOpen] = useState(false);
  const [browserOpenError, setBrowserOpenError] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const [workspaceResult, setWorkspaceResult] = useState<{
    key: string;
    result: WorkspaceLoadResult;
  } | null>(null);

  const isWorkspace = source.kind === "workspace";
  const inlineHtml = source.kind === "inline" ? source.html : null;
  const projectId = isWorkspace ? source.sessionFileLinks.projectId : null;
  const sessionId = isWorkspace ? source.sessionFileLinks.sessionId : null;
  const workspacePath = isWorkspace
    ? source.sessionFileLinks.workspacePath
    : null;
  const filePath = isWorkspace ? source.filePath : null;

  const requestKey = isWorkspace ? formatWorkspaceRequestKey(source) : null;

  useEffect(() => {
    if (
      !isActive ||
      requestKey === null ||
      projectId === null ||
      sessionId === null ||
      filePath === null ||
      loadedRequestKeyRef.current === requestKey
    ) {
      return;
    }

    let isCancelled = false;
    void readProjectWorktreeFile({
      projectId,
      sessionId,
      workspacePath,
      filePath,
    })
      .then((content) => {
        if (isCancelled) {
          return;
        }
        loadedRequestKeyRef.current = requestKey;
        if (content.isTooLarge || content.isBinary) {
          setWorkspaceResult({
            key: requestKey,
            result: { kind: "unavailable" },
          });
          return;
        }
        setWorkspaceResult({
          key: requestKey,
          result: { kind: "loaded", html: content.content },
        });
      })
      .catch(() => {
        if (!isCancelled) {
          loadedRequestKeyRef.current = requestKey;
          setWorkspaceResult({
            key: requestKey,
            result: { kind: "error" },
          });
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [filePath, isActive, projectId, requestKey, sessionId, workspacePath]);

  const cardStateKey =
    source.kind === "inline"
      ? createInlineHtmlCardKey(source.html)
      : formatWorkspaceRequestKey(source);

  useEffect(() => {
    if (!isActive) {
      return;
    }
    const handleMessage = (event: MessageEvent<unknown>) => {
      const frameWindow = iframeRef.current?.contentWindow;
      if (!frameWindow || event.source !== frameWindow) {
        return;
      }
      if (event.data === null || typeof event.data !== "object") {
        return;
      }
      const payload = event.data as Record<string, unknown>;
      if (
        payload.type !== HTML_PREVIEW_HEIGHT_MESSAGE_TYPE ||
        payload.frameId !== frameId ||
        typeof payload.height !== "number"
      ) {
        return;
      }
      setHeightState({
        key: cardStateKey,
        height: clampHtmlPreviewHeight(payload.height),
      });
    };

    window.addEventListener("message", handleMessage);
    return () => {
      window.removeEventListener("message", handleMessage);
    };
  }, [cardStateKey, frameId, isActive]);

  const displayTitle =
    source.kind === "workspace"
      ? fileBasename(source.filePath)
      : source.title && source.title.trim().length > 0
        ? source.title.trim()
        : t("agentsFeature.htmlPreviewDefaultTitle");

  const resolvedState = useMemo<
    WorkspaceLoadResult | { kind: "loading" }
  >(() => {
    if (inlineHtml !== null) {
      return { kind: "loaded", html: inlineHtml };
    }
    if (workspaceResult !== null && workspaceResult.key === requestKey) {
      return workspaceResult.result;
    }
    return { kind: "loading" };
  }, [inlineHtml, requestKey, workspaceResult]);

  const loadedHtml =
    resolvedState.kind === "loaded" ? resolvedState.html : null;

  const srcDoc = useMemo(() => {
    if (!isActive || loadedHtml === null) {
      return null;
    }
    return buildSandboxedHtmlSrcDoc({
      html: loadedHtml,
      theme,
      frameId,
    });
  }, [frameId, isActive, loadedHtml, theme]);

  const fullscreenSrcDoc = useMemo(() => {
    if (!isActive || loadedHtml === null || !isFullscreenOpen) {
      return null;
    }
    return buildSandboxedHtmlSrcDoc({
      html: loadedHtml,
      theme,
      frameId: `${frameId}-fullscreen`,
    });
  }, [frameId, isActive, isFullscreenOpen, loadedHtml, theme]);

  const canOpenInBrowser =
    source.kind === "workspace" &&
    typeof source.sessionFileLinks.workspacePath === "string" &&
    source.sessionFileLinks.workspacePath.length > 0;

  const iframeHeight =
    heightState !== null && heightState.key === cardStateKey
      ? heightState.height
      : HTML_PREVIEW_DEFAULT_HEIGHT;

  const handleOpenInBrowser = async () => {
    if (
      source.kind !== "workspace" ||
      !source.sessionFileLinks.workspacePath ||
      requestKey === null
    ) {
      return;
    }
    const opened = await openHtmlInBrowser(
      source.sessionFileLinks.workspacePath,
      source.filePath,
    );
    if (!opened) {
      setBrowserOpenError({
        key: requestKey,
        message: t("agentsFeature.openHtmlInBrowserFailed"),
      });
      return;
    }
    setBrowserOpenError(null);
  };

  const handleCloseFullscreen = useCallback(() => {
    setIsFullscreenOpen(false);
  }, []);

  const browserOpenErrorMessage =
    requestKey !== null &&
    browserOpenError !== null &&
    browserOpenError.key === requestKey
      ? browserOpenError.message
      : null;

  return (
    <>
      <div className="agents-message__html-card">
        <div className="agents-message__html-card-head">
          <span className="agents-message__html-card-title-group">
            <FileCode2 aria-hidden="true" size={13} strokeWidth={1.8} />
            <span
              className="agents-message__html-card-title"
              title={displayTitle}
            >
              {displayTitle}
            </span>
          </span>
          <div className="agents-message__html-card-actions">
            {canOpenInBrowser ? (
              <button
                type="button"
                className="agents-message__html-card-btn"
                onClick={() => void handleOpenInBrowser()}
              >
                <ExternalLink aria-hidden="true" size={12} strokeWidth={1.8} />
                <span>{t("agentsFeature.htmlPreviewOpenInBrowser")}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="agents-message__html-card-btn"
              disabled={srcDoc === null}
              onClick={() => setIsFullscreenOpen(true)}
            >
              <Maximize2 aria-hidden="true" size={12} strokeWidth={1.8} />
              <span>{t("agentsFeature.htmlPreviewFullscreen")}</span>
            </button>
          </div>
        </div>

        <div className="agents-message__html-card-body">
          {resolvedState.kind === "loading" ? (
            <div className="agents-message__html-card-status">
              {t("agentsFeature.htmlPreviewLoading")}
            </div>
          ) : resolvedState.kind === "unavailable" ? (
            <div className="agents-message__html-card-status">
              {t("agentsFeature.htmlPreviewUnavailable")}
            </div>
          ) : resolvedState.kind === "error" ? (
            <div className="agents-message__html-card-status agents-message__html-card-status--error">
              {t("agentsFeature.htmlPreviewLoadFailed")}
            </div>
          ) : srcDoc === null ? (
            <div
              className="agents-message__html-card-placeholder"
              data-testid="html-prototype-card-placeholder"
              style={{ height: `${iframeHeight}px` }}
              aria-hidden="true"
            />
          ) : (
            <iframe
              ref={iframeRef}
              className="agents-message__html-card-iframe"
              sandbox={HTML_PREVIEW_IFRAME_SANDBOX}
              srcDoc={srcDoc}
              title={displayTitle}
              style={{ height: `${iframeHeight}px` }}
            />
          )}

          {browserOpenErrorMessage !== null ? (
            <div className="agents-message__html-card-status agents-message__html-card-status--error">
              {browserOpenErrorMessage}
            </div>
          ) : null}
        </div>
      </div>

      {isFullscreenOpen && fullscreenSrcDoc !== null ? (
        <HtmlPrototypeFullscreenDialog
          title={displayTitle}
          srcDoc={fullscreenSrcDoc}
          onClose={handleCloseFullscreen}
        />
      ) : null}
    </>
  );
}
