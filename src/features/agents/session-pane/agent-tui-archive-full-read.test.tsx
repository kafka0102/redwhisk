import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { AgentTuiArchiveMarkdownView } from "./agent-tui-archive-markdown-view";
import { resetArchiveReviewScrollStateForTests } from "./archive-review-scroll-state";

const commandMocks = vi.hoisted(() => ({
  readAgentSessionTerminal: vi.fn(),
}));

const mockState = vi.hoisted(() => ({
  windowFocused: true,
}));

vi.mock("../agent-session-commands", () => ({
  readAgentSessionTerminal: commandMocks.readAgentSessionTerminal,
}));

vi.mock("../../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => mockState.windowFocused,
}));

vi.mock("../message-stream/agent-markdown", () => ({
  AgentMarkdown: ({ children }: { children: string }) => (
    <div data-testid="agent-markdown">{children}</div>
  ),
}));

function jsonTimelineLine(
  seq: number,
  item:
    | { type: "user_message"; text: string; messageId: string }
    | { type: "assistant_message"; text: string; messageId: string },
): string {
  return JSON.stringify({
    projectId: 7,
    sessionId: 88,
    seq,
    epoch: "epoch-test",
    event: {
      kind: "timeline",
      item: {
        ...item,
        subagentId: null,
      },
      turnId: null,
      seq,
      timestamp: seq,
    },
  });
}

function buildOver512KbJsonArchive(): {
  fullArchive: string;
  firstPrompt: string;
  lastConclusion: string;
} {
  const firstPrompt = "首轮提问：定位归档 512KB 截断问题";
  const lastConclusion = "末轮结论：全量归档回看已完整渲染";
  const lines = [
    jsonTimelineLine(1, {
      type: "user_message",
      text: firstPrompt,
      messageId: "u-1",
    }),
  ];
  const filler = "中间轮次详情-".repeat(12_000);
  for (let idx = 2; idx <= 8; idx += 1) {
    lines.push(
      jsonTimelineLine(idx, {
        type: "assistant_message",
        text: `第${idx}轮记录：${filler}`,
        messageId: `a-${idx}`,
      }),
    );
  }
  lines.push(
    jsonTimelineLine(9, {
      type: "assistant_message",
      text: lastConclusion,
      messageId: "a-last",
    }),
  );
  const fullArchive = `${lines.join("\n")}\n`;
  expect(new TextEncoder().encode(fullArchive).byteLength).toBeGreaterThan(
    512 * 1024,
  );
  expect(fullArchive.length).toBeGreaterThan(520_000);
  return { fullArchive, firstPrompt, lastConclusion };
}

beforeEach(() => {
  mockState.windowFocused = true;
  commandMocks.readAgentSessionTerminal.mockReset();
});

afterEach(() => {
  resetArchiveReviewScrollStateForTests();
  vi.restoreAllMocks();
});

describe("AgentTuiArchiveMarkdownView 全量归档回看", () => {
  it("调用 readAgentSessionTerminal 时不传入 maxBytes 键", async () => {
    commandMocks.readAgentSessionTerminal.mockResolvedValue({
      sessionId: 88,
      snapshot: "• ## 结论\n\n已完成。\n",
      isActive: false,
      isTruncated: false,
    });

    render(
      <I18nProvider>
        <AgentTuiArchiveMarkdownView projectId={7} sessionId={88} />
      </I18nProvider>,
    );

    expect(await screen.findByText(/已完成/)).toBeInTheDocument();
    await waitFor(() => {
      expect(commandMocks.readAgentSessionTerminal).toHaveBeenCalledTimes(1);
    });
    const callArg = commandMocks.readAgentSessionTerminal.mock.calls[0]?.[0] as
      | Record<string, unknown>
      | undefined;
    expect(callArg).toEqual({ projectId: 7, sessionId: 88 });
    expect(callArg).not.toHaveProperty("maxBytes");
  });

  it("超过 512 KB 的多轮 JSON 归档能同时完整渲染首轮消息与末轮回复", async () => {
    const { fullArchive, firstPrompt, lastConclusion } =
      buildOver512KbJsonArchive();

    commandMocks.readAgentSessionTerminal.mockImplementation(
      async (input: {
        projectId: number;
        sessionId: number;
        maxBytes?: number;
      }) => {
        const snapshot =
          input.maxBytes != null
            ? fullArchive.slice(-input.maxBytes)
            : fullArchive;
        return {
          sessionId: input.sessionId,
          snapshot,
          isActive: false,
          isTruncated: input.maxBytes != null,
        };
      },
    );

    render(
      <I18nProvider>
        <AgentTuiArchiveMarkdownView projectId={7} sessionId={88} />
      </I18nProvider>,
    );

    expect(await screen.findByText(lastConclusion)).toBeInTheDocument();
    expect(screen.getByText(firstPrompt)).toBeInTheDocument();
  });
});
