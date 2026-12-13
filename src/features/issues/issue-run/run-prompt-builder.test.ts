import { describe, expect, it } from "vitest";

import {
  buildRunPromptPreview,
  ISSUE_DELIVERY_SUMMARY_INSTRUCTION,
} from "./run-prompt-builder";

describe("buildRunPromptPreview", () => {
  it("uses the raw issue description as the final prompt preview", () => {
    const preview = buildRunPromptPreview({
      issue: {
        title: "Prompt preview",
        description: "Make the preview reflect the selected profile.",
        attachments: [],
      },
      profile: {
        promptTemplate: "Focus on {{issue.description}} in {{project.name}}.",
      },
      selectedWorkflowSkill: "bmad-dev-story",
    });

    expect(preview.finalPrompt).toContain(
      "using skill bmad-dev-story for task:",
    );
    expect(preview.finalPrompt).toContain(
      "Make the preview reflect the selected profile.",
    );
  });

  it("always exposes the expected prompt sources in a stable order", () => {
    const preview = buildRunPromptPreview({
      issue: {
        title: "Prompt preview",
        description: "Make the preview reflect the selected profile.",
        attachments: [
          {
            id: 1,
            issueId: 1,
            displayName: "tsconfig.json",
            storedName: "1-tsconfig.json",
            relativePath: ".redwhisk/issues/1/attachments/1-tsconfig.json",
            absolutePath: "/tmp/1-tsconfig.json",
            mimeType: "application/json",
            fileSize: 128,
            kind: "text",
            isPreviewable: true,
            createdAt: 1,
          },
        ],
      },
      profile: {
        promptTemplate: "Template body",
      },
      selectedWorkflowSkill: "bmad-dev-story",
    });

    expect(preview.sources.map((source) => source.id)).toEqual([
      "issue-description",
      "issue-attachments",
      "default-skill",
      "prompt-template",
      "app-instructions",
    ]);
  });

  it("lists saved attachment paths in the final prompt and sources", () => {
    const preview = buildRunPromptPreview({
      issue: {
        title: "Read config",
        description:
          "Read the config.\n\n{{issue-attachment:12}}\n\n{{issue-attachment:13}}",
        attachments: [
          {
            id: 12,
            issueId: 1,
            displayName: "tsconfig.json",
            storedName: "12-tsconfig.json",
            relativePath: ".redwhisk/issues/1/attachments/12-tsconfig.json",
            absolutePath: "/tmp/12-tsconfig.json",
            mimeType: "application/json",
            fileSize: 128,
            kind: "text",
            isPreviewable: true,
            createdAt: 1,
          },
          {
            id: 13,
            issueId: 1,
            displayName: "screenshot.png",
            storedName: "13-screenshot.png",
            relativePath: ".redwhisk/issues/1/attachments/13-screenshot.png",
            absolutePath: "/tmp/13-screenshot.png",
            mimeType: "image/png",
            fileSize: 256,
            kind: "image",
            isPreviewable: true,
            createdAt: 2,
          },
        ],
      },
      profile: {
        promptTemplate: "",
      },
    });

    expect(preview.finalPrompt).toContain("Read the config.");
    expect(preview.finalPrompt).toContain("/tmp/12-tsconfig.json");
    expect(preview.finalPrompt).toContain("/tmp/13-screenshot.png");
    // 非图片：强制先读文件；图片：视觉附件说明，不再强迫 shell 打开。
    expect(preview.finalPrompt).toContain(
      "请先读取这些附件文件，再开始处理当前 issue。",
    );
    expect(preview.finalPrompt).toContain(
      "以上图片已作为视觉附件提供，请直接查看截图内容；无需先当普通文件打开。",
    );
    expect(
      preview.sources.find((source) => source.id === "issue-attachments")
        ?.content,
    ).toContain("/tmp/12-tsconfig.json");
  });

  it("does not force shell-reading when attachments are images only", () => {
    const preview = buildRunPromptPreview({
      issue: {
        title: "Screenshot bug",
        description: "See the garbled terminal output.",
        attachments: [
          {
            id: 13,
            issueId: 1,
            displayName: "screenshot.png",
            storedName: "13-screenshot.png",
            relativePath: ".redwhisk/issues/1/attachments/13-screenshot.png",
            absolutePath: "/tmp/13-screenshot.png",
            mimeType: "image/png",
            fileSize: 256,
            kind: "image",
            isPreviewable: true,
            createdAt: 2,
          },
        ],
      },
      profile: {
        promptTemplate: "",
      },
    });

    expect(preview.finalPrompt).toContain("/tmp/13-screenshot.png");
    expect(preview.finalPrompt).toContain(
      "以上图片已作为视觉附件提供，请直接查看截图内容；无需先当普通文件打开。",
    );
    expect(preview.finalPrompt).not.toContain(
      "请先读取这些附件文件，再开始处理当前 issue。",
    );
  });

  it("strips both bare token lines and image placeholder lines from the description", () => {
    const preview = buildRunPromptPreview({
      issue: {
        title: "With image",
        description:
          "See screenshot.\n\n![screenshot.png]({{issue-attachment:13}})\n\n{{issue-attachment:12}}",
        attachments: [
          {
            id: 12,
            issueId: 1,
            displayName: "tsconfig.json",
            storedName: "12-tsconfig.json",
            relativePath: ".redwhisk/issues/1/attachments/12-tsconfig.json",
            absolutePath: "/tmp/12-tsconfig.json",
            mimeType: "application/json",
            fileSize: 128,
            kind: "text",
            isPreviewable: true,
            createdAt: 1,
          },
          {
            id: 13,
            issueId: 1,
            displayName: "screenshot.png",
            storedName: "13-screenshot.png",
            relativePath: ".redwhisk/issues/1/attachments/13-screenshot.png",
            absolutePath: "/tmp/13-screenshot.png",
            mimeType: "image/png",
            fileSize: 256,
            kind: "image",
            isPreviewable: true,
            createdAt: 2,
          },
        ],
      },
      profile: {
        promptTemplate: "",
      },
    });

    expect(preview.finalPrompt).toContain("See screenshot.");
    // 图片占位符行与裸 token 行都不应出现在最终提示词中。
    expect(preview.finalPrompt).not.toContain("{{issue-attachment:13}}");
    expect(preview.finalPrompt).not.toContain("{{issue-attachment:12}}");
    expect(preview.finalPrompt).not.toContain("![screenshot.png]");
  });

  it("uses a Chinese skill instruction when the issue title or description contains Chinese", () => {
    const preview = buildRunPromptPreview({
      issue: {
        title: "修复 preview",
        description: "Make the preview reflect the selected profile.",
        attachments: [],
      },
      profile: {
        promptTemplate: "",
      },
      selectedWorkflowSkill: "bmad-dev-story",
    });

    expect(preview.finalPrompt).toContain(
      "使用skill bmad-dev-story 执行任务：",
    );
    expect(preview.finalPrompt).toContain(
      "Make the preview reflect the selected profile.",
    );
  });

  it("builds a prompt section for the selected workflow skill", () => {
    const preview = buildRunPromptPreview({
      issue: {
        title: "Prompt preview",
        description: "Make the preview reflect the selected profile.",
        attachments: [],
      },
      profile: {
        promptTemplate: "",
      },
      selectedWorkflowSkill: "skill-a",
    });

    expect(preview.finalPrompt).toContain("using skill skill-a for task:");
    expect(preview.finalPrompt).toContain(
      "Make the preview reflect the selected profile.",
    );
    expect(
      preview.sources.find((source) => source.id === "default-skill")?.content,
    ).toBe("skill-a");
  });

  it("does not inject issue delivery summary instruction into finalPrompt or sources", () => {
    const preview = buildRunPromptPreview({
      issue: {
        title: "Prompt preview",
        description: "Ship the feature.",
        attachments: [],
      },
      profile: {
        promptTemplate: "",
      },
    });

    expect(preview.finalPrompt).toBe("Ship the feature.");
    expect(preview.finalPrompt).not.toContain(
      ISSUE_DELIVERY_SUMMARY_INSTRUCTION,
    );
    expect(
      preview.sources.find((source) => source.id === "app-instructions")
        ?.content,
    ).not.toContain(ISSUE_DELIVERY_SUMMARY_INSTRUCTION);
  });

  it("adds the remote issue address only when a skill is selected", () => {
    const issue = {
      title: "登录页",
      description: "登录页搜索很慢，看一下",
      attachments: [],
    };
    const url = "https://github.com/acme/redwhisk/issues/128";
    const withSkill = buildRunPromptPreview({
      issue,
      profile: { promptTemplate: "" },
      selectedWorkflowSkill: "github-matt-workflow",
      remoteIssueUrl: url,
    });
    const withoutSkill = buildRunPromptPreview({
      issue,
      profile: { promptTemplate: "" },
      selectedWorkflowSkill: "",
      remoteIssueUrl: url,
    });

    expect(withSkill.finalPrompt).toBe(
      [
        "使用skill github-matt-workflow 执行任务：",
        [
          "这条任务对应的远程 Issue：",
          url,
          "所用的 skill 如果不处理远程 Issue，忽略这个地址。如果要创建或更新远程 Issue，只使用这一条，不要另建。",
        ].join("\n"),
        "登录页搜索很慢，看一下",
      ].join("\n\n"),
    );
    expect(withoutSkill.finalPrompt).toBe("登录页搜索很慢，看一下");
    expect(withoutSkill.finalPrompt).not.toContain(url);
  });

  it("does not inject delivery summary instruction when issue description is empty", () => {
    const preview = buildRunPromptPreview({
      issue: {
        title: "Empty body",
        description: "   ",
        attachments: [],
      },
      profile: {
        promptTemplate: "",
      },
    });

    expect(preview.finalPrompt).toBe("");
    expect(preview.finalPrompt).not.toContain("<issue-comment>");
    expect(preview.finalPrompt).not.toContain(
      ISSUE_DELIVERY_SUMMARY_INSTRUCTION,
    );
  });

  it("appends workflowContext header and nodeInstruction in English and Chinese, and handles empty optional fields", () => {
    const enFull = buildRunPromptPreview({
      issue: {
        title: "Fix login",
        description: "Auth fails on retry.",
        attachments: [],
      },
      profile: { promptTemplate: "" },
      workflowContext: {
        workflowName: "Bugfix",
        teamName: "Core",
        nodeName: "Diagnose",
        nodeInstruction: "Inspect auth logs first",
      },
    });
    expect(enFull.finalPrompt).toBe(
      [
        "Workflow context: Bugfix · Core · Diagnose\nInspect auth logs first",
        "Auth fails on retry.",
      ].join("\n\n"),
    );

    const zhMinimal = buildRunPromptPreview({
      issue: {
        title: "修复登录",
        description: "",
        attachments: [],
      },
      profile: { promptTemplate: "" },
      workflowContext: {
        workflowName: "标准流",
        teamName: null,
        nodeName: null,
        nodeInstruction: "   ",
      },
    });
    expect(zhMinimal.finalPrompt).toBe("当前工作流上下文：标准流");

    const emptyWorkflow = buildRunPromptPreview({
      issue: {
        title: "Noop",
        description: "Body",
        attachments: [],
      },
      profile: { promptTemplate: "" },
      workflowContext: {
        workflowName: "   ",
        teamName: "",
        nodeName: "",
        nodeInstruction: "",
      },
    });
    expect(emptyWorkflow.finalPrompt).toBe("Body");
  });
});
