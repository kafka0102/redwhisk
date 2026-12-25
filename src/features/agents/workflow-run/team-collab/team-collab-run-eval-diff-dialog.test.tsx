import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  previewRunEvalRecommendation,
  type RunEvalAnchorOption,
  type RunEvalRecommendation,
  type RunEvalRecommendationPreview,
} from "../../../../shared/commands/workflow-eval-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import type { Locale } from "../../../../shared/i18n/i18n-constants";
import { TeamCollabRunEvalDiffDialog } from "./team-collab-run-eval-diff-dialog";
import {
  computeInstructionDiff,
  type SplitDiffRow,
  type UnifiedDiffLine,
} from "./team-collab-run-eval-diff";

vi.mock("../../../../shared/commands/workflow-eval-commands", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../../shared/commands/workflow-eval-commands")
    >();
  return {
    ...actual,
    previewRunEvalRecommendation: vi.fn(),
  };
});

const previewMock = vi.mocked(previewRunEvalRecommendation);

const BASE_INSTRUCTION = [
  "【目标与输入】",
  "阅读当前 Issue 与相关代码。",
  "",
  "【执行要点】",
  "保持改动最小且补齐单测。",
  "",
  "【产出与交接】",
  "汇总改动文件并交接给审查节点。",
].join("\n");

const DEFAULT_SNIPPET = "提交门禁前请执行 `git status --short` 核对改动文件。";

const ANCHORS: RunEvalAnchorOption[] = [
  {
    id: "anchor:handoff",
    label: "End of 【产出与交接】",
    desc: "Append at the end of 【产出与交接】",
    insertLine: 9,
    recommended: true,
    anchorKind: "handoff",
    sectionHeader: "【产出与交接】",
  },
  {
    id: "anchor:execution",
    label: "End of 【执行要点】",
    desc: "Append at the end of 【执行要点】",
    insertLine: 6,
    recommended: false,
    anchorKind: "execution",
    sectionHeader: "【执行要点】",
  },
  {
    id: "doc_tail",
    label: "Document tail",
    desc: "Append a new line at the end of the node instruction",
    insertLine: 9,
    recommended: false,
    anchorKind: "doc_tail",
    sectionHeader: null,
  },
];

function makeInstructionRec(
  overrides: Partial<RunEvalRecommendation> = {},
): RunEvalRecommendation {
  return {
    id: "rec:append_node_instruction:nd-dev",
    kind: "append_node_instruction",
    title: "Add pre-submit checklist to 'Code Impl'",
    description: "Append verification guidance to reduce tool failures.",
    targetNodeId: "nd-dev",
    targetTeamId: null,
    payload: {
      nodeName: "代码实现",
      fieldKey: "instruction",
      fieldLabel: "Node instruction (instruction)",
      instructionSuffix: DEFAULT_SNIPPET,
      failedCalls: 4,
      reworkCount: 1,
      hasFailure: false,
    },
    applied: false,
    appliedAt: null,
    ...overrides,
  };
}

function makePreview(
  overrides: Partial<RunEvalRecommendationPreview> = {},
): RunEvalRecommendationPreview {
  return {
    evalId: 71,
    recommendationId: "rec:append_node_instruction:nd-dev",
    kind: "append_node_instruction",
    workflowName: "全栈交付流",
    targetNodeId: "nd-dev",
    targetNodeName: "代码实现",
    targetTeamId: null,
    targetTeamName: null,
    fieldKey: "instruction",
    fieldLabel: "Node instruction (instruction)",
    triggerReason: "failedCalls=4, rework=true",
    positionKey: "anchor_recommended",
    positionReason: "Recommended anchor at 【产出与交接】 (line 9)",
    impactKey: "workflow_template",
    impactNote:
      "Updates only the global workflow template field for future runs; historical Run snapshots are never modified.",
    beforeValue: BASE_INSTRUCTION,
    afterValue: `${BASE_INSTRUCTION}\n${DEFAULT_SNIPPET}`,
    selectedAnchorId: "anchor:handoff",
    anchorOptions: ANCHORS,
    defaultSnippet: DEFAULT_SNIPPET,
    alreadySatisfied: false,
    applied: false,
    ...overrides,
  };
}

function makeDeferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderDialog(
  props: React.ComponentProps<typeof TeamCollabRunEvalDiffDialog>,
  locale: Locale = "zh",
) {
  return render(
    <I18nProvider fixedLocale={locale}>
      <TeamCollabRunEvalDiffDialog {...props} />
    </I18nProvider>,
  );
}

