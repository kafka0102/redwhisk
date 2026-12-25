import { fireEvent, render, screen } from "@testing-library/react";
import { type ComponentProps, useState } from "react";
import type ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import { beforeEach, describe, expect, it, vi } from "vitest";

type MockReactMarkdownProps = ComponentProps<typeof ReactMarkdown>;

const capturedRenders = vi.hoisted(() => [] as MockReactMarkdownProps[]);

function renderPreviewNode(components: Components | null | undefined) {
  const ImgComponent = components?.img;
  const AnchorComponent = components?.a;
  return (
    <>
      {typeof ImgComponent === "function" ? (
        <ImgComponent src="https://example.com/demo.png" alt="demo" />
      ) : null}
      {typeof AnchorComponent === "function" ? (
        <AnchorComponent href="https://example.com">link</AnchorComponent>
      ) : null}
    </>
  );
}

vi.mock("react-markdown", () => ({
  default: (props: MockReactMarkdownProps) => {
    capturedRenders.push(props);
    return (
      <div
        data-testid="mock-react-markdown"
        data-content={props.children ?? ""}
      >
        {renderPreviewNode(props.components)}
      </div>
    );
  },
}));

import { ForgeMarkdown } from "./forge-markdown";

describe("ForgeMarkdown 引用稳定性与 memo 缓存", () => {
  beforeEach(() => {
    capturedRenders.length = 0;
  });

  it("父组件无关状态更新且 props 不变时，ReactMarkdown 渲染次数保持 1", () => {
    function Host() {
      const [tick, setTick] = useState(0);
      return (
        <div>
          <button type="button" onClick={() => setTick((value) => value + 1)}>
            触发父组件重渲染
          </button>
          <span data-testid="tick">{tick}</span>
          <ForgeMarkdown className="stable">{"稳定正文"}</ForgeMarkdown>
        </div>
      );
    }

    render(<Host />);
    expect(capturedRenders).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "触发父组件重渲染" }));
    expect(screen.getByTestId("tick")).toHaveTextContent("1");
    expect(capturedRenders).toHaveLength(1);
  });

  it("未传 components 时，仅 children 变化及跨实例渲染均复用同一插件与默认 components 引用", () => {
    const { rerender } = render(<ForgeMarkdown>{"第一段"}</ForgeMarkdown>);
    rerender(<ForgeMarkdown>{"第二段"}</ForgeMarkdown>);
    render(<ForgeMarkdown>{"另一实例"}</ForgeMarkdown>);

    expect(capturedRenders).toHaveLength(3);
    const [firstRender, secondRender, otherInstanceRender] = capturedRenders;

    expect(firstRender.remarkPlugins).toBeDefined();
    expect(firstRender.rehypePlugins).toBeDefined();
    expect(firstRender.components).toBeDefined();

    expect(secondRender.remarkPlugins).toBe(firstRender.remarkPlugins);
    expect(secondRender.rehypePlugins).toBe(firstRender.rehypePlugins);
    expect(secondRender.components).toBe(firstRender.components);

    expect(otherInstanceRender.remarkPlugins).toBe(firstRender.remarkPlugins);
    expect(otherInstanceRender.rehypePlugins).toBe(firstRender.rehypePlugins);
    expect(otherInstanceRender.components).toBe(firstRender.components);
  });

  it("传入自定义 components 时，稳定引用下合并对象不变，引用变化时同步更新且保留默认 a 与表格组件", () => {
    const customV1: Components = {
      img: ({ alt, src }) => (
        <span data-testid="custom-img-v1" data-src={src}>
          {alt}
        </span>
      ),
    };
    const customV2: Components = {
      img: ({ alt, src }) => (
        <span data-testid="custom-img-v2" data-src={src}>
          {alt}
        </span>
      ),
    };

    const { container, rerender } = render(
      <ForgeMarkdown>{"默认渲染"}</ForgeMarkdown>,
    );
    const defaultRender = capturedRenders[0];
    expect(defaultRender.components?.a).toBeDefined();
    expect(defaultRender.components?.table).toBeDefined();
    expect(defaultRender.components?.th).toBeDefined();
    expect(defaultRender.components?.td).toBeDefined();

    rerender(
      <ForgeMarkdown components={customV1}>{"自定义初版"}</ForgeMarkdown>,
    );
    const v1Render = capturedRenders[1];
    expect(v1Render.components).not.toBe(defaultRender.components);
    expect(screen.getByTestId("custom-img-v1")).toHaveAttribute(
      "data-src",
      "https://example.com/demo.png",
    );
    expect(screen.getByRole("link", { name: "link" })).toHaveAttribute(
      "target",
      "_blank",
    );
    expect(v1Render.components?.a).toBe(defaultRender.components?.a);
    expect(v1Render.components?.table).toBe(defaultRender.components?.table);
    expect(v1Render.components?.th).toBe(defaultRender.components?.th);
    expect(v1Render.components?.td).toBe(defaultRender.components?.td);

    rerender(
      <ForgeMarkdown components={customV1}>{"仅正文变化"}</ForgeMarkdown>,
    );
    expect(capturedRenders[2].components).toBe(v1Render.components);

    rerender(
      <ForgeMarkdown components={customV1} className="extra">
        {"仅正文变化"}
      </ForgeMarkdown>,
    );
    expect(container.firstElementChild?.className).toBe("forge-markdown extra");
    expect(capturedRenders[3].components).toBe(v1Render.components);

    rerender(
      <ForgeMarkdown components={customV2} className="extra">
        {"仅正文变化"}
      </ForgeMarkdown>,
    );
    const v2Render = capturedRenders[4];
    expect(capturedRenders).toHaveLength(5);
    expect(v2Render.components).not.toBe(v1Render.components);
    expect(screen.queryByTestId("custom-img-v1")).toBeNull();
    expect(screen.getByTestId("custom-img-v2")).toHaveAttribute(
      "data-src",
      "https://example.com/demo.png",
    );
    expect(screen.getByRole("link", { name: "link" })).toHaveAttribute(
      "target",
      "_blank",
    );
    expect(v2Render.components?.a).toBe(defaultRender.components?.a);
    expect(v2Render.components?.table).toBe(defaultRender.components?.table);
    expect(v2Render.components?.th).toBe(defaultRender.components?.th);
    expect(v2Render.components?.td).toBe(defaultRender.components?.td);
  });
});
