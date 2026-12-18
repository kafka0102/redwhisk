import { Editor, type OnMount } from "@monaco-editor/react";

import { CodeMarkdownPreview } from "./code-markdown-preview";
import { useCallback, useEffect, useRef } from "react";

import { CenteredLoading } from "@/components/ui/centered-loading";
import { useI18n } from "../../shared/i18n/i18n";
import type { CodeLanguageUnavailableReason } from "./code-language-commands";
import { syncCodeLanguageMarkersToModel } from "./code-language-markers";
import { toCodeLanguageFileUri } from "./code-language-uri";
import { applyCodeLanguageNavigationActions } from "./code-language-navigation-actions";
import { isCodeLanguageFile } from "./is-code-language-file";
import { useMonacoEditorReady } from "../../shared/use-monaco-editor-ready";
import { createEditorReadingLoadKey } from "../../shared/workspace/editor-reading-position";
import { useEditorReadingPosition } from "../../shared/workspace/use-editor-reading-position";
import { useMarkdownPreviewReadingPosition } from "../../shared/workspace/use-markdown-preview-state";
import {
  shouldRenderVisualPreview,
  visualPreviewMimeType,
  type SvgPreviewView,
} from "../../shared/workspace/visual-file-preview-model";
import { VisualFilePreview } from "../../shared/workspace/visual-file-preview";
import {
  codeEditorReadingPositionKey,
  type CodeFileTab,
} from "./code-workspace-cache";

export interface CodeRevealRequest {
  filePath: string;
  lineNumber: number;
  token: number;
}

/**
 * 文件内容渲染区：根据 tab 状态展示加载/错误/二进制/过大/正常态。
 *
 * - 加载中：loadingFile 文案。
 * - 加载失败：file-error 红色 alert（受 `resolveFileLoadErrorMessage` 解析的 errorMessage 驱动）。
 * - 二进制或过大：占位提示，不进入 Monaco。
 * - 正常：Monaco Editor（按 tab.isEditable 只读/可编辑），字号跟随 `contentFontSize`，主题跟随全局 `theme`。
 * - 可选 revealRequest：打开匹配行时滚动并定位光标。
 * - 按 projectId + filePath 缓存阅读位置，跨 Activity 切换后恢复（时序策略见共享 hook）。
 */
