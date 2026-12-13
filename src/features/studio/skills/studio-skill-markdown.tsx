import { memo, useMemo, useRef, useState, type ReactElement } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { useI18n } from "../../../shared/i18n/i18n";
import {
  markdownTableComponents,
  rehypeMarkdownTableWidths,
} from "../../../shared/markdown/markdown-table-layout";

const PREVIEW_COMPONENTS: Components = {
  a({ href, children }) {
    return (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    );
  },
  ol({ children, start }) {
    return (
      <ol className="list-decimal pl-5" start={start}>
        {children}
      </ol>
    );
  },
  ul({ children }) {
    return <ul className="list-disc pl-5">{children}</ul>;
  },
  ...markdownTableComponents,
};

export interface StudioSkillMarkdownPreviewProps {
  content: string;
  embedded?: boolean;
}

export const StudioSkillMarkdownPreview = memo(
  function StudioSkillMarkdownPreview({
    content,
    embedded = false,
  }: StudioSkillMarkdownPreviewProps): ReactElement {
    return (
      <div
        className={
          embedded
            ? "studio-md-preview studio-md-preview--embedded"
            : "studio-md-preview"
        }
      >
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={[rehypeMarkdownTableWidths]}
          components={PREVIEW_COMPONENTS}
        >
          {content}
        </ReactMarkdown>
      </div>
    );
  },
);

export interface StudioSkillMarkdownEditorProps {
  value: string;
  onChange: (nextValue: string) => void;
  ariaLabel: string;
  placeholder: string;
  disabled?: boolean;
}

type MarkdownInsertAction = "heading" | "bold" | "italic" | "code" | "list";

function applyMarkdownSnippet(
  source: string,
  start: number,
  end: number,
  action: MarkdownInsertAction,
): { nextValue: string; nextCursor: number } {
  const selected = source.slice(start, end);
  let insertion = "";
  let cursorOffset = 0;

  switch (action) {
    case "heading": {
      const text = selected || "Title";
      insertion = `## ${text}`;
      cursorOffset = insertion.length;
      break;
    }
    case "bold": {
      const text = selected || "bold";
      insertion = `**${text}**`;
      cursorOffset = insertion.length;
      break;
    }
    case "italic": {
      const text = selected || "italic";
      insertion = `*${text}*`;
      cursorOffset = insertion.length;
      break;
    }
    case "code": {
      const text = selected || "code";
      insertion = `\`${text}\``;
      cursorOffset = insertion.length;
      break;
    }
    case "list": {
      const text = selected || "item";
      insertion = `\n- ${text}`;
      cursorOffset = insertion.length;
      break;
    }
  }

  const nextValue = source.slice(0, start) + insertion + source.slice(end);
  return {
    nextValue,
    nextCursor: start + cursorOffset,
  };
}

export function StudioSkillMarkdownEditor({
  value,
  onChange,
  ariaLabel,
  placeholder,
  disabled = false,
}: StudioSkillMarkdownEditorProps): ReactElement {
  const { t } = useI18n();
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const toolbarButtons = useMemo(
    () =>
      [
        { action: "heading", label: t("studio.skills.toolbarHeading") },
        { action: "bold", label: t("studio.skills.toolbarBold") },
        { action: "italic", label: t("studio.skills.toolbarItalic") },
        { action: "code", label: t("studio.skills.toolbarCode") },
        { action: "list", label: t("studio.skills.toolbarList") },
      ] as const,
    [t],
  );

  function handleInsert(action: MarkdownInsertAction) {
    const textarea = textareaRef.current as HTMLTextAreaElement;
    const { nextValue, nextCursor } = applyMarkdownSnippet(
      value,
      textarea.selectionStart,
      textarea.selectionEnd,
      action,
    );
    onChange(nextValue);
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(nextCursor, nextCursor);
    });
  }

  return (
    <div className="studio-md-editor">
      <div className="studio-md-toolbar">
        <div className="flex flex-wrap items-center gap-1">
          {mode === "edit"
            ? toolbarButtons.map((btn) => (
                <button
                  key={btn.action}
                  type="button"
                  className="studio-md-toolbar__btn"
                  disabled={disabled}
                  onClick={() => handleInsert(btn.action)}
                >
                  {btn.label}
                </button>
              ))
            : null}
        </div>

        <div className="studio-seg-ctrl">
          <button
            type="button"
            className="studio-seg-ctrl__btn"
            aria-pressed={mode === "edit"}
            onClick={() => setMode("edit")}
          >
            {t("studio.skills.modeEdit")}
          </button>
          <button
            type="button"
            className="studio-seg-ctrl__btn"
            aria-pressed={mode === "preview"}
            onClick={() => setMode("preview")}
          >
            {t("studio.skills.modePreview")}
          </button>
        </div>
      </div>

      {mode === "edit" ? (
        <textarea
          ref={textareaRef}
          aria-label={ariaLabel}
          className="studio-md-textarea"
          disabled={disabled}
          placeholder={placeholder}
          rows={9}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <StudioSkillMarkdownPreview content={value} embedded />
      )}
    </div>
  );
}
