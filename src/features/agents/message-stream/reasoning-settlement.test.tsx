import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { AgentMessageCards } from "./agent-message-cards";
import { AgentMessageStreamView } from "./agent-message-stream";
import type {
  MessageStreamEntry,
  MessageStreamState,
} from "./message-stream-types";
import {
  hasTrailingActiveReasoning,
  isTrailingActiveReasoningBlock,
} from "./reasoning-state";
import type { StreamRenderBlock } from "./worklog-blocks";

function userEntry(id: string): MessageStreamEntry {
  return {
    id,
    kind: "user_message",
    item: { type: "user_message", text: id, messageId: id },
  };
}

function assistantEntry(
  id: string,
  text: string,
  subagentId?: string,
): MessageStreamEntry {
  return {
    id,
    kind: "assistant_message",
    item: { type: "assistant_message", text, messageId: id, subagentId },
  };
}

function reasoningEntry(
  id: string,
  text: string,
  durationMs?: number,
): MessageStreamEntry {
  return {
    id,
    kind: "reasoning",
    item: { type: "reasoning", text, durationMs },
  };
}

function shellEntry(
  id: string,
  status: "running" | "completed" = "completed",
): MessageStreamEntry {
  return {
    id,
    kind: "tool_call",
    item: {
      type: "tool_call",
      callId: id,
      name: "shell",
      status,
      detail: { type: "shell", command: "echo hi", output: "hi" },
    },
  };
}

function subagentEntry(id: string): MessageStreamEntry {
  return {
    id,
    kind: "tool_call",
    item: {
      type: "tool_call",
      callId: id,
      name: "collab_agent",
      status: "completed",
      detail: {
        type: "collab_agent",
        prompt: "inspect subagent",
        receiverThreadIds: ["thr-1"],
      },
    },
  };
}

function todoEntry(id: string): MessageStreamEntry {
  return {
    id,
    kind: "todo",
    item: {
      type: "todo",
      items: [{ text: "step 1", completed: true }],
    },
  };
}

function errorEntry(id: string, message = "boom"): MessageStreamEntry {
  return {
    id,
    kind: "error",
    item: { type: "error", message },
  };
}

function turnBoundaryEntry(id: string): MessageStreamEntry {
  return {
    id,
    kind: "turn_boundary",
    item: { type: "compaction", status: "completed" },
  };
}

function createStreamState(
  entries: MessageStreamEntry[],
  turnStatus: MessageStreamState["turnStatus"] = "running",
): MessageStreamState {
  return {
    entries,
    turnStatus,
    usage: null,
    pendingPermissions: [],
    mode: null,
    model: null,
    effort: null,
    lastSeq: null,
    lastError: null,
    turnInterrupted: false,
    interruptedStopReason: null,
    subagentInterrupted: false,
    subagents: [],
    isInitialized: true,
    expandedEntryIds: [],
    entryLoadErrors: {},
    unclaimedUserEchoId: null,
  };
}

function expectReasoningCardState(
  summary: HTMLElement,
  expected: "active" | "settled",
  expectedLabel: string,
) {
  expect(summary).toHaveTextContent(expectedLabel);
  expect(summary).toHaveAttribute("data-reasoning-state", expected);
  if (expected === "active") {
    expect(summary).toHaveClass("agents-message__reasoning-summary--active");
    expect(
      summary.querySelector(
        ".agents-message__reasoning-icon--active.lucide-sparkles",
      ),
    ).not.toBeNull();
    expect(
      summary.querySelector(".agents-message__reasoning-icon--settled"),
    ).toBeNull();
  } else {
    expect(summary).not.toHaveClass(
      "agents-message__reasoning-summary--active",
    );
    expect(
      summary.querySelector(
        ".agents-message__reasoning-icon--settled.lucide-check",
      ),
    ).not.toBeNull();
    expect(
      summary.querySelector(".agents-message__reasoning-icon--active"),
    ).toBeNull();
  }
}

afterEach(() => {
  vi.useRealTimers();
});