export function CodeContent({
  projectId,
  tab,
  contentFontSize,
  messages,
  theme,
  onContentChange,
  revealRequest = null,
  unavailableReason = null,
  viewMode = "source",
  svgViewMode = "image",
  workspacePath = null,
}: {
  projectId: number;
  tab: CodeFileTab;
  contentFontSize: number;
  messages: ReturnType<typeof useI18n>["messages"];
  theme: "light" | "dark";
  onContentChange?: (value: string) => void;
  revealRequest?: CodeRevealRequest | null;
  unavailableReason?: CodeLanguageUnavailableReason | null;
  viewMode?: "source" | "preview";
  svgViewMode?: SvgPreviewView;
  workspacePath?: string | null;
}) {
  const appliedRevealTokenRef = useRef<number | null>(null);
  const isMonacoReady = useMonacoEditorReady();
  const { t } = useI18n();

  const isRevealTarget =
    revealRequest != null && revealRequest.filePath === tab.filePath;
  const readingKey = codeEditorReadingPositionKey(projectId, tab.filePath);

  const { editorRef, handleEditorMount, persistReadingPosition } =
    useEditorReadingPosition({
      readingKey,
      loadKey: createEditorReadingLoadKey({
        filePath: tab.filePath,
        isLoading: tab.isLoading,
        content: tab.content,
      }),
      shouldDeferRestore: isRevealTarget,
    });
  const {
    containerRef: markdownPreviewRef,
    handleScroll: handleMarkdownPreviewScroll,
  } = useMarkdownPreviewReadingPosition({
    readingKey,
    enabled: viewMode === "preview",
  });

  const applyReveal = useCallback(
    (lineNumber: number) => {
      const editor = editorRef.current;
      if (!editor || lineNumber < 1) return;
      editor.revealLineInCenter(lineNumber);
      editor.setPosition({ lineNumber, column: 1 });
      editor.focus();
      persistReadingPosition();
    },
    [editorRef, persistReadingPosition],
  );

  useEffect(() => {
    if (!revealRequest) return;
    if (revealRequest.filePath !== tab.filePath) return;
    if (
      tab.isLoading ||
      !tab.content ||
      tab.content.isBinary ||
      tab.content.isTooLarge
    ) {
      return;
    }
    if (appliedRevealTokenRef.current === revealRequest.token) return;
    appliedRevealTokenRef.current = revealRequest.token;
    applyReveal(revealRequest.lineNumber);
  }, [applyReveal, revealRequest, tab.content, tab.filePath, tab.isLoading]);

  if (tab.isLoading) {
    return (
      <CenteredLoading
        className="session-viewer-state"
        label={messages.agentsFeature.loadingFile}
      />
    );
  }
  if (tab.errorMessage) {
    return (
      <p className="code-workspace__file-error" role="alert">
        {tab.errorMessage}
      </p>
    );
  }
  if (!tab.content) {
    return null;
  }
  if (tab.content.isTooLarge) {
    return (
      <p className="session-viewer-state">
        {messages.agentsFeature.largeFilePreviewUnavailable}
      </p>
    );
  }
  if (
    tab.content.previewKind != null &&
    shouldRenderVisualPreview(tab.content, svgViewMode)
  ) {
    return (
      <VisualFilePreview
        bytesBase64={tab.content.previewBytesBase64}
        failureMessage={messages.agentsFeature.visualPreviewLoadFailed}
        kind={tab.content.previewKind}
        label={tab.fileName}
        mimeType={visualPreviewMimeType(
          tab.content.filePath,
          tab.content.previewKind,
        )}
      />
    );
  }
  if (tab.content.isBinary) {
    return (
      <p className="session-viewer-state">
        {messages.agentsFeature.binaryPreviewUnavailable}
      </p>
    );
  }

  const isLanguageFile = isCodeLanguageFile({
    isBinary: tab.content.isBinary,
    isTooLarge: tab.content.isTooLarge,
    language: tab.content.language,
  });
  const fileUri = workspacePath
    ? toCodeLanguageFileUri(workspacePath, tab.filePath)
    : undefined;

  const onMount: OnMount = (editor) => {
    handleEditorMount(editor);
    if (fileUri && isLanguageFile) {
      syncCodeLanguageMarkersToModel(fileUri);
    }
    if (isRevealTarget && revealRequest && revealRequest.lineNumber >= 1) {
      appliedRevealTokenRef.current = revealRequest.token;
      applyReveal(revealRequest.lineNumber);
    }
    const navigationDisposable = applyCodeLanguageNavigationActions(editor, {
      goToDefinition: t("codeLanguage.goToDefinition"),
      findReferences: t("codeLanguage.findReferences"),
    });
    editor.onDidDispose(() => {
      navigationDisposable.dispose();
    });
  };

  if (viewMode === "preview") {
    return (
      <div
        className="code-workspace__markdown-preview"
        ref={markdownPreviewRef}
        onScroll={handleMarkdownPreviewScroll}
        style={{ fontSize: contentFontSize }}
      >
        <CodeMarkdownPreview content={tab.content.content} theme={theme} />
      </div>
    );
  }

  if (!isMonacoReady) {
    return (
      <CenteredLoading
        className="session-viewer-state"
        label={messages.agentsFeature.loadingFile}
      />
    );
  }

  const isReadOnly = !tab.isEditable;
  const unavailableMessage = unavailableReason
    ? t(`codeLanguage.unavailable.${unavailableReason}`)
    : null;

  return (
    <div className="code-workspace__editor-pane">
      {unavailableMessage ? (
        <p className="code-workspace__language-unavailable" role="status">
          {unavailableMessage}
        </p>
      ) : null}
      <Editor
        height="100%"
        path={fileUri}
        theme={theme === "dark" ? "vs-dark" : "light"}
        language={tab.content.language ?? undefined}
        options={{
          readOnly: isReadOnly,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          fontSize: contentFontSize,
          // 关闭词丛高亮，避免 env 等重复 token 误闪选。TS/JS 诊断来自代码根语言宿主。
          occurrencesHighlight: "off",
          selectionHighlight: false,
          renderValidationDecorations: isLanguageFile ? "on" : "off",
          gotoLocation: {
            multiple: "peek",
            multipleDefinitions: "peek",
            multipleReferences: "peek",
          },
        }}
        value={tab.content.content}
        onChange={(value) => {
          if (isReadOnly || value == null) {
            return;
          }
          onContentChange?.(value);
        }}
        onMount={onMount}
      />
    </div>
  );
}
