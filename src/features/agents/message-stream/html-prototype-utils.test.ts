import { describe, expect, it } from "vitest";
import type { AgentTimelineItem } from "../agent-stream-types";
import {
  buildSandboxedHtmlSrcDoc,
  clampHtmlPreviewHeight,
  deriveAssistantWorkspaceHtmlPreviewPaths,
  extractMarkdownHtmlFilePaths,
  extractMarkdownLinkFilePaths,
  HTML_PREVIEW_IFRAME_SANDBOX,
  isHtmlPreviewFenceLanguage,
} from "./html-prototype-utils";
import type { MessageStreamEntry } from "./message-stream-types";
import type { SessionFileLinks } from "./session-file-links";

const SESSION_LINKS: SessionFileLinks = {
  projectId: 1,
  sessionId: 10,
  workspacePath: "/repo/app",
  homePath: "/Users/tester",
  openFilePath: () => {},
};

function makeEntry(
  id: string,
  item: AgentTimelineItem,
  kind: MessageStreamEntry["kind"] = item.type,
): MessageStreamEntry {
  return { id, kind, item };
}

function makeTurnBoundary(id: string): MessageStreamEntry {
  return makeEntry(
    id,
    { type: "compaction", status: "completed" },
    "turn_boundary",
  );
}

function makeUser(id: string, text: string): MessageStreamEntry {
  return makeEntry(id, { type: "user_message", text, messageId: id });
}

function makeAssistant(
  id: string,
  text: string,
  subagentId?: string,
): MessageStreamEntry {
  return makeEntry(id, {
    type: "assistant_message",
    text,
    messageId: id,
    ...(subagentId !== undefined ? { subagentId } : {}),
  });
}

function makeToolCall(
  id: string,
  detail: Extract<AgentTimelineItem, { type: "tool_call" }>["detail"],
  options?: {
    status?: Extract<AgentTimelineItem, { type: "tool_call" }>["status"];
    subagentId?: string;
    name?: string;
  },
): MessageStreamEntry {
  return makeEntry(id, {
    type: "tool_call",
    callId: id,
    name: options?.name ?? detail.type,
    detail,
    status: options?.status ?? "completed",
    ...(options?.subagentId !== undefined
      ? { subagentId: options.subagentId }
      : {}),
  });
}

