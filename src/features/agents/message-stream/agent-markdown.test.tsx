import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentMarkdown } from "./agent-markdown";
import { clearCodeHighlightCacheForTest } from "./code-highlight-cache";
import type { SessionFileLinks } from "./session-file-links";
import { clearSessionImagePreviewCacheForTests } from "./use-session-image-preview";
import { clearWorkspaceFileExistenceCacheForTest } from "./use-workspace-file-existence";

vi.mock("../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFiles: vi.fn(
    async ({ filePaths }: { filePaths: string[] }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: false })),
    }),
  ),
  readSessionImagePreview: vi.fn(() => Promise.reject(new Error("not found"))),
  readProjectWorktreeFile: vi.fn(() => Promise.reject(new Error("not found"))),
}));

vi.mock("../../../shared/commands/copy-text-to-clipboard", () => ({
  copyTextToClipboard: vi.fn(async () => true),
}));

vi.mock("../../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const {
  readProjectWorktreeFile,
  readSessionImagePreview,
  statProjectWorktreeFiles,
} = await import("../../../shared/workspace/workspace-commands");
const statMock = vi.mocked(statProjectWorktreeFiles);
const readSessionImagePreviewMock = vi.mocked(readSessionImagePreview);
const readProjectWorktreeFileMock = vi.mocked(readProjectWorktreeFile);

const { copyTextToClipboard } =
  await import("../../../shared/commands/copy-text-to-clipboard");
const copyTextToClipboardMock = vi.mocked(copyTextToClipboard);

const { toast } = await import("../../../shared/toast");

const hljsCore = (await import("highlight.js/lib/core")).default;

beforeEach(() => {
  statMock.mockClear();
  statMock.mockImplementation(async ({ filePaths }) => ({
    entries: filePaths.map((filePath) => ({ filePath, exists: false })),
  }));
  readSessionImagePreviewMock.mockClear();
  readSessionImagePreviewMock.mockImplementation(() =>
    Promise.reject(new Error("not found")),
  );
  readProjectWorktreeFileMock.mockClear();
  readProjectWorktreeFileMock.mockImplementation(() =>
    Promise.reject(new Error("not found")),
  );
  clearWorkspaceFileExistenceCacheForTest();
  clearSessionImagePreviewCacheForTests();
  clearCodeHighlightCacheForTest();
  copyTextToClipboardMock.mockReset();
  copyTextToClipboardMock.mockResolvedValue(true);
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
});

describe("AgentMarkdown", () => {
  it("为有序确认菜单保留可恢复数字编号的列表结构", () => {
    const { container } = render(
      <AgentMarkdown>{`请回复编号。

1. 批准当前 proposal / design / spec，并按推荐组合继续实现
2. 批准当前 proposal / design / spec，但我要改实现路径
3. 先修改 proposal / design / tasks / spec
4. 先停在设计阶段`}</AgentMarkdown>,
    );

    const orderedList = container.querySelector("ol");

    expect(orderedList).toHaveClass("agents-message__ordered-list");
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
  });
});

const SESSION_FILE_LINKS: SessionFileLinks = {
  projectId: 1,
  sessionId: 10,
  workspacePath: "/Users/tester/repo",
  homePath: "/Users/tester",
  openFilePath: () => {},
};

