import { describe, expect, it } from "vitest";

import type { AgentMessageAttachment } from "../../../shared/commands/standalone-agent-session-commands";
import { jsonArchiveReviewCards } from "../session-pane/agent-tui-archive-path";
import { createEmptyTimelineDraft } from "./message-stream-draft";
import { applyTimelineItemToDraft } from "./message-stream-draft-apply";
import {
  createInitialState,
  messageStreamReducer,
} from "./message-stream-reducer";
import {
  claimsUnclaimedUserEcho,
  normalizeAttachmentSignature,
} from "./user-echo-claim";

const IMG_A: AgentMessageAttachment = {
  path: "/data/app/agent-attachments/1/a.png",
  displayName: "a.png",
  kind: "image",
};

const IMG_B: AgentMessageAttachment = {
  path: "/data/app/agent-attachments/1/b.png",
  displayName: "b.png",
  kind: "image",
};

const PDF_SPEC: AgentMessageAttachment = {
  path: "/data/app/agent-attachments/1/spec.pdf",
  displayName: "spec.pdf",
  kind: "pdf",
};

function timelineJsonLine(item: Record<string, unknown>): string {
  return JSON.stringify({
    event: { type: "timeline", item },
  });
}

describe("user message attachments in message stream state", () => {
  it("normalizes attachment path signatures consistently across slashes and order", () => {
    expect(normalizeAttachmentSignature(undefined)).toBe("");
    expect(normalizeAttachmentSignature([])).toBe("");
    expect(normalizeAttachmentSignature([IMG_B, IMG_A])).toBe(
      normalizeAttachmentSignature([IMG_A, IMG_B]),
    );
    expect(normalizeAttachmentSignature([{ path: " C:\\tmp\\a.png " }])).toBe(
      "C:/tmp/a.png",
    );
    expect(normalizeAttachmentSignature([IMG_A])).not.toBe(
      normalizeAttachmentSignature([IMG_B]),
    );
  });

  it("retains empty-text optimistic user_message when attachments are present", () => {
    const state = messageStreamReducer(createInitialState(), {
      type: "OPTIMISTIC_USER_MESSAGE",
      text: "",
      attachments: [IMG_A],
    });

    expect(state.entries).toHaveLength(1);
    expect(state.entries[0]?.item).toEqual({
      type: "user_message",
      text: "",
      attachments: [IMG_A],
    });
  });

  it("omits empty attachments property on OPTIMISTIC_USER_MESSAGE when none or empty array are passed", () => {
    const state = messageStreamReducer(createInitialState(), {
      type: "OPTIMISTIC_USER_MESSAGE",
      text: "hello",
    });
    const emptyArrState = messageStreamReducer(createInitialState(), {
      type: "OPTIMISTIC_USER_MESSAGE",
      text: "hello",
      attachments: [],
    });

    expect(state.entries).toHaveLength(1);
    expect(state.entries[0]?.item).toEqual({
      type: "user_message",
      text: "hello",
    });
    expect("attachments" in state.entries[0]!.item).toBe(false);
    expect("attachments" in emptyArrState.entries[0]!.item).toBe(false);
  });

  it("keeps empty-text user_message with attachments and drops empty-text with no attachments in draft apply", () => {
    const draft = createEmptyTimelineDraft();

    expect(
      applyTimelineItemToDraft(draft, {
        type: "user_message",
        text: "   ",
      }),
    ).toBe(false);
    expect(
      applyTimelineItemToDraft(draft, {
        type: "user_message",
        text: "",
        attachments: [],
      }),
    ).toBe(false);
    expect(
      applyTimelineItemToDraft(draft, {
        type: "user_message",
        text: "plain text",
      }),
    ).toBe(true);
    expect(
      applyTimelineItemToDraft(draft, {
        type: "user_message",
        text: "",
        attachments: [IMG_A],
      }),
    ).toBe(true);

    expect(draft.entries).toHaveLength(2);
    expect(draft.entries[0]?.item).toEqual({
      type: "user_message",
      text: "plain text",
    });
    expect(draft.entries[1]?.item).toEqual({
      type: "user_message",
      text: "",
      attachments: [IMG_A],
    });
  });

  it("keeps distinct attachment-only messages without messageId, keeps different texts with same attachments, and does not suppress messageId echo", () => {
    const draft = createEmptyTimelineDraft();
    applyTimelineItemToDraft(draft, {
      type: "user_message",
      text: "",
      attachments: [IMG_A],
    });
    applyTimelineItemToDraft(draft, {
      type: "user_message",
      text: "",
      attachments: [IMG_B],
    });
    applyTimelineItemToDraft(draft, {
      type: "user_message",
      text: "",
      attachments: [IMG_B],
    });
    applyTimelineItemToDraft(draft, {
      type: "user_message",
      text: "with caption",
      attachments: [IMG_B],
    });
    applyTimelineItemToDraft(draft, {
      type: "user_message",
      text: "with caption",
      messageId: "m-explicit",
      attachments: [IMG_B],
    });

    expect(draft.entries).toHaveLength(4);
    expect(draft.entries[0]?.item).toEqual({
      type: "user_message",
      text: "",
      attachments: [IMG_A],
    });
    expect(draft.entries[1]?.item).toEqual({
      type: "user_message",
      text: "",
      attachments: [IMG_B],
    });
    expect(draft.entries[2]?.item).toEqual({
      type: "user_message",
      text: "with caption",
      attachments: [IMG_B],
    });
    expect(draft.entries[3]?.id).toBe("m-explicit");
  });

  it("replaces optimistic user_message only when both text and attachment signature match", () => {
    const optimisticState = messageStreamReducer(createInitialState(), {
      type: "OPTIMISTIC_USER_MESSAGE",
      text: "alpha",
      attachments: [IMG_A],
    });

    const mismatchedText = messageStreamReducer(optimisticState, {
      type: "EVENT",
      event: {
        type: "timeline",
        item: {
          type: "user_message",
          text: "beta",
          messageId: "m-text",
          attachments: [IMG_A],
        },
        seq: 1,
        timestamp: 1,
      },
    });
    expect(mismatchedText.entries).toHaveLength(2);

    const mismatchedEcho = messageStreamReducer(optimisticState, {
      type: "EVENT",
      event: {
        type: "timeline",
        item: {
          type: "user_message",
          text: "alpha",
          messageId: "m-other",
          attachments: [IMG_B],
        },
        seq: 1,
        timestamp: 1,
      },
    });
    expect(mismatchedEcho.entries).toHaveLength(2);

    const matchedEcho = messageStreamReducer(optimisticState, {
      type: "EVENT",
      event: {
        type: "timeline",
        item: {
          type: "user_message",
          text: "alpha",
          messageId: "m-same",
          attachments: [IMG_A],
        },
        seq: 1,
        timestamp: 1,
      },
    });
    expect(matchedEcho.entries).toHaveLength(1);
    expect(matchedEcho.entries[0]?.id).toBe("m-same");
    expect(matchedEcho.entries[0]?.item).toEqual({
      type: "user_message",
      text: "alpha",
      messageId: "m-same",
      attachments: [IMG_A],
    });
  });

  it("does not replace optimistic message when only one side carries attachments", () => {
    const optimisticState = messageStreamReducer(createInitialState(), {
      type: "OPTIMISTIC_USER_MESSAGE",
      text: "look",
    });
    const echoWithAttachment = messageStreamReducer(optimisticState, {
      type: "EVENT",
      event: {
        type: "timeline",
        item: {
          type: "user_message",
          text: "look",
          messageId: "m-att",
          attachments: [IMG_A],
        },
        seq: 1,
        timestamp: 1,
      },
    });
    expect(echoWithAttachment.entries).toHaveLength(2);
  });

  it("claims unclaimed user echo only when both text and attachment signature match", () => {
    const echoState = messageStreamReducer(createInitialState(), {
      type: "EVENT",
      event: {
        type: "timeline",
        item: {
          type: "user_message",
          text: "",
          messageId: "echo-a",
          attachments: [IMG_A],
        },
        seq: 1,
        timestamp: 1,
      },
    });

    expect(claimsUnclaimedUserEcho(echoState, "", [IMG_B])).toBe(false);
    expect(claimsUnclaimedUserEcho(echoState, "", undefined)).toBe(false);
    expect(claimsUnclaimedUserEcho(echoState, "diff-text", [IMG_A])).toBe(
      false,
    );
    expect(
      claimsUnclaimedUserEcho(
        { ...echoState, unclaimedUserEchoId: "other-id" },
        "",
        [IMG_A],
      ),
    ).toBe(false);
    expect(claimsUnclaimedUserEcho(echoState, "", [IMG_A])).toBe(true);

    const claimed = messageStreamReducer(echoState, {
      type: "OPTIMISTIC_USER_MESSAGE",
      text: "",
      attachments: [IMG_A],
    });
    expect(claimed.entries).toHaveLength(1);
    expect(claimed.unclaimedUserEchoId).toBeNull();
  });

  it("retains attachment-only and plain-text user_message in PREPEND_HISTORY and drops empty ones", () => {
    const state = messageStreamReducer(createInitialState(), {
      type: "PREPEND_HISTORY",
      items: [
        { type: "user_message", text: "   " },
        { type: "user_message", text: "", attachments: [] },
        { type: "user_message", text: "plain" },
        { type: "user_message", text: "", attachments: [PDF_SPEC] },
      ],
    });

    expect(state.entries).toHaveLength(2);
    expect(state.entries[0]?.item).toEqual({
      type: "user_message",
      text: "plain",
    });
    expect(state.entries[1]?.item).toEqual({
      type: "user_message",
      text: "",
      attachments: [PDF_SPEC],
    });
  });
});

