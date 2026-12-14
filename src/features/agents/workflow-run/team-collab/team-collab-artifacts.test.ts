import { describe, expect, it } from "vitest";

import { parseWorkflowArtifacts } from "./team-collab-artifacts";

describe("parseWorkflowArtifacts", () => {
  it("非对象、null、数组或非数组 artifacts 返回空结果", () => {
    expect(parseWorkflowArtifacts(null)).toEqual({
      artifacts: [],
      findings: [],
      actionRequired: null,
    });
    expect(parseWorkflowArtifacts("raw")).toEqual({
      artifacts: [],
      findings: [],
      actionRequired: null,
    });
    expect(parseWorkflowArtifacts(["a.ts"])).toEqual({
      artifacts: [],
      findings: [],
      actionRequired: null,
    });
    expect(parseWorkflowArtifacts({ artifacts: "bad" })).toEqual({
      artifacts: [],
      findings: [],
      actionRequired: null,
    });
  });

  it("识别 diff:<path>、GitHub PR、GitLab MR、一般 URL 与文件路径并过滤空串与重复项", () => {
    const parsed = parseWorkflowArtifacts({
      artifacts: [
        "diff:src-tauri/src/a.rs",
        "https://github.com/o/r/pull/45",
        "https://gitlab.com/o/r/-/merge_requests/12",
        "src/app/main.ts",
        "  ",
        "diff:  ",
        123,
        "diff:src-tauri/src/a.rs",
        "https://ci.example.com/builds/99",
        "https://ci.example.com",
      ],
    });

    expect(parsed.artifacts).toEqual([
      {
        kind: "diff",
        target: "src-tauri/src/a.rs",
        label: "a.rs",
        raw: "diff:src-tauri/src/a.rs",
      },
      {
        kind: "pr",
        target: "https://github.com/o/r/pull/45",
        label: "PR #45",
        raw: "https://github.com/o/r/pull/45",
      },
      {
        kind: "pr",
        target: "https://gitlab.com/o/r/-/merge_requests/12",
        label: "MR !12",
        raw: "https://gitlab.com/o/r/-/merge_requests/12",
      },
      {
        kind: "file",
        target: "src/app/main.ts",
        label: "main.ts",
        raw: "src/app/main.ts",
      },
      {
        kind: "pr",
        target: "https://ci.example.com/builds/99",
        label: "ci.example.com/99",
        raw: "https://ci.example.com/builds/99",
      },
      {
        kind: "pr",
        target: "https://ci.example.com",
        label: "ci.example.com",
        raw: "https://ci.example.com",
      },
    ]);
  });

  it("同 target 不同 kind 保留各自条目，Windows 反斜杠路径与纯斜杠路径正确提取文件名", () => {
    const parsed = parseWorkflowArtifacts({
      artifacts: [
        "src\\ui\\panel.tsx",
        "diff:src\\ui\\panel.tsx",
        "src/ui/panel.tsx/",
        "/",
        "https://[invalid-url",
      ],
    });
    expect(parsed.artifacts.map((a) => [a.kind, a.label])).toEqual([
      ["file", "panel.tsx"],
      ["diff", "panel.tsx"],
      ["file", "panel.tsx"],
      ["file", "/"],
      ["pr", "https://[invalid-url"],
    ]);
  });

  it("安全解析 findings（含非法项、非字符串 title、error 等级、默认 severity、空 title 过滤）与 actionRequired", () => {
    const parsed = parseWorkflowArtifacts({
      actionRequired: "  请检查安全边界  ",
      findings: [
        null,
        { severity: "warn", title: "  潜在竞态  ", evidence: "  line 42  " },
        { severity: "error", title: "严重漏洞", evidence: 123 },
        { severity: "unknown", title: "未知等级回退 info", evidence: "   " },
        { severity: "info", title: 999 },
        { severity: "error", title: "   ", evidence: "ignored" },
      ],
    });

    expect(parsed.actionRequired).toBe("请检查安全边界");
    expect(parsed.findings).toEqual([
      { severity: "warn", title: "潜在竞态", evidence: "line 42" },
      { severity: "error", title: "严重漏洞", evidence: null },
      { severity: "info", title: "未知等级回退 info", evidence: null },
    ]);
  });

  it("空白 actionRequired 归一为 null", () => {
    expect(
      parseWorkflowArtifacts({ actionRequired: "   ", findings: "bad" }),
    ).toEqual({
      artifacts: [],
      findings: [],
      actionRequired: null,
    });
  });
});
