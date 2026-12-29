import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { buttonVariants } from "@/components/ui/button-variants";
import type { RunEvalRecommendation } from "../../../../shared/commands/workflow-eval-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import { TeamCollabRunEvalRecItem } from "./team-collab-run-eval-rec-item";

function makeRec(
  overrides: Partial<RunEvalRecommendation> = {},
): RunEvalRecommendation {
  return {
    id: "rec-1",
    kind: "enable_require_confirm_after",
    title: "开启完成后人工确认",
    description: "避免阶段完成后直接进入下一阶段。",
    targetNodeId: "nd-dev",
    targetTeamId: null,
    payload: {
      nodeName: "开发实现",
      currentRequireConfirmAfter: false,
      requireConfirmAfter: true,
    },
    applied: false,
    appliedAt: null,
    ...overrides,
  };
}

function renderRecItem(
  overrides: {
    recommendation?: RunEvalRecommendation;
    workflowName?: string;
    isBusy?: boolean;
    applyError?: string | null;
    onInspect?: (rec: RunEvalRecommendation) => void;
  } = {},
) {
  const onInspect = overrides.onInspect ?? vi.fn();
  const result = render(
    <I18nProvider fixedLocale="zh">
      <ul>
        <TeamCollabRunEvalRecItem
          recommendation={overrides.recommendation ?? makeRec()}
          workflowName={overrides.workflowName}
          isBusy={overrides.isBusy}
          applyError={overrides.applyError}
          onInspect={onInspect}
        />
      </ul>
    </I18nProvider>,
  );
  return { ...result, onInspect };
}

function extractRuleBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`(^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`));
  return match?.[2] ?? "";
}

function findButtonResetLayerDepths(css: string): number[] {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const layers: Array<{ name: string; depth: number }> = [];
  const matches: number[] = [];
  let depth = 0;

  for (let i = 0; i < stripped.length; i += 1) {
    if (stripped.startsWith("@layer base", i)) {
      const braceIdx = stripped.indexOf("{", i);
      if (braceIdx !== -1 && braceIdx > i) {
        layers.push({ name: "base", depth: depth + 1 });
      }
    }
    if (stripped.startsWith("button", i)) {
      const prev = i === 0 ? "\n" : stripped[i - 1];
      const nextChunk = stripped.slice(i, i + 64);
      if (
        /[\s;}]/.test(prev) &&
        /^button\s*\{\s*font:\s*inherit;\s*letter-spacing:\s*0;\s*\}/.test(
          nextChunk,
        )
      ) {
        const insideBase = layers.some(
          (layer) => layer.name === "base" && depth >= layer.depth,
        );
        matches.push(insideBase ? 1 : 0);
      }
    }
    const ch = stripped[i];
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth = Math.max(0, depth - 1);
      while (layers.length > 0 && depth < layers[layers.length - 1].depth) {
        layers.pop();
      }
    }
  }
  return matches;
}

