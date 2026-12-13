import { useState } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  StudioMarkdownEditor,
  StudioMarkdownPreview,
} from "./studio-markdown-editor";

function ControlledEditor({
  initialValue = "",
  disabled,
  rows,
}: {
  initialValue?: string;
  disabled?: boolean;
  rows?: number;
}) {
  const [value, setValue] = useState(initialValue);
  return (
    <I18nProvider fixedLocale="zh">
      <StudioMarkdownEditor
        value={value}
        onChange={setValue}
        ariaLabel="节点指令"
        placeholder="输入指令…"
        disabled={disabled}
        rows={rows}
      />
    </I18nProvider>
  );
}

describe("StudioMarkdownEditor & StudioMarkdownPreview", () => {
  it("支持默认 rows=9、工具栏空选区/选中文本插入及 edit/preview 切换", async () => {
    const user = userEvent.setup();
    const rafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback: FrameRequestCallback) => {
        callback(0);
        return 1;
      });

    try {
      render(<ControlledEditor initialValue="" />);

      const textarea = screen.getByRole("textbox", {
        name: "节点指令",
      }) as HTMLTextAreaElement;
      expect(textarea).toHaveAttribute("rows", "9");

      await user.click(screen.getByRole("button", { name: "H标题" }));
      expect(textarea.value).toBe("## Title");

      await user.click(screen.getByRole("button", { name: "B" }));
      expect(textarea.value).toBe("## Title**bold**");

      await user.click(screen.getByRole("button", { name: "I" }));
      expect(textarea.value).toBe("## Title**bold***italic*");

      await user.click(screen.getByRole("button", { name: "</>" }));
      expect(textarea.value).toBe("## Title**bold***italic*`code`");

      await user.click(screen.getByRole("button", { name: "• 列表" }));
      expect(textarea.value).toBe("## Title**bold***italic*`code`\n- item");

      await user.click(screen.getByRole("button", { name: "预览" }));
      expect(screen.queryByRole("textbox", { name: "节点指令" })).toBeNull();
      expect(screen.queryByRole("button", { name: "H标题" })).toBeNull();
      expect(
        screen.getByRole("heading", { level: 2, name: /Title/ }),
      ).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "编辑" }));
      expect(screen.getByRole("textbox", { name: "节点指令" })).toBeVisible();
    } finally {
      rafSpy.mockRestore();
    }
  });

  it("支持自定义 rows、选中文本包裹、直接输入与 disabled 状态", async () => {
    const user = userEvent.setup();
    const rafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback: FrameRequestCallback) => {
        callback(0);
        return 1;
      });

    try {
      render(<ControlledEditor initialValue="hello world" rows={6} />);

      const textarea = screen.getByRole("textbox", {
        name: "节点指令",
      }) as HTMLTextAreaElement;
      expect(textarea).toHaveAttribute("rows", "6");

      textarea.setSelectionRange(0, 5);
      await user.click(screen.getByRole("button", { name: "H标题" }));
      expect(textarea.value).toBe("## hello world");

      textarea.setSelectionRange(3, 8);
      await user.click(screen.getByRole("button", { name: "B" }));
      expect(textarea.value).toBe("## **hello** world");

      textarea.setSelectionRange(13, 18);
      await user.click(screen.getByRole("button", { name: "I" }));
      expect(textarea.value).toBe("## **hello** *world*");

      textarea.setSelectionRange(14, 19);
      await user.click(screen.getByRole("button", { name: "</>" }));
      expect(textarea.value).toBe("## **hello** *`world`*");

      textarea.setSelectionRange(0, 2);
      await user.click(screen.getByRole("button", { name: "• 列表" }));
      expect(textarea.value).toContain("\n- ##");

      await user.type(textarea, "!");
      expect(textarea.value.endsWith("!")).toBe(true);

      const disabledView = render(
        <ControlledEditor initialValue="readonly" disabled />,
      );
      const disabledScoped = within(disabledView.container);
      expect(
        disabledScoped.getByRole("textbox", { name: "节点指令" }),
      ).toBeDisabled();
      for (const toolbarLabel of ["H标题", "B", "I", "</>", "• 列表"]) {
        expect(
          disabledScoped.getByRole("button", { name: toolbarLabel }),
        ).toBeDisabled();
      }
    } finally {
      rafSpy.mockRestore();
    }
  });

  it("StudioMarkdownPreview 支持独立/嵌入式渲染链接、有序列表与无序列表", () => {
    const { container } = render(
      <>
        <StudioMarkdownPreview
          content={"[Docs](https://example.com)\n\n1. First\n2. Second"}
        />
        <StudioMarkdownPreview content={"- Bullet"} embedded />
      </>,
    );

    const previews = container.querySelectorAll(".studio-md-preview");
    expect(previews).toHaveLength(2);
    expect(previews[0]).not.toHaveClass("studio-md-preview--embedded");
    expect(previews[1]).toHaveClass("studio-md-preview--embedded");

    const link = screen.getByRole("link", { name: "Docs" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer");
    expect(container.querySelector("ol")).toHaveClass("list-decimal");
    expect(container.querySelector("ul")).toHaveClass("list-disc");
  });
});
