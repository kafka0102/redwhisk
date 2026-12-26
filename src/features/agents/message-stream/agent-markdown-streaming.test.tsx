import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { useLayoutEffect, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkflowRunNodeRecord } from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import type { TeamCollabMemberSlotItem } from "../workflow-run/team-collab/team-collab-types";
import { TeamCollabLiveSlotBody } from "../workflow-run/team-collab/team-collab-live-slot-body";
import { AgentMarkdown } from "./agent-markdown";
import { AgentMessageCards } from "./agent-message-cards";
import { clearCodeHighlightCacheForTest } from "./code-highlight-cache";
import type { HtmlPrototypeCardProps } from "./html-prototype-card";
import { MessageCodeBlock } from "./message-code-block";
import { createInitialState } from "./message-stream-reducer";
import type {
  MessageStreamEntry,
  MessageStreamState,
} from "./message-stream-types";
import type { SessionFileLinks } from "./session-file-links";
import { clearSessionImagePreviewCacheForTests } from "./use-session-image-preview";
import type { UserMessageBubbleProps } from "./user-message-bubble";

const {
  useWorkspaceFileExistenceSpy,
  useAgentMessageStreamMock,
  htmlPrototypeCardRenderSpy,
  userMessageBubbleRenderSpy,
} = vi.hoisted(() => ({
  useWorkspaceFileExistenceSpy: vi.fn(),
  useAgentMessageStreamMock: vi.fn(),
  htmlPrototypeCardRenderSpy: vi.fn(),
  userMessageBubbleRenderSpy: vi.fn(),
}));

vi.mock("../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFile: vi.fn(() => Promise.reject(new Error("not found"))),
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

vi.mock("./use-workspace-file-existence", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./use-workspace-file-existence")>();
  return {
    ...actual,
    useWorkspaceFileExistence: (
      sessionFileLinks: SessionFileLinks | undefined,
      candidatePaths: readonly string[],
      debounceMs?: number,
    ) => {
      useWorkspaceFileExistenceSpy(
        sessionFileLinks,
        candidatePaths,
        debounceMs,
      );
      return actual.useWorkspaceFileExistence(
        sessionFileLinks,
        candidatePaths,
        debounceMs,
      );
    },
  };
});

vi.mock("./use-agent-message-stream", () => ({
  useAgentMessageStream: (...args: unknown[]) =>
    useAgentMessageStreamMock(...args),
}));

vi.mock("./html-prototype-card", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./html-prototype-card")>();
  return {
    ...actual,
    HtmlPrototypeCard: (props: HtmlPrototypeCardProps) => {
      htmlPrototypeCardRenderSpy(props);
      return actual.HtmlPrototypeCard(props);
    },
  };
});

vi.mock("./user-message-bubble", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./user-message-bubble")>();
  return {
    ...actual,
    UserMessageBubble: (props: UserMessageBubbleProps) => {
      userMessageBubbleRenderSpy(props);
      return actual.UserMessageBubble(props);
    },
  };
});

const { statProjectWorktreeFiles } =
  await import("../../../shared/workspace/workspace-commands");
const statMock = vi.mocked(statProjectWorktreeFiles);
const hljsCore = (await import("highlight.js/lib/core")).default;
const { clearWorkspaceFileExistenceCacheForTest, useWorkspaceFileExistence } =
  await import("./use-workspace-file-existence");

