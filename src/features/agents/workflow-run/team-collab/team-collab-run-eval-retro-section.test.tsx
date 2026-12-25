import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type {
  RunEvalRetroAdvice,
  RunManualRetroCandidate,
} from "../../../../shared/commands/workflow-eval-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import type { Locale } from "../../../../shared/i18n/i18n-constants";
import { TeamCollabRunEvalRetroSection } from "./team-collab-run-eval-retro-section";

function makeCandidates(): RunManualRetroCandidate[] {
  return [
    {
      targetId: "resume:nd-dev:2:101",
      nodeId: "nd-dev",
      nodeName: "代码实现",
      memberId: 11,
      memberName: "全栈开发",
      attempt: 2,
      sessionId: 101,
      providerSessionId: "prov-101",
      mode: "resume",
      canResume: true,
      cannotResumeReason: null,
      isRecommended: true,
    },
    {
      targetId: "new:nd-dev",
      nodeId: "nd-dev",
      nodeName: "代码实现",
      memberId: 11,
      memberName: "全栈开发",
      attempt: null,
      sessionId: null,
      providerSessionId: null,
      mode: "new",
      canResume: false,
      cannotResumeReason: null,
      isRecommended: false,
    },
    {
      targetId: "resume:nd-cr:1:102",
      nodeId: "nd-cr",
      nodeName: "代码审查",
      memberId: 12,
      memberName: "代码审查员",
      attempt: 1,
      sessionId: 102,
      providerSessionId: null,
      mode: "resume",
      canResume: false,
      cannotResumeReason: "missing_provider_session_id",
      isRecommended: false,
    },
  ];
}

function makeAdvice(
  overrides: Partial<RunEvalRetroAdvice> = {},
): RunEvalRetroAdvice {
  return {
    shouldRecommend: true,
    reasonCode: "rework_triggered",
    reason: "Rework occurred during this run; targeted retro recommended.",
    highFrictionSessionCount: 2,
    evidenceSummaryByDim: [
      { dimension: "automation_checks", count: 3 },
      { dimension: "tool_economy", count: 1 },
    ],
    recommendedTargetId: "resume:nd-dev:2:101",
    candidates: makeCandidates(),
    ...overrides,
  };
}

function renderSection(
  props: React.ComponentProps<typeof TeamCollabRunEvalRetroSection>,
  locale: Locale = "zh",
) {
  return render(
    <I18nProvider fixedLocale={locale}>
      <TeamCollabRunEvalRetroSection {...props} />
    </I18nProvider>,
  );
}

