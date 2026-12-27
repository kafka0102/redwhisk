import { ChevronDown, ChevronRight } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAppPreferences, useI18n } from "../i18n/i18n";
import { DiffSummaryView } from "./diff-summary-view";
import { DiffViewer, type WorkspaceDiffTab } from "./diff-viewer";
import { estimateDiffEditorContentHeightPx } from "./estimate-diff-editor-content-height";
import type {
  MultiDiffFileState,
  MultiDiffViewMode,
  MultiDiffViewState,
} from "./multi-diff-types";
import { renderCommitFileStatusIcon } from "./workspace-commit-file-status";

const LARGE_COMMIT_AUTO_COLLAPSE_THRESHOLD = 15;
const LARGE_COMMIT_INITIAL_EXPANDED_COUNT = 5;
const MULTI_DIFF_VIEWPORT_OVERSCAN_PX = 600;
const MULTI_DIFF_LOADING_PLACEHOLDER_HEIGHT_PX = 140;
const MULTI_DIFF_FALLBACK_PLACEHOLDER_HEIGHT_PX = 200;

interface MultiDiffViewerProps {
  state: MultiDiffViewState | null;
}

interface ViewportState {
  visiblePaths: ReadonlySet<string>;
  measuredHeights: ReadonlyMap<string, number>;
}

function buildInitialCollapsedPaths(
  files: ReadonlyArray<MultiDiffFileState>,
  mode: MultiDiffViewMode,
): Set<string> {
  if (
    mode !== "details" ||
    files.length <= LARGE_COMMIT_AUTO_COLLAPSE_THRESHOLD
  ) {
    return new Set();
  }
  const collapsed = new Set<string>();
  for (
    let index = LARGE_COMMIT_INITIAL_EXPANDED_COUNT;
    index < files.length;
    index += 1
  ) {
    collapsed.add(files[index].filePath);
  }
  return collapsed;
}

function resolvePlaceholderHeightPx(
  file: MultiDiffFileState,
  mode: MultiDiffViewMode,
  contentFontSize: number,
  measuredHeight: number | undefined,
): number {
  if (measuredHeight !== undefined) {
    return measuredHeight;
  }
  if (file.isLoading) {
    return MULTI_DIFF_LOADING_PLACEHOLDER_HEIGHT_PX;
  }
  if (
    mode === "details" &&
    file.diff != null &&
    !file.diff.isBinary &&
    !file.diff.isTooLarge &&
    file.diff.previewKind == null
  ) {
    return estimateDiffEditorContentHeightPx(
      file.diff.originalContent,
      file.diff.modifiedContent,
      contentFontSize,
    );
  }
  return MULTI_DIFF_FALLBACK_PLACEHOLDER_HEIGHT_PX;
}

/**
 * 提交级多文件视图：主体叠放该提交全部文件。
 * 大提交（details 模式且文件数 > 15）默认展开前 5 个并折叠其余；
 * 展开面板经 IntersectionObserver（±600px overscan）按视口懒挂载，离屏前缓存实测高度防跳动。
 */
export function MultiDiffViewer({ state }: MultiDiffViewerProps) {
  const { messages } = useI18n();

  if (!state) {
    return (
      <p className="session-viewer-state">
        {messages.agentsFeature.selectChangedFile}
      </p>
    );
  }

  if (state.files.length === 0) {
    return (
      <p className="session-viewer-state">
        {messages.agentsFeature.noCommitFileChanges}
      </p>
    );
  }

  return (
    <MultiDiffViewerBody
      key={`${state.commitHash}:${state.mode}`}
      state={state}
    />
  );
}