beforeEach(() => {
  previewMock.mockReset();
});

describe("computeInstructionDiff", () => {
  it("按 insertLine 在指定锚点行号计算 Unified 与 Split 逐行 Diff", () => {
    const result = computeInstructionDiff({
      baseText: BASE_INSTRUCTION,
      snippet: "新增检查项 A\n新增检查项 B",
      insertLine: 6,
      alreadySatisfied: false,
    });
    expect(result.addedLineCount).toBe(2);
    const addLines: UnifiedDiffLine[] = result.unifiedLines.filter(
      (line) => line.kind === "add",
    );
    expect(addLines.map((line) => line.lineNumber)).toEqual([6, 7]);
    expect(addLines.map((line) => line.text)).toEqual([
      "新增检查项 A",
      "新增检查项 B",
    ]);
    const splitAdds: SplitDiffRow[] = result.splitRows.filter(
      (row) => row.rightKind === "add",
    );
    expect(splitAdds).toHaveLength(2);
    expect(splitAdds[0].leftKind).toBe("empty");
    expect(splitAdds[0].rightLineNumber).toBe(6);
  });

  it("alreadySatisfied 或空文本时不产生新增行，超出边界的 insertLine 自动夹紧", () => {
    const satisfied = computeInstructionDiff({
      baseText: BASE_INSTRUCTION,
      snippet: DEFAULT_SNIPPET,
      insertLine: 9,
      alreadySatisfied: true,
    });
    expect(satisfied.addedLineCount).toBe(0);
    expect(satisfied.unifiedLines.every((line) => line.kind !== "add")).toBe(
      true,
    );

    const emptyBase = computeInstructionDiff({
      baseText: "",
      snippet: "第一行指令",
      insertLine: null,
      alreadySatisfied: false,
    });
    expect(emptyBase.addedLineCount).toBe(1);
    expect(emptyBase.unifiedLines[0]).toMatchObject({
      kind: "add",
      lineNumber: 1,
      marker: "+",
      text: "第一行指令",
    });

    const clamped = computeInstructionDiff({
      baseText: "L1\nL2",
      snippet: "NEW",
      insertLine: 99,
      alreadySatisfied: false,
    });
    expect(clamped.unifiedLines[2]).toMatchObject({
      kind: "add",
      lineNumber: 3,
      text: "NEW",
    });
  });
});

