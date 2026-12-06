import { describe, expect, it } from "vitest";
import type { ToolCallDetail, ToolCallStatus } from "../agent-stream-types";
import type { MessageStreamEntry } from "./message-stream-types";
import {
  extractWorklogImagePaths,
  groupMessageStreamBlocks,
} from "./worklog-blocks";

function makeToolEntry(
  id: string,
  detail: ToolCallDetail,
  status: ToolCallStatus = "completed",
  turnId?: string | null,
): MessageStreamEntry & { turnId?: string | null } {
  return {
    id,
    kind: "tool_call",
    item: {
      type: "tool_call",
      callId: id,
      name: detail.type,
      detail,
      status,
    },
    ...(turnId !== undefined ? { turnId } : {}),
  };
}

function makeAssistantEntry(id: string, text: string): MessageStreamEntry {
  return {
    id,
    kind: "assistant_message",
    item: {
      type: "assistant_message",
      text,
      messageId: id,
    },
  };
}

function makeTurnBoundary(turnId: string): MessageStreamEntry {
  return {
    id: `turn:${turnId}`,
    kind: "turn_boundary",
    item: { type: "user_message", text: "" },
  };
}

describe("groupMessageStreamBlocks", () => {
  it("groups 2 or more consecutive completed normal tools into worklog_group", () => {
    const entries = [
      makeToolEntry("t1", { type: "read", path: "a.ts" }),
      makeToolEntry("t2", { type: "shell", command: "pnpm test" }),
      makeToolEntry("t3", { type: "edit", path: "b.ts" }),
    ];

    const blocks = groupMessageStreamBlocks(entries);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      kind: "worklog_group",
      id: "worklog-group:t1",
      entries,
      viewedImagePaths: [],
    });
  });

  it("keeps a single normal tool as a standalone entry", () => {
    const t1 = makeToolEntry("t1", { type: "read", path: "a.ts" });
    const msg = makeAssistantEntry("m1", "done");

    const blocks = groupMessageStreamBlocks([t1, msg]);
    expect(blocks).toEqual([
      { kind: "entry", entry: t1 },
      { kind: "entry", entry: msg },
    ]);
  });

  it("keeps trailing running tools visible while grouping completed prefix", () => {
    const t1 = makeToolEntry("t1", { type: "read", path: "a.ts" }, "completed");
    const t2 = makeToolEntry(
      "t2",
      { type: "search", query: "foo", mode: "content", matches: [] },
      "completed",
    );
    const t3 = makeToolEntry(
      "t3",
      { type: "shell", command: "pnpm lint" },
      "running",
    );

    const blocks = groupMessageStreamBlocks([t1, t2, t3]);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({
      kind: "worklog_group",
      entries: [t1, t2],
    });
    expect(blocks[1]).toEqual({ kind: "entry", entry: t3 });
  });

  it("does not group a single completed tool before trailing running tools", () => {
    const t1 = makeToolEntry("t1", { type: "read", path: "a.ts" }, "completed");
    const t2 = makeToolEntry(
      "t2",
      { type: "shell", command: "pnpm lint" },
      "running",
    );
    const t3 = makeToolEntry(
      "t3",
      { type: "shell", command: "pnpm test" },
      "running",
    );

    const blocks = groupMessageStreamBlocks([t1, t2, t3]);
    expect(blocks).toEqual([
      { kind: "entry", entry: t1 },
      { kind: "entry", entry: t2 },
      { kind: "entry", entry: t3 },
    ]);
  });

  it("includes failed and canceled normal tools in worklog_group", () => {
    const t1 = makeToolEntry(
      "t1",
      { type: "shell", command: "cmd1" },
      "failed",
    );
    const t2 = makeToolEntry(
      "t2",
      { type: "shell", command: "cmd2" },
      "canceled",
    );

    const blocks = groupMessageStreamBlocks([t1, t2]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      kind: "worklog_group",
      entries: [t1, t2],
    });
  });

  it("breaks groups on collab_agent, sub_agent, plan, and turnId changes", () => {
    const r1 = makeToolEntry(
      "r1",
      { type: "read", path: "1.ts" },
      "completed",
      "turn-1",
    );
    const r2 = makeToolEntry(
      "r2",
      { type: "read", path: "2.ts" },
      "completed",
      "turn-1",
    );
    const r3 = makeToolEntry(
      "r3",
      { type: "read", path: "3.ts" },
      "completed",
      "turn-2",
    );
    const r4 = makeToolEntry(
      "r4",
      { type: "read", path: "4.ts" },
      "completed",
      "turn-2",
    );
    const plan = makeToolEntry(
      "p1",
      { type: "plan", text: "step 1" },
      "completed",
      "turn-2",
    );
    const collab = makeToolEntry(
      "c1",
      { type: "collab_agent", receiverThreadIds: ["sub-1"] },
      "completed",
    );
    const sub = makeToolEntry(
      "s1",
      { type: "sub_agent", childSessionId: "c1" },
      "completed",
    );
    const r5 = makeToolEntry(
      "r5",
      { type: "write", path: "5.ts" },
      "completed",
    );
    const r6 = makeToolEntry("r6", { type: "edit", path: "6.ts" }, "completed");

    const blocks = groupMessageStreamBlocks([
      r1,
      r2,
      r3,
      r4,
      plan,
      collab,
      sub,
      r5,
      r6,
    ]);

    expect(blocks.map((b) => b.kind)).toEqual([
      "worklog_group",
      "worklog_group",
      "entry",
      "subagent_group",
      "worklog_group",
    ]);
  });

  it("only splits on turnId when both sides have non-empty unequal turnIds", () => {
    const r1 = makeToolEntry(
      "r1",
      { type: "read", path: "1.ts" },
      "completed",
      "turn-1",
    );
    const r2 = makeToolEntry(
      "r2",
      { type: "read", path: "2.ts" },
      "completed",
      null,
    );
    const r3 = makeToolEntry(
      "r3",
      { type: "read", path: "3.ts" },
      "completed",
      "turn-2",
    );
    const r4 = makeToolEntry(
      "r4",
      { type: "read", path: "4.ts" },
      "completed",
      "turn-2",
    );

    const blocks = groupMessageStreamBlocks([r1, r2, r3, r4]);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({
      kind: "worklog_group",
      entries: [r1, r2],
    });
    expect(blocks[1]).toMatchObject({
      kind: "worklog_group",
      entries: [r3, r4],
    });
  });

  it("also breaks groups on turn_boundary entries", () => {
    const r1 = makeToolEntry("r1", { type: "read", path: "1.ts" });
    const r2 = makeToolEntry("r2", { type: "read", path: "2.ts" });
    const boundary = makeTurnBoundary("t2");
    const r3 = makeToolEntry("r3", { type: "read", path: "3.ts" });
    const r4 = makeToolEntry("r4", { type: "read", path: "4.ts" });

    const blocks = groupMessageStreamBlocks([r1, r2, boundary, r3, r4]);
    expect(blocks.map((b) => b.kind)).toEqual([
      "worklog_group",
      "entry",
      "worklog_group",
    ]);
  });
});

