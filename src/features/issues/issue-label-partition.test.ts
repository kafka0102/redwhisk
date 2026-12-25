import { describe, expect, it, vi } from "vitest";

import { makeIssueBoardRecord } from "../../test/issue-fixture";
import type { IssueLabelRecord, IssueRecord } from "./issue-commands";
import {
  issueHasVisibleLabels,
  partitionIssueLabels,
} from "./issue-label-partition";

function makeProjectLabel(
  id: number,
  name: string,
  color = "#2563eb",
): IssueLabelRecord {
  return {
    id,
    projectId: 1,
    name,
    scope: "project",
    color,
    workflowSkill: null,
    workflowIds: [],
    skillIds: [],
  };
}

describe("partitionIssueLabels", () => {
  it("同 issue 重复调用返回严格同一对象与数组引用", () => {
    const issue = makeIssueBoardRecord({
      id: 10,
      source: "remote",
      provider: "github",
      externalNumber: 10,
      labels: [makeProjectLabel(1, "bug")],
      remoteLabels: ["bug", "urgent"],
    });

    const first = partitionIssueLabels(issue);
    const second = partitionIssueLabels(issue);

    expect(second).toBe(first);
    expect(second.projectLabels).toBe(first.projectLabels);
    expect(second.remoteLabels).toBe(first.remoteLabels);
    expect(second.remoteLabels).toEqual(["urgent"]);
  });

  it("issue.labels 缺省时返回跨 issue 稳定的空数组引用", () => {
    const firstIssue = {
      ...makeIssueBoardRecord({
        id: 11,
        source: "local",
        remoteLabels: [],
      }),
      labels: undefined,
    } as unknown as IssueRecord;
    const secondIssue = {
      ...makeIssueBoardRecord({
        id: 12,
        source: "local",
        remoteLabels: [],
      }),
      labels: undefined,
    } as unknown as IssueRecord;

    const first = partitionIssueLabels(firstIssue);
    const second = partitionIssueLabels(secondIssue);

    expect(first.projectLabels).toEqual([]);
    expect(first.projectLabels).toBe(second.projectLabels);
    expect(first.remoteLabels).toEqual([]);
    expect(first.remoteLabels).toBe(second.remoteLabels);
  });

  it("source !== remote 时忽略 remoteLabels 并返回稳定空数组", () => {
    const firstIssue = makeIssueBoardRecord({
      id: 13,
      source: "local",
      labels: [],
      remoteLabels: ["urgent", "triage"],
    });
    const secondIssue = makeIssueBoardRecord({
      id: 14,
      source: "local",
      labels: [],
      remoteLabels: ["other"],
    });

    const first = partitionIssueLabels(firstIssue);
    const second = partitionIssueLabels(secondIssue);

    expect(first.remoteLabels).toEqual([]);
    expect(first.remoteLabels).toBe(second.remoteLabels);
  });

  it("source === remote 且 remoteLabels 为空时返回稳定空数组", () => {
    const emptyRemoteLabels: string[] = [];
    const filterSpy = vi.spyOn(emptyRemoteLabels, "filter");
    const firstIssue = makeIssueBoardRecord({
      id: 15,
      source: "remote",
      provider: "github",
      externalNumber: 15,
      labels: [],
      remoteLabels: emptyRemoteLabels,
    });
    const secondIssue = makeIssueBoardRecord({
      id: 16,
      source: "remote",
      provider: "github",
      externalNumber: 16,
      labels: [],
      remoteLabels: [],
    });

    const first = partitionIssueLabels(firstIssue);
    const second = partitionIssueLabels(secondIssue);

    expect(filterSpy).not.toHaveBeenCalled();
    expect(first.remoteLabels).toEqual([]);
    expect(first.remoteLabels).toBe(second.remoteLabels);
  });

  it("远端标签全部被项目标签去重（含大小写不敏感）时返回稳定空数组", () => {
    const firstIssue = makeIssueBoardRecord({
      id: 17,
      source: "remote",
      provider: "github",
      externalNumber: 17,
      labels: [makeProjectLabel(1, "bug"), makeProjectLabel(2, "Frontend")],
      remoteLabels: ["BUG", "frontend"],
    });
    const secondIssue = makeIssueBoardRecord({
      id: 18,
      source: "local",
      labels: [],
      remoteLabels: [],
    });

    const first = partitionIssueLabels(firstIssue);
    const second = partitionIssueLabels(secondIssue);

    expect(first.remoteLabels).toEqual([]);
    expect(first.remoteLabels).toBe(second.remoteLabels);
  });

  it("无去重时直接复用原 remoteLabels 数组引用（含浅拷贝 issue）", () => {
    const remoteLabels = ["urgent", "triage"];
    const issue = makeIssueBoardRecord({
      id: 19,
      source: "remote",
      provider: "github",
      externalNumber: 19,
      labels: [makeProjectLabel(1, "bug")],
      remoteLabels,
    });
    const shallowCopy = { ...issue };

    const first = partitionIssueLabels(issue);
    const second = partitionIssueLabels(shallowCopy);

    expect(first.remoteLabels).toBe(remoteLabels);
    expect(second).not.toBe(first);
    expect(second.remoteLabels).toBe(remoteLabels);
  });

  it("部分去重时返回过滤后数组且同 issue 稳定", () => {
    const remoteLabels = ["BUG", "urgent", "triage"];
    const issue = makeIssueBoardRecord({
      id: 20,
      source: "remote",
      provider: "github",
      externalNumber: 20,
      labels: [makeProjectLabel(1, "bug")],
      remoteLabels,
    });

    const first = partitionIssueLabels(issue);
    const second = partitionIssueLabels(issue);

    expect(first.remoteLabels).toEqual(["urgent", "triage"]);
    expect(first.remoteLabels).not.toBe(remoteLabels);
    expect(second.remoteLabels).toBe(first.remoteLabels);
  });
});

describe("issueHasVisibleLabels", () => {
  it("覆盖全无、仅项目、仅远端、本地忽略远端及远端全重名去重", () => {
    expect(
      issueHasVisibleLabels(
        makeIssueBoardRecord({
          id: 30,
          source: "local",
          labels: [],
          remoteLabels: [],
        }),
      ),
    ).toBe(false);

    expect(
      issueHasVisibleLabels(
        makeIssueBoardRecord({
          id: 31,
          source: "local",
          labels: [],
          remoteLabels: ["ignored"],
        }),
      ),
    ).toBe(false);

    expect(
      issueHasVisibleLabels(
        makeIssueBoardRecord({
          id: 32,
          source: "local",
          labels: [makeProjectLabel(1, "bug")],
          remoteLabels: [],
        }),
      ),
    ).toBe(true);

    expect(
      issueHasVisibleLabels(
        makeIssueBoardRecord({
          id: 33,
          source: "remote",
          provider: "github",
          externalNumber: 33,
          labels: [],
          remoteLabels: ["urgent"],
        }),
      ),
    ).toBe(true);

    expect(
      issueHasVisibleLabels(
        makeIssueBoardRecord({
          id: 34,
          source: "remote",
          provider: "github",
          externalNumber: 34,
          labels: [makeProjectLabel(1, "bug")],
          remoteLabels: ["BUG"],
        }),
      ),
    ).toBe(true);
  });
});