describe("reasoning-state", () => {
  describe("isTrailingActiveReasoningBlock", () => {
    it("仅当进行中、位于末尾、块类型为 entry 且为无 durationMs 的 reasoning 时返回 true", () => {
      const blocks: StreamRenderBlock[] = [
        { kind: "entry", entry: reasoningEntry("r1", "first") },
        { kind: "entry", entry: reasoningEntry("r2", "trailing") },
      ];
      expect(isTrailingActiveReasoningBlock(blocks, 1, true)).toBe(true);
    });

    it("reasoningInProgress 为 false 时即使末尾是无时长 reasoning 也返回 false", () => {
      const blocks: StreamRenderBlock[] = [
        { kind: "entry", entry: reasoningEntry("r1", "trailing") },
      ];
      expect(isTrailingActiveReasoningBlock(blocks, 0, false)).toBe(false);
    });

    it("blockIndex 非末尾时返回 false", () => {
      const blocks: StreamRenderBlock[] = [
        { kind: "entry", entry: reasoningEntry("r1", "earlier") },
        { kind: "entry", entry: reasoningEntry("r2", "trailing") },
      ];
      expect(isTrailingActiveReasoningBlock(blocks, 0, true)).toBe(false);
    });

    it("末尾块为 worklog_group 或 subagent_group 时返回 false", () => {
      const worklogBlocks: StreamRenderBlock[] = [
        {
          kind: "worklog_group",
          id: "wg-1",
          entries: [shellEntry("s1"), shellEntry("s2")],
          viewedImagePaths: [],
        },
      ];
      const subagentBlocks: StreamRenderBlock[] = [
        {
          kind: "subagent_group",
          id: "sg-1",
          entries: [subagentEntry("sub-1")],
        },
      ];
      expect(isTrailingActiveReasoningBlock(worklogBlocks, 0, true)).toBe(
        false,
      );
      expect(isTrailingActiveReasoningBlock(subagentBlocks, 0, true)).toBe(
        false,
      );
    });

    it("末尾条目为 turn_boundary 或非 reasoning 条目时返回 false", () => {
      const boundaryBlocks: StreamRenderBlock[] = [
        { kind: "entry", entry: turnBoundaryEntry("tb-1") },
      ];
      const messageBlocks: StreamRenderBlock[] = [
        { kind: "entry", entry: assistantEntry("a1", "hello") },
      ];
      expect(isTrailingActiveReasoningBlock(boundaryBlocks, 0, true)).toBe(
        false,
      );
      expect(isTrailingActiveReasoningBlock(messageBlocks, 0, true)).toBe(
        false,
      );
    });

    it("空 blocks 下 blockIndex 为 -1 或 0 时返回 false", () => {
      expect(isTrailingActiveReasoningBlock([], -1, true)).toBe(false);
      expect(isTrailingActiveReasoningBlock([], 0, true)).toBe(false);
    });

    it("entry.kind 为 turn_boundary 但 item.type 为 reasoning 时返回 false", () => {
      const mismatchedBoundary: MessageStreamEntry = {
        id: "tb-reasoning",
        kind: "turn_boundary",
        item: { type: "reasoning", text: "compacted" },
      };
      expect(
        isTrailingActiveReasoningBlock(
          [{ kind: "entry", entry: mismatchedBoundary }],
          0,
          true,
        ),
      ).toBe(false);
    });

    it("entry.kind 为 reasoning 但 item.type 非 reasoning 时返回 false", () => {
      const mismatchedReasoning: MessageStreamEntry = {
        id: "r-mismatch",
        kind: "reasoning",
        item: { type: "assistant_message", text: "not reasoning" },
      };
      expect(
        isTrailingActiveReasoningBlock(
          [{ kind: "entry", entry: mismatchedReasoning }],
          0,
          true,
        ),
      ).toBe(false);
    });

    it("末尾 reasoning 已带 durationMs（包括 0）时返回 false", () => {
      const blocksWithDuration: StreamRenderBlock[] = [
        { kind: "entry", entry: reasoningEntry("r1", "done", 1200) },
      ];
      const blocksWithZeroDuration: StreamRenderBlock[] = [
        { kind: "entry", entry: reasoningEntry("r2", "instant", 0) },
      ];
      expect(isTrailingActiveReasoningBlock(blocksWithDuration, 0, true)).toBe(
        false,
      );
      expect(
        isTrailingActiveReasoningBlock(blocksWithZeroDuration, 0, true),
      ).toBe(false);
    });
  });

  describe("hasTrailingActiveReasoning", () => {
    it("仅当 isTurnActive 为 true、entries 非空且末项为无 durationMs 的 reasoning 时返回 true", () => {
      expect(
        hasTrailingActiveReasoning(
          [userEntry("u1"), reasoningEntry("r1", "thinking")],
          true,
        ),
      ).toBe(true);
    });

    it("isTurnActive 为 false 时返回 false", () => {
      expect(
        hasTrailingActiveReasoning([reasoningEntry("r1", "thinking")], false),
      ).toBe(false);
    });

    it("entries 为空时返回 false", () => {
      expect(hasTrailingActiveReasoning([], true)).toBe(false);
    });

    it("末项非 reasoning 或为 turn_boundary 时返回 false", () => {
      expect(
        hasTrailingActiveReasoning(
          [reasoningEntry("r1", "first"), assistantEntry("a1", "reply")],
          true,
        ),
      ).toBe(false);
      expect(
        hasTrailingActiveReasoning(
          [reasoningEntry("r1", "first"), turnBoundaryEntry("tb-1")],
          true,
        ),
      ).toBe(false);
    });

    it("末项 entry.kind 与 item.type 任一不匹配 reasoning 时返回 false", () => {
      const boundaryWithReasoningItem: MessageStreamEntry = {
        id: "tb-r",
        kind: "turn_boundary",
        item: { type: "reasoning", text: "boundary" },
      };
      const reasoningWithAssistantItem: MessageStreamEntry = {
        id: "r-a",
        kind: "reasoning",
        item: { type: "assistant_message", text: "mismatch" },
      };
      expect(
        hasTrailingActiveReasoning([boundaryWithReasoningItem], true),
      ).toBe(false);
      expect(
        hasTrailingActiveReasoning([reasoningWithAssistantItem], true),
      ).toBe(false);
    });

    it("末项 reasoning 已带 durationMs（包括 0）时返回 false", () => {
      expect(
        hasTrailingActiveReasoning([reasoningEntry("r1", "done", 2400)], true),
      ).toBe(false);
      expect(
        hasTrailingActiveReasoning([reasoningEntry("r2", "instant", 0)], true),
      ).toBe(false);
    });
  });
});