describe("extractWorklogImagePaths", () => {
  it("extracts and deduplicates image paths in first-seen order", () => {
    const entries = [
      makeToolEntry("t1", { type: "read", path: "screenshots/home.png" }),
      makeToolEntry("t2", { type: "read", path: "src/index.ts" }),
      makeToolEntry("t3", { type: "write", path: "assets/banner.WEBP" }),
      makeToolEntry("t4", { type: "edit", path: "screenshots/home.png" }),
      makeToolEntry("t5", {
        type: "unknown",
        rawInput: JSON.stringify({ file_path: "mockups/detail.jpg" }),
        rawOutput: JSON.stringify({ viewedImagePath: "mockups/icon.svg" }),
      }),
    ];

    expect(extractWorklogImagePaths(entries)).toEqual([
      "screenshots/home.png",
      "assets/banner.WEBP",
      "mockups/detail.jpg",
      "mockups/icon.svg",
    ]);
  });

  it("supports all supported extensions, JSON path keys, and ignores invalid JSON or unsafe schemes", () => {
    const entries = [
      makeToolEntry("t1", {
        type: "unknown",
        rawInput: "{not-json",
        rawOutput: JSON.stringify({
          nested: [
            { path: "a.jpeg" },
            { filePath: "b.gif?v=1" },
            { image_path: "c.bmp" },
            { imagePath: "d.ico" },
            { viewed_image_path: "e.avif" },
            { path: "javascript:alert(1).png" },
            { otherKey: "ignored.png" },
          ],
        }),
      }),
    ];

    expect(extractWorklogImagePaths(entries)).toEqual([
      "a.jpeg",
      "b.gif?v=1",
      "c.bmp",
      "d.ico",
      "e.avif",
    ]);
  });
});
