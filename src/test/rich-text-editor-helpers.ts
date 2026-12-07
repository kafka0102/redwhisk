import { act, waitFor } from "@testing-library/react";
import Quill from "quill";

export interface SetRichTextEditorValueOptions {
  /** 查询 `.rich-text-editor__surface` 的作用域节点，默认全局 `document`。 */
  container?: ParentNode;
  /** 存在多个编辑器时指定索引（从 0 起），默认 `0`。 */
  index?: number;
}

/**
 * 在 jsdom 测试中向已挂载的 `RichTextEditor`（Quill 实例）写入正文，
 * 并以 `"user"` 来源触发与真实用户输入一致的 `text-change` / `onChange`。
 */
export async function setRichTextEditorValue(
  text: string,
  options?: SetRichTextEditorValueOptions,
): Promise<void> {
  const container = options?.container ?? document;
  const index = options?.index ?? 0;
  let quillInstance: Quill | null = null;

  await waitFor(() => {
    const surfaces = container.querySelectorAll(".rich-text-editor__surface");
    const surface = surfaces[index];
    if (!(surface instanceof HTMLElement)) {
      throw new Error(`missing rich-text-editor surface at index ${index}`);
    }
    const found = Quill.find(surface);
    if (!(found instanceof Quill)) {
      throw new Error(`missing quill instance at index ${index}`);
    }
    quillInstance = found;
  });

  await act(async () => {
    quillInstance?.setText(text, "user");
  });
}