describe("AgentMessageCards reasoning 同轮交替结算与三态展示", () => {
  const interruptCases: Array<{
    name: string;
    interruptEntries: MessageStreamEntry[];
  }> = [
    { name: "单条 tool_call", interruptEntries: [shellEntry("s1")] },
    {
      name: "WorkLog 折叠组（>=2 条普通工具）",
      interruptEntries: [shellEntry("s1"), shellEntry("s2")],
    },
    { name: "Subagent 活动组", interruptEntries: [subagentEntry("sub-1")] },
    {
      name: "assistant_message",
      interruptEntries: [assistantEntry("a1", "正文回复")],
    },
    { name: "todo", interruptEntries: [todoEntry("todo-1")] },
    { name: "error", interruptEntries: [errorEntry("err-1")] },
    {
      name: "下一段新 reasoning",
      interruptEntries: [reasoningEntry("r-next", "新的思考", 1000)],
    },
    { name: "turn_boundary", interruptEntries: [turnBoundaryEntry("tb-1")] },
  ];

  it.each(interruptCases)(
    "前序无时长 reasoning 被 $name 打断后立即结算，仅末位无时长 reasoning 保持活跃",
    ({ interruptEntries }) => {
      const { container } = render(
        <AgentMessageCards
          reasoningInProgress
          sessionFileLinks={undefined}
          entries={[
            reasoningEntry("r1", "第一段思考"),
            ...interruptEntries,
            reasoningEntry("r2", "末位继续思考"),
          ]}
        />,
      );

      const summaries = Array.from(
        container.querySelectorAll<HTMLElement>(
          ".agents-message__reasoning-summary",
        ),
      );
      if (interruptEntries[0]?.kind === "reasoning") {
        expect(summaries).toHaveLength(3);
        expectReasoningCardState(summaries[0]!, "settled", "Thought");
        expectReasoningCardState(summaries[1]!, "settled", "Thought for 1s");
        expectReasoningCardState(summaries[2]!, "active", "Thinking");
      } else {
        expect(summaries).toHaveLength(2);
        expectReasoningCardState(summaries[0]!, "settled", "Thought");
        expectReasoningCardState(summaries[1]!, "active", "Thinking");
      }
    },
  );

  it("末位带 durationMs 即使在末尾且 turnStatus === running 也直接显示结算态与最小 1s 取整", () => {
    const { container } = render(
      <AgentMessageStreamView
        sessionFileLinks={undefined}
        agentType="codex"
        isTurnRunning
        state={createStreamState(
          [
            reasoningEntry("r-three", "three seconds", 3000),
            reasoningEntry("r-subsecond", "quick thought", 400),
          ],
          "running",
        )}
      />,
    );

    const summaries = Array.from(
      container.querySelectorAll<HTMLElement>(
        ".agents-message__reasoning-summary",
      ),
    );
    expect(summaries).toHaveLength(2);
    expectReasoningCardState(summaries[0]!, "settled", "Thought for 3s");
    expectReasoningCardState(summaries[1]!, "settled", "Thought for 1s");
  });

  it("中文 locale 下完整展示正在思考、完成思考与完成思考（带秒数）三态", () => {
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <AgentMessageCards
          reasoningInProgress
          sessionFileLinks={undefined}
          entries={[
            reasoningEntry("r-settled", "先排查配置"),
            reasoningEntry("r-3s", "三秒推理", 3000),
            reasoningEntry("r-subsecond", "亚秒推理", 400),
            reasoningEntry("r-active", "正在深入分析"),
          ]}
        />
      </I18nProvider>,
    );

    const summaries = Array.from(
      container.querySelectorAll<HTMLElement>(
        ".agents-message__reasoning-summary",
      ),
    );
    expect(summaries).toHaveLength(4);
    expectReasoningCardState(summaries[0]!, "settled", "完成思考");
    expectReasoningCardState(summaries[1]!, "settled", "完成思考（3 秒）");
    expectReasoningCardState(summaries[2]!, "settled", "完成思考（1 秒）");
    expectReasoningCardState(summaries[3]!, "active", "正在思考…");
  });

  it("轮次结束时末位无时长思考卡立即结算，且新轮次运行时历史思考卡不倒退", () => {
    const firstTurnReasoning = reasoningEntry("r-turn-1", "首轮思考");
    const { container, rerender } = render(
      <AgentMessageStreamView
        sessionFileLinks={undefined}
        agentType="codex"
        isTurnRunning
        state={createStreamState([firstTurnReasoning], "running")}
      />,
    );

    let summaries = Array.from(
      container.querySelectorAll<HTMLElement>(
        ".agents-message__reasoning-summary",
      ),
    );
    expect(summaries).toHaveLength(1);
    expectReasoningCardState(summaries[0]!, "active", "Thinking");

    rerender(
      <AgentMessageStreamView
        sessionFileLinks={undefined}
        agentType="codex"
        isTurnRunning={false}
        state={createStreamState([firstTurnReasoning], "idle")}
      />,
    );

    summaries = Array.from(
      container.querySelectorAll<HTMLElement>(
        ".agents-message__reasoning-summary",
      ),
    );
    expectReasoningCardState(summaries[0]!, "settled", "Thought");

    rerender(
      <AgentMessageStreamView
        sessionFileLinks={undefined}
        agentType="codex"
        isTurnRunning
        state={createStreamState(
          [firstTurnReasoning, userEntry("u-turn-2")],
          "running",
        )}
      />,
    );

    summaries = Array.from(
      container.querySelectorAll<HTMLElement>(
        ".agents-message__reasoning-summary",
      ),
    );
    expect(summaries).toHaveLength(1);
    expectReasoningCardState(summaries[0]!, "settled", "Thought");
  });

  it("省略 reasoningInProgress 时默认为 false，末尾无时长思考卡直接显示结算态", () => {
    const { container } = render(
      <AgentMessageCards
        sessionFileLinks={undefined}
        entries={[reasoningEntry("r-default", "省略进行中参数")]}
      />,
    );

    const summary = container.querySelector<HTMLElement>(
      ".agents-message__reasoning-summary",
    );
    expect(summary).not.toBeNull();
    expectReasoningCardState(summary!, "settled", "Thought");
  });

  it("流式增量追加后续条目时，复用同一引用的前序思考卡能穿透 memo 立即结算", () => {
    const r1 = reasoningEntry("r1", "第一段思考");
    const s1 = shellEntry("s1");
    const r2 = reasoningEntry("r2", "第二段思考");

    const { container, rerender } = render(
      <AgentMessageCards
        reasoningInProgress
        sessionFileLinks={undefined}
        entries={[r1]}
      />,
    );
    let summaries = Array.from(
      container.querySelectorAll<HTMLElement>(
        ".agents-message__reasoning-summary",
      ),
    );
    expect(summaries).toHaveLength(1);
    expectReasoningCardState(summaries[0]!, "active", "Thinking");

    rerender(
      <AgentMessageCards
        reasoningInProgress
        sessionFileLinks={undefined}
        entries={[r1, s1]}
      />,
    );
    summaries = Array.from(
      container.querySelectorAll<HTMLElement>(
        ".agents-message__reasoning-summary",
      ),
    );
    expect(summaries).toHaveLength(1);
    expectReasoningCardState(summaries[0]!, "settled", "Thought");

    rerender(
      <AgentMessageCards
        reasoningInProgress
        sessionFileLinks={undefined}
        entries={[r1, s1, r2]}
      />,
    );
    summaries = Array.from(
      container.querySelectorAll<HTMLElement>(
        ".agents-message__reasoning-summary",
      ),
    );
    expect(summaries).toHaveLength(2);
    expectReasoningCardState(summaries[0]!, "settled", "Thought");
    expectReasoningCardState(summaries[1]!, "active", "Thinking");
  });
});