describe("jsonArchiveReviewCards with user_message attachments", () => {
  it("retains attachment-only cards, drops empty cards, and deduplicates only matching signatures", () => {
    const snapshot = [
      timelineJsonLine({ type: "user_message" }),
      timelineJsonLine({ type: "user_message", text: "   " }),
      timelineJsonLine({ type: "user_message", text: "", attachments: [] }),
      timelineJsonLine({
        type: "user_message",
        text: "",
        attachments: [
          { path: "/data/app/a.png", displayName: "a.png", kind: "invalid" },
        ],
      }),
      timelineJsonLine({
        type: "user_message",
        text: "",
        attachments: [IMG_A],
      }),
      timelineJsonLine({
        type: "user_message",
        text: "",
        attachments: [IMG_B],
      }),
      timelineJsonLine({
        type: "user_message",
        text: "",
        attachments: [IMG_B],
      }),
      timelineJsonLine({
        type: "user_message",
        text: "with doc",
        attachments: [PDF_SPEC],
      }),
      timelineJsonLine({
        type: "user_message",
        text: "other caption",
        attachments: [PDF_SPEC],
      }),
    ].join("\n");

    expect(jsonArchiveReviewCards(snapshot)).toEqual([
      { kind: "user", text: "", attachments: [IMG_A] },
      { kind: "user", text: "", attachments: [IMG_B] },
      { kind: "user", text: "with doc", attachments: [PDF_SPEC] },
      { kind: "user", text: "other caption", attachments: [PDF_SPEC] },
    ]);
  });

  it("drops malformed attachment entries while preserving valid ones", () => {
    const snapshot = timelineJsonLine({
      type: "user_message",
      text: "",
      attachments: [
        null,
        123,
        { displayName: "no-path.png", kind: "image" },
        { path: " ", displayName: "bad.png", kind: "image" },
        { path: "/data/app/no-name.pdf", kind: "pdf" },
        { path: "/data/app/blank-name.pdf", displayName: "   ", kind: "pdf" },
        { path: "/data/app/ok.pdf", displayName: "ok.pdf", kind: "pdf" },
      ],
    });

    expect(jsonArchiveReviewCards(snapshot)).toEqual([
      {
        kind: "user",
        text: "",
        attachments: [
          { path: "/data/app/ok.pdf", displayName: "ok.pdf", kind: "pdf" },
        ],
      },
    ]);
  });
});