describe("TeamCollabRunEvalRetroSection", () => {
  it("高摩擦态展示建议复盘徽标、维度线索、shadcn Select 选择目标、轻量确认弹窗与续接启动", async () => {
    const user = userEvent.setup();
    const onOpenRetro = vi.fn();
    const onLaunchManualRetro = vi.fn().mockResolvedValue({
      runId: 12,
      sessionId: 901,
      targetNodeId: "nd-dev",
      targetMemberName: "全栈开发",
      mode: "resumed_dev_session",
      fallbackReason: null,
    });

    renderSection({
      retroAdvice: makeAdvice(),
      onOpenRetro,
      onLaunchManualRetro,
    });

    const section = screen.getByTestId("run-eval-retro-section");
    expect(section.querySelector("select")).toBeNull();
    expect(screen.getByTestId("run-eval-retro-badge")).toHaveTextContent(
      "建议复盘",
    );
    expect(
      within(section).getByText("本轮发生过返工打回，建议定向复盘。"),
    ).toBeInTheDocument();
    expect(within(section).getByText("自动化检查 · 3")).toBeInTheDocument();
    expect(within(section).getByText("工具经济性 · 1")).toBeInTheDocument();

    // 次按钮打开 7 维取证证据
    await user.click(
      within(section).getByRole("button", { name: "查看 7 维取证证据" }),
    );
    expect(onOpenRetro).toHaveBeenCalledTimes(1);

    expect(
      screen.getByRole("button", { name: "发起开发会话 Retro" }),
    ).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: "仍要手动发起" }),
    ).not.toBeInTheDocument();
    // 切换为新开模式不应显示自动回退提示，也不在下拉选项渲染不可续接原因
    await user.click(screen.getByRole("combobox", { name: "复盘对象" }));
    const modeOpts = await screen.findAllByRole("option");
    expect(modeOpts[1]).not.toHaveTextContent(/缺少 providerSessionId/);
    await user.click(modeOpts[1]);
    expect(screen.queryByText(/原会话不可续接/)).not.toBeInTheDocument();
    // 切回推荐续接候选
    await user.click(screen.getByRole("combobox", { name: "复盘对象" }));
    await user.click((await screen.findAllByRole("option"))[0]);

    // 主按钮弹出轻量确认框并展示只读约束
    await user.click(
      within(section).getByRole("button", { name: "发起开发会话 Retro" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("优先续接原开发会话")).toBeInTheDocument();
    expect(within(dialog).getByText(/首轮只读约束/)).toBeInTheDocument();
    expect(onLaunchManualRetro).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "确认发起" }));
    await waitFor(() => {
      expect(onLaunchManualRetro).toHaveBeenCalledWith({
        targetNodeId: "nd-dev",
        targetSessionId: 101,
        forceNewSession: false,
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("选择不可续接候选时提示自动回退原因，确认后回退启动并展示回退状态条", async () => {
    const user = userEvent.setup();
    const onLaunchManualRetro = vi.fn().mockResolvedValue({
      runId: 12,
      sessionId: 999,
      targetNodeId: "nd-cr",
      targetMemberName: "代码审查员",
      mode: "standalone_fallback",
      fallbackReason: "missing_provider_session_id",
    });

    renderSection({
      retroAdvice: makeAdvice(),
      onLaunchManualRetro,
    });

    const trigger = screen.getByRole("combobox", { name: "复盘对象" });
    await user.click(trigger);
    const options = await screen.findAllByRole("option");
    expect(options).toHaveLength(3);
    await user.click(options[2]);

    expect(
      screen.getByText(/原会话不可续接（缺少 providerSessionId）/),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "发起开发会话 Retro" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("自动回退为当前分支新开独立会话"),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "确认发起" }));

    await waitFor(() => {
      expect(onLaunchManualRetro).toHaveBeenCalledWith({
        targetNodeId: "nd-cr",
        targetSessionId: 102,
        forceNewSession: false,
      });
    });
    expect(await screen.findByRole("status")).toHaveTextContent(
      "已自动回退为新开独立复盘会话 #999（原因：缺少 providerSessionId）。",
    );
  });

  it("切换为新开模式并验证启动失败保留弹窗且展示行内错误", async () => {
    const user = userEvent.setup();
    const onLaunchManualRetro = vi.fn().mockResolvedValue(null);

    const { rerender } = renderSection({
      retroAdvice: makeAdvice(),
      onLaunchManualRetro,
      errorMessage: null,
    });

    await user.click(screen.getByRole("combobox", { name: "复盘对象" }));
    const options = await screen.findAllByRole("option");
    await user.click(options[1]);

    await user.click(
      screen.getByRole("button", { name: "发起开发会话 Retro" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("在当前分支新开独立会话"),
    ).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalRetroSection
          errorMessage="启动失败：成员无可用配置"
          retroAdvice={makeAdvice()}
          onLaunchManualRetro={onLaunchManualRetro}
        />
      </I18nProvider>,
    );
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "启动失败：成员无可用配置",
    );
    expect(screen.getAllByRole("alert", { hidden: true })).toHaveLength(1);
    await user.click(within(dialog).getByRole("button", { name: "确认发起" }));
    expect(onLaunchManualRetro).toHaveBeenCalledWith({
      targetNodeId: "nd-dev",
      targetSessionId: null,
      forceNewSession: true,
    });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("顺畅态默认收起目标选择器，支持展开手动发起；英文 locale 零中文混杂", async () => {
    const user = userEvent.setup();
    const onOpenRetro = vi.fn();
    const onLaunchManualRetro = vi.fn().mockResolvedValue(null);

    const { unmount } = renderSection({
      retroAdvice: makeAdvice({
        shouldRecommend: false,
        reasonCode: "clean_run",
        highFrictionSessionCount: 0,
        evidenceSummaryByDim: [],
      }),
      onOpenRetro,
      onLaunchManualRetro,
    });

    expect(screen.getByTestId("run-eval-retro-badge")).toHaveTextContent(
      "无需复盘",
    );
    expect(
      screen.queryByRole("combobox", { name: "复盘对象" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "仍要手动发起" }));
    expect(
      screen.getByRole("combobox", { name: "复盘对象" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "收起手动发起" }));
    expect(
      screen.queryByRole("combobox", { name: "复盘对象" }),
    ).not.toBeInTheDocument();
    unmount();

    renderSection(
      {
        retroAdvice: makeAdvice({
          reasonCode: "high_friction_detected",
          highFrictionSessionCount: 3,
          candidates: [
            {
              targetId: "resume:nd-dev:1:101",
              nodeId: "nd-dev",
              nodeName: "Code Impl",
              memberId: 11,
              memberName: "Dev",
              attempt: 1,
              sessionId: 101,
              providerSessionId: "p-1",
              mode: "resume",
              canResume: true,
              cannotResumeReason: null,
              isRecommended: true,
            },
          ],
          recommendedTargetId: "resume:nd-dev:1:101",
        }),
        onOpenRetro,
        onLaunchManualRetro,
      },
      "en",
    );

    const enSection = screen.getByTestId("run-eval-retro-section");
    expect(enSection.textContent).not.toMatch(/[\u4e00-\u9fff]/);
    expect(enSection).toHaveTextContent("Detected 3 high-friction session(s)");
  });

  it("retroAdvice 为 null 且无 onOpenRetro 时返回空；仅传 onOpenRetro 时保留 7 维取证入口", async () => {
    const user = userEvent.setup();
    const onOpenRetro = vi.fn();

    const { rerender, container } = renderSection({ retroAdvice: null });
    expect(container).toBeEmptyDOMElement();

    // clean 态且未传 onOpenRetro 时不渲染证据按钮
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalRetroSection
          retroAdvice={makeAdvice({
            shouldRecommend: false,
            reasonCode: "clean_run",
            evidenceSummaryByDim: [],
          })}
        />
      </I18nProvider>,
    );
    expect(
      screen.queryByRole("button", { name: "查看 7 维取证证据" }),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalRetroSection
          retroAdvice={null}
          onOpenRetro={onOpenRetro}
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "查看 7 维取证证据" }));
    expect(onOpenRetro).toHaveBeenCalledTimes(1);
  });

  it("覆盖空候选、无成员名候选、无 onOpenRetro、外层 errorMessage、isLaunching 禁用及 copy 回退分支", async () => {
    const user = userEvent.setup();
    const { rerender } = renderSection({
      retroAdvice: makeAdvice({
        recommendedTargetId: null,
        candidates: [],
      }),
      errorMessage: "外层启动失败",
      onLaunchManualRetro: vi.fn(),
    });

    expect(
      screen.getByText("当前运行暂无可选的智能体节点候选。"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "发起开发会话 Retro" }),
    ).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("外层启动失败");
    expect(
      screen.queryByRole("button", { name: "查看 7 维取证证据" }),
    ).not.toBeInTheDocument();

    // 有候选但未传 onLaunchManualRetro 时主按钮禁用
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalRetroSection
          retroAdvice={makeAdvice({
            recommendedTargetId: null,
          })}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("button", { name: "发起开发会话 Retro" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("combobox", { name: "复盘对象" }),
    ).toHaveTextContent("全栈开发 · 代码实现 (续接) · 第 2 次尝试");

    // resumed_dev_session 即使带 fallbackReason 也不展示回退条；standalone_fallback 无 fallbackReason 也不展示
    const onLaunchNoFallback = vi.fn().mockResolvedValue({
      runId: 12,
      sessionId: 777,
      targetNodeId: "nd-dev",
      targetMemberName: "全栈开发",
      mode: "resumed_dev_session",
      fallbackReason: "ignored_reason",
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalRetroSection
          retroAdvice={makeAdvice()}
          onLaunchManualRetro={onLaunchNoFallback}
        />
      </I18nProvider>,
    );
    await user.click(
      screen.getByRole("button", { name: "发起开发会话 Retro" }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "确认发起",
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    const onLaunchNullReason = vi.fn().mockResolvedValue({
      runId: 12,
      sessionId: 778,
      targetNodeId: "nd-dev",
      targetMemberName: "全栈开发",
      mode: "standalone_fallback",
      fallbackReason: null,
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalRetroSection
          retroAdvice={makeAdvice()}
          onLaunchManualRetro={onLaunchNullReason}
        />
      </I18nProvider>,
    );
    await user.click(
      screen.getByRole("button", { name: "发起开发会话 Retro" }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "确认发起",
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalRetroSection
          isLaunching
          retroAdvice={makeAdvice({
            reasonCode: "custom_unknown_reason",
            reason: "Custom backend reason",
            recommendedTargetId: "missing-id",
            candidates: [
              {
                targetId: "resume:nd-a:1:1",
                nodeId: "nd-a",
                nodeName: "节点甲",
                memberId: null,
                memberName: "",
                attempt: 1,
                sessionId: 1,
                providerSessionId: null,
                mode: "resume",
                canResume: false,
                cannotResumeReason: "custom_cannot_resume",
                isRecommended: false,
              },
            ],
          })}
          onLaunchManualRetro={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("Custom backend reason")).toBeInTheDocument();
    expect(
      screen.getByText(/原会话不可续接（custom_cannot_resume）/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "启动复盘会话中..." }),
    ).toBeDisabled();

    const onLaunch = vi.fn().mockResolvedValue({
      runId: 12,
      sessionId: 888,
      targetNodeId: "nd-a",
      targetMemberName: "",
      mode: "standalone_fallback",
      fallbackReason: "unknown_fallback_code",
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalRetroSection
          retroAdvice={makeAdvice({
            candidates: [
              {
                targetId: "resume:nd-a:1:1",
                nodeId: "nd-a",
                nodeName: "节点甲",
                memberId: null,
                memberName: "",
                attempt: 1,
                sessionId: 1,
                providerSessionId: null,
                mode: "resume",
                canResume: false,
                cannotResumeReason: null,
                isRecommended: true,
              },
            ],
            recommendedTargetId: "resume:nd-a:1:1",
          })}
          onLaunchManualRetro={onLaunch}
        />
      </I18nProvider>,
    );
    expect(screen.queryByText(/原会话不可续接/)).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "发起开发会话 Retro" }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认发起" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "unknown_fallback_code",
    );
  });

  it("recommendedTargetId 指向非首项候选时默认选中该候选而非首项", () => {
    renderSection({
      retroAdvice: makeAdvice({
        recommendedTargetId: "resume:nd-cr:1:102",
      }),
      onLaunchManualRetro: vi.fn(),
    });

    expect(
      screen.getByRole("combobox", { name: "复盘对象" }),
    ).toHaveTextContent("代码审查员 · 代码审查 (续接) · 第 1 次尝试");
  });
});
