import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolCallDetail, ToolCallStatus } from "../agent-stream-types";
import { mergeToolCallDetail } from "./message-stream-tool-detail";
import type { MessageStreamEntry } from "./message-stream-types";
import {
  extractWorklogImagePaths,
  groupMessageStreamBlocks,
} from "./worklog-blocks";

function makeToolEntry(
  id: string,
  detail: ToolCallDetail,
  status: ToolCallStatus = "completed",
): MessageStreamEntry {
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

describe("worklog-blocks WeakMap JSON.parse 缓存", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("流式新增后续条目时复用历史 unknown detail 的 WeakMap 缓存，不重复调用 JSON.parse", () => {
    const parseSpy = vi.spyOn(JSON, "parse");
    const u1 = makeToolEntry("u1", {
      type: "unknown",
      rawInput: JSON.stringify({ file_path: "shots/a.png" }),
      rawOutput: JSON.stringify({ viewed_image_path: "shots/b.webp" }),
    });
    const u2 = makeToolEntry("u2", {
      type: "unknown",
      rawInput: "{not-json",
      rawOutput: JSON.stringify({ imagePath: "shots/c.jpg" }),
    });

    const initialEntries: MessageStreamEntry[] = [u1, u2];
    const firstBlocks = groupMessageStreamBlocks(initialEntries);
    expect(firstBlocks).toHaveLength(1);
    expect(firstBlocks[0]).toMatchObject({
      kind: "worklog_group",
      viewedImagePaths: ["shots/a.png", "shots/b.webp", "shots/c.jpg"],
    });
    const initialParseCount = parseSpy.mock.calls.length;
    expect(initialParseCount).toBe(4);

    // 连续 3 次模拟流式追加后续条目（历史 unknown detail 引用保持不变）
    const streamSteps: MessageStreamEntry[][] = [
      [...initialEntries, makeAssistantEntry("a1", "增量 1")],
      [
        ...initialEntries,
        makeAssistantEntry("a1", "增量 1"),
        makeToolEntry("r1", { type: "read", path: "src/app.ts" }),
      ],
      [
        ...initialEntries,
        makeAssistantEntry("a1", "增量 1"),
        makeToolEntry("r1", { type: "read", path: "src/app.ts" }),
        makeAssistantEntry("a2", "增量 2"),
      ],
    ];

    for (const entries of streamSteps) {
      const blocks = groupMessageStreamBlocks(entries);
      expect(blocks[0]).toMatchObject({
        kind: "worklog_group",
        viewedImagePaths: ["shots/a.png", "shots/b.webp", "shots/c.jpg"],
      });
      expect(extractWorklogImagePaths(entries)).toEqual([
        "shots/a.png",
        "shots/b.webp",
        "shots/c.jpg",
      ]);
    }

    expect(parseSpy).toHaveBeenCalledTimes(initialParseCount);
  });

  it("不同条目引用同一个不可变 detail 对象时命中缓存并保持跨条目全局去重与顺序", () => {
    const parseSpy = vi.spyOn(JSON, "parse");
    const sharedDetail: ToolCallDetail = {
      type: "unknown",
      rawInput: JSON.stringify({
        nested: [
          { path: "src/not-an-image.ts" },
          { path: "imgs/shared.png" },
          { filePath: "imgs/second.png" },
        ],
      }),
      rawOutput: JSON.stringify({
        items: [{ image_path: "imgs/shared.png" }, { path: "imgs/third.svg" }],
      }),
    };

    const entries: MessageStreamEntry[] = [
      makeToolEntry("read-first", { type: "read", path: "imgs/shared.png" }),
      makeToolEntry("call-1", sharedDetail),
      makeToolEntry("call-2", sharedDetail),
    ];

    expect(extractWorklogImagePaths(entries)).toEqual([
      "imgs/shared.png",
      "imgs/second.png",
      "imgs/third.svg",
    ]);
    // sharedDetail 仅解析一次（rawInput + rawOutput 共 2 次），call-2 命中缓存
    expect(parseSpy).toHaveBeenCalledTimes(2);
  });

  it("mergeToolCallDetail 产生新 detail 引用时自动失效缓存并解析新增 rawOutput 图片路径", () => {
    const parseSpy = vi.spyOn(JSON, "parse");
    const initialDetail: Extract<ToolCallDetail, { type: "unknown" }> = {
      type: "unknown",
      rawInput: JSON.stringify({ file_path: "flow/step1.png" }),
      rawOutput: undefined,
    };

    const firstEntries = [makeToolEntry("call-merge", initialDetail)];
    expect(extractWorklogImagePaths(firstEntries)).toEqual(["flow/step1.png"]);
    expect(parseSpy).toHaveBeenCalledTimes(1);

    // 再次调用同一引用，命中缓存
    expect(extractWorklogImagePaths(firstEntries)).toEqual(["flow/step1.png"]);
    expect(parseSpy).toHaveBeenCalledTimes(1);

    // tool_result 到达后通过 mergeToolCallDetail 生成新 detail 引用
    const mergedDetail = mergeToolCallDetail(initialDetail, {
      type: "unknown",
      rawOutput: JSON.stringify({
        result: {
          viewedImagePath: "flow/step2.avif",
          duplicate: { path: "flow/step1.png" },
        },
      }),
    });
    expect(mergedDetail).not.toBe(initialDetail);

    const updatedEntries = [makeToolEntry("call-merge", mergedDetail)];
    expect(extractWorklogImagePaths(updatedEntries)).toEqual([
      "flow/step1.png",
      "flow/step2.avif",
    ]);
    // 新 detail 引用未命中缓存，重新解析其 rawInput + rawOutput
    expect(parseSpy).toHaveBeenCalledTimes(3);

    // 新 detail 引用再次复用时不再重复解析
    expect(extractWorklogImagePaths(updatedEntries)).toEqual([
      "flow/step1.png",
      "flow/step2.avif",
    ]);
    expect(parseSpy).toHaveBeenCalledTimes(3);
  });

  it("非 JSON 畸形字符串与空白/缺失字段安全降级并缓存空结果，不重复抛错或解析", () => {
    const parseSpy = vi.spyOn(JSON, "parse");
    const malformedDetail: ToolCallDetail = {
      type: "unknown",
      rawInput: "{malformed-json",
      rawOutput: "   ",
    };
    const entries = [makeToolEntry("bad-json", malformedDetail)];

    expect(extractWorklogImagePaths(entries)).toEqual([]);
    expect(parseSpy).toHaveBeenCalledTimes(1);

    expect(extractWorklogImagePaths(entries)).toEqual([]);
    expect(parseSpy).toHaveBeenCalledTimes(1);
  });
});
