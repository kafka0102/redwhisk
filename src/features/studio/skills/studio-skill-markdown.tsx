import type { ReactElement } from "react";

import {
  StudioMarkdownEditor,
  StudioMarkdownPreview,
  type StudioMarkdownEditorProps,
  type StudioMarkdownPreviewProps,
} from "../components/studio-markdown-editor";

export function StudioSkillMarkdownPreview(
  props: StudioMarkdownPreviewProps,
): ReactElement {
  return <StudioMarkdownPreview {...props} />;
}

export function StudioSkillMarkdownEditor(
  props: Omit<StudioMarkdownEditorProps, "rows">,
): ReactElement {
  return <StudioMarkdownEditor {...props} />;
}