describe("AgentMessageStreamView 底部运行指示行复合布尔门控去重", () => {
  it("非 Claude + 末尾活跃无时长思考卡 + 未停滞时不重复渲染底部运行指示行，停滞 5 分钟后恢复提示", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-28T16:01:50Z"));

    const { container } = render(
      <AgentMessageStreamView
        sessionFileLinks={undefined}
        agentType="codex"
        isTurnRunning
        state={createStreamState(
          [userEntry("u1"), reasoningEntry("r1", "分析问题中")],
          "running",
        )}
      />,
    );

    const summary = container.querySelector<HTMLElement>(
      ".agents-message__reasoning-summary",
    );
    expect(summary).not.toBeNull();
    expectReasoningCardState(summary!, "active", "Thinking");
    expect(
      container.querySelector(".agents-message-stream__running"),
    ).toBeNull();
    expect(screen.queryByText("Thinking...")).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(5 * 60 * 1000);
    });

    const runningBar = container.querySelector(
      ".agents-message-stream__running",
    );
    expect(runningBar).not.toBeNull();
    expect(screen.getByText("No new output for 5 minutes")).toBeInTheDocument();
  });

  it.each<{
    name: string;
    entries: MessageStreamEntry[];
  }>([
    {
      name: "末尾为已带 durationMs 的思考卡",
      entries: [userEntry("u1"), reasoningEntry("r1", "完成思考", 2000)],
    },
    {
      name: "末尾为工具卡",
      entries: [userEntry("u1"), shellEntry("s1", "running")],
    },
    {
      name: "末尾为正文消息",
      entries: [userEntry("u1"), assistantEntry("a1", "先汇报一下进展")],
    },
  ])(
    "非 Claude 运行中且 $name 时正常显示底部 Thinking... 指示行",
    ({ entries }) => {
      const { container } = render(
        <AgentMessageStreamView
          sessionFileLinks={undefined}
          agentType="codex"
          isTurnRunning
          state={createStreamState(entries, "running")}
        />,
      );

      expect(
        container.querySelector(".agents-message-stream__running"),
      ).not.toBeNull();
      expect(screen.getByText("Thinking...")).toBeInTheDocument();
    },
  );

  it("Claude 仅含 user_message 且运行中时显示底部 Thinking...，产出 assistant_message 后隐藏", () => {
    const { container, rerender } = render(
      <AgentMessageStreamView
        sessionFileLinks={undefined}
        agentType="claude"
        isTurnRunning
        state={createStreamState([userEntry("u1")], "running")}
      />,
    );

    expect(
      container.querySelector(".agents-message-stream__running"),
    ).not.toBeNull();
    expect(screen.getByText("Thinking...")).toBeInTheDocument();

    rerender(
      <AgentMessageStreamView
        sessionFileLinks={undefined}
        agentType="claude"
        isTurnRunning
        state={createStreamState(
          [userEntry("u1"), assistantEntry("a1", "Claude 正在流式输出")],
          "running",
        )}
      />,
    );

    expect(
      container.querySelector(".agents-message-stream__running"),
    ).toBeNull();
    expect(screen.queryByText("Thinking...")).not.toBeInTheDocument();
  });

  it("轮次非运行且省略 isTurnRunning 时末尾工具与思考卡均不显示底部运行指示行", () => {
    const { container } = render(
      <AgentMessageStreamView
        sessionFileLinks={undefined}
        agentType="codex"
        state={createStreamState(
          [userEntry("u1"), reasoningEntry("r1", "已结束"), shellEntry("s1")],
          "idle",
        )}
      />,
    );

    const summary = container.querySelector<HTMLElement>(
      ".agents-message__reasoning-summary",
    );
    expect(summary).not.toBeNull();
    expectReasoningCardState(summary!, "settled", "Thought");
    expect(
      container.querySelector(".agents-message-stream__running"),
    ).toBeNull();
  });

  it("省略 isTurnRunning 但 turnStatus 为 running 且末尾为活跃思考卡时隐藏底部重复行", () => {
    const { container } = render(
      <AgentMessageStreamView
        sessionFileLinks={undefined}
        agentType="codex"
        state={createStreamState(
          [userEntry("u1"), reasoningEntry("r1", "仅靠 turnStatus 运行")],
          "running",
        )}
      />,
    );

    const summary = container.querySelector<HTMLElement>(
      ".agents-message__reasoning-summary",
    );
    expect(summary).not.toBeNull();
    expectReasoningCardState(summary!, "active", "Thinking");
    expect(
      container.querySelector(".agents-message-stream__running"),
    ).toBeNull();
  });
});

function readBraceBlock(css: string, selector: string): string {
  const start = css.indexOf(selector);
  expect(start).toBeGreaterThan(-1);
  const open = css.indexOf("{", start);
  expect(open).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    if (css[i] === "}") depth -= 1;
    if (depth === 0) {
      return css.slice(open + 1, i);
    }
  }
  throw new Error(`Unclosed brace block for ${selector}`);
}

describe("message-stream.css 思考态动画与 reduced-motion 降级", () => {
  it("活跃图标使用 thinking-pulse 动画并在 prefers-reduced-motion 下关闭", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/shared/styles/message-stream.css"),
      "utf8",
    );

    const activeIconRule = readBraceBlock(
      css,
      "\n.agents-message__reasoning-icon--active",
    );
    expect(activeIconRule).toMatch(
      /animation:\s*agents-message-thinking-pulse/,
    );

    const reducedBlock = readBraceBlock(
      css,
      "@media (prefers-reduced-motion: reduce)",
    );
    expect(reducedBlock).toContain(".agents-message__reasoning-icon--active");
    expect(reducedBlock).toMatch(/animation:\s*none/);
  });
});