describe("AgentMarkdown 链接分类", () => {
  it("裸链接后的中文句号不进入链接", () => {
    const message =
      "已更新同一条需求锚点：https://github.com/kafka0102/redwhisk/issues/12。标题没改。";

    const { container } = render(<AgentMarkdown>{message}</AgentMarkdown>);

    const links = container.querySelectorAll("a");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute(
      "href",
      "https://github.com/kafka0102/redwhisk/issues/12",
    );
    expect(links[0]).toHaveTextContent(
      /^https:\/\/github\.com\/kafka0102\/redwhisk\/issues\/12$/,
    );
    expect(container.textContent).toBe(message);
  });

  it("显式 Markdown 链接目标里的中文标点保持原样", () => {
    render(<AgentMarkdown>{"[文档](https://example.com/a。b)"}</AgentMarkdown>);

    expect(
      screen.getByRole("link", { name: "文档" }).getAttribute("href"),
    ).toBe("https://example.com/a%E3%80%82b");
  });

  it("http(s) 链接维持新标签页打开", () => {
    render(
      <AgentMarkdown sessionFileLinks={SESSION_FILE_LINKS}>
        {"见 [文档](https://example.com/docs)。"}
      </AgentMarkdown>,
    );

    const link = screen.getByRole("link", { name: "文档" });

    expect(link).toHaveAttribute("href", "https://example.com/docs");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer");
  });

  it("工作区相对路径渲染为按钮并回传相对路径", async () => {
    const openFilePath = vi.fn();
    const user = userEvent.setup();

    render(
      <AgentMarkdown sessionFileLinks={{ ...SESSION_FILE_LINKS, openFilePath }}>
        {"见 [a.ts](./src/app/a.ts)。"}
      </AgentMarkdown>,
    );

    await user.click(
      screen.getByRole("button", { name: "Open file src/app/a.ts" }),
    );

    expect(openFilePath).toHaveBeenCalledWith("src/app/a.ts");
  });

  it("剥掉行号后缀后打开文件（不跳转行）", async () => {
    const openFilePath = vi.fn();
    const user = userEvent.setup();

    render(
      <AgentMarkdown sessionFileLinks={{ ...SESSION_FILE_LINKS, openFilePath }}>
        {"见 [a.ts](src/app/a.ts#L12C3) 与 [a.ts](src/app/a.ts:12)。"}
      </AgentMarkdown>,
    );

    const buttons = screen.getAllByRole("button", {
      name: "Open file src/app/a.ts",
    });
    expect(buttons).toHaveLength(2);
    await user.click(buttons[0]);
    await user.click(buttons[1]);

    expect(openFilePath).toHaveBeenNthCalledWith(1, "src/app/a.ts");
    expect(openFilePath).toHaveBeenNthCalledWith(2, "src/app/a.ts");
  });

  it("工作区外绝对路径与网络共享保持原文且不可点", () => {
    render(
      <AgentMarkdown sessionFileLinks={SESSION_FILE_LINKS}>
        {"见 [hosts](/etc/hosts) 与 [share](//server/share/a.ts)。"}
      </AgentMarkdown>,
    );

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText("hosts")).toBeInTheDocument();
    expect(screen.getByText("share")).toBeInTheDocument();
  });

  it("工作区内绝对路径与 file URL 也收成相对路径后可点", async () => {
    const openFilePath = vi.fn();
    const user = userEvent.setup();

    render(
      <AgentMarkdown sessionFileLinks={{ ...SESSION_FILE_LINKS, openFilePath }}>
        {
          "见 [a.ts](/Users/tester/repo/src/app/a.ts) 与 [b.ts](file:///Users/tester/repo/src/b.ts)。"
        }
      </AgentMarkdown>,
    );

    await user.click(
      screen.getByRole("button", { name: "Open file src/app/a.ts" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Open file src/b.ts" }),
    );

    expect(openFilePath).toHaveBeenNthCalledWith(1, "src/app/a.ts");
    expect(openFilePath).toHaveBeenNthCalledWith(2, "src/b.ts");
  });

  it("file:// 行范围与文档标题锚点链接剥离 # 后缀再打开文件", async () => {
    const openFilePath = vi.fn();
    const user = userEvent.setup();

    render(
      <AgentMarkdown sessionFileLinks={{ ...SESSION_FILE_LINKS, openFilePath }}>
        {
          "见 [review-standards.md](file:///Users/tester/repo/docs/agents/review-standards.md#L9-L11)、[export-review-diff.sh](file:///Users/tester/repo/scripts/export-review-diff.sh#L129-L140)、[README.md](file:///Users/tester/repo/docs/README.md#完成回看) 与 [guide](docs/guide.md#section)。"
        }
      </AgentMarkdown>,
    );

    await user.click(
      screen.getByRole("button", {
        name: "Open file docs/agents/review-standards.md",
      }),
    );
    await user.click(
      screen.getByRole("button", {
        name: "Open file scripts/export-review-diff.sh",
      }),
    );
    await user.click(
      screen.getByRole("button", { name: "Open file docs/README.md" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Open file docs/guide.md" }),
    );

    expect(openFilePath).toHaveBeenNthCalledWith(
      1,
      "docs/agents/review-standards.md",
    );
    expect(openFilePath).toHaveBeenNthCalledWith(
      2,
      "scripts/export-review-diff.sh",
    );
    expect(openFilePath).toHaveBeenNthCalledWith(3, "docs/README.md");
    expect(openFilePath).toHaveBeenNthCalledWith(4, "docs/guide.md");
  });

  it("mailto 与编辑器协议不给可点行为", () => {
    render(
      <AgentMarkdown sessionFileLinks={SESSION_FILE_LINKS}>
        {
          "联系 [作者](mailto:someone@example.com)，或用 [编辑器](vscode://file/Users/tester/repo/src/app/a.ts) 打开。"
        }
      </AgentMarkdown>,
    );

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText("作者")).toBeInTheDocument();
    expect(screen.getByText("编辑器")).toBeInTheDocument();
  });

  it("未注入文件链接能力时本地路径回落纯文本", () => {
    render(<AgentMarkdown>{"见 [a.ts](src/app/a.ts)。"}</AgentMarkdown>);

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText("a.ts")).toBeInTheDocument();
  });
});

describe("AgentMarkdown 行内代码文件路径", () => {
  it("存在的工作区相对路径行内代码可点，点击回传相对路径", async () => {
    statMock.mockImplementation(async ({ filePaths }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: true })),
    }));
    const openFilePath = vi.fn();
    const user = userEvent.setup();

    render(
      <AgentMarkdown sessionFileLinks={{ ...SESSION_FILE_LINKS, openFilePath }}>
        {"改动见 `src/app/a.ts` 与 `./src/app/a.ts`。"}
      </AgentMarkdown>,
    );

    const buttons = await screen.findAllByRole("button", {
      name: "Open file src/app/a.ts",
    });
    expect(buttons).toHaveLength(2);
    expect(statMock).toHaveBeenCalledTimes(1);

    await user.click(buttons[0]);

    expect(openFilePath).toHaveBeenCalledWith("src/app/a.ts");
  });

  it("后端拒绝的路径保持普通 code 且没有按钮 role", async () => {
    render(
      <AgentMarkdown sessionFileLinks={SESSION_FILE_LINKS}>
        {"改动见 `./src/app/missing.ts`。"}
      </AgentMarkdown>,
    );

    await waitFor(() => {
      expect(statMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByText("./src/app/missing.ts").tagName).toBe("CODE");
  });

  it("不像工作区路径的行内代码不参与探测也不可点", async () => {
    statMock.mockImplementation(async ({ filePaths }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: true })),
    }));

    render(
      <AgentMarkdown sessionFileLinks={SESSION_FILE_LINKS}>
        {
          "见 `pnpm test`、`useI18n`、`const a = 1`、`https://example.com`、`//server/share/a.ts`。"
        }
      </AgentMarkdown>,
    );

    await waitFor(() => {
      expect(screen.getByText("pnpm test")).toBeInTheDocument();
    });
    expect(statMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("围栏代码块里的路径不参与探测也不可点", async () => {
    statMock.mockImplementation(async ({ filePaths }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: true })),
    }));

    render(
      <AgentMarkdown sessionFileLinks={SESSION_FILE_LINKS}>
        {"```\nsrc/app/a.ts\n```"}
      </AgentMarkdown>,
    );

    await waitFor(() => {
      expect(screen.getByText("src/app/a.ts")).toBeInTheDocument();
    });
    expect(statMock).not.toHaveBeenCalled();
    // 围栏代码块自带复制按钮，但里面的路径不该变成可点文件按钮。
    expect(
      screen.queryByRole("button", { name: "Open file src/app/a.ts" }),
    ).not.toBeInTheDocument();
  });

  it("未注入文件链接能力时不发存在性检查请求，行内代码保持原样", async () => {
    statMock.mockImplementation(async ({ filePaths }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: true })),
    }));

    render(<AgentMarkdown>{"改动见 `src/app/a.ts`。"}</AgentMarkdown>);

    await waitFor(() => {
      expect(screen.getByText("src/app/a.ts")).toBeInTheDocument();
    });
    expect(statMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("流式追加内容后已探测过的路径不重复请求", async () => {
    statMock.mockImplementation(async ({ filePaths }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: true })),
    }));

    const { rerender } = render(
      <AgentMarkdown sessionFileLinks={SESSION_FILE_LINKS}>
        {"改动见 `src/app/a.ts`"}
      </AgentMarkdown>,
    );
    await screen.findByRole("button", { name: "Open file src/app/a.ts" });

    rerender(
      <AgentMarkdown sessionFileLinks={SESSION_FILE_LINKS}>
        {"改动见 `src/app/a.ts`，另见 `src/app/b.ts`。"}
      </AgentMarkdown>,
    );

    await waitFor(() => {
      expect(statMock).toHaveBeenCalledTimes(2);
    });
    expect(statMock).toHaveBeenNthCalledWith(1, {
      projectId: 1,
      sessionId: 10,
      filePaths: ["src/app/a.ts"],
    });
    expect(statMock).toHaveBeenNthCalledWith(2, {
      projectId: 1,
      sessionId: 10,
      filePaths: ["src/app/b.ts"],
    });
  });
});