describe("AC-17: 全窗口按钮级联修复与紧凑留白规格", () => {
  it("app.css 中 button 重置规则必须包入 @layer base，避免压过 Tailwind utilities", () => {
    const appCss = readFileSync(
      resolve(process.cwd(), "src/app/app.css"),
      "utf8",
    );
    const depths = findButtonResetLayerDepths(appCss);
    expect(depths).toEqual([1]);
    expect(appCss).toContain("background: var(--color-app);");
    expect(appCss).toContain("body.session-monitor-window");
  });

  it("buttonVariants 的 xs / sm / default 精确匹配定稿紧凑留白规格", () => {
    const legacyTokens = [
      "h-6",
      "h-7",
      "h-8",
      "text-xs",
      "text-[0.8rem]",
      "px-2",
      "px-2.5",
      "px-3",
    ];

    const xsTokens = buttonVariants({ size: "xs" }).split(/\s+/);
    expect(xsTokens).toEqual(
      expect.arrayContaining([
        "h-[24px]",
        "gap-1.5",
        "rounded-[min(var(--radius-md),10px)]",
        "px-[10px]",
        "text-[11px]",
        "has-data-[icon=inline-end]:pr-2",
        "has-data-[icon=inline-start]:pl-2",
        "[&_svg:not([class*='size-'])]:size-3",
      ]),
    );
    expect(xsTokens).not.toContain("gap-1");
    for (const token of legacyTokens) {
      expect(xsTokens).not.toContain(token);
    }

    const smTokens = buttonVariants({ size: "sm" }).split(/\s+/);
    expect(smTokens).toEqual(
      expect.arrayContaining([
        "h-[26px]",
        "gap-1.5",
        "rounded-[min(var(--radius-md),12px)]",
        "px-[10px]",
        "text-[11.5px]",
        "has-data-[icon=inline-end]:pr-2",
        "has-data-[icon=inline-start]:pl-2",
        "[&_svg:not([class*='size-'])]:size-3",
      ]),
    );
    expect(smTokens).not.toContain("gap-1");
    for (const token of legacyTokens) {
      expect(smTokens).not.toContain(token);
    }

    const defaultTokens = buttonVariants({ size: "default" }).split(/\s+/);
    expect(defaultTokens).toEqual(
      expect.arrayContaining([
        "h-[30px]",
        "gap-1.5",
        "px-[12px]",
        "text-[12px]",
        "has-data-[icon=inline-end]:pr-2.5",
        "has-data-[icon=inline-start]:pl-2.5",
        "[&_svg:not([class*='size-'])]:size-3.5",
      ]),
    );
    for (const token of legacyTokens) {
      expect(defaultTokens).not.toContain(token);
    }
  });
});

