import { describe, expect, it } from "vitest";

import {
  formatCommitChangeTabLabel,
  getChangeTabLabel,
  getSubagentIdFromWorkspaceTab,
  isSubagentWorkspaceTab,
  toSubagentWorkspaceTab,
  type SessionWorkspaceChangeTab,
} from "./session-workspace-types";

describe("session workspace change tab labels", () => {
  it("formats multi-diff tab label as short hash plus subject", () => {
    expect(formatCommitChangeTabLabel("abcdef1", "feat: open changes")).toBe(
      "abcdef1 feat: open changes",
    );
  });

  it("falls back to short hash when subject is empty", () => {
    expect(formatCommitChangeTabLabel("abcdef1", "   ")).toBe("abcdef1");
  });

  it("inserts the summary tag between short hash and subject", () => {
    expect(
      formatCommitChangeTabLabel("abcdef1", "feat: open changes", "变更摘要"),
    ).toBe("abcdef1 变更摘要 feat: open changes");
    expect(formatCommitChangeTabLabel("abcdef1", "   ", "变更摘要")).toBe(
      "abcdef1 变更摘要",
    );
  });

  it("getChangeTabLabel uses multi label or single file name", () => {
    const multi: SessionWorkspaceChangeTab = {
      mode: "multi",
      label: "abc subject",
      commitHash: "abc",
      multiDiff: { commitHash: "abc", mode: "details", files: [] },
    };
    const single: SessionWorkspaceChangeTab = {
      mode: "file",
      fileName: "a.ts",
      filePath: "src/a.ts",
      change: {
        fileName: "a.ts",
        filePath: "src/a.ts",
        oldPath: null,
        kind: "modified",
        status: "M",
      },
      diff: null,
      isLoading: false,
      errorMessage: null,
    };
    expect(getChangeTabLabel(multi)).toBe("abc subject");
    expect(getChangeTabLabel(single)).toBe("a.ts");
  });
});

describe("subagent workspace tab helpers", () => {
  it("converts and parses subagent workspace tabs", () => {
    const tab = toSubagentWorkspaceTab("sub-42");
    expect(tab).toBe("subagent:sub-42");
    expect(isSubagentWorkspaceTab(tab)).toBe(true);
    expect(getSubagentIdFromWorkspaceTab(tab)).toBe("sub-42");

    expect(isSubagentWorkspaceTab("session")).toBe(false);
    expect(isSubagentWorkspaceTab("terminal:1")).toBe(false);
    expect(isSubagentWorkspaceTab("subagent:")).toBe(false);
    expect(getSubagentIdFromWorkspaceTab("session")).toBeNull();
    expect(getSubagentIdFromWorkspaceTab(null)).toBeNull();
  });
});