describe("AgentMarkdown 围栏代码", () => {
  it("已知语言渲染高亮结构并标出语言", () => {
    const { container } = render(
      <AgentMarkdown>{"```ts\nconst answer: number = 1;\n```"}</AgentMarkdown>,
    );

    expect(container.querySelectorAll("pre")).toHaveLength(1);
    expect(container.querySelector(".hljs-keyword")).not.toBeNull();
    expect(screen.getByText("ts")).toBeInTheDocument();
  });

  it("复制按钮把原文写入剪贴板并提示成功", async () => {
    const user = userEvent.setup();

    render(<AgentMarkdown>{"```ts\nconst answer = 1;\n```"}</AgentMarkdown>);

    await user.click(screen.getByRole("button", { name: "Copy code" }));

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("Copied to clipboard");
    });
    expect(copyTextToClipboardMock).toHaveBeenCalledWith("const answer = 1;\n");
  });

  it("复制失败时提示失败文案", async () => {
    copyTextToClipboardMock.mockResolvedValueOnce(false);
    const user = userEvent.setup();

    render(<AgentMarkdown>{"```ts\nconst answer = 1;\n```"}</AgentMarkdown>);

    await user.click(screen.getByRole("button", { name: "Copy code" }));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Failed to copy");
    });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("未知语言回落纯文本且逐字保留原文", () => {
    const { container } = render(
      <AgentMarkdown>{"```unknownlang\nconst answer = 1;\n```"}</AgentMarkdown>,
    );

    const code = container.querySelector("pre code");

    expect(code?.className).toBe("language-unknownlang");
    expect(code?.textContent).toBe("const answer = 1;\n");
    expect(container.querySelector(".hljs-keyword")).toBeNull();
  });

  it("无 info string 的围栏代码回落纯文本", () => {
    const { container } = render(
      <AgentMarkdown>{"```\nplain text\n```"}</AgentMarkdown>,
    );

    const code = container.querySelector("pre code");

    expect(code?.textContent).toBe("plain text\n");
    expect(container.querySelector(".hljs-keyword")).toBeNull();
  });

  it("高亮抛错时仍显示原文且不崩", () => {
    const highlightSpy = vi
      .spyOn(hljsCore, "highlight")
      .mockImplementationOnce(() => {
        throw new Error("highlight failed");
      });

    const { container } = render(
      <AgentMarkdown>{"```ts\nconst answer = 1;\n```"}</AgentMarkdown>,
    );

    expect(highlightSpy).toHaveBeenCalled();
    expect(container.querySelector("pre code")?.textContent).toBe(
      "const answer = 1;\n",
    );
    expect(container.querySelector(".hljs-keyword")).toBeNull();
  });

  it("行内代码 DOM 与样式保持不变", () => {
    const { container } = render(
      <AgentMarkdown>{"见 `pnpm test`。"}</AgentMarkdown>,
    );

    expect(container.querySelector("code")).toHaveClass(
      "agents-message__code-inline",
    );
    expect(container.querySelector("pre")).toBeNull();
  });
});