function MultiDiffViewerBody({ state }: { state: MultiDiffViewState }) {
  const { messages, t } = useI18n();
  const hasIntersectionObserver = typeof IntersectionObserver !== "undefined";
  const containerRef = useRef<HTMLDivElement | null>(null);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const bodyElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const [collapsedPaths, setCollapsedPaths] = useState<Set<string>>(() =>
    buildInitialCollapsedPaths(state.files, state.mode),
  );
  const [viewportState, setViewportState] = useState<ViewportState>(() => ({
    visiblePaths: new Set(),
    measuredHeights: new Map(),
  }));

  useEffect(() => {
    if (!hasIntersectionObserver) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        setViewportState((current) => {
          let nextVisible: Set<string> | null = null;
          let nextHeights: Map<string, number> | null = null;
          for (const entry of entries) {
            const target = entry.target as HTMLElement;
            const filePath = target.dataset.diffPanelPath as string;
            const activeVisible = nextVisible ?? current.visiblePaths;
            if (entry.isIntersecting) {
              if (!activeVisible.has(filePath)) {
                nextVisible ??= new Set(current.visiblePaths);
                nextVisible.add(filePath);
              }
            } else if (activeVisible.has(filePath)) {
              const measured =
                target.getBoundingClientRect().height || target.offsetHeight;
              if (measured > 0) {
                nextHeights ??= new Map(current.measuredHeights);
                nextHeights.set(filePath, measured);
              }
              nextVisible ??= new Set(current.visiblePaths);
              nextVisible.delete(filePath);
            }
          }
          if (!nextVisible) {
            return current;
          }
          return {
            visiblePaths: nextVisible,
            measuredHeights: nextHeights ?? current.measuredHeights,
          };
        });
      },
      {
        root: containerRef.current,
        rootMargin: `${MULTI_DIFF_VIEWPORT_OVERSCAN_PX}px 0px`,
      },
    );
    observerRef.current = observer;
    for (const element of bodyElementsRef.current.values()) {
      observer.observe(element);
    }
    return () => {
      observerRef.current = null;
      observer.disconnect();
    };
  }, [hasIntersectionObserver]);

  const toggle = useCallback((filePath: string) => {
    setCollapsedPaths((current) => {
      const next = new Set(current);
      if (next.has(filePath)) {
        next.delete(filePath);
      } else {
        next.add(filePath);
      }
      return next;
    });
  }, []);

  const observeBody = useCallback(
    (filePath: string, element: HTMLDivElement) => {
      bodyElementsRef.current.set(filePath, element);
      observerRef.current?.observe(element);
      return () => {
        bodyElementsRef.current.delete(filePath);
        observerRef.current?.unobserve(element);
      };
    },
    [],
  );

  return (
    <div
      ref={containerRef}
      className="multi-diff-viewer"
      aria-label={
        state.mode === "summary"
          ? t("agentsFeature.commitChangeSummaryView")
          : messages.agentsFeature.commitAllChangesView
      }
    >
      {state.files.map((file) => {
        const isCollapsed = collapsedPaths.has(file.filePath);
        const isVisible =
          !hasIntersectionObserver ||
          viewportState.visiblePaths.has(file.filePath);
        return (
          <MultiDiffPanel
            key={file.filePath}
            file={file}
            mode={state.mode}
            isCollapsed={isCollapsed}
            isVisible={isVisible}
            measuredHeight={viewportState.measuredHeights.get(file.filePath)}
            onToggle={toggle}
            onObserveBody={observeBody}
          />
        );
      })}
    </div>
  );
}

interface MultiDiffPanelProps {
  file: MultiDiffFileState;
  mode: MultiDiffViewMode;
  isCollapsed: boolean;
  isVisible: boolean;
  measuredHeight: number | undefined;
  onToggle: (filePath: string) => void;
  onObserveBody: (filePath: string, element: HTMLDivElement) => () => void;
}

const MultiDiffPanel = memo(function MultiDiffPanel({
  file,
  mode,
  isCollapsed,
  isVisible,
  measuredHeight,
  onToggle,
  onObserveBody,
}: MultiDiffPanelProps) {
  const { messages } = useI18n();
  const { contentFontSize } = useAppPreferences();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const expandLabel = isCollapsed
    ? messages.agentsFeature.expandDiffPanel(file.fileName)
    : messages.agentsFeature.collapseDiffPanel(file.fileName);
  const tab = useMemo(() => toDiffTab(file), [file]);

  useEffect(() => {
    const element = bodyRef.current;
    if (!element) {
      return;
    }
    return onObserveBody(file.filePath, element);
  }, [file.filePath, isCollapsed, onObserveBody]);

  return (
    <section className="multi-diff-panel" aria-label={file.filePath}>
      <header className="multi-diff-panel__header">
        <button
          type="button"
          className="multi-diff-panel__toggle"
          aria-expanded={!isCollapsed}
          aria-label={expandLabel}
          onClick={() => onToggle(file.filePath)}
        >
          {isCollapsed ? (
            <ChevronRight aria-hidden="true" size={14} strokeWidth={1.8} />
          ) : (
            <ChevronDown aria-hidden="true" size={14} strokeWidth={1.8} />
          )}
        </button>
        {renderCommitFileStatusIcon(file.status)}
        <span className="multi-diff-panel__identity">
          <span className="multi-diff-panel__name">{file.fileName}</span>
          <span className="multi-diff-panel__path">{file.filePath}</span>
        </span>
      </header>
      {isCollapsed ? null : (
        <div
          ref={bodyRef}
          className="multi-diff-panel__body"
          data-diff-panel-path={file.filePath}
        >
          {isVisible ? (
            mode === "summary" ? (
              <DiffSummaryView tab={tab} />
            ) : (
              <DiffViewer
                tab={tab}
                showStatusBar={false}
                heightMode="content"
              />
            )
          ) : (
            <div
              data-testid="multi-diff-placeholder"
              style={{
                height: `${resolvePlaceholderHeightPx(
                  file,
                  mode,
                  contentFontSize,
                  measuredHeight,
                )}px`,
              }}
            />
          )}
        </div>
      )}
    </section>
  );
});

function toDiffTab(file: MultiDiffFileState): WorkspaceDiffTab {
  return {
    fileName: file.fileName,
    filePath: file.filePath,
    diff: file.diff,
    isLoading: file.isLoading,
    errorMessage: file.errorMessage,
  };
}