describe("html-prototype-utils", () => {
  it("exports sandbox constant without allow-same-origin", () => {
    expect(HTML_PREVIEW_IFRAME_SANDBOX).toBe("allow-scripts allow-forms");
    expect(HTML_PREVIEW_IFRAME_SANDBOX).not.toContain("allow-same-origin");
  });

  it("extracts deduplicated workspace-relative html/htm paths from links and inline code while excluding fenced blocks", () => {
    const markdown = [
      "See [Prototype](docs/demo.html), [Angle](<docs/angle.html>), and `docs/other.HTM`.",
      "Duplicate [Again](./docs/demo.html#section) and [Nested](/repo/app/nested/view.html:12).",
      "Ignore image ![Shot](assets/shot.html), external [Ext](https://example.com/a.html), and `/repo/app/abs-inline.html`.",
      "Non-html [Readme](README.md) and `src/app.ts`.",
      "```markdown",
      "Ignore [Fenced](ignored/fenced.html) and `ignored/inline.html`",
      "```",
    ].join("\n");

    expect(extractMarkdownHtmlFilePaths(markdown, SESSION_LINKS)).toEqual([
      "docs/demo.html",
      "docs/angle.html",
      "docs/other.HTM",
      "nested/view.html",
    ]);
    expect(extractMarkdownHtmlFilePaths("", SESSION_LINKS)).toEqual([]);
    expect(extractMarkdownHtmlFilePaths(markdown, undefined)).toEqual([]);
  });

  it("extracts deduplicated workspace-relative file link paths (all extensions) while skipping images, inline code, and fenced blocks", () => {
    const markdown = [
      "See [Code](src/app/a.ts#L10), [Angle](<docs/angle.md?v=1>), [Dup](./src/app/a.ts:5), and `inline/skip.ts`.",
      "Ignore ![Img](assets/shot.png), [Ext](https://example.com/a.ts), and [Out](/etc/hosts).",
      "```ts",
      "[Fenced](src/fenced.ts)",
      "```",
    ].join("\n");

    expect(extractMarkdownLinkFilePaths(markdown, SESSION_LINKS)).toEqual([
      "src/app/a.ts",
      "docs/angle.md",
    ]);
    expect(extractMarkdownLinkFilePaths("", SESSION_LINKS)).toEqual([]);
    expect(extractMarkdownLinkFilePaths(markdown, undefined)).toEqual([]);
  });

  it("matches only language-html-preview and never language-html", () => {
    expect(isHtmlPreviewFenceLanguage("language-html-preview")).toBe(true);
    expect(isHtmlPreviewFenceLanguage("hljs language-html-preview")).toBe(true);
    expect(isHtmlPreviewFenceLanguage("language-html")).toBe(false);
    expect(isHtmlPreviewFenceLanguage(undefined)).toBe(false);
  });

  it("clamps preview height to [120, 560] and defaults invalid/non-positive to 280", () => {
    expect(clampHtmlPreviewHeight(Number.NaN)).toBe(280);
    expect(clampHtmlPreviewHeight(0)).toBe(280);
    expect(clampHtmlPreviewHeight(-40)).toBe(280);
    expect(clampHtmlPreviewHeight(60)).toBe(120);
    expect(clampHtmlPreviewHeight(320)).toBe(320);
    expect(clampHtmlPreviewHeight(900)).toBe(560);
  });

  it("builds sandboxed srcdoc with theme attribute and height ResizeObserver script", () => {
    const fragmentDoc = buildSandboxedHtmlSrcDoc({
      html: "<main>Hello</main>",
      theme: "dark",
      frameId: "frame-1",
    });

    expect(fragmentDoc).toContain('data-theme="dark"');
    expect(fragmentDoc).toContain(':where(:root[data-theme="dark"]),');
    expect(fragmentDoc).toContain(':where(:root[data-theme="dark"] body)');
    expect(fragmentDoc).not.toContain(':where(:root[data-theme="dark"] html)');
    expect(fragmentDoc).toContain("redwhisk-html-preview-height");
    expect(fragmentDoc).toContain("ResizeObserver");
    expect(fragmentDoc).toContain('"frame-1"');
    expect(fragmentDoc).toContain("<main>Hello</main>");

    const fullDoc = buildSandboxedHtmlSrcDoc({
      html: "<!doctype html><html><head><title>Test</title></head><body><p>Body</p></body></html>",
      theme: "light",
      frameId: "frame-</script>",
    });

    expect(fullDoc).toContain('data-theme="light"');
    expect(fullDoc).toContain("<title>Test</title>");
    expect(fullDoc).not.toContain('"frame-</script>"');

    const noHeadDoc = buildSandboxedHtmlSrcDoc({
      html: "<html><body><p>NoHead</p></body></html>",
      theme: "dark",
      frameId: "frame-nohead",
    });
    expect(noHeadDoc).toContain('data-theme="dark"');
    expect(noHeadDoc).toContain("<head>");
    expect(noHeadDoc).toContain("<p>NoHead</p>");

    const dollarFrameIdDoc = buildSandboxedHtmlSrcDoc({
      html: "<!doctype html><html><head><title>Dollar</title></head><body></body></html>",
      theme: "light",
      frameId: "frame-$&-$$-$1",
    });
    expect(dollarFrameIdDoc).toContain('"frame-$&-$$-$1"');
  });
});