describe("AgentMarkdown 表格", () => {
  it("表格列宽贴内容", () => {
    const { container } = render(
      <AgentMarkdown>{`| 环节 | 结果 |
| --- | --- |
| 索引 | 短 |`}</AgentMarkdown>,
    );

    const columns = container.querySelectorAll("col");

    expect(columns).toHaveLength(2);
    expect(columns[0]?.style.width).toBe("4ch");
    expect(columns[0]?.style.minWidth).toBe("4ch");
    expect(columns[1]?.style.width).toBe("4ch");
    expect(columns[1]?.style.minWidth).toBe("4ch");
    for (const cell of container.querySelectorAll("th, td")) {
      expect((cell as HTMLElement).style.width).toBe(
        (cell as HTMLElement).style.maxWidth,
      );
      expect((cell as HTMLElement).style.maxWidth).not.toBe("");
    }
  });

  it("列宽贴单元格而不是更短的列名", () => {
    const { container } = render(
      <AgentMarkdown>{`| 项 |
| --- |
| 索引 |`}</AgentMarkdown>,
    );

    expect(columnWidthList(container)).toEqual(["4ch"]);
  });

  it("长单元格封顶 72 个半角", () => {
    const { container } = render(
      <AgentMarkdown>{`| x |
| --- |
| ${"a".repeat(80)} |`}</AgentMarkdown>,
    );

    expect(columnWidthList(container)).toEqual(["72ch"]);
  });

  it("超长列名也封顶 72 个半角", () => {
    const { container } = render(
      <AgentMarkdown>{`| ${"a".repeat(80)} |
| --- |
| b |`}</AgentMarkdown>,
    );

    expect(columnWidthList(container)).toEqual(["72ch"]);
  });

  it("链接列宽只算标签", () => {
    const { container } = render(
      <AgentMarkdown>{`| 项 |
| --- |
| [ADR-072](https://example.com/very/long/path) |`}</AgentMarkdown>,
    );

    expect(columnWidthList(container)).toEqual(["7ch"]);
  });

  it("加粗和斜体只算里面的字", () => {
    const { container } = render(
      <AgentMarkdown>{`| 名 |
| --- |
| **风险** |

| 名 |
| --- |
| *ab* |`}</AgentMarkdown>,
    );

    const tables = container.querySelectorAll("table");
    expect(columnWidthList(tables[0] as HTMLElement)).toEqual(["4ch"]);
    expect(columnWidthList(tables[1] as HTMLElement)).toEqual(["2ch"]);
  });

  it("行内代码只算代码文字", () => {
    const { container } = render(
      <AgentMarkdown>{`| 名 |
| --- |
| \`rid\` |`}</AgentMarkdown>,
    );

    expect(columnWidthList(container)).toEqual(["3ch"]);
  });

  it("链接标签和周围文字按可见顺序拼接", () => {
    const { container } = render(
      <AgentMarkdown>{`| 名 |
| --- |
| 见 [ADR-072](https://example.com/x) 完 |`}</AgentMarkdown>,
    );

    expect(columnWidthList(container)).toEqual(["13ch"]);
  });

  it("单元格首尾空格不计入列宽", () => {
    const { container } = render(
      <AgentMarkdown>{`| 名 |
| --- |
|   索引   |`}</AgentMarkdown>,
    );

    expect(columnWidthList(container)).toEqual(["4ch"]);
  });

  it("同一列多行取最宽的一行", () => {
    const { container } = render(
      <AgentMarkdown>{`| x |
| --- |
| ab |
| abcd |`}</AgentMarkdown>,
    );

    expect(columnWidthList(container)).toEqual(["4ch"]);
  });

  it("保留 GFM 的居中和右对齐，默认列不写对齐", () => {
    const { container } = render(
      <AgentMarkdown>{`| n |
| ---: |
| 13 |

| n |
| :---: |
| 13 |

| n |
| --- |
| 13 |`}</AgentMarkdown>,
    );

    const cells = container.querySelectorAll("td");
    expect(cells[0]?.style.textAlign).toBe("right");
    expect(cells[1]?.style.textAlign).toBe("center");
    expect(cells[2]?.style.textAlign).toBe("");
  });

  it("只滚动表格，前后段落留在外面", () => {
    const { container } = render(
      <AgentMarkdown>{`前面一段

| 项 |
| --- |
| 值 |

后面一段`}</AgentMarkdown>,
    );

    const scroll = container.querySelector(".agents-message__table-scroll");
    expect(scroll?.querySelector("p")).toBeNull();
    expect(
      container.querySelectorAll(".agents-message__markdown > p"),
    ).toHaveLength(2);
  });

  it("格子有表头类名，且不带无障碍标签", () => {
    const { container } = render(
      <AgentMarkdown>{`| 项 |
| --- |
| 值 |`}</AgentMarkdown>,
    );

    const head = container.querySelector("th");
    const cell = container.querySelector("td");
    expect(head).toHaveClass(
      "agents-message__table-cell",
      "agents-message__table-head",
    );
    expect(cell).toHaveClass("agents-message__table-cell");
    expect(cell).not.toHaveClass("agents-message__table-head");
    expect(
      container.querySelector(".agents-message__table-scroll"),
    ).not.toHaveAttribute("aria-label");
    expect(container.querySelector("table")).not.toHaveAttribute("aria-label");
  });

  it("同一条消息里的两张表各自定宽", () => {
    const { container } = render(
      <AgentMarkdown>{`| x |
| --- |
| ${"a".repeat(80)} |

| 环节 | 结果 |
| --- | --- |
| 索引 | 短 |`}</AgentMarkdown>,
    );

    const tables = container.querySelectorAll("table");
    expect(columnWidthList(tables[0] as HTMLElement)).toEqual(["72ch"]);
    expect(columnWidthList(tables[1] as HTMLElement)).toEqual(["4ch", "4ch"]);
  });

  it("单元格里的外链仍在新标签页打开", () => {
    render(
      <AgentMarkdown sessionFileLinks={SESSION_FILE_LINKS}>
        {`| 项 |
| --- |
| [文档](https://example.com/docs) |`}
      </AgentMarkdown>,
    );

    const link = screen.getByRole("link", { name: "文档" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer");
  });

  it("单元格里的工作区文件链接仍是按钮", async () => {
    const openFilePath = vi.fn();
    const user = userEvent.setup();

    render(
      <AgentMarkdown sessionFileLinks={{ ...SESSION_FILE_LINKS, openFilePath }}>
        {`| 项 |
| --- |
| [a.ts](./src/app/a.ts) |`}
      </AgentMarkdown>,
    );

    await user.click(
      screen.getByRole("button", { name: "Open file src/app/a.ts" }),
    );
    expect(openFilePath).toHaveBeenCalledWith("src/app/a.ts");
  });

  it("没有表格时不渲染表格外壳", () => {
    const { container } = render(
      <AgentMarkdown>{"只有一段正文。"}</AgentMarkdown>,
    );

    expect(container.querySelector(".agents-message__table")).toBeNull();
    expect(container.querySelector(".agents-message__table-scroll")).toBeNull();
  });

  it("全角括号按两个半角计，半角括号按一个半角计", () => {
    const { container } = render(
      <AgentMarkdown>{`| （ |
| --- |
| a |

| ( |
| --- |
| a |`}</AgentMarkdown>,
    );

    const tables = container.querySelectorAll("table");
    expect(columnWidthList(tables[0] as HTMLElement)).toEqual(["2ch"]);
    expect(columnWidthList(tables[1] as HTMLElement)).toEqual(["1ch"]);
  });

  it("表格样式画出边框、表头底色，并只让表格横向滚动", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/shared/styles/message-stream.css"),
      "utf8",
    );
    const cell = cssRule(css, ".agents-message__table-cell");
    const head = cssRule(css, ".agents-message__table-head");
    const table = cssRule(css, ".agents-message__table");
    const scroll = cssRule(css, ".agents-message__table-scroll");
    const markdown = cssRule(css, ".agents-message__markdown");

    expect(cell).toMatch(/border:\s*1px solid var\(--color-border\)/);
    expect(cell).toMatch(/box-sizing:\s*content-box/);
    expect(cell).toMatch(/padding:\s*4px 8px/);
    expect(cell).toMatch(/word-break:\s*normal/);
    expect(cell).toMatch(/overflow-wrap:\s*break-word/);
    expect(cell).not.toMatch(/word-break:\s*break-word/);
    expect(head).toMatch(/background:\s*var\(--color-surface-muted\)/);
    expect(table).toMatch(/width:\s*max-content/);
    expect(table).not.toMatch(/width:\s*100%/);
    expect(table).not.toMatch(/table-layout:\s*fixed/);
    expect(scroll).toMatch(/overflow-x:\s*auto/);
    expect(scroll).toMatch(/max-width:\s*100%/);
    expect(markdown).not.toMatch(/overflow-x/);
  });
});

