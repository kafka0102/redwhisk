import { describe, expect, it } from "vitest";

import { isDirectEditableBacklog } from "../features/issues/issue-detail/issue-detail-mode";
import { toBoardRecord } from "../features/issues/issue-mirror-fields";
import { makeIssueBoardRecord } from "./issue-fixture";

describe("makeIssueBoardRecord", () => {
  it("省略 overrides 时默认携带 source: local 与 backlog 且可直接进入编辑态", () => {
    const record = makeIssueBoardRecord();

    expect(record.source).toBe("local");
    expect(record.status).toBe("backlog");
    expect(isDirectEditableBacklog(record)).toBe(true);
    expect(isDirectEditableBacklog(toBoardRecord(record))).toBe(true);
  });

  it("支持按需覆盖字段（如 remote 来源或其它状态）", () => {
    const remoteReview = makeIssueBoardRecord({
      id: 205,
      source: "remote",
      provider: "github",
      externalNumber: 99,
      status: "review",
      title: "远程评审 Issue",
    });

    expect(remoteReview.id).toBe(205);
    expect(remoteReview.source).toBe("remote");
    expect(remoteReview.provider).toBe("github");
    expect(remoteReview.externalNumber).toBe(99);
    expect(remoteReview.status).toBe("review");
    expect(remoteReview.title).toBe("远程评审 Issue");
  });
});