describe("deriveAssistantWorkspaceHtmlPreviewPaths", () => {
  it("reproduces multi-turn workflow: previews on write/edit turns, skips final summary turn after read-only checks", () => {
    const protoAbs =
      "/repo/app/.scratch/project-management-settings/prototype.html";
    const entries: MessageStreamEntry[] = [
      makeUser("u1", "生成产品原型"),
      makeTurnBoundary("turn:t1"),
      makeToolCall("w1", { type: "write", path: protoAbs }),
      makeAssistant("a1", `已生成原型：[prototype.html](file://${protoAbs})`),
      makeUser("u2", "调整方案 A 交互"),
      makeTurnBoundary("turn:t2"),
      makeToolCall("e1", { type: "edit", path: protoAbs }),
      makeAssistant(
        "a2",
        "已更新原型：[prototype.html](.scratch/project-management-settings/prototype.html)",
      ),
      makeUser("u3", "go"),
      makeTurnBoundary("turn:t3"),
      makeToolCall("r1", { type: "read", path: protoAbs }),
      makeToolCall("s1", {
        type: "shell",
        command: `rg -n "hidden" ${protoAbs}`,
      }),
      makeToolCall("w2", { type: "write", path: "src/App.tsx" }),
      makeAssistant(
        "a3",
        `开发已完成。\n- 交互原型：[prototype.html](file://${protoAbs})`,
      ),
    ];

    const derived = deriveAssistantWorkspaceHtmlPreviewPaths(
      entries,
      SESSION_LINKS,
    );

    expect(derived.get("a1")).toEqual([
      ".scratch/project-management-settings/prototype.html",
    ]);
    expect(derived.get("a2")).toEqual([
      ".scratch/project-management-settings/prototype.html",
    ]);
    expect(derived.get("a3")).toBeUndefined();
  });

  it("does not preview during cold-open replay when only read-only checks and final summary exist", () => {
    const entries: MessageStreamEntry[] = [
      makeToolCall("r1", {
        type: "read",
        path: ".scratch/project-management-settings/prototype.html",
      }),
      makeAssistant(
        "a-cold",
        "交付总结：[prototype.html](.scratch/project-management-settings/prototype.html)",
      ),
    ];

    const derived = deriveAssistantWorkspaceHtmlPreviewPaths(
      entries,
      SESSION_LINKS,
    );
    expect(derived.size).toBe(0);
  });

  it("returns empty map when sessionFileLinks is undefined or entries is empty", () => {
    const entries: MessageStreamEntry[] = [
      makeToolCall("w1", { type: "write", path: "docs/demo.html" }),
      makeAssistant("a1", "查看 [Demo](docs/demo.html)"),
    ];
    expect(
      deriveAssistantWorkspaceHtmlPreviewPaths(entries, undefined).size,
    ).toBe(0);
    expect(
      deriveAssistantWorkspaceHtmlPreviewPaths([], SESSION_LINKS).size,
    ).toBe(0);
  });

  it("requires completed write/edit on in-workspace html/htm files and rejects non-completed or read-only/out-of-workspace tools", () => {
    const entries: MessageStreamEntry[] = [
      makeToolCall(
        "w-run",
        { type: "write", path: "docs/running.html" },
        { status: "running" },
      ),
      makeToolCall(
        "w-fail",
        { type: "edit", path: "docs/failed.html" },
        { status: "failed" },
      ),
      makeToolCall(
        "w-cancel",
        { type: "write", path: "docs/canceled.html" },
        { status: "canceled" },
      ),
      makeToolCall("r-html", { type: "read", path: "docs/read.html" }),
      makeToolCall("sh-html", {
        type: "shell",
        command: "open docs/shell.html",
      }),
      makeToolCall("sr-html", {
        type: "search",
        query: "docs/search.html",
        mode: "content",
        matches: ["docs/search.html"],
      }),
      makeToolCall("w-md", { type: "write", path: "docs/spec.md" }),
      makeToolCall("w-blank", { type: "write", path: "   " }),
      makeToolCall("w-outside-abs", { type: "write", path: "/tmp/out.html" }),
      makeToolCall("w-outside-rel", {
        type: "write",
        path: "../outside.html",
      }),
      makeToolCall("w-ok", {
        type: "write",
        path: "~/app/docs/View.HTM",
      }),
      makeToolCall("e-ok", {
        type: "edit",
        path: "./docs/sub.html",
      }),
      makeAssistant(
        "a1",
        [
          "[run](docs/running.html)",
          "[fail](docs/failed.html)",
          "[cancel](docs/canceled.html)",
          "[read](docs/read.html)",
          "[shell](docs/shell.html)",
          "[search](docs/search.html)",
          "[md](docs/spec.md)",
          "[out1](/tmp/out.html)",
          "[out2](../outside.html)",
          "[ok1](docs/View.HTM)",
          "`docs/sub.html`",
        ].join(" "),
      ),
    ];

    const links: SessionFileLinks = {
      ...SESSION_LINKS,
      workspacePath: "/Users/tester/app",
      homePath: "/Users/tester",
    };

    const derived = deriveAssistantWorkspaceHtmlPreviewPaths(entries, links);
    expect(derived.get("a1")).toEqual(["docs/View.HTM", "docs/sub.html"]);
  });

  it("resets active mutations on turn_boundary alone and on user_message alone", () => {
    const turnBoundaryOnly: MessageStreamEntry[] = [
      makeToolCall("w1", { type: "write", path: "docs/one.html" }),
      makeTurnBoundary("turn:t2"),
      makeAssistant("a1", "引用 [one](docs/one.html)"),
    ];
    expect(
      deriveAssistantWorkspaceHtmlPreviewPaths(turnBoundaryOnly, SESSION_LINKS)
        .size,
    ).toBe(0);

    const userMessageOnly: MessageStreamEntry[] = [
      makeToolCall("w1", { type: "write", path: "docs/one.html" }),
      makeUser("u2", "插入追问：只检查代码"),
      makeAssistant("a2", "引用 [one](docs/one.html)"),
    ];
    expect(
      deriveAssistantWorkspaceHtmlPreviewPaths(userMessageOnly, SESSION_LINKS)
        .size,
    ).toBe(0);
  });

  it("consumes matched path once per turn per stream unless mutated again", () => {
    const entries: MessageStreamEntry[] = [
      makeUser("u1", "做原型"),
      makeToolCall("w1", { type: "write", path: "docs/demo.html" }),
      makeAssistant("a1", "初稿 [demo](docs/demo.html)"),
      makeAssistant("a2", "再次提到 [demo](docs/demo.html)"),
      makeToolCall("e1", { type: "edit", path: "docs/demo.html" }),
      makeAssistant("a3", "修改稿 [demo](docs/demo.html)"),
    ];

    const derived = deriveAssistantWorkspaceHtmlPreviewPaths(
      entries,
      SESSION_LINKS,
    );
    expect(derived.get("a1")).toEqual(["docs/demo.html"]);
    expect(derived.get("a2")).toBeUndefined();
    expect(derived.get("a3")).toEqual(["docs/demo.html"]);
  });

  it("isolates subagent mutations from sibling subagents and lets subagent and main preview independently", () => {
    const entries: MessageStreamEntry[] = [
      makeUser("u1", "协作生成原型"),
      makeToolCall("w-main", { type: "write", path: "docs/main.html" }),
      makeToolCall(
        "w-sub-a-1",
        { type: "write", path: "docs/sub.html" },
        { subagentId: "sub-a" },
      ),
      makeToolCall(
        "w-sub-a-2",
        { type: "edit", path: "docs/sub-two.html" },
        { subagentId: "sub-a" },
      ),
      makeAssistant(
        "a-sub-a-main-ref",
        "子代理提到 [main](docs/main.html)",
        "sub-a",
      ),
      makeAssistant(
        "a-sub-a",
        "子代理产出 [sub](docs/sub.html) 与 [two](docs/sub-two.html)",
        "sub-a",
      ),
      makeAssistant("a-sub-b", "兄弟子代理提到 [sub](docs/sub.html)", "sub-b"),
      makeAssistant(
        "a-main",
        "主代理汇总 [main](docs/main.html)、[sub](docs/sub.html) 与 [two](docs/sub-two.html)",
      ),
    ];

    const derived = deriveAssistantWorkspaceHtmlPreviewPaths(
      entries,
      SESSION_LINKS,
    );
    expect(derived.get("a-sub-a-main-ref")).toBeUndefined();
    expect(derived.get("a-sub-a")).toEqual([
      "docs/sub.html",
      "docs/sub-two.html",
    ]);
    expect(derived.get("a-sub-b")).toBeUndefined();
    expect(derived.get("a-main")).toEqual([
      "docs/main.html",
      "docs/sub.html",
      "docs/sub-two.html",
    ]);
  });
});