function columnWidthList(container: ParentNode): string[] {
  return [...container.querySelectorAll("col")].map((column) => {
    const cell = column as HTMLElement;
    expect(cell.style.minWidth).toBe(cell.style.width);
    return cell.style.width;
  });
}

function cssRule(css: string, selector: string): string {
  const marker = `\n${selector} {`;
  const start = css.indexOf(marker);
  expect(start).toBeGreaterThan(-1);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  return css.slice(open, close);
}

describe("AgentMarkdown 内联图片", () => {
  it("工作区图片通过受控命令加载，预设 aspectRatio 并支持点击打开 Lightbox", async () => {
    readSessionImagePreviewMock.mockResolvedValueOnce({
      resolvedPath: "/Users/tester/repo/assets/preview.png",
      displayName: "preview.png",
      mimeType: "image/png",
      bytesBase64: "AQID",
      sizeBytes: 3,
      width: 640,
      height: 360,
    });
    const onOpenImageLightbox = vi.fn();
    const user = userEvent.setup();

    render(
      <AgentMarkdown
        sessionFileLinks={SESSION_FILE_LINKS}
        onOpenImageLightbox={onOpenImageLightbox}
      >
        {"![系统架构](assets/preview.png)"}
      </AgentMarkdown>,
    );

    const img = await screen.findByRole("img", { name: "系统架构" });
    expect(img).toHaveStyle({ aspectRatio: "640 / 360" });

    await user.click(
      screen.getByRole("button", { name: "Inspect image preview.png" }),
    );
    expect(onOpenImageLightbox).toHaveBeenCalledWith(
      expect.objectContaining({
        alt: "系统架构",
        title: "preview.png",
        width: 640,
        height: 360,
      }),
    );
  });

  it("省略 onOpenImageLightbox 时点击已加载图片不抛错", async () => {
    const user = userEvent.setup();

    render(
      <AgentMarkdown sessionFileLinks={SESSION_FILE_LINKS}>
        {"![外部图](https://example.com/photo.png)"}
      </AgentMarkdown>,
    );

    const button = screen.getByRole("button", {
      name: "Inspect image photo.png",
    });
    await user.click(button);
    expect(screen.getByRole("img", { name: "外部图" })).toHaveAttribute(
      "src",
      "https://example.com/photo.png",
    );
  });

  it("省略 sessionFileLinks 时本地图片展示降级文案且不调用后端读取", () => {
    render(<AgentMarkdown>{"![本地图](assets/preview.png)"}</AgentMarkdown>);

    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByText("Unavailable image: 本地图")).toBeInTheDocument();
    expect(readSessionImagePreviewMock).not.toHaveBeenCalled();
  });

  it("本地图片读取失败时展示可访问降级文案", async () => {
    readSessionImagePreviewMock.mockRejectedValueOnce(new Error("missing"));

    render(
      <AgentMarkdown sessionFileLinks={SESSION_FILE_LINKS}>
        {"![缺失图](assets/missing.png)"}
      </AgentMarkdown>,
    );

    expect(
      await screen.findByText("Failed to load image: missing.png"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("拒绝 javascript: 与越界路径，不渲染危险 img", () => {
    const { container } = render(
      <AgentMarkdown sessionFileLinks={SESSION_FILE_LINKS}>
        {"![xss](javascript:alert(1)) ![escape](../secret.png)"}
      </AgentMarkdown>,
    );

    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("Unavailable image: xss")).toBeInTheDocument();
    expect(screen.getByText("Unavailable image: escape")).toBeInTheDocument();
  });
});

describe("AgentMarkdown HTML 原型预览卡", () => {
  it("html-preview 围栏块渲染安全沙箱 iframe，普通 html 围栏块保持代码块", () => {
    const { container } = render(
      <AgentMarkdown>{`\`\`\`html-preview
<div>Preview Block</div>
\`\`\`

\`\`\`html
<div>Code Block</div>
\`\`\``}</AgentMarkdown>,
    );

    const iframes = container.querySelectorAll("iframe");
    expect(iframes).toHaveLength(1);
    expect(iframes[0]).toHaveAttribute("sandbox", "allow-scripts allow-forms");
    expect(iframes[0]?.getAttribute("sandbox")).not.toContain(
      "allow-same-origin",
    );
    expect(iframes[0]?.getAttribute("srcdoc")).toContain(
      "<div>Preview Block</div>",
    );

    const codeBlocks = container.querySelectorAll("pre code");
    expect(codeBlocks).toHaveLength(1);
    expect(codeBlocks[0]?.className).toContain("language-html");
    expect(screen.getByText("html")).toBeInTheDocument();
  });

  it("仅对存在的工作区 html/htm 引用在正文后渲染去重预览卡", async () => {
    statMock.mockImplementation(async ({ filePaths }) => ({
      entries: filePaths.map((filePath) => ({
        filePath,
        exists: filePath === "docs/demo.html" || filePath === "docs/alt.htm",
      })),
    }));
    readProjectWorktreeFileMock.mockImplementation(async (input) => ({
      filePath: input.filePath,
      language: "html",
      content: `<p>${input.filePath}</p>`,
      modifiedAt: null,
      sizeBytes: 24,
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      previewBytesBase64: "",
    }));

    const { container } = render(
      <AgentMarkdown sessionFileLinks={SESSION_FILE_LINKS}>
        {
          "查看 [Demo](docs/demo.html)、`./docs/demo.html`、`docs/alt.htm` 和 [缺失](docs/missing.html)。"
        }
      </AgentMarkdown>,
    );

    await waitFor(() => {
      expect(container.querySelectorAll("iframe")).toHaveLength(2);
    });
    expect(statMock).toHaveBeenCalledTimes(1);
    expect(statMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
      filePaths: expect.arrayContaining([
        "docs/demo.html",
        "docs/alt.htm",
        "docs/missing.html",
      ]),
    });
    expect(readProjectWorktreeFileMock).toHaveBeenCalledTimes(2);

    const iframes = container.querySelectorAll("iframe");
    expect(iframes[0]?.getAttribute("srcdoc")).toContain(
      "<p>docs/demo.html</p>",
    );
    expect(iframes[1]?.getAttribute("srcdoc")).toContain("<p>docs/alt.htm</p>");
    for (const iframe of iframes) {
      expect(iframe).toHaveAttribute("sandbox", "allow-scripts allow-forms");
    }
    expect(screen.queryByText("missing.html")).not.toBeInTheDocument();
  });

  it("未传 sessionFileLinks 时不探测也不渲染工作区 HTML 预览卡", () => {
    const { container } = render(
      <AgentMarkdown>
        {"查看 [Demo](docs/demo.html) 与 `docs/alt.htm`。"}
      </AgentMarkdown>,
    );

    expect(statMock).not.toHaveBeenCalled();
    expect(readProjectWorktreeFileMock).not.toHaveBeenCalled();
    expect(container.querySelectorAll("iframe")).toHaveLength(0);
  });

  it("传 workspaceHtmlPreviewPaths={[]} 时不渲染工作区预览卡，但保持链接可点与 html-preview 围栏渲染", async () => {
    statMock.mockImplementation(async ({ filePaths }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: true })),
    }));
    const openFilePath = vi.fn();
    const user = userEvent.setup();

    const { container } = render(
      <AgentMarkdown
        sessionFileLinks={{ ...SESSION_FILE_LINKS, openFilePath }}
        workspaceHtmlPreviewPaths={[]}
      >
        {`查看 [Demo](docs/demo.html) 与 \`docs/demo.html\`。

\`\`\`html-preview
<div>Inline Fence</div>
\`\`\``}
      </AgentMarkdown>,
    );

    const iframes = container.querySelectorAll("iframe");
    expect(iframes).toHaveLength(1);
    expect(iframes[0]?.getAttribute("srcdoc")).toContain(
      "<div>Inline Fence</div>",
    );
    expect(readProjectWorktreeFileMock).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(
        screen.getAllByRole("button", {
          name: "Open file docs/demo.html",
        }),
      ).toHaveLength(2);
    });
    const fileButtons = screen.getAllByRole("button", {
      name: "Open file docs/demo.html",
    });
    await user.click(fileButtons[0]);
    await user.click(fileButtons[1]);
    expect(openFilePath).toHaveBeenNthCalledWith(1, "docs/demo.html");
    expect(openFilePath).toHaveBeenNthCalledWith(2, "docs/demo.html");
  });

  it("传 workspaceHtmlPreviewPaths 白名单时去重且仅渲染允许且存在的路径", async () => {
    statMock.mockImplementation(async ({ filePaths }) => ({
      entries: filePaths.map((filePath) => ({
        filePath,
        exists: filePath === "docs/demo.html" || filePath === "docs/alt.htm",
      })),
    }));
    readProjectWorktreeFileMock.mockImplementation(async (input) => ({
      filePath: input.filePath,
      language: "html",
      content: `<p>${input.filePath}</p>`,
      modifiedAt: null,
      sizeBytes: 24,
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      previewBytesBase64: "",
    }));

    const { container } = render(
      <AgentMarkdown
        sessionFileLinks={SESSION_FILE_LINKS}
        workspaceHtmlPreviewPaths={[
          "",
          "docs/demo.html",
          "docs/demo.html",
          "docs/missing.html",
        ]}
      >
        {
          "查看 [Demo](docs/demo.html)、[Alt](docs/alt.htm) 与 [Missing](docs/missing.html)。"
        }
      </AgentMarkdown>,
    );

    await waitFor(() => {
      expect(container.querySelectorAll("iframe")).toHaveLength(1);
    });
    expect(readProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
    expect(container.querySelector("iframe")?.getAttribute("srcdoc")).toContain(
      "<p>docs/demo.html</p>",
    );
    expect(screen.queryByText("alt.htm")).not.toBeInTheDocument();
    expect(screen.queryByText("missing.html")).not.toBeInTheDocument();
  });

  it("未传 sessionFileLinks 时即使传 workspaceHtmlPreviewPaths 也不探测不渲染", () => {
    const { container } = render(
      <AgentMarkdown workspaceHtmlPreviewPaths={["docs/demo.html"]}>
        {"查看 [Demo](docs/demo.html)。"}
      </AgentMarkdown>,
    );

    expect(statMock).not.toHaveBeenCalled();
    expect(readProjectWorktreeFileMock).not.toHaveBeenCalled();
    expect(container.querySelectorAll("iframe")).toHaveLength(0);
  });
});

