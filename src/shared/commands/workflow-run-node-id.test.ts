import { describe, expect, it } from "vitest";

import {
  formatWorkflowNodeRunTag,
  parseDirectiveRoundFromWorkflowNodeId,
  parseWorkflowRunId,
} from "./workflow-run-node-id";

describe("workflow-run-node-id", () => {
  it("formatWorkflowNodeRunTag 生成规范的 node 编码并可由 parseWorkflowRunId 反解 runId", () => {
    const tag = formatWorkflowNodeRunTag(42, "nd-dev", 2);
    expect(tag).toBe("run:42:node:nd-dev:attempt:2");
    expect(parseWorkflowRunId(tag)).toBe(42);
  });

  it("parseWorkflowRunId 兼容 directive 编码并拒绝空值与非法前缀", () => {
    expect(parseWorkflowRunId("run:7:directive:3:round:1")).toBe(7);
    expect(parseWorkflowRunId(null)).toBeNull();
    expect(parseWorkflowRunId("")).toBeNull();
    expect(parseWorkflowRunId("run:abc:node:n1:attempt:1")).toBeNull();
    expect(parseWorkflowRunId("node:n1:attempt:1")).toBeNull();
  });

  it("parseDirectiveRoundFromWorkflowNodeId 仅接受 directive 格式并拒绝 member 等漂移格式", () => {
    expect(
      parseDirectiveRoundFromWorkflowNodeId("run:12:directive:5:round:3"),
    ).toBe(3);
    expect(
      parseDirectiveRoundFromWorkflowNodeId("run:1:directive:2:round:0"),
    ).toBe(0);
    for (const invalid of [
      null,
      "",
      "run:12:member:5:round:3",
      "run:12:node:n1:attempt:1",
      "run:abc:directive:5:round:3",
      "run:12:directive:5:round:abc",
      "run:12:directive:5:round:3:extra",
    ]) {
      expect(parseDirectiveRoundFromWorkflowNodeId(invalid)).toBeNull();
    }
  });
});
