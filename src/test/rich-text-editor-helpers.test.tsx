import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  RichTextEditor,
  type RichTextEditorLabels,
} from "../components/ui/rich-text-editor";
import { setRichTextEditorValue } from "./rich-text-editor-helpers";

const LABELS: RichTextEditorLabels = {
  attachFile: "附件",
  bold: "加粗",
  clearFormatting: "清除格式",
  codeBlock: "代码块",
  quote: "引用",
  heading: "标题",
  image: "图片",
  normalText: "正文",
  headingOne: "一级标题",
  headingTwo: "二级标题",
  orderedList: "有序列表",
  previewAttachment: (name) => `预览 ${name}`,
  downloadAttachment: (name) => `下载 ${name}`,
  removeAttachment: (name) => `移除 ${name}`,
  unorderedList: "无序列表",
};

describe("setRichTextEditorValue", () => {
  it("省略 options 时默认写入 document 中第一个 RichTextEditor 并触发 onChange", async () => {
    const onChange = vi.fn();
    render(
      <RichTextEditor
        ariaLabel="描述"
        labels={LABELS}
        placeholder="输入描述"
        value=""
        onChange={onChange}
      />,
    );

    await setRichTextEditorValue("默认写入正文");

    expect(onChange).toHaveBeenLastCalledWith("默认写入正文");
  });

  it("支持按 index 与 container 定向写入指定编辑器", async () => {
    const onChangeFirst = vi.fn();
    const onChangeSecond = vi.fn();
    const { container } = render(
      <div>
        <div data-testid="left">
          <RichTextEditor
            ariaLabel="左编辑器"
            labels={LABELS}
            placeholder="左"
            value=""
            onChange={onChangeFirst}
          />
        </div>
        <div data-testid="right">
          <RichTextEditor
            ariaLabel="右编辑器"
            labels={LABELS}
            placeholder="右"
            value=""
            onChange={onChangeSecond}
          />
        </div>
      </div>,
    );

    await setRichTextEditorValue("第二个编辑器内容", { index: 1 });
    expect(onChangeFirst).not.toHaveBeenCalledWith("第二个编辑器内容");
    expect(onChangeSecond).toHaveBeenLastCalledWith("第二个编辑器内容");

    const leftScope = container.querySelector('[data-testid="left"]');
    expect(leftScope).not.toBeNull();
    await setRichTextEditorValue("作用域限定内容", {
      container: leftScope as ParentNode,
    });
    expect(onChangeFirst).toHaveBeenLastCalledWith("作用域限定内容");
  });
});
