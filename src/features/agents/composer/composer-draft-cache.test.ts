import { beforeEach, describe, expect, it } from "vitest";

import {
  MAX_COMPOSER_DRAFT_ENTRIES,
  clearComposerDraft,
  clearComposerDraftCacheForTest,
  deleteComposerDraftText,
  deleteQueuedFollowUp,
  readComposerDraft,
  readQueuedFollowUp,
  writeComposerDraft,
  writeQueuedFollowUp,
  type QueuedFollowUp,
} from "./composer-draft-cache";

function makeQueuedFollowUp(message: string): QueuedFollowUp {
  return {
    message,
    attachments: [],
  };
}

describe("composer-draft-cache", () => {
  beforeEach(() => {
    clearComposerDraftCacheForTest();
  });

  it("写入空字符串直接删除草稿，不保留空串项且不挤占槽位", () => {
    expect(MAX_COMPOSER_DRAFT_ENTRIES).toBe(150);
    writeComposerDraft(1, "draft-1");
    expect(readComposerDraft(1)).toBe("draft-1");

    writeComposerDraft(1, "");
    expect(readComposerDraft(1)).toBe("");

    // 填满 150 个非空草稿时不应因之前的空串项提前淘汰 session 2。
    for (let sessionId = 2; sessionId <= 151; sessionId += 1) {
      writeComposerDraft(sessionId, `draft-${sessionId}`);
    }
    expect(readComposerDraft(2)).toBe("draft-2");
    expect(readComposerDraft(151)).toBe("draft-151");
  });

  it("超过 150 条时淘汰最旧草稿且读取会刷新 LRU 顺序", () => {
    for (let sessionId = 1; sessionId <= 150; sessionId += 1) {
      writeComposerDraft(sessionId, `draft-${sessionId}`);
    }

    // 读取 session 1 将其移至最新位。
    expect(readComposerDraft(1)).toBe("draft-1");

    // 写入第 151 条时应淘汰 session 2，保留 session 1。
    writeComposerDraft(151, "draft-151");

    expect(readComposerDraft(1)).toBe("draft-1");
    expect(readComposerDraft(2)).toBe("");
    expect(readComposerDraft(151)).toBe("draft-151");
  });

  it("保护当前活跃会话与存在排队追问的会话不被淘汰", () => {
    writeComposerDraft(1, "active-draft", 1);
    writeComposerDraft(2, "queued-draft", 1);
    writeQueuedFollowUp(2, makeQueuedFollowUp("pending-follow-up"));

    for (let sessionId = 3; sessionId <= 152; sessionId += 1) {
      writeComposerDraft(sessionId, `draft-${sessionId}`, 1);
    }

    expect(readComposerDraft(1)).toBe("active-draft");
    expect(readComposerDraft(2)).toBe("queued-draft");
    expect(readComposerDraft(3)).toBe("");
    expect(readQueuedFollowUp(2)).toEqual(
      makeQueuedFollowUp("pending-follow-up"),
    );
  });

  it("绝不淘汰 queuedFollowUpCache，即便排队数量超过草稿上限", () => {
    for (let sessionId = 1; sessionId <= 180; sessionId += 1) {
      writeQueuedFollowUp(
        sessionId,
        makeQueuedFollowUp(`follow-up-${sessionId}`),
      );
    }

    for (let sessionId = 1; sessionId <= 180; sessionId += 1) {
      expect(readQueuedFollowUp(sessionId)).toEqual(
        makeQueuedFollowUp(`follow-up-${sessionId}`),
      );
    }

    deleteQueuedFollowUp(1);
    expect(readQueuedFollowUp(1)).toBeUndefined();
    expect(readQueuedFollowUp(180)).toEqual(
      makeQueuedFollowUp("follow-up-180"),
    );
  });

  it("deleteComposerDraftText 仅删文本，clearComposerDraft 同时清除草稿与排队", () => {
    writeComposerDraft(9, "draft-9");
    writeQueuedFollowUp(9, makeQueuedFollowUp("queued-9"));

    deleteComposerDraftText(9);
    expect(readComposerDraft(9)).toBe("");
    expect(readQueuedFollowUp(9)).toEqual(makeQueuedFollowUp("queued-9"));

    writeComposerDraft(9, "draft-9-again");
    clearComposerDraft(9);
    expect(readComposerDraft(9)).toBe("");
    expect(readQueuedFollowUp(9)).toBeUndefined();
  });
});