describe("AgentMarkdown verifyFileLinks 存在性降级（AC-7）", () => {
  it("省略 verifyFileLinks 与显式 verifyFileLinks: false 时，Markdown 本地链接不发 stat 请求且保持可点击", async () => {
    const openFilePath = vi.fn();
    const user = userEvent.setup();

    const { rerender } = render(
      <AgentMarkdown sessionFileLinks={{ ...SESSION_FILE_LINKS, openFilePath }}>
        {"见 [default-link](src/app/a.ts)。"}
      </AgentMarkdown>,
    );

    await user.click(
      screen.getByRole("button", { name: "Open file src/app/a.ts" }),
    );
    expect(openFilePath).toHaveBeenNthCalledWith(1, "src/app/a.ts");
    expect(statMock).not.toHaveBeenCalled();

    rerender(
      <AgentMarkdown
        sessionFileLinks={{
          ...SESSION_FILE_LINKS,
          verifyFileLinks: false,
          openFilePath,
        }}
      >
        {"见 [false-link](src/app/b.ts)。"}
      </AgentMarkdown>,
    );

    await user.click(
      screen.getByRole("button", { name: "Open file src/app/b.ts" }),
    );
    expect(openFilePath).toHaveBeenNthCalledWith(2, "src/app/b.ts");
    expect(statMock).not.toHaveBeenCalled();
  });

  it("verifyFileLinks: true 且 statProjectWorktreeFile 拒绝时，Markdown 链接、HTML 链接与行内代码均降级为不可点纯文本且不报错，外链保持 a 标签", async () => {
    const { container } = render(
      <AgentMarkdown
        sessionFileLinks={{ ...SESSION_FILE_LINKS, verifyFileLinks: true }}
      >
        {
          "见 [missing](src/app/a.ts?tab=1#L2)、[proto](docs/missing.html)、`src/app/a.ts` 与 [外链](https://example.com/docs)。"
        }
      </AgentMarkdown>,
    );

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(statMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
      filePaths: expect.arrayContaining(["src/app/a.ts", "docs/missing.html"]),
    });
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByText("missing").tagName).toBe("SPAN");
    expect(screen.getByText("proto").tagName).toBe("SPAN");
    expect(screen.getByText("src/app/a.ts").tagName).toBe("CODE");
    expect(container.querySelectorAll("iframe")).toHaveLength(0);

    const externalLink = screen.getByRole("link", { name: "外链" });
    expect(externalLink).toHaveAttribute("href", "https://example.com/docs");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("verifyFileLinks: true 且 workspacePath 为 null 时，工作区绝对路径不发 stat 请求且相对路径探测失败后均降级为纯文本", async () => {
    render(
      <AgentMarkdown
        sessionFileLinks={{
          ...SESSION_FILE_LINKS,
          workspacePath: null,
          verifyFileLinks: true,
        }}
      >
        {
          "见 [abs](/Users/tester/repo/src/app/abs.ts) 与 [rel](src/app/rel.ts)。"
        }
      </AgentMarkdown>,
    );

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(statMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        filePaths: expect.arrayContaining(["src/app/abs.ts"]),
      }),
    );
    expect(statMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
      filePaths: ["src/app/rel.ts"],
    });
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByText("abs").tagName).toBe("SPAN");
    expect(screen.getByText("rel").tagName).toBe("SPAN");
  });

  it("verifyFileLinks: true 且 statProjectWorktreeFile 成功时，仅存在的文件渲染可点击按钮，围栏块内链接不触发探测", async () => {
    statMock.mockImplementation(async ({ filePaths }) => ({
      entries: filePaths.map((filePath) => ({
        filePath,
        exists: filePath === "src/app/a.ts",
      })),
    }));
    const openFilePath = vi.fn();
    const user = userEvent.setup();

    render(
      <AgentMarkdown
        sessionFileLinks={{
          ...SESSION_FILE_LINKS,
          verifyFileLinks: true,
          openFilePath,
        }}
      >
        {`见 [alive](src/app/a.ts?tab=1#L10)、\`src/app/a.ts\`、[gone](src/app/b.ts) 与 \`src/app/b.ts\`。

\`\`\`md
[fenced](src/app/c.ts)
\`\`\``}
      </AgentMarkdown>,
    );

    const aliveButtons = await screen.findAllByRole("button", {
      name: "Open file src/app/a.ts",
    });
    expect(aliveButtons).toHaveLength(2);
    await user.click(aliveButtons[0]);
    await user.click(aliveButtons[1]);
    expect(openFilePath).toHaveBeenNthCalledWith(1, "src/app/a.ts");
    expect(openFilePath).toHaveBeenNthCalledWith(2, "src/app/a.ts");

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(statMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
      filePaths: expect.arrayContaining(["src/app/b.ts"]),
    });
    expect(screen.getByText("gone").tagName).toBe("SPAN");
    expect(screen.getByText("src/app/b.ts").tagName).toBe("CODE");
    expect(statMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        filePaths: expect.arrayContaining(["src/app/c.ts"]),
      }),
    );
  });
});