function createSessionFileLinks(
  overrides: Partial<SessionFileLinks> = {},
): SessionFileLinks {
  return {
    projectId: 1,
    sessionId: 9,
    workspacePath: "/Users/tester/repo",
    homePath: "/Users/tester",
    openFilePath: vi.fn(),
    ...overrides,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeAssistantEntry(id: string, text: string): MessageStreamEntry {
  return {
    id,
    kind: "assistant_message",
    item: { type: "assistant_message", text },
  };
}

function makeUserEntry(id: string, text: string): MessageStreamEntry {
  return {
    id,
    kind: "user_message",
    item: { type: "user_message", text },
  };
}

function makeReasoningEntry(
  id: string,
  durationMs?: number,
): MessageStreamEntry {
  return {
    id,
    kind: "reasoning",
    item: { type: "reasoning", text: "思考中", durationMs },
  };
}

function makeSlot(): TeamCollabMemberSlotItem {
  const node: WorkflowRunNodeRecord = {
    id: 1,
    runId: 10,
    nodeId: "n1",
    nodeOrder: 0,
    name: "开发者",
    nodeType: "agent",
    status: "running",
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    rejectToNodeId: null,
    requireConfirmAfter: false,
    reportMode: "comment",
    teamMemberId: 101,
    memberNameSnapshot: "开发者",
    agentTypeSnapshot: "codex",
    sessionId: 501,
    gateDecision: null,
    gateReason: null,
    summary: null,
    gateResult: null,
    skipReason: null,
    waitingReason: null,
    startedAt: 1_700_000_000_000,
    finishedAt: null,
    updatedAt: 1_700_000_001_000,
  };
  return {
    kind: "member_slot",
    id: "slot:n1:attempt:1",
    nodeId: node.nodeId,
    attempt: 1,
    reworkCount: 0,
    isLatestAttempt: true,
    node,
    phase: "streaming",
    sessionId: 501,
    memberName: "开发者",
    abbr: "DV",
    avatarColor: "#2563eb",
    agentType: "codex",
    displayMode: "json",
    startedAt: node.startedAt,
    finishedAt: null,
    summary: null,
    parsedGateResult: {
      artifacts: [],
      findings: [],
      actionRequired: null,
    },
    waitingReason: null,
    gateReason: null,
    embeddedSteers: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  statMock.mockImplementation(async ({ filePaths }) => ({
    entries: filePaths.map((filePath) => ({ filePath, exists: false })),
  }));
  clearWorkspaceFileExistenceCacheForTest();
  clearSessionImagePreviewCacheForTests();
  clearCodeHighlightCacheForTest();
  useAgentMessageStreamMock.mockReturnValue({
    state: {
      ...createInitialState(),
      isInitialized: true,
      turnStatus: "running",
      entries: [],
    } satisfies MessageStreamState,
    dispatch: vi.fn(),
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("A5: AgentMarkdown 静态组件与拆分 Context 零卸载", () => {
  it("工作区路径探测返回使行内代码升级为按钮时，代码块与 HTML 预览 iframe 零卸载且不重复 hljs.highlight", async () => {
    const deferred = createDeferred<{
      entries: Array<{ filePath: string; exists: boolean }>;
    }>();
    statMock.mockReturnValue(deferred.promise);
    const highlightSpy = vi.spyOn(hljsCore, "highlight");
    const openFilePath = vi.fn();
    const links = createSessionFileLinks({ openFilePath });

    const markdown = [
      "请检查 `src/app.ts`。",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
      "```html-preview",
      "<div>hi</div>",
      "```",
    ].join("\n");

    const { container } = render(
      <AgentMarkdown sessionFileLinks={links}>{markdown}</AgentMarkdown>,
    );

    // resolve 前为普通 <code>，且代码块与预览卡已初次挂载
    expect(
      container.querySelector("code.agents-message__code-inline"),
    ).toHaveTextContent("src/app.ts");
    expect(
      container.querySelector("button.agents-message__code-inline--link"),
    ).toBeNull();
    const initialCodeShell = container.querySelector(
      ".agents-message__code-block-shell",
    );
    const initialIframe = container.querySelector("iframe");
    expect(initialCodeShell).not.toBeNull();
    expect(initialIframe).not.toBeNull();
    expect(highlightSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      deferred.resolve({
        entries: [{ filePath: "src/app.ts", exists: true }],
      });
      await deferred.promise;
    });

    await waitFor(() => {
      expect(
        container.querySelector("button.agents-message__code-inline--link"),
      ).not.toBeNull();
    });

    expect(container.querySelector(".agents-message__code-block-shell")).toBe(
      initialCodeShell,
    );
    expect(container.querySelector("iframe")).toBe(initialIframe);
    expect(highlightSpy).toHaveBeenCalledTimes(1);
  });

  it("verifyFileLinks 链接探测返回时仅目标链接从 span 升为 button，代码块零卸载且不重复高亮", async () => {
    const deferred = createDeferred<{
      entries: Array<{ filePath: string; exists: boolean }>;
    }>();
    statMock.mockReturnValue(deferred.promise);
    const highlightSpy = vi.spyOn(hljsCore, "highlight");
    const links = createSessionFileLinks({ verifyFileLinks: true });

    const markdown = [
      "见 [入口文件](src/app.ts) 与 [外部文档](https://example.com)。",
      "",
      "```ts",
      "export const ready = true;",
      "```",
    ].join("\n");

    const { container } = render(
      <AgentMarkdown sessionFileLinks={links}>{markdown}</AgentMarkdown>,
    );

    expect(screen.getByText("入口文件").tagName).toBe("SPAN");
    expect(screen.getByRole("link", { name: "外部文档" })).toHaveAttribute(
      "target",
      "_blank",
    );
    const initialCodeShell = container.querySelector(
      ".agents-message__code-block-shell",
    );
    expect(highlightSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      deferred.resolve({
        entries: [{ filePath: "src/app.ts", exists: true }],
      });
      await deferred.promise;
    });

    await waitFor(() => {
      expect(
        container.querySelector("button.agents-message__file-link"),
      ).toHaveTextContent("入口文件");
    });

    expect(container.querySelector(".agents-message__code-block-shell")).toBe(
      initialCodeShell,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(1);
  });
});

describe("A6: AgentMarkdown 流式分块增量解析与调用方透传", () => {
  it("isStreaming=true 追加末尾段落时前置已闭合块跳过重解析（预览卡不重渲染且代码块不重调 hljs.highlight）", () => {
    const highlightSpy = vi.spyOn(hljsCore, "highlight");
    const chunk1 =
      "```html-preview\n<div>block1</div>\n```\n\n```ts\nconst answer = 42;\n```\n\n第 1 段";
    const chunk2 = `${chunk1}\n\n第 2 段增量`;

    const { container, rerender } = render(
      <AgentMarkdown isStreaming={true}>{chunk1}</AgentMarkdown>,
    );

    const firstIframe = container.querySelector("iframe");
    const firstShell = container.querySelector(
      ".agents-message__code-block-shell",
    );
    expect(firstIframe).not.toBeNull();
    expect(firstShell).not.toBeNull();
    expect(htmlPrototypeCardRenderSpy).toHaveBeenCalledTimes(1);
    expect(highlightSpy).toHaveBeenCalledTimes(1);

    rerender(<AgentMarkdown isStreaming={true}>{chunk2}</AgentMarkdown>);

    expect(container.querySelector("iframe")).toBe(firstIframe);
    expect(container.querySelector(".agents-message__code-block-shell")).toBe(
      firstShell,
    );
    expect(screen.getByText("第 2 段增量")).toBeInTheDocument();
    expect(htmlPrototypeCardRenderSpy).toHaveBeenCalledTimes(1);
    expect(highlightSpy).toHaveBeenCalledTimes(1);

    // 结束流式（isStreaming=false）整段收敛为单块完整解析
    rerender(<AgentMarkdown isStreaming={false}>{chunk2}</AgentMarkdown>);
    expect(screen.getByText("第 2 段增量")).toBeInTheDocument();
  });

  it("isStreaming=true 从单块推进到双块时，第 0 块失去末尾位置后当帧立即同步高亮并消除未高亮后缀", () => {
    vi.useFakeTimers();
    const highlightSpy = vi.spyOn(hljsCore, "highlight");

    const { container, rerender } = render(
      <AgentMarkdown isStreaming={true}>{"```ts\nconst a = 1;"}</AgentMarkdown>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(16);
    });
    rerender(
      <AgentMarkdown isStreaming={true}>
        {"```ts\nconst a = 1;2;\n```\n\n新段落"}
      </AgentMarkdown>,
    );

    expect(highlightSpy).toHaveBeenCalledTimes(2);
    expect(highlightSpy).toHaveBeenLastCalledWith("const a = 1;2;\n", {
      language: "typescript",
      ignoreIllegals: true,
    });
    const codeEl = container.querySelector("pre code");
    expect(codeEl).toHaveTextContent("const a = 1;2;");
    expect(codeEl?.querySelector("span:not([class])")).toBeNull();
  });

  it("流式含链接引用定义回退单块完整解析，切回非流式与省略默认均单块渲染", () => {
    const content = "参见 [链接][ref]\n\n[ref]: https://example.com";
    const { container, rerender } = render(
      <AgentMarkdown isStreaming={true}>{content}</AgentMarkdown>,
    );
    expect(screen.getByRole("link", { name: "链接" })).toHaveAttribute(
      "href",
      "https://example.com",
    );

    rerender(<AgentMarkdown>{content}</AgentMarkdown>);
    expect(screen.getByRole("link", { name: "链接" })).toHaveAttribute(
      "href",
      "https://example.com",
    );

    // 空代码块与空图片地址保持安全降级
    rerender(<AgentMarkdown>{"```ts\n```\n\n![空图]()"}</AgentMarkdown>);
    expect(
      container.querySelector(".agents-message__code-block-shell"),
    ).not.toBeNull();
    expect(
      container.querySelector(".agents-message__inline-image-fallback"),
    ).not.toBeNull();
  });

  it("AgentMessageCards 仅对末尾运行中 assistant_message 开启 isStreaming，并锁定 4 个反例与 memo 比较", () => {
    vi.useFakeTimers();
    const highlightSpy = vi.spyOn(hljsCore, "highlight");

    // 1) 正例：reasoningInProgress=true 且位于末尾的 assistant_message -> 开启节流（16ms 追加不触发第 2 次 highlight）
    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <AgentMessageCards
          entries={[makeAssistantEntry("a1", "```ts\nconst a = 1;")]}
          reasoningInProgress={true}
          sessionFileLinks={undefined}
        />
      </I18nProvider>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(16);
    });
    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageCards
          entries={[makeAssistantEntry("a1", "```ts\nconst a = 1;2;")]}
          reasoningInProgress={true}
          sessionFileLinks={undefined}
        />
      </I18nProvider>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(1);

    // 2) memo 比较（areMessageCardPropsEqual 含 isStreaming）：保持同一 entry 引用不变，
    // 仅因失去末尾位置或 reasoningInProgress 切为 false 时必须穿透 memo 立即结算高亮
    const sharedEntry = makeAssistantEntry("a-memo", "```ts\nconst m = 1;");
    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageCards
          entries={[sharedEntry]}
          reasoningInProgress={true}
          sessionFileLinks={undefined}
        />
      </I18nProvider>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(2);

    act(() => {
      vi.advanceTimersByTime(16);
    });
    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageCards
          entries={[sharedEntry, makeAssistantEntry("a2", "新末尾块")]}
          reasoningInProgress={true}
          sessionFileLinks={undefined}
        />
      </I18nProvider>,
    );
    // 原 sharedEntry 不再位于末尾 -> areMessageCardPropsEqual 检测到 isStreaming true->false -> 结算同步高亮
    expect(highlightSpy).toHaveBeenCalledTimes(3);

    // 清理高亮缓存，确保后续断言仍真实锁定 areMessageCardPropsEqual 穿透 memo 触发重算
    clearCodeHighlightCacheForTest();
    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageCards
          entries={[sharedEntry]}
          reasoningInProgress={true}
          sessionFileLinks={undefined}
        />
      </I18nProvider>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(4);

    clearCodeHighlightCacheForTest();
    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageCards
          entries={[sharedEntry]}
          reasoningInProgress={false}
          sessionFileLinks={undefined}
        />
      </I18nProvider>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(5);

    // 3) 反例：显式 reasoningInProgress=false -> 追加 16ms 立刻同步重调 highlight
    act(() => {
      vi.advanceTimersByTime(16);
    });
    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageCards
          entries={[makeAssistantEntry("a1", "```ts\nconst a = 1;2;3;")]}
          reasoningInProgress={false}
          sessionFileLinks={undefined}
        />
      </I18nProvider>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(6);

    // 4) 反例：省略 reasoningInProgress（默认 false）-> 追加 16ms 立刻同步重调 highlight
    act(() => {
      vi.advanceTimersByTime(16);
    });
    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageCards
          entries={[makeAssistantEntry("a1", "```ts\nconst a = 1;2;3;4;")]}
          sessionFileLinks={undefined}
        />
      </I18nProvider>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(7);

    // 5) 反例：非末尾块（末尾是未结束 reasoning），前置 assistant_message 即使 reasoningInProgress=true 也不开流式
    act(() => {
      vi.advanceTimersByTime(16);
    });
    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageCards
          entries={[
            makeAssistantEntry("a1", "```ts\nconst a = 1;2;3;4;5;"),
            makeReasoningEntry("r-tail"),
          ]}
          reasoningInProgress={true}
          sessionFileLinks={undefined}
        />
      </I18nProvider>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(8);

    // 6) 反例：末尾条目不是 assistant_message（如末尾是 user_message），前置 assistant_message 同样不开流式
    act(() => {
      vi.advanceTimersByTime(16);
    });
    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageCards
          entries={[
            makeAssistantEntry("a1", "```ts\nconst a = 1;2;3;4;5;6;"),
            makeUserEntry("u-tail", "继续"),
          ]}
          reasoningInProgress={true}
          sessionFileLinks={undefined}
        />
      </I18nProvider>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(9);
  });

  it("AgentMessageCards 在 reasoningInProgress=true 下末尾追加 assistant_message 时，前置 user_message 重渲染增量为 0", () => {
    const userEntry = makeUserEntry("u-1", "请继续分析");
    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <AgentMessageCards
          entries={[userEntry]}
          reasoningInProgress={true}
          sessionFileLinks={undefined}
        />
      </I18nProvider>,
    );
    expect(userMessageBubbleRenderSpy).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageCards
          entries={[userEntry, makeAssistantEntry("a-1", "好的，继续分析。")]}
          reasoningInProgress={true}
          sessionFileLinks={undefined}
        />
      </I18nProvider>,
    );
    expect(userMessageBubbleRenderSpy).toHaveBeenCalledTimes(1);
  });

  it("TeamCollabLiveSlotBody 依据 isTurnRunning 向流式 Agent 卡片内的 AgentMarkdown 传入 isStreaming", () => {
    vi.useFakeTimers();
    const highlightSpy = vi.spyOn(hljsCore, "highlight");
    const slot = makeSlot();

    const makeRunningState = (
      text: string,
      turnStatus: "running" | "idle",
    ) => ({
      ...createInitialState(),
      isInitialized: true,
      turnStatus,
      entries: [makeAssistantEntry("draft-1", text)],
    });

    useAgentMessageStreamMock.mockReturnValue({
      state: makeRunningState("```ts\nconst v = 1;", "running"),
      dispatch: vi.fn(),
    });
    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <TeamCollabLiveSlotBody projectId={1} slot={slot} />
      </I18nProvider>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(1);

    // running 下 16ms 追加触发节流，不立即重调 hljs.highlight
    act(() => {
      vi.advanceTimersByTime(16);
    });
    useAgentMessageStreamMock.mockReturnValue({
      state: makeRunningState("```ts\nconst v = 1;2;", "running"),
      dispatch: vi.fn(),
    });
    rerender(
      <I18nProvider initialLocale="zh">
        <TeamCollabLiveSlotBody projectId={1} slot={slot} />
      </I18nProvider>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(1);

    // turnStatus 不再为 running 时立即同步高亮
    useAgentMessageStreamMock.mockReturnValue({
      state: makeRunningState("```ts\nconst v = 1;2;", "idle"),
      dispatch: vi.fn(),
    });
    rerender(
      <I18nProvider initialLocale="zh">
        <TeamCollabLiveSlotBody projectId={1} slot={slot} />
      </I18nProvider>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(2);
  });
});

interface LayoutCodeSnapshot {
  innerHTML: string;
  textContent: string;
  hasHljsSpan: boolean;
}

function CodeBlockLayoutCapture({
  className,
  code,
  isStreaming,
  snapshots,
}: {
  className: string | undefined;
  code: string;
  isStreaming: boolean;
  snapshots: LayoutCodeSnapshot[];
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const codeEl = hostRef.current?.querySelector("pre code");
    if (codeEl) {
      snapshots.push({
        innerHTML: codeEl.innerHTML,
        textContent: codeEl.textContent ?? "",
        hasHljsSpan: codeEl.querySelector('[class*="hljs-"]') !== null,
      });
    }
  });
  return (
    <div ref={hostRef}>
      <MessageCodeBlock
        className={className}
        code={code}
        isStreaming={isStreaming}
      />
    </div>
  );
}