describe("AC-18: TeamCollabRunEvalRecItem 两段式布局与 CSS 契约", () => {
  it("已应用态：顶行左侧包含类型徽标、路径与已写入徽标，右侧仅含单个按钮，主区铺满下方", async () => {
    const user = userEvent.setup();
    const rec = makeRec({ applied: true, appliedAt: 1_700_000_000_000 });
    const { container, onInspect } = renderRecItem({
      recommendation: rec,
      workflowName: "标准研发交付",
      applyError: "重试失败提示",
    });

    const item = container.querySelector(
      'li.tf-eval-rec.tf-eval-rec--applied[data-recommendation-id="rec-1"]',
    ) as HTMLElement;
    expect(item).not.toBeNull();
    expect(Array.from(item.children).map((el) => el.className)).toEqual([
      "tf-eval-rec__head",
      "tf-eval-rec__main",
    ]);

    const head = item.querySelector(".tf-eval-rec__head") as HTMLElement;
    const meta = head.querySelector(".tf-eval-rec__meta") as HTMLElement;
    const action = head.querySelector(".tf-eval-rec__action") as HTMLElement;
    const main = item.querySelector(".tf-eval-rec__main") as HTMLElement;

    expect(meta).toHaveTextContent("开启完成后人工确认");
    expect(meta.querySelector(".tf-eval-rec__crumb")).toHaveTextContent(
      "标准研发交付 → 开发实现 (nd-dev)",
    );
    const appliedBadge = meta.querySelector(
      '.tf-eval-rec__applied-badge[data-applied="true"]',
    );
    expect(appliedBadge).toHaveTextContent("已写入全局模板");

    expect(action.children).toHaveLength(1);
    expect(action.querySelector(".tf-eval-rec__applied-badge")).toBeNull();
    const btn = within(action).getByRole("button", { name: "查看已采纳 Diff" });
    await user.click(btn);
    expect(onInspect).toHaveBeenCalledWith(rec);

    expect(main.querySelector(".tf-eval-rec__title")).not.toBeNull();
    expect(main.querySelector(".tf-eval-rec__field")).not.toBeNull();
    expect(main.querySelector(".tf-eval-rec__desc")).not.toBeNull();
    expect(main.querySelector(".tf-eval-rec__reasons")).not.toBeNull();
    expect(main.querySelector(".tf-eval-rec__preview")).not.toBeNull();
    expect(main.querySelector(".tf-eval-rec__applied-note")).not.toBeNull();
    expect(within(main).getByRole("alert")).toHaveTextContent("重试失败提示");
  });

  it("未应用态与忙碌态：顶行无已写入徽标，无目标路径时不渲染 crumb，add 预览正常展示", async () => {
    const user = userEvent.setup();
    const rec = makeRec({
      id: "rec-add",
      kind: "append_node_instruction",
      applied: false,
      targetNodeId: null,
      targetTeamId: null,
      description: "",
      payload: { appendText: "提交前运行单测" },
    });
    const { container, rerender, onInspect } = renderRecItem({
      recommendation: rec,
    });

    const item = container.querySelector(
      'li.tf-eval-rec[data-recommendation-id="rec-add"]',
    ) as HTMLElement;
    expect(item).not.toHaveClass("tf-eval-rec--applied");
    expect(item.querySelector(".tf-eval-rec__applied-badge")).toBeNull();
    expect(item.querySelector(".tf-eval-rec__crumb")).toBeNull();
    expect(item.querySelector(".tf-eval-rec__desc")).toBeNull();
    expect(item.querySelector(".tf-eval-rec__applied-note")).toBeNull();
    expect(item.querySelector(".tf-eval-rec__preview-text")).toHaveTextContent(
      "提交前运行单测",
    );

    const action = item.querySelector(".tf-eval-rec__action") as HTMLElement;
    expect(action.children).toHaveLength(1);
    const btn = within(action).getByRole("button", {
      name: "查看 Diff 并采纳",
    });
    await user.click(btn);
    expect(onInspect).toHaveBeenCalledWith(rec);

    rerender(
      <I18nProvider fixedLocale="zh">
        <ul>
          <TeamCollabRunEvalRecItem
            recommendation={rec}
            isBusy
            onInspect={onInspect}
          />
        </ul>
      </I18nProvider>,
    );
    const busyBtn = within(action).getByRole("button", {
      name: "更新模板中...",
    });
    expect(busyBtn).toBeDisabled();
  });

  it("team-collab.css 定义两段式纵向布局、顶行两端对齐、收缩链且仅使用语义色彩变量", () => {
    const css = readFileSync(
      resolve(
        process.cwd(),
        "src/features/agents/workflow-run/team-collab/team-collab.css",
      ),
      "utf8",
    );

    const recBlock = extractRuleBlock(css, ".tf-eval-rec");
    expect(recBlock).toMatch(/display:\s*flex;/);
    expect(recBlock).toMatch(/flex-direction:\s*column;/);
    expect(recBlock).toMatch(/align-items:\s*stretch;/);
    expect(recBlock).toMatch(/gap:\s*8px;/);
    expect(recBlock).toMatch(/min-width:\s*0;/);

    const headBlock = extractRuleBlock(css, ".tf-eval-rec__head");
    expect(headBlock).toMatch(/display:\s*flex;/);
    expect(headBlock).toMatch(/flex-wrap:\s*wrap;/);
    expect(headBlock).toMatch(/align-items:\s*center;/);
    expect(headBlock).toMatch(/justify-content:\s*space-between;/);
    expect(headBlock).toMatch(/gap:\s*8px;/);

    const mainBlock = extractRuleBlock(css, ".tf-eval-rec__main");
    expect(mainBlock).toMatch(/min-width:\s*0;/);

    const actionBlock = extractRuleBlock(css, ".tf-eval-rec__action");
    expect(actionBlock).toMatch(/align-items:\s*center;/);
    expect(actionBlock).not.toMatch(/flex-direction:\s*column;/);

    const metaBlock = extractRuleBlock(css, ".tf-eval-rec__meta");
    expect(metaBlock).toMatch(/min-width:\s*0;/);

    const evalRecSection = css.slice(
      css.indexOf(".tf-eval-rec {"),
      css.indexOf(".tf-eval-diff-body {"),
    );
    expect(evalRecSection).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(evalRecSection).not.toMatch(/rgba?\(/);
  });
});