describe("TeamCollabRunEvalDiffDialog", () => {
  it("指令类支持 Unified / Split 切换、shadcn Select 切换锚点重预览、微调实时重算且空文本禁用确认", async () => {
    const user = userEvent.setup();
    const onConfirmApply = vi.fn().mockResolvedValue(true);
    const onOpenChange = vi.fn();

    previewMock.mockResolvedValueOnce(makePreview());

    renderDialog({
      open: true,
      onOpenChange,
      evalId: 71,
      recommendation: makeInstructionRec(),
      onConfirmApply,
    });

    const dialog = await screen.findByRole("dialog");
    expect(previewMock).toHaveBeenCalledWith({
      evalId: 71,
      recommendationId: "rec:append_node_instruction:nd-dev",
    });
    expect(
      await within(dialog).findByText("全栈交付流 → 代码实现 (nd-dev)"),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/推荐锚点/)).toBeInTheDocument();
    expect(dialog.querySelector("select")).toBeNull();

    // 默认 Unified 视图展示 + 行
    expect(
      within(dialog).getByRole("button", { name: "统一视图" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      dialog.querySelectorAll(".tf-diff-line--add").length,
    ).toBeGreaterThanOrEqual(1);

    // 切换 Split 视图并切回 Unified 视图
    await user.click(within(dialog).getByRole("button", { name: "左右对照" }));
    expect(
      within(dialog).getByRole("button", { name: "左右对照" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(within(dialog).getByText("修改前（当前模板）")).toBeInTheDocument();
    expect(
      within(dialog).getByText("修改后（拟写入模板）"),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "统一视图" }));
    expect(
      within(dialog).getByRole("button", { name: "统一视图" }),
    ).toHaveAttribute("aria-pressed", "true");

    // 切换锚点（通过 shadcn Select）触发重预览并保留草稿
    const textarea = within(dialog).getByRole("textbox");
    await user.clear(textarea);
    await user.type(textarea, "自定义门禁检查句");

    previewMock.mockResolvedValueOnce(
      makePreview({
        selectedAnchorId: "anchor:execution",
        positionKey: "anchor_selected",
        positionReason: "Selected anchor at 【执行要点】 (line 6)",
      }),
    );
    const anchorTrigger = within(dialog).getByRole("combobox", {
      name: "插入位置",
    });
    await user.click(anchorTrigger);
    const options = await screen.findAllByRole("option");
    expect(options).toHaveLength(3);
    await user.click(options[1]);

    await waitFor(() => {
      expect(previewMock).toHaveBeenLastCalledWith({
        evalId: 71,
        recommendationId: "rec:append_node_instruction:nd-dev",
        anchorId: "anchor:execution",
        instructionText: "自定义门禁检查句",
      });
    });
    expect(textarea).toHaveValue("自定义门禁检查句");
    expect(within(dialog).getByText(/已选锚点/)).toBeInTheDocument();

    // 空文本禁用确认按钮
    await user.clear(textarea);
    await user.type(textarea, "   ");
    const confirmBtn = within(dialog).getByRole("button", {
      name: "确认写入模板",
    });
    expect(confirmBtn).toBeDisabled();
    expect(
      within(dialog).getByText("拟追加的节点指令内容不能为空。"),
    ).toBeInTheDocument();

    // 恢复有效内容并提交确认
    await user.clear(textarea);
    await user.type(textarea, "最终写入检查句");
    expect(confirmBtn).toBeEnabled();
    await user.click(confirmBtn);

    await waitFor(() => {
      expect(onConfirmApply).toHaveBeenCalledWith({
        recommendationId: "rec:append_node_instruction:nd-dev",
        anchorId: "anchor:execution",
        instructionText: "最终写入检查句",
      });
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("异步竞态 A -> B -> A 丢弃过期预览响应，且写入失败保留弹窗与草稿并展示行内错误", async () => {
    const user = userEvent.setup();
    const recA = makeInstructionRec({ id: "rec-a", targetNodeId: "nd-a" });
    const recB = makeInstructionRec({ id: "rec-b", targetNodeId: "nd-b" });

    const deferredA1 = makeDeferred<RunEvalRecommendationPreview>();
    const deferredB = makeDeferred<RunEvalRecommendationPreview>();
    const deferredA2 = makeDeferred<RunEvalRecommendationPreview>();

    previewMock
      .mockImplementationOnce(() => deferredA1.promise)
      .mockImplementationOnce(() => deferredB.promise)
      .mockImplementationOnce(() => deferredA2.promise);

    const onConfirmApply = vi.fn().mockResolvedValue(false);
    const onOpenChange = vi.fn();

    const { rerender } = renderDialog({
      open: true,
      onOpenChange,
      evalId: 71,
      recommendation: recA,
      onConfirmApply,
    });

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalDiffDialog
          open
          onOpenChange={onOpenChange}
          evalId={71}
          recommendation={recB}
          onConfirmApply={onConfirmApply}
        />
      </I18nProvider>,
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalDiffDialog
          open
          onOpenChange={onOpenChange}
          evalId={71}
          recommendation={recA}
          onConfirmApply={onConfirmApply}
        />
      </I18nProvider>,
    );

    // 最新 A2 先返回，随后过期的 A1 与 B 返回均不得覆盖
    deferredA2.resolve(
      makePreview({
        recommendationId: "rec-a",
        targetNodeName: "最新节点A",
        defaultSnippet: "最新草稿A",
      }),
    );
    expect(await screen.findByText(/最新节点A/)).toBeInTheDocument();

    deferredB.resolve(
      makePreview({
        recommendationId: "rec-b",
        targetNodeName: "过期节点B",
        defaultSnippet: "过期草稿B",
      }),
    );
    deferredA1.reject(new Error("late A1 reject"));
    await waitFor(() => {
      expect(screen.getByRole("textbox")).toHaveValue("最新草稿A");
    });
    expect(screen.queryByText(/late A1 reject/)).not.toBeInTheDocument();
    expect(screen.queryByText(/过期节点B/)).not.toBeInTheDocument();
    expect(screen.queryByText(/过期节点A1/)).not.toBeInTheDocument();

    // 写入失败时保留草稿且展示 applyError
    const textarea = screen.getByRole("textbox");
    await user.clear(textarea);
    await user.type(textarea, "用户保留草稿");
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalDiffDialog
          open
          onOpenChange={onOpenChange}
          evalId={71}
          recommendation={recA}
          applyError="模板写入冲突"
          onConfirmApply={onConfirmApply}
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "确认写入模板" }));
    expect(onConfirmApply).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByRole("alert")).toHaveTextContent("模板写入冲突");
    expect(screen.getByRole("textbox")).toHaveValue("用户保留草稿");
  });

  it("参数/开关类展示前后值对比卡与双语影响说明，英文 locale 零中文混杂", async () => {
    const user = userEvent.setup();
    const onConfirmApply = vi.fn().mockResolvedValue(true);
    const paramRec: RunEvalRecommendation = {
      id: "rec:increase_max_reworks:nd-cr",
      kind: "increase_max_reworks",
      title: "Increase max_reworks on 'CR'",
      description: "Node hit rework limit.",
      targetNodeId: "nd-cr",
      targetTeamId: null,
      payload: {
        nodeName: "代码审查",
        fieldKey: "max_reworks",
        maxReworks: 2,
        currentMaxReworks: 1,
        waitingReason: "rework_limit_exceeded",
      },
      applied: false,
      appliedAt: null,
    };

    previewMock.mockResolvedValueOnce(
      makePreview({
        recommendationId: paramRec.id,
        kind: "increase_max_reworks",
        targetNodeId: "nd-cr",
        targetNodeName: "代码审查",
        fieldKey: "max_reworks",
        positionKey: "field_update",
        impactKey: "workflow_template",
        beforeValue: "1",
        afterValue: "2",
        selectedAnchorId: null,
        anchorOptions: [],
        defaultSnippet: null,
      }),
    );

    const { unmount } = renderDialog(
      {
        open: true,
        onOpenChange: vi.fn(),
        evalId: 71,
        recommendation: paramRec,
        onConfirmApply,
      },
      "zh",
    );

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByTestId("param-diff-before")).toHaveTextContent(
      "1",
    );
    expect(within(dialog).getByTestId("param-diff-after")).toHaveTextContent(
      "2",
    );
    expect(
      within(dialog).getByText(/仅更新全局工作流模板/),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument();
    expect(within(dialog).getByText(/达到返工上限/)).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: "确认写入模板" }),
    );
    expect(onConfirmApply).toHaveBeenCalledWith({
      recommendationId: paramRec.id,
    });
    unmount();

    // 英文 locale 渲染纯英文，不出现后端中文节点或硬编码中文界面文案
    previewMock.mockResolvedValueOnce(
      makePreview({
        recommendationId: "rec-en",
        workflowName: "Fullstack Delivery",
        targetNodeName: "Code Impl",
        impactKey: "team_template",
        anchorOptions: [
          {
            id: "doc_tail",
            label: "Document tail",
            desc: "Append at end",
            insertLine: 4,
            recommended: true,
            anchorKind: "doc_tail",
            sectionHeader: null,
          },
        ],
        selectedAnchorId: "doc_tail",
        positionKey: "doc_tail",
        beforeValue: "Line 1",
        afterValue: "Line 1\nCheck git status",
        defaultSnippet: "Check git status",
      }),
    );

    renderDialog(
      {
        open: true,
        onOpenChange: vi.fn(),
        evalId: 71,
        recommendation: makeInstructionRec({
          id: "rec-en",
          payload: {
            nodeName: "Code Impl",
            fieldKey: "instruction",
            instructionSuffix: "Check git status",
            failedCalls: 3,
          },
        }),
        onConfirmApply,
      },
      "en",
    );
    const enDialog = await screen.findByRole("dialog");
    expect(enDialog.textContent).not.toMatch(/[\u4e00-\u9fff]/);
    expect(
      within(enDialog).getByRole("button", { name: "Confirm Template Update" }),
    ).toBeInTheDocument();
    expect(
      within(enDialog).getByText(/global team template/),
    ).toBeInTheDocument();
  });

  it("覆盖 preview 失败重试、锚点切换失败与竞态丢弃、alreadySatisfied、applied 只读态、团队与开关对比及取消关闭", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onConfirmApply = vi.fn().mockResolvedValue(true);

    // 1. preview 失败后点击重试恢复 + alreadySatisfied 微调解除 + 取消关闭
    previewMock.mockRejectedValueOnce(new Error("preview boom"));
    const { unmount } = renderDialog({
      open: true,
      onOpenChange,
      evalId: 71,
      recommendation: makeInstructionRec(),
      onConfirmApply,
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("preview boom");
    previewMock.mockResolvedValueOnce(
      makePreview({
        alreadySatisfied: true,
        beforeValue: "Line 1\n\nLine 3",
      }),
    );
    await user.click(screen.getByRole("button", { name: "重新加载预览" }));
    expect(
      await screen.findByText(/当前全局模板已包含等效内容/),
    ).toBeInTheDocument();

    // 锚点切换失败显示错误
    previewMock.mockRejectedValueOnce(new Error("anchor fail"));
    await user.click(screen.getByRole("combobox", { name: "插入位置" }));
    const opts1 = await screen.findAllByRole("option");
    await user.click(opts1[1]);
    expect(await screen.findByRole("alert")).toHaveTextContent("anchor fail");

    // 锚点切换挂起时：Select 被禁用，确认写入按钮也被禁用
    const deferredB = makeDeferred<RunEvalRecommendationPreview>();
    previewMock.mockImplementationOnce(() => deferredB.promise);
    await user.click(screen.getByRole("combobox", { name: "插入位置" }));
    await user.click((await screen.findAllByRole("option"))[2]);
    expect(screen.getByRole("combobox", { name: "插入位置" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "确认写入模板" })).toBeDisabled();
    deferredB.resolve(
      makePreview({
        selectedAnchorId: "doc_tail",
        positionKey: "doc_tail",
        alreadySatisfied: true,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByText("anchor fail")).not.toBeInTheDocument();
    });
    expect(screen.getByRole("combobox", { name: "插入位置" })).toBeEnabled();

    const textarea = screen.getByRole("textbox");
    await user.type(textarea, " extra");
    expect(
      screen.queryByText(/当前全局模板已包含等效内容/),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    unmount();

    // 2. applied 只读态 + defaultSnippet=null + empty anchorOptions + Split 空行渲染
    previewMock.mockResolvedValueOnce(
      makePreview({
        applied: true,
        workflowName: "",
        targetNodeName: null,
        beforeValue: "L1\n\nL3",
        anchorOptions: [],
        selectedAnchorId: "missing-id",
        defaultSnippet: null,
      }),
    );
    const { rerender: rerenderApplied, unmount: unmountApplied } = renderDialog(
      {
        open: true,
        onOpenChange,
        evalId: 71,
        recommendation: makeInstructionRec({ applied: true }),
        onConfirmApply,
      },
    );
    expect(
      await screen.findByRole("heading", { name: "已采纳模板变更预览" }),
    ).toBeInTheDocument();
    expect(await screen.findByRole("textbox")).toHaveAttribute("readonly");
    expect(screen.getByRole("textbox")).toHaveValue("");
    expect(
      screen.queryByText(/当前全局模板已包含等效内容/),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("拟追加的节点指令内容不能为空。"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("combobox", { name: "插入位置" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "左右对照" }));
    expect(screen.getByText("修改前（当前模板）")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "确认写入模板" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "关闭" })).toBeInTheDocument();

    // applied=true 且存在 anchorOptions 时，锚点 Select 必须处于禁用态
    previewMock.mockResolvedValueOnce(
      makePreview({
        applied: true,
        recommendationId: "rec-applied-anchors",
      }),
    );
    rerenderApplied(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalDiffDialog
          open
          onOpenChange={onOpenChange}
          evalId={71}
          recommendation={makeInstructionRec({
            id: "rec-applied-anchors",
            applied: true,
          })}
          onConfirmApply={onConfirmApply}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("combobox", { name: "插入位置" }),
    ).toBeDisabled();

    // 锚点切换在途时切换 recommendation，验证过期 anchor resolve / reject 均丢弃
    previewMock.mockResolvedValueOnce(
      makePreview({
        selectedAnchorId: "missing-id",
        recommendationId: "rec-race-anchor",
      }),
    );
    rerenderApplied(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalDiffDialog
          open
          onOpenChange={onOpenChange}
          evalId={71}
          recommendation={makeInstructionRec({ id: "rec-race-anchor" })}
          onConfirmApply={onConfirmApply}
        />
      </I18nProvider>,
    );
    await screen.findByRole("combobox", { name: "插入位置" });

    const staleAnchorResolve = makeDeferred<RunEvalRecommendationPreview>();
    previewMock.mockImplementationOnce(() => staleAnchorResolve.promise);
    await user.click(screen.getByRole("combobox", { name: "插入位置" }));
    await user.click((await screen.findAllByRole("option"))[1]);
    previewMock.mockResolvedValueOnce(
      makePreview({
        recommendationId: "rec-next-1",
        targetNodeName: "新推荐节点1",
      }),
    );
    rerenderApplied(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalDiffDialog
          open
          onOpenChange={onOpenChange}
          evalId={71}
          recommendation={makeInstructionRec({ id: "rec-next-1" })}
          onConfirmApply={onConfirmApply}
        />
      </I18nProvider>,
    );
    expect(await screen.findByText(/新推荐节点1/)).toBeInTheDocument();
    staleAnchorResolve.resolve(makePreview({ targetNodeName: "过期锚点节点" }));
    expect(screen.queryByText(/过期锚点节点/)).not.toBeInTheDocument();

    const staleAnchorReject = makeDeferred<RunEvalRecommendationPreview>();
    previewMock.mockImplementationOnce(() => staleAnchorReject.promise);
    await user.click(screen.getByRole("combobox", { name: "插入位置" }));
    await user.click((await screen.findAllByRole("option"))[2]);
    previewMock.mockResolvedValueOnce(
      makePreview({
        recommendationId: "rec-next-2",
        targetNodeName: "新推荐节点2",
      }),
    );
    rerenderApplied(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalDiffDialog
          open
          onOpenChange={onOpenChange}
          evalId={71}
          recommendation={makeInstructionRec({ id: "rec-next-2" })}
          onConfirmApply={onConfirmApply}
        />
      </I18nProvider>,
    );
    expect(await screen.findByText(/新推荐节点2/)).toBeInTheDocument();
    staleAnchorReject.reject(new Error("late anchor reject"));
    expect(screen.queryByText(/late anchor reject/)).not.toBeInTheDocument();

    // 验证 isApplying 禁用确认按钮 + preview=null 加载中禁用确认按钮
    const pendingPreview = makeDeferred<RunEvalRecommendationPreview>();
    previewMock.mockImplementationOnce(() => pendingPreview.promise);
    rerenderApplied(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalDiffDialog
          open
          isApplying
          onOpenChange={onOpenChange}
          evalId={71}
          recommendation={makeInstructionRec({ id: "rec-loading-btn" })}
          onConfirmApply={onConfirmApply}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "正在生成模板变更预览...",
    );
    expect(
      screen.getByRole("button", { name: "更新模板中..." }),
    ).toBeDisabled();
    pendingPreview.resolve(
      makePreview({ recommendationId: "rec-loading-btn" }),
    );
    await screen.findByRole("combobox", { name: "插入位置" });
    expect(screen.getByRole("combobox", { name: "插入位置" })).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "更新模板中..." }),
    ).toBeDisabled();
    unmountApplied();

    // 3. 团队级建议 + 开关对比卡 false -> true + 关闭 open=false 不发预览请求
    previewMock.mockResolvedValueOnce(
      makePreview({
        kind: "enable_require_confirm_after",
        targetNodeId: null,
        targetNodeName: null,
        targetTeamId: 3,
        targetTeamName: "核心研发小队",
        fieldKey: "require_confirm_after",
        positionKey: "field_update",
        impactKey: "team_template",
        beforeValue: "false",
        afterValue: "true",
        anchorOptions: [],
        selectedAnchorId: null,
        defaultSnippet: null,
      }),
    );
    const { rerender } = renderDialog({
      open: true,
      onOpenChange,
      evalId: 71,
      recommendation: {
        id: "rec-confirm",
        kind: "enable_require_confirm_after",
        title: "Enable confirm",
        description: "",
        targetNodeId: null,
        targetTeamId: 3,
        payload: {},
        applied: false,
        appliedAt: null,
      },
      onConfirmApply,
    });
    expect(await screen.findByTestId("param-diff-before")).toHaveTextContent(
      "关闭 (false)",
    );
    expect(screen.getByTestId("param-diff-after")).toHaveTextContent(
      "开启 (true)",
    );
    expect(screen.getByText("核心研发小队")).toBeInTheDocument();

    const callsBeforeClose = previewMock.mock.calls.length;
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalDiffDialog
          open={false}
          onOpenChange={onOpenChange}
          evalId={71}
          recommendation={null}
          onConfirmApply={onConfirmApply}
        />
      </I18nProvider>,
    );
    expect(previewMock).toHaveBeenCalledTimes(callsBeforeClose);
  });

  it("applied=true 且 alreadySatisfied=true 时不展示等效提示并保留 + 新增行", async () => {
    previewMock.mockResolvedValueOnce(
      makePreview({
        applied: true,
        alreadySatisfied: true,
        recommendationId: "rec-applied-satisfied",
      }),
    );
    renderDialog({
      open: true,
      onOpenChange: vi.fn(),
      evalId: 71,
      recommendation: makeInstructionRec({
        id: "rec-applied-satisfied",
        applied: true,
      }),
      onConfirmApply: vi.fn().mockResolvedValue(true),
    });

    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByRole("heading", {
        name: "已采纳模板变更预览",
      }),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByText(/当前全局模板已包含等效内容/),
    ).not.toBeInTheDocument();
    expect(
      dialog.querySelectorAll(".tf-diff-line--add").length,
    ).toBeGreaterThanOrEqual(1);
  });

  it("同一建议项关闭再重开时失效旧草稿与旧错误，重拉期间禁用确认", async () => {
    const user = userEvent.setup();
    const rec = makeInstructionRec({ id: "rec-reopen" });
    const onConfirmApply = vi.fn().mockResolvedValue(true);
    const onOpenChange = vi.fn();

    previewMock.mockResolvedValueOnce(
      makePreview({ recommendationId: "rec-reopen", defaultSnippet: "旧默认" }),
    );
    const { rerender } = renderDialog({
      open: true,
      onOpenChange,
      evalId: 71,
      recommendation: rec,
      onConfirmApply,
    });

    const textarea = await screen.findByRole("textbox");
    await user.clear(textarea);
    await user.type(textarea, "用户未提交草稿");

    previewMock.mockRejectedValueOnce(new Error("old anchor error"));
    await user.click(screen.getByRole("combobox", { name: "插入位置" }));
    await user.click((await screen.findAllByRole("option"))[1]);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "old anchor error",
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalDiffDialog
          open={false}
          onOpenChange={onOpenChange}
          evalId={71}
          recommendation={rec}
          onConfirmApply={onConfirmApply}
        />
      </I18nProvider>,
    );

    const reopenDeferred = makeDeferred<RunEvalRecommendationPreview>();
    previewMock.mockImplementationOnce(() => reopenDeferred.promise);
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalDiffDialog
          open
          onOpenChange={onOpenChange}
          evalId={71}
          recommendation={rec}
          onConfirmApply={onConfirmApply}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      "正在生成模板变更预览...",
    );
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认写入模板" })).toBeDisabled();

    reopenDeferred.resolve(
      makePreview({
        recommendationId: "rec-reopen",
        defaultSnippet: "重开新预览草稿",
      }),
    );
    await waitFor(() => {
      expect(screen.getByRole("textbox")).toHaveValue("重开新预览草稿");
    });
    expect(screen.getByRole("button", { name: "确认写入模板" })).toBeEnabled();
  });

  it("锚点切换预览失败时回滚至原成功锚点并保留草稿与错误提示", async () => {
    const user = userEvent.setup();
    const onConfirmApply = vi.fn().mockResolvedValue(true);

    previewMock.mockResolvedValueOnce(
      makePreview({
        selectedAnchorId: "anchor:execution",
        positionKey: "anchor_selected",
        positionReason: "Selected anchor at 【执行要点】 (line 6)",
      }),
    );
    renderDialog({
      open: true,
      onOpenChange: vi.fn(),
      evalId: 71,
      recommendation: makeInstructionRec({ id: "rec-rollback" }),
      onConfirmApply,
    });

    const textarea = await screen.findByRole("textbox");
    await user.clear(textarea);
    await user.type(textarea, "保留草稿");

    previewMock.mockRejectedValueOnce(new Error("anchor preview failed"));
    const trigger = screen.getByRole("combobox", { name: "插入位置" });
    expect(trigger).toHaveTextContent("【执行要点】");
    await user.click(trigger);
    await user.click((await screen.findAllByRole("option"))[0]);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "anchor preview failed",
    );
    expect(textarea).toHaveValue("保留草稿");
    expect(trigger).toHaveTextContent("【执行要点】");

    await user.click(screen.getByRole("button", { name: "确认写入模板" }));
    await waitFor(() => {
      expect(onConfirmApply).toHaveBeenCalledWith({
        recommendationId: "rec-rollback",
        anchorId: "anchor:execution",
        instructionText: "保留草稿",
      });
    });
  });
});