describe("A7: MessageCodeBlock 流式高亮节流", () => {
  it("isStreaming=true 在 150ms 节流窗口内实时显示追加文本而不重复高亮，到期与结束时刷新完整高亮", () => {
    vi.useFakeTimers();
    const highlightSpy = vi.spyOn(hljsCore, "highlight");

    const { container, rerender } = render(
      <MessageCodeBlock
        className="language-ts"
        code="const a = 1;"
        isStreaming={true}
      />,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelector("pre code")).toHaveTextContent(
      "const a = 1;",
    );

    const increments = [
      "const a = 1;\nconst b = 2;",
      "const a = 1;\nconst b = 2;\nconst c = 3;",
      "const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;",
      "const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\nconst e = 5;",
      "const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\nconst e = 5;\nconst f = 6;",
    ];
    for (const nextCode of increments) {
      act(() => {
        vi.advanceTimersByTime(16);
      });
      rerender(
        <MessageCodeBlock
          className="language-ts"
          code={nextCode}
          isStreaming={true}
        />,
      );
      expect(container.querySelector("pre code")?.textContent).toBe(nextCode);
      expect(highlightSpy).toHaveBeenCalledTimes(1);
    }

    // 推进到 150ms 周期到期后刷新完整高亮
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(highlightSpy).toHaveBeenCalledTimes(2);

    // 节流窗口外新增量直接触发新一轮高亮，窗口内再次追加则进入下一节流窗口
    act(() => {
      vi.advanceTimersByTime(200);
    });
    const baseAfterWindow = `${increments[4]}\nconst g = 7;`;
    rerender(
      <MessageCodeBlock
        className="language-ts"
        code={baseAfterWindow}
        isStreaming={true}
      />,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(3);

    // 在节流窗口内发起追加，再马上结束流式 -> 立即清除 timer 并同步高亮，之后推进 150ms 不再重复调
    act(() => {
      vi.advanceTimersByTime(16);
    });
    rerender(
      <MessageCodeBlock
        className="language-ts"
        code={`${baseAfterWindow}\nconst h = 8;`}
        isStreaming={true}
      />,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(3);

    rerender(
      <MessageCodeBlock
        className="language-ts"
        code={`${baseAfterWindow}\nconst h = 8;`}
        isStreaming={false}
      />,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(4);

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(highlightSpy).toHaveBeenCalledTimes(4);
  });

  it("非前缀替换、语言切换、卸载清理 timer 以及省略 isStreaming 保持正确行为", () => {
    vi.useFakeTimers();
    const highlightSpy = vi.spyOn(hljsCore, "highlight");

    const { container, rerender, unmount } = render(
      <MessageCodeBlock
        className="language-ts"
        code="const x = 1;"
        isStreaming={true}
      />,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(1);

    // 窗口内前缀追加建立 pending timer，然后立刻做非前缀内容替换 -> 清除 timer 并立即高亮
    act(() => {
      vi.advanceTimersByTime(16);
    });
    rerender(
      <MessageCodeBlock
        className="language-ts"
        code="const x = 1;2;"
        isStreaming={true}
      />,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(1);

    rerender(
      <MessageCodeBlock
        className="language-ts"
        code="let replaced = 99;"
        isStreaming={true}
      />,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(2);
    expect(container.querySelector("pre code")).toHaveTextContent(
      "let replaced = 99;",
    );

    // 语言切换同样立刻清除并重新高亮
    act(() => {
      vi.advanceTimersByTime(16);
    });
    rerender(
      <MessageCodeBlock
        className="language-python"
        code="let replaced = 99;"
        isStreaming={true}
      />,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(3);

    // 节流窗口内卸载组件 -> timer 被清理，到期不触发额外高亮
    act(() => {
      vi.advanceTimersByTime(16);
    });
    rerender(
      <MessageCodeBlock
        className="language-python"
        code="let replaced = 99; # suffix"
        isStreaming={true}
      />,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(3);
    unmount();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(highlightSpy).toHaveBeenCalledTimes(3);

    // 省略 isStreaming（默认 false）+ 未注册语言保持同步纯文本回落
    render(
      <MessageCodeBlock
        className="language-unknown-lang"
        code="plain fallback"
      />,
    );
    expect(screen.getByText("plain fallback")).toBeInTheDocument();
    expect(highlightSpy).toHaveBeenCalledTimes(3);
  });

  it("省略 isStreaming 时默认按非流式同步高亮，16ms 内更新代码立即再次调用 hljs.highlight", () => {
    vi.useFakeTimers();
    const highlightSpy = vi.spyOn(hljsCore, "highlight");

    const { rerender } = render(
      <MessageCodeBlock className="language-ts" code="const a = 1;" />,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(16);
    });
    rerender(
      <MessageCodeBlock className="language-ts" code="const a = 1;2;" />,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(2);
  });

  it("当帧首拍 useLayoutEffect 快照锁定非前缀替换与语言切换不闪烁旧基线", () => {
    vi.useFakeTimers();

    // 1) 非前缀替换：首拍 textContent 即为新代码，不闪现旧代码
    const replaceSnapshots: LayoutCodeSnapshot[] = [];
    const replaceView = render(
      <CodeBlockLayoutCapture
        className="language-ts"
        code="const x = 1;"
        isStreaming={true}
        snapshots={replaceSnapshots}
      />,
    );
    const beforeReplaceCount = replaceSnapshots.length;
    expect(
      replaceView.container.querySelector("pre code")?.innerHTML,
    ).toContain('<span class="hljs-');

    act(() => {
      vi.advanceTimersByTime(16);
    });
    replaceView.rerender(
      <CodeBlockLayoutCapture
        className="language-ts"
        code="let y = 2;"
        isStreaming={true}
        snapshots={replaceSnapshots}
      />,
    );

    const replaceFirstPaint = replaceSnapshots[beforeReplaceCount];
    expect(replaceFirstPaint).toBeDefined();
    expect(replaceFirstPaint?.textContent).toBe("let y = 2;");
    expect(replaceFirstPaint?.textContent).not.toContain("const x = 1;");
    replaceView.unmount();

    // 2) 语言切换：首拍 innerHTML 不含旧语言的 <span class="hljs- 标记
    const langSnapshots: LayoutCodeSnapshot[] = [];
    const langView = render(
      <CodeBlockLayoutCapture
        className="language-ts"
        code="const x = 1;"
        isStreaming={true}
        snapshots={langSnapshots}
      />,
    );
    const beforeLangSwitchCount = langSnapshots.length;
    expect(langView.container.querySelector("pre code")?.innerHTML).toContain(
      '<span class="hljs-',
    );

    act(() => {
      vi.advanceTimersByTime(16);
    });
    langView.rerender(
      <CodeBlockLayoutCapture
        className="language-unknown-lang"
        code="const x = 1;"
        isStreaming={true}
        snapshots={langSnapshots}
      />,
    );

    const langSwitchFirstPaint = langSnapshots[beforeLangSwitchCount];
    expect(langSwitchFirstPaint).toBeDefined();
    expect(langSwitchFirstPaint?.textContent).toBe("const x = 1;");
    expect(langSwitchFirstPaint?.hasHljsSpan).toBe(false);
    expect(langSwitchFirstPaint?.innerHTML).not.toContain('<span class="hljs-');
  });
});

describe("A8: candidatePaths 引用稳定与 useWorkspaceFileExistence 流式去抖", () => {
  it("AgentMarkdown 仅增长非路径文本时 candidatePaths 引用保持一致，并向 hook 传递正确的 debounceMs", () => {
    const links = createSessionFileLinks();
    const { rerender } = render(
      <AgentMarkdown isStreaming={true} sessionFileLinks={links}>
        {"请查看 `src/app.ts` 文件"}
      </AgentMarkdown>,
    );

    const firstCall = useWorkspaceFileExistenceSpy.mock.calls[0];
    expect(firstCall?.[1]).toEqual(["src/app.ts"]);
    expect(firstCall?.[2]).toBe(300);

    rerender(
      <AgentMarkdown isStreaming={true} sessionFileLinks={links}>
        {"请查看 `src/app.ts` 文件的详细实现"}
      </AgentMarkdown>,
    );

    const secondCalls = useWorkspaceFileExistenceSpy.mock.calls;
    const secondCall = secondCalls[secondCalls.length - 1];
    expect(secondCall?.[1]).toBe(firstCall?.[1]);
    expect(secondCall?.[2]).toBe(300);

    // 结束流式时 debounceMs 切回 0，省略 isStreaming 也传 0
    rerender(
      <AgentMarkdown isStreaming={false} sessionFileLinks={links}>
        {"请查看 `src/app.ts` 文件的详细实现"}
      </AgentMarkdown>,
    );
    const endedCalls = useWorkspaceFileExistenceSpy.mock.calls;
    expect(endedCalls[endedCalls.length - 1]?.[2]).toBe(0);

    rerender(
      <AgentMarkdown sessionFileLinks={links}>
        {"请查看 `src/app.ts` 文件的详细实现"}
      </AgentMarkdown>,
    );
    const defaultCalls = useWorkspaceFileExistenceSpy.mock.calls;
    expect(defaultCalls[defaultCalls.length - 1]?.[2]).toBe(0);
  });

  it("useWorkspaceFileExistence 省略 debounceMs 立即探测，debounceMs=300 去抖半成品路径，缓存路径仍同步返回 true", async () => {
    vi.useFakeTimers();
    statMock.mockImplementation(async ({ filePaths }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: true })),
    }));
    const links = createSessionFileLinks();

    // 1) 先用默认省略 debounceMs=0 立即探测并写入缓存
    const firstHook = renderHook(
      (props: { paths: string[]; debounceMs?: number }) =>
        useWorkspaceFileExistence(links, props.paths, props.debounceMs),
      { initialProps: { paths: ["src/cached.ts"] } },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(statMock).toHaveBeenCalledTimes(1);
    expect(firstHook.result.current("src/cached.ts")).toBe(true);
    firstHook.unmount();
    statMock.mockClear();

    // 2) debounceMs=300 时，已缓存路径仍同步返回 true；未缓存半成品路径在 300ms 内取消旧 timer，只探测最终路径
    const { result, rerender, unmount } = renderHook(
      (props: { paths: string[]; debounceMs?: number }) =>
        useWorkspaceFileExistence(links, props.paths, props.debounceMs),
      {
        initialProps: {
          paths: ["src/cached.ts", "src/a"],
          debounceMs: 300,
        },
      },
    );
    expect(result.current("src/cached.ts")).toBe(true);
    expect(statMock).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(100);
    });
    rerender({ paths: ["src/cached.ts", "src/ap"], debounceMs: 300 });
    act(() => {
      vi.advanceTimersByTime(100);
    });
    rerender({ paths: ["src/cached.ts", "src/app.ts"], debounceMs: 300 });
    expect(statMock).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(statMock).toHaveBeenCalledTimes(1);
    expect(statMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 9,
      filePaths: ["src/app.ts"],
    });
    expect(result.current("src/app.ts")).toBe(true);

    // 3) debounceMs 从 300 切回 0 时取消挂起去抖并立即发起新探测
    rerender({
      paths: ["src/cached.ts", "src/app.ts", "src/end.ts"],
      debounceMs: 300,
    });
    expect(statMock).toHaveBeenCalledTimes(1);
    rerender({
      paths: ["src/cached.ts", "src/app.ts", "src/end.ts"],
      debounceMs: 0,
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(statMock).toHaveBeenCalledTimes(2);
    expect(statMock).toHaveBeenLastCalledWith({
      projectId: 1,
      sessionId: 9,
      filePaths: ["src/end.ts"],
    });

    // 4) 卸载时清理挂起的去抖 timer
    rerender({ paths: ["src/cached.ts", "src/aborted.ts"], debounceMs: 300 });
    expect(statMock).toHaveBeenCalledTimes(2);
    unmount();
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(statMock).toHaveBeenCalledTimes(2);
  });
});
