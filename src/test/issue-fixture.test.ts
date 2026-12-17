import { describe, expect, it } from "vitest";

import {
  isIssueEditorOpen,
  isPreExecutionIssueStage,
} from "../features/issues/issue-detail/issue-detail-mode";
import { toBoardRecord } from "../features/issues/issue-mirror-fields";
import { makeIssueBoardRecord } from "./issue-fixture";

describe("makeIssueBoardRecord", () => {
  it("省略 overrides 时默认携带 source: local 与 backlog 且统一进入只读详情页", () => {
    const record = makeIssueBoardRecord();

    expect(record.source).toBe("local");
    expect(record.status).toBe("backlog");
    expect(isPreExecutionIssueStage(record.status)).toBe(true);
    expect(isPreExecutionIssueStage(toBoardRecord(record).status)).toBe(true);
    expect(
      isIssueEditorOpen({ dialogMode: "edit", readOnlyEditRequested: false }),
    ).toBe(false);
    expect(
      isIssueEditorOpen({ dialogMode: "edit", readOnlyEditRequested: true }),
    ).toBe(true);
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
