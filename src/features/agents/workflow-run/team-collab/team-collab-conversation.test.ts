import { describe, expect, it } from "vitest";

import type { AgentMessageAttachment } from "../../../../shared/commands/standalone-agent-session-commands";
import type { MessageStreamEntry } from "../../message-stream/message-stream-types";
import {
  buildTeamCollabConversationTurns,
  parseWorkflowNodeInitialPrompt,
} from "./team-collab-conversation";
import type {
  TeamCollabEmbeddedSteer,
  TeamCollabPendingSteer,
} from "./team-collab-types";

function makeAttachment(
  overrides: Partial<AgentMessageAttachment> = {},
): AgentMessageAttachment {
  return {
    path: "/data/app/agent-attachments/1/shot.png",
    displayName: "shot.png",
    kind: "image",
    ...overrides,
  };
}

function makePendingSteer(
  overrides: Partial<TeamCollabPendingSteer> = {},
): TeamCollabPendingSteer {
  return {
    clientId: "c-1",
    runId: 10,
    nodeId: "n-dev",
    attempt: 1,
    message: "补一下测试",
    targetMemberName: "Coder",
    createdAt: 5000,
    status: "delivering",
    ...overrides,
  };
}

describe("parseWorkflowNodeInitialPrompt", () => {
  it("strips Workflow step instruction while keeping Issue and Description", () => {
    const raw =
      "Issue #567: 优化\n\nDescription:\n描述正文\n\nWorkflow step instruction:\n指令内容";
    expect(parseWorkflowNodeInitialPrompt(raw)).toEqual({
      issuePrompt: "Issue #567: 优化\n\nDescription:\n描述正文",
      reworkReason: null,
      hasSystemSections: true,
    });
  });

  it("keeps Context from previous session in issuePrompt", () => {
    const raw =
      "Issue #567: 优化\n\nDescription:\n描述\n\nContext from previous session:\n前置结论\n\nWorkflow step instruction:\n指令";
    expect(parseWorkflowNodeInitialPrompt(raw)).toEqual({
      issuePrompt:
        "Issue #567: 优化\n\nDescription:\n描述\n\nContext from previous session:\n前置结论",
      reworkReason: null,
      hasSystemSections: true,
    });
  });

  it("extracts Rework / rerun reason and strips Upstream feedback and submit_gate_result footer", () => {
    const raw =
      "Issue #567: 优化\n\nDescription:\n描述\n\nWorkflow step instruction:\n指令\n\nRework / rerun reason:\n请补边界测试\n\nUpstream feedback summary:\n审阅意见\n\nWhen finished, you MUST submit your result via the submit_gate_result...";
    expect(parseWorkflowNodeInitialPrompt(raw)).toEqual({
      issuePrompt: "Issue #567: 优化\n\nDescription:\n描述",
      reworkReason: "请补边界测试",
      hasSystemSections: true,
    });
  });

  it("normalizes blank Rework / rerun reason to null", () => {
    const raw =
      "Issue #567: 优化\n\nRework / rerun reason:\n  \nWhen finished, you MUST submit your result...";
    expect(parseWorkflowNodeInitialPrompt(raw)).toEqual({
      issuePrompt: "Issue #567: 优化",
      reworkReason: null,
      hasSystemSections: true,
    });
  });

  it("treats free messages without system section headers as hasSystemSections = false", () => {
    expect(
      parseWorkflowNodeInitialPrompt("直接发给交互节点的自由消息"),
    ).toEqual({
      issuePrompt: "直接发给交互节点的自由消息",
      reworkReason: null,
      hasSystemSections: false,
    });
  });

  it("returns nulls and hasSystemSections = false for blank input", () => {
    expect(parseWorkflowNodeInitialPrompt("   \n  ")).toEqual({
      issuePrompt: null,
      reworkReason: null,
      hasSystemSections: false,
    });
  });

  it("preserves multi-paragraph Description and handles system-only prompts", () => {
    const multiParagraph =
      "Issue #567: 优化\r\n\r\nDescription:\r\n第一段\r\n\r\n第二段\r\n\r\nWorkflow step instruction:\r\n步骤A\r\n步骤B\r\n\r\nRework / rerun reason:\r\n补充异常路径\r\n与回退测试";
    expect(parseWorkflowNodeInitialPrompt(multiParagraph)).toEqual({
      issuePrompt: "Issue #567: 优化\n\nDescription:\n第一段\n\n第二段",
      reworkReason: "补充异常路径\n与回退测试",
      hasSystemSections: true,
    });

    expect(
      parseWorkflowNodeInitialPrompt("Workflow step instruction:\n仅系统指令"),
    ).toEqual({
      issuePrompt: null,
      reworkReason: null,
      hasSystemSections: true,
    });
  });
});

describe("buildTeamCollabConversationTurns", () => {
  it("emits stripped Issue prompt as initial user turn on first conversation slot and includes reworkReason if present", () => {
    const entries: MessageStreamEntry[] = [
      {
        id: "u-init",
        kind: "user_message",
        item: {
          type: "user_message",
          text: "Issue #567: 优化\n\nDescription:\n描述\n\nWorkflow step instruction:\n步骤\n\nRework / rerun reason:\n首节点返工",
        },
      },
      {
        id: "a-1",
        kind: "assistant_message",
        item: { type: "assistant_message", text: "收到，正在处理" },
      },
    ];

    const result = buildTeamCollabConversationTurns({
      entries,
      isFirstConversationSlot: true,
      nodeType: "agent",
    });

    expect(result.turns).toEqual([
      {
        role: "user",
        id: "u-init",
        text: "Issue #567: 优化\n\nDescription:\n描述",
        timestamp: null,
        isInitialIssuePrompt: true,
        isRework: false,
        receiptStatus: "none",
      },
      {
        role: "user",
        id: "u-init:rework",
        text: "首节点返工",
        timestamp: null,
        isInitialIssuePrompt: false,
        isRework: true,
        receiptStatus: "none",
      },
      {
        role: "agent",
        id: "a-1",
        text: "收到，正在处理",
        segments: ["收到，正在处理"],
        timestamp: null,
        isError: false,
      },
    ]);
    expect(result.liveStatus).toBeNull();
  });

  it("ignores blank initial user_message on first slot and consumes embeddedSteer for free first message", () => {
    const blankRes = buildTeamCollabConversationTurns({
      entries: [
        {
          id: "u-blank",
          kind: "user_message",
          item: { type: "user_message", text: "  \n  " },
        },
      ],
      isFirstConversationSlot: true,
      nodeType: "interactive",
    });
    expect(blankRes.turns).toEqual([]);

    const freeWithSteer = buildTeamCollabConversationTurns({
      entries: [
        {
          id: "u-free",
          kind: "user_message",
          item: { type: "user_message", text: "直接开始讨论" },
        },
      ],
      isFirstConversationSlot: true,
      nodeType: "interactive",
      embeddedSteers: [
        {
          id: "steer-free",
          message: "直接开始讨论",
          deliveredAt: 2222,
        },
      ],
    });
    expect(freeWithSteer.turns).toEqual([
      {
        role: "user",
        id: "u-free",
        text: "直接开始讨论",
        timestamp: 2222,
        isInitialIssuePrompt: true,
        isRework: false,
        receiptStatus: "none",
      },
    ]);

    // 含系统段落的首条 Issue 提示词即使文本与某条 embeddedSteer 相同，也不得误消费该 steer
    const systemPromptDoesNotConsumeSteer = buildTeamCollabConversationTurns({
      entries: [
        {
          id: "u-sys-init",
          kind: "user_message",
          item: {
            type: "user_message",
            text: "Issue #567: 优化\n\nWorkflow step instruction:\n执行",
          },
        },
      ],
      isFirstConversationSlot: true,
      nodeType: "agent",
      embeddedSteers: [
        {
          id: "steer-same-text",
          message: "Issue #567: 优化",
          deliveredAt: 9999,
        },
      ],
    });
    expect(systemPromptDoesNotConsumeSteer.turns).toEqual([
      {
        role: "user",
        id: "u-sys-init",
        text: "Issue #567: 优化",
        timestamp: null,
        isInitialIssuePrompt: true,
        isRework: false,
        receiptStatus: "none",
      },
      {
        role: "user",
        id: "steer-same-text",
        text: "Issue #567: 优化",
        timestamp: 9999,
        isInitialIssuePrompt: false,
        isRework: false,
        receiptStatus: "none",
      },
    ]);
  });

  it("skips duplicate issuePrompt on non-first conversation slot, keeps reworkReason or free direct messages", () => {
    const reworkEntries: MessageStreamEntry[] = [
      {
        id: "u-downstream",
        kind: "user_message",
        item: {
          type: "user_message",
          text: "Issue #567: 优化\n\nDescription:\n描述\n\nWorkflow step instruction:\n指令\n\nRework / rerun reason:\n请补充测试",
        },
      },
      {
        id: "a-1",
        kind: "assistant_message",
        item: { type: "assistant_message", text: "好的，补齐中" },
      },
    ];
    const reworkResult = buildTeamCollabConversationTurns({
      entries: reworkEntries,
      isFirstConversationSlot: false,
      nodeType: "agent",
    });
    expect(reworkResult.turns).toEqual([
      {
        role: "user",
        id: "u-downstream:rework",
        text: "请补充测试",
        timestamp: null,
        isInitialIssuePrompt: false,
        isRework: true,
        receiptStatus: "none",
      },
      {
        role: "agent",
        id: "a-1",
        text: "好的，补齐中",
        segments: ["好的，补齐中"],
        timestamp: null,
        isError: false,
      },
    ]);

    const skippedRes = buildTeamCollabConversationTurns({
      entries: [
        {
          id: "u-downstream-no-rework",
          kind: "user_message",
          item: {
            type: "user_message",
            text: "Issue #567: 优化\n\nWorkflow step instruction:\n复核代码",
          },
        },
        {
          id: "a-review",
          kind: "assistant_message",
          item: { type: "assistant_message", text: "复核完成" },
        },
      ],
      isFirstConversationSlot: false,
      nodeType: "agent",
    });
    expect(skippedRes.turns).toEqual([
      {
        role: "agent",
        id: "a-review",
        text: "复核完成",
        segments: ["复核完成"],
        timestamp: null,
        isError: false,
      },
    ]);

    const freeDownstream = buildTeamCollabConversationTurns({
      entries: [
        {
          id: "u-direct",
          kind: "user_message",
          item: { type: "user_message", text: "下游自由消息" },
        },
      ],
      isFirstConversationSlot: false,
      nodeType: "interactive",
      embeddedSteers: [
        {
          id: "steer-direct",
          message: "下游自由消息",
          deliveredAt: 3333,
        },
      ],
    });
    expect(freeDownstream.turns).toEqual([
      {
        role: "user",
        id: "u-direct",
        text: "下游自由消息",
        timestamp: 3333,
        isInitialIssuePrompt: false,
        isRework: false,
        receiptStatus: "none",
      },
    ]);

    const freeDownstreamNoSteer = buildTeamCollabConversationTurns({
      entries: [
        {
          id: "u-direct-raw",
          kind: "user_message",
          item: { type: "user_message", text: "无插话事件的自由消息" },
        },
      ],
      isFirstConversationSlot: false,
      nodeType: "interactive",
    });
    expect(freeDownstreamNoSteer.turns).toEqual([
      {
        role: "user",
        id: "u-direct-raw",
        text: "无插话事件的自由消息",
        timestamp: null,
        isInitialIssuePrompt: false,
        isRework: false,
        receiptStatus: "none",
      },
    ]);

    const blankDownstream = buildTeamCollabConversationTurns({
      entries: [
        {
          id: "u-downstream-blank",
          kind: "user_message",
          item: { type: "user_message", text: "   \n  " },
        },
      ],
      isFirstConversationSlot: false,
      nodeType: "interactive",
    });
    expect(blankDownstream.turns).toEqual([]);
  });

  it("never puts reasoning or tool_call into turns and prioritizes running tool_call for liveStatus", () => {
    const runningWinsOverSubsequent = buildTeamCollabConversationTurns({
      entries: [
        {
          id: "r-0",
          kind: "reasoning",
          item: { type: "reasoning", text: "先前思考" },
        },
        {
          id: "t-run",
          kind: "tool_call",
          item: {
            type: "tool_call",
            callId: "c1",
            name: "shell",
            detail: { type: "shell", command: "pnpm test" },
            status: "running",
          },
        },
        {
          id: "r-after",
          kind: "reasoning",
          item: { type: "reasoning", text: "后续思考不应抢占运行中工具" },
        },
        {
          id: "t-done-after",
          kind: "tool_call",
          item: {
            type: "tool_call",
            callId: "c2",
            name: "read",
            detail: { type: "read", path: "src/a.ts" },
            status: "completed",
          },
        },
      ],
      isFirstConversationSlot: false,
      nodeType: "agent",
    });
    expect(runningWinsOverSubsequent.turns).toEqual([]);
    expect(runningWinsOverSubsequent.liveStatus).toBe("shell: pnpm test");

    const latestCompletedReasoningWins = buildTeamCollabConversationTurns({
      entries: [
        {
          id: "t-done",
          kind: "tool_call",
          item: {
            type: "tool_call",
            callId: "c3",
            name: "edit",
            detail: { type: "edit", path: "src/b.ts" },
            status: "completed",
          },
        },
        {
          id: "r-final",
          kind: "reasoning",
          item: { type: "reasoning", text: "\n  第一行摘要  \n第二行细节" },
        },
        {
          id: "r-empty",
          kind: "reasoning",
          item: { type: "reasoning", text: "   \n " },
        },
      ],
      isFirstConversationSlot: false,
      nodeType: "agent",
    });
    expect(latestCompletedReasoningWins.turns).toEqual([]);
    expect(latestCompletedReasoningWins.liveStatus).toBe("第一行摘要");
  });

  it("formats all 9 ToolCallDetail variants and empty detail fallbacks", () => {
    const cases: Array<{
      entry: MessageStreamEntry;
      expected: string;
    }> = [
      {
        entry: {
          id: "1",
          kind: "tool_call",
          item: {
            type: "tool_call",
            callId: "1",
            name: "bash",
            detail: { type: "shell", command: "cargo test" },
            status: "completed",
          },
        },
        expected: "bash: cargo test",
      },
      {
        entry: {
          id: "1b",
          kind: "tool_call",
          item: {
            type: "tool_call",
            callId: "1b",
            name: "bash",
            detail: { type: "shell", command: "   " },
            status: "completed",
          },
        },
        expected: "bash",
      },
      {
        entry: {
          id: "2",
          kind: "tool_call",
          item: {
            type: "tool_call",
            callId: "2",
            name: "read",
            detail: { type: "read", path: "src/main.ts" },
            status: "completed",
          },
        },
        expected: "read: src/main.ts",
      },
      {
        entry: {
          id: "3",
          kind: "tool_call",
          item: {
            type: "tool_call",
            callId: "3",
            name: "edit",
            detail: { type: "edit", path: "src/app.ts" },
            status: "completed",
          },
        },
        expected: "edit: src/app.ts",
      },
      {
        entry: {
          id: "4",
          kind: "tool_call",
          item: {
            type: "tool_call",
            callId: "4",
            name: "write",
            detail: { type: "write", path: "src/new.ts" },
            status: "completed",
          },
        },
        expected: "write: src/new.ts",
      },
      {
        entry: {
          id: "5",
          kind: "tool_call",
          item: {
            type: "tool_call",
            callId: "5",
            name: "grep",
            detail: {
              type: "search",
              query: "useUserProfile",
              mode: "content",
              matches: [],
            },
            status: "completed",
          },
        },
        expected: "grep: useUserProfile",
      },
      {
        entry: {
          id: "6",
          kind: "tool_call",
          item: {
            type: "tool_call",
            callId: "6",
            name: "plan",
            detail: { type: "plan", text: "第一步\n第二步" },
            status: "completed",
          },
        },
        expected: "plan: 第一步",
      },
      {
        entry: {
          id: "7",
          kind: "tool_call",
          item: {
            type: "tool_call",
            callId: "7",
            name: "sub_agent",
            detail: { type: "sub_agent", childSessionId: "child-9" },
            status: "completed",
          },
        },
        expected: "sub_agent: child-9",
      },
      {
        entry: {
          id: "7b",
          kind: "tool_call",
          item: {
            type: "tool_call",
            callId: "7b",
            name: "sub_agent",
            detail: { type: "sub_agent" },
            status: "completed",
          },
        },
        expected: "sub_agent",
      },
      {
        entry: {
          id: "8",
          kind: "tool_call",
          item: {
            type: "tool_call",
            callId: "8",
            name: "collab_agent",
            detail: {
              type: "collab_agent",
              prompt: "请协助检查样式",
              receiverThreadIds: ["t1"],
            },
            status: "completed",
          },
        },
        expected: "collab_agent: 请协助检查样式",
      },
      {
        entry: {
          id: "8b",
          kind: "tool_call",
          item: {
            type: "tool_call",
            callId: "8b",
            name: "collab_agent",
            detail: { type: "collab_agent", receiverThreadIds: [] },
            status: "completed",
          },
        },
        expected: "collab_agent",
      },
      {
        entry: {
          id: "9",
          kind: "tool_call",
          item: {
            type: "tool_call",
            callId: "9",
            name: "mcp_tool",
            detail: { type: "unknown" },
            status: "completed",
          },
        },
        expected: "mcp_tool",
      },
    ];

    for (const { entry, expected } of cases) {
      const res = buildTeamCollabConversationTurns({
        entries: [entry],
        isFirstConversationSlot: false,
        nodeType: "agent",
      });
      expect(res.liveStatus).toBe(expected);
      expect(res.turns).toEqual([]);
    }
  });

  it("merges adjacent assistant_message across reasoning/tool_call/ignored entries and splits on user_message or error", () => {
    const entries: MessageStreamEntry[] = [
      {
        id: "u-init",
        kind: "user_message",
        item: {
          type: "user_message",
          text: "Issue #10: 合并\n\nWorkflow step instruction:\n执行",
        },
      },
      {
        id: "a-1",
        kind: "assistant_message",
        item: { type: "assistant_message", text: "  第一段结论  " },
      },
      {
        id: "r-1",
        kind: "reasoning",
        item: { type: "reasoning", text: "中间推理" },
      },
      {
        id: "t-1",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "1",
          name: "read",
          detail: { type: "read", path: "a.ts" },
          status: "completed",
        },
      },
      {
        id: "todo-1",
        kind: "todo",
        item: { type: "todo", items: [] },
      },
      {
        id: "cmp-1",
        kind: "compaction",
        item: { type: "compaction", status: "completed" },
      },
      {
        id: "ros-1",
        kind: "subagent_roster",
        item: {
          type: "subagent_roster",
          subagentId: "s1",
          status: "ended",
        },
      },
      {
        id: "tb-1",
        kind: "turn_boundary",
        item: { type: "reasoning", text: "boundary 伪造思考不得污染" },
      },
      {
        id: "a-empty",
        kind: "assistant_message",
        item: { type: "assistant_message", text: "   \n " },
      },
      {
        id: "a-2",
        kind: "assistant_message",
        item: { type: "assistant_message", text: "第二段结论" },
      },
      {
        id: "err-1",
        kind: "error",
        item: { type: "error", message: "请求超时" },
      },
      {
        id: "a-3",
        kind: "assistant_message",
        item: { type: "assistant_message", text: "错误后重试回复" },
      },
      {
        id: "u-follow",
        kind: "user_message",
        item: { type: "user_message", text: "再检查一下" },
      },
      {
        id: "a-4",
        kind: "assistant_message",
        item: { type: "assistant_message", text: "最终答复" },
      },
    ];

    const res = buildTeamCollabConversationTurns({
      entries,
      isFirstConversationSlot: true,
      nodeType: "agent",
    });

    expect(res.liveStatus).toBe("read: a.ts");
    expect(res.turns).toEqual([
      {
        role: "user",
        id: "u-init",
        text: "Issue #10: 合并",
        timestamp: null,
        isInitialIssuePrompt: true,
        isRework: false,
        receiptStatus: "none",
      },
      {
        role: "agent",
        id: "a-1",
        text: "第一段结论\n\n第二段结论",
        segments: ["第一段结论", "第二段结论"],
        timestamp: null,
        isError: false,
      },
      {
        role: "agent",
        id: "err-1",
        text: "请求超时",
        timestamp: null,
        isError: true,
      },
      {
        role: "agent",
        id: "a-3",
        text: "错误后重试回复",
        segments: ["错误后重试回复"],
        timestamp: null,
        isError: false,
      },
      {
        role: "user",
        id: "u-follow",
        text: "再检查一下",
        timestamp: null,
        isInitialIssuePrompt: false,
        isRework: false,
        receiptStatus: "none",
      },
      {
        role: "agent",
        id: "a-4",
        text: "最终答复",
        segments: ["最终答复"],
        timestamp: null,
        isError: false,
      },
    ]);
  });

  it("deduplicates embeddedSteers (exact and [附件] suffix) and appends unconsumed embeddedSteers and pendingSteers", () => {
    const imgAttachment = makeAttachment();
    const embeddedSteers: TeamCollabEmbeddedSteer[] = [
      {
        id: "steer-exact",
        message: "第一条追问",
        deliveredAt: 2000,
      },
      {
        id: "steer-attach",
        message: "请看这张截图",
        deliveredAt: 3000,
      },
      {
        id: "steer-unmatched",
        message: "尚未写进日志的插话",
        deliveredAt: 4000,
      },
    ];
    const pendingSteers: TeamCollabPendingSteer[] = [
      makePendingSteer({
        clientId: "p-delivering",
        message: "发送中的消息",
        createdAt: 5000,
        status: "delivering",
        attachments: [imgAttachment],
      }),
      makePendingSteer({
        clientId: "p-failed",
        message: "失败的消息",
        createdAt: 6000,
        status: "failed",
        errorMessage: "节点已结束",
        attachments: [
          makeAttachment({
            path: "/data/doc.pdf",
            displayName: "doc.pdf",
            kind: "pdf",
          }),
        ],
      }),
    ];

    const entries: MessageStreamEntry[] = [
      {
        id: "u-init",
        kind: "user_message",
        item: {
          type: "user_message",
          text: "Issue #11: 插话去重\n\nWorkflow step instruction:\n执行",
        },
      },
      {
        id: "u-blank-follow",
        kind: "user_message",
        item: { type: "user_message", text: "   " },
      },
      {
        id: "u-1",
        kind: "user_message",
        item: { type: "user_message", text: "第一条追问" },
      },
      {
        id: "u-2",
        kind: "user_message",
        item: {
          type: "user_message",
          text: "请看这张截图\n[附件] shot.png: /data/app/agent-attachments/1/shot.png",
        },
      },
    ];

    const res = buildTeamCollabConversationTurns({
      entries,
      isFirstConversationSlot: false,
      nodeType: "agent",
      embeddedSteers,
      pendingSteers,
    });

    expect(res.turns).toEqual([
      {
        role: "user",
        id: "u-1",
        text: "第一条追问",
        timestamp: 2000,
        isInitialIssuePrompt: false,
        isRework: false,
        receiptStatus: "none",
      },
      {
        role: "user",
        id: "u-2",
        text: "请看这张截图\n[附件] shot.png: /data/app/agent-attachments/1/shot.png",
        timestamp: 3000,
        isInitialIssuePrompt: false,
        isRework: false,
        receiptStatus: "none",
      },
      {
        role: "user",
        id: "steer-unmatched",
        text: "尚未写进日志的插话",
        timestamp: 4000,
        isInitialIssuePrompt: false,
        isRework: false,
        receiptStatus: "none",
      },
      {
        role: "user",
        id: "pending-steer:p-delivering",
        text: "发送中的消息",
        timestamp: 5000,
        isInitialIssuePrompt: false,
        isRework: false,
        receiptStatus: "delivering",
        errorMessage: undefined,
        attachments: [imgAttachment],
      },
      {
        role: "user",
        id: "pending-steer:p-failed",
        text: "失败的消息",
        timestamp: 6000,
        isInitialIssuePrompt: false,
        isRework: false,
        receiptStatus: "failed",
        errorMessage: "节点已结束",
        attachments: [
          {
            path: "/data/doc.pdf",
            displayName: "doc.pdf",
            kind: "pdf",
          },
        ],
      },
    ]);
  });
});
