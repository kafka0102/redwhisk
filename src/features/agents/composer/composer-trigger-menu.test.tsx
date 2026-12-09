import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  ComposerTriggerMenu,
  type ComposerTriggerMenuProps,
} from "./composer-trigger-menu";
import type { RankedAgentSkill, RankedSlashCommand } from "./composer-trigger";

function createSkill(
  overrides: Partial<RankedAgentSkill> = {},
): RankedAgentSkill {
  return {
    name: "tdd",
    path: "/repo/.agents/skills/tdd/SKILL.md",
    agentType: "codex",
    scope: "project",
    projectId: 1,
    sourceRoot: "/repo/.agents/skills",
    description: "Test driven workflow",
    userInvocable: true,
    disableModelInvocation: false,
    overridesGlobal: false,
    score: 0,
    ...overrides,
  };
}

function createCommand(
  overrides: Partial<RankedSlashCommand> = {},
): RankedSlashCommand {
  return {
    name: "review",
    description: "Review changes",
    inputHint: "[instructions]",
    source: "built_in",
    score: 0,
    ...overrides,
  };
}

function renderMenu(
  overrides: Partial<ComposerTriggerMenuProps> = {},
  locale: "zh" | "en" = "zh",
) {
  const defaultProps: ComposerTriggerMenuProps = {
    open: true,
    kind: "skill",
    skills: [],
    commands: [],
    highlightedIndex: 0,
    onHighlightIndex: vi.fn(),
    onSelectSkill: vi.fn(),
    onSelectCommand: vi.fn(),
    ...overrides,
  };

  return {
    ...render(
      <I18nProvider initialLocale={locale}>
        <ComposerTriggerMenu {...defaultProps} />
      </I18nProvider>,
    ),
    props: defaultProps,
  };
}

describe("ComposerTriggerMenu", () => {
  it("open 为 false 时不渲染弹窗", () => {
    renderMenu({
      open: false,
      skills: [createSkill()],
    });

    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("在 $ Skill 模式渲染标题、刷新按钮、来源角标、高亮与选择交互", () => {
    const onHighlightIndex = vi.fn();
    const onSelectSkill = vi.fn();
    const onRefreshSkills = vi.fn();
    const skills = [
      createSkill({
        name: "tdd",
        scope: "project",
        overridesGlobal: false,
        description: "Project only skill",
      }),
      createSkill({
        name: "debug",
        scope: "project",
        overridesGlobal: true,
        description: "Overrides global skill",
      }),
      createSkill({
        name: "lint",
        scope: "global",
        overridesGlobal: false,
        description: null,
      }),
    ];

    renderMenu({
      kind: "skill",
      skills,
      totalSkillsCount: 3,
      highlightedIndex: 1,
      onHighlightIndex,
      onSelectSkill,
      onRefreshSkills,
    });

    expect(screen.getByText("Skill")).toBeInTheDocument();
    const refreshButton = screen.getByRole("button", { name: "刷新技能" });
    expect(refreshButton).toBeEnabled();
    expect(refreshButton.querySelector("svg")).not.toHaveClass("animate-spin");

    const mouseDownRefresh = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    refreshButton.dispatchEvent(mouseDownRefresh);
    expect(mouseDownRefresh.defaultPrevented).toBe(true);

    fireEvent.click(refreshButton);
    expect(onRefreshSkills).toHaveBeenCalledTimes(1);

    const listbox = screen.getByRole("listbox");
    expect(listbox).toBeInTheDocument();

    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(3);
    expect(options[0]).toHaveAttribute("aria-selected", "false");
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    expect(options[2]).toHaveAttribute("aria-selected", "false");

    expect(screen.getByText("$tdd")).toBeInTheDocument();
    expect(screen.getByText("项目")).toBeInTheDocument();
    expect(screen.getByText("$debug")).toBeInTheDocument();
    expect(screen.getByText("项目覆盖")).toBeInTheDocument();
    expect(screen.getByText("$lint")).toBeInTheDocument();
    expect(screen.getByText("全局")).toBeInTheDocument();

    fireEvent.mouseEnter(options[2]);
    expect(onHighlightIndex).toHaveBeenCalledWith(2);

    const mouseDownOption = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    options[0].dispatchEvent(mouseDownOption);
    expect(mouseDownOption.defaultPrevented).toBe(true);
    expect(onSelectSkill).toHaveBeenCalledWith(skills[0]);
    expect(
      screen.getByText("↑↓ 选择 · Enter/Tab 插入 · Esc 关闭"),
    ).toBeInTheDocument();
  });

  it("在 $ 模式刷新中禁用按钮并展示旋转动画，且空态/报错态仍保留刷新按钮", () => {
    const onRefreshSkills = vi.fn();
    const { rerender } = renderMenu({
      kind: "skill",
      skills: [],
      totalSkillsCount: 0,
      isRefreshing: true,
      onRefreshSkills,
    });

    const refreshBtn = screen.getByRole("button", { name: "刷新技能" });
    expect(refreshBtn).toBeDisabled();
    expect(refreshBtn.querySelector("svg")).toHaveClass("animate-spin");
    expect(screen.getByText("暂无可用技能")).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <ComposerTriggerMenu
          open
          kind="skill"
          skills={[]}
          commands={[]}
          totalSkillsCount={2}
          isLoading={false}
          error="Scan failed"
          highlightedIndex={0}
          onHighlightIndex={vi.fn()}
          onSelectSkill={vi.fn()}
          onSelectCommand={vi.fn()}
          onRefreshSkills={onRefreshSkills}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("Scan failed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新技能" })).toBeEnabled();
  });

  it("在 $ 模式精准区分加载中与有技能但查询无匹配空态", () => {
    const { rerender } = renderMenu({
      kind: "skill",
      skills: [],
      totalSkillsCount: 0,
      isLoading: true,
    });

    expect(screen.getByText("正在加载技能...")).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <ComposerTriggerMenu
          open
          kind="skill"
          skills={[]}
          commands={[]}
          totalSkillsCount={4}
          isLoading={false}
          highlightedIndex={0}
          onHighlightIndex={vi.fn()}
          onSelectSkill={vi.fn()}
          onSelectCommand={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("无匹配技能")).toBeInTheDocument();
  });

  it("描述溢出时在高亮或悬停行展示完整描述 Tooltip，未溢出时不展示", () => {
    const longDescription =
      "Very long skill description that overflows single line width in trigger menu";
    const { container, rerender } = renderMenu({
      kind: "skill",
      skills: [
        createSkill({ name: "tdd", description: longDescription }),
        createSkill({ name: "plain", description: "Short" }),
      ],
      totalSkillsCount: 2,
      highlightedIndex: 0,
    });

    const descNodes = container.querySelectorAll(
      ".agents-composer__trigger-item-desc",
    );
    expect(descNodes).toHaveLength(2);

    Object.defineProperty(descNodes[0], "clientWidth", {
      configurable: true,
      value: 100,
    });
    Object.defineProperty(descNodes[0], "scrollWidth", {
      configurable: true,
      value: 260,
    });
    Object.defineProperty(descNodes[1], "clientWidth", {
      configurable: true,
      value: 100,
    });
    Object.defineProperty(descNodes[1], "scrollWidth", {
      configurable: true,
      value: 50,
    });

    // Trigger hover check on first option
    const options = screen.getAllByRole("option");
    fireEvent.mouseEnter(options[0]);
    expect(options[0]).toHaveAttribute("title", longDescription);
    expect(screen.getByRole("tooltip")).toHaveTextContent(longDescription);

    // Move to non-overflowing item
    rerender(
      <I18nProvider initialLocale="zh">
        <ComposerTriggerMenu
          open
          kind="skill"
          skills={[
            createSkill({ name: "tdd", description: longDescription }),
            createSkill({ name: "plain", description: "Short" }),
          ]}
          commands={[]}
          totalSkillsCount={2}
          highlightedIndex={1}
          onHighlightIndex={vi.fn()}
          onSelectSkill={vi.fn()}
          onSelectCommand={vi.fn()}
        />
      </I18nProvider>,
    );

    fireEvent.mouseEnter(screen.getAllByRole("option")[1]);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("省略 totalSkillsCount / totalCommandsCount / availability 时按默认空态安全回退", () => {
    const { rerender } = renderMenu({
      kind: "skill",
      skills: [],
    });
    expect(screen.getByText("暂无可用技能")).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <ComposerTriggerMenu
          open
          kind="slash-command"
          skills={[]}
          commands={[]}
          highlightedIndex={0}
          onHighlightIndex={vi.fn()}
          onSelectSkill={vi.fn()}
          onSelectCommand={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByText("会话连接建立后自动同步可用命令"),
    ).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <ComposerTriggerMenu
          open
          kind="slash-command"
          skills={[]}
          commands={[]}
          availability="ready"
          highlightedIndex={0}
          onHighlightIndex={vi.fn()}
          onSelectSkill={vi.fn()}
          onSelectCommand={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("当前 Agent 无可用原生命令")).toBeInTheDocument();
  });

  it("不触发 mouseEnter 时，仅由 highlightedIndex 变化经 requestAnimationFrame 测量并显示/隐藏溢出 Tooltip", () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((cb) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      });
    const cancelRafSpy = vi
      .spyOn(window, "cancelAnimationFrame")
      .mockImplementation(() => {});

    try {
      const longDescription =
        "Very long skill description that overflows single line width in trigger menu";
      const skills = [
        createSkill({ name: "tdd", description: longDescription }),
        createSkill({ name: "plain", description: "Short" }),
      ];

      const { container, rerender } = renderMenu({
        kind: "skill",
        skills,
        totalSkillsCount: 2,
        highlightedIndex: 1,
      });

      const descNodes = container.querySelectorAll(
        ".agents-composer__trigger-item-desc",
      );
      Object.defineProperty(descNodes[0], "clientWidth", {
        configurable: true,
        value: 100,
      });
      Object.defineProperty(descNodes[0], "scrollWidth", {
        configurable: true,
        value: 260,
      });
      Object.defineProperty(descNodes[1], "clientWidth", {
        configurable: true,
        value: 100,
      });
      Object.defineProperty(descNodes[1], "scrollWidth", {
        configurable: true,
        value: 50,
      });

      act(() => {
        while (rafCallbacks.length > 0) {
          rafCallbacks.shift()?.(0);
        }
      });
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

      rerender(
        <I18nProvider initialLocale="zh">
          <ComposerTriggerMenu
            open
            kind="skill"
            skills={skills}
            commands={[]}
            totalSkillsCount={2}
            highlightedIndex={0}
            onHighlightIndex={vi.fn()}
            onSelectSkill={vi.fn()}
            onSelectCommand={vi.fn()}
          />
        </I18nProvider>,
      );

      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
      act(() => {
        while (rafCallbacks.length > 0) {
          rafCallbacks.shift()?.(0);
        }
      });
      expect(screen.getByRole("tooltip")).toHaveTextContent(longDescription);
      expect(screen.getAllByRole("option")[0]).toHaveAttribute(
        "title",
        longDescription,
      );

      rerender(
        <I18nProvider initialLocale="zh">
          <ComposerTriggerMenu
            open
            kind="skill"
            skills={skills}
            commands={[]}
            totalSkillsCount={2}
            highlightedIndex={1}
            onHighlightIndex={vi.fn()}
            onSelectSkill={vi.fn()}
            onSelectCommand={vi.fn()}
          />
        </I18nProvider>,
      );

      act(() => {
        while (rafCallbacks.length > 0) {
          rafCallbacks.shift()?.(0);
        }
      });
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
      expect(cancelRafSpy).toHaveBeenCalled();
    } finally {
      rafSpy.mockRestore();
      cancelRafSpy.mockRestore();
    }
  });

  it("在列表清空、键盘移动 highlightedIndex 与模式切换时清除 hoveredIndex 残留且 mouseLeave 清除悬停 Tooltip", () => {
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.set(id, cb);
      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      rafCallbacks.delete(id);
    });
    const flushRaf = () => {
      act(() => {
        while (rafCallbacks.size > 0) {
          const pending = [...rafCallbacks.values()];
          rafCallbacks.clear();
          for (const cb of pending) {
            cb(0);
          }
        }
      });
    };

    try {
      const longSkillDesc =
        "Very long skill description that overflows single line width in trigger menu";
      const longCmdDesc =
        "Long native slash command description exceeding container width";
      const skills = [
        createSkill({ name: "tdd", description: longSkillDesc }),
        createSkill({ name: "plain", description: "Short" }),
        createSkill({ name: "extra", description: "Short two" }),
      ];
      const commands = [
        createCommand({ name: "review", description: longCmdDesc }),
        createCommand({ name: "compact", description: "Short cmd" }),
        createCommand({ name: "help", description: "Short help" }),
      ];

      const { container, rerender } = renderMenu({
        kind: "skill",
        skills,
        totalSkillsCount: 3,
        highlightedIndex: 1,
      });

      const assignWidths = (overflowFirst: boolean) => {
        const descNodes = container.querySelectorAll(
          ".agents-composer__trigger-item-desc",
        );
        descNodes.forEach((node, idx) => {
          Object.defineProperty(node, "clientWidth", {
            configurable: true,
            value: 100,
          });
          Object.defineProperty(node, "scrollWidth", {
            configurable: true,
            value: overflowFirst && idx === 0 ? 260 : 50,
          });
        });
      };

      assignWidths(true);
      flushRaf();
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

      // 1. 悬停在溢出第 0 项，随后 mouseLeave(listbox) 确切清除悬停 Tooltip 与 hoveredIndex
      fireEvent.mouseEnter(screen.getAllByRole("option")[0]);
      expect(screen.getByRole("tooltip")).toHaveTextContent(longSkillDesc);
      flushRaf();
      fireEvent.mouseLeave(screen.getByRole("listbox"));
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
      flushRaf();
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

      // 2. 再次悬停第 0 项，键盘导航改变 highlightedIndex (1 -> 2 -> 1) 后不再被旧悬停抢占
      fireEvent.mouseEnter(screen.getAllByRole("option")[0]);
      expect(screen.getByRole("tooltip")).toHaveTextContent(longSkillDesc);
      flushRaf();

      rerender(
        <I18nProvider initialLocale="zh">
          <ComposerTriggerMenu
            open
            kind="skill"
            skills={skills}
            commands={[]}
            totalSkillsCount={3}
            highlightedIndex={2}
            onHighlightIndex={vi.fn()}
            onSelectSkill={vi.fn()}
            onSelectCommand={vi.fn()}
          />
        </I18nProvider>,
      );
      flushRaf();
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

      rerender(
        <I18nProvider initialLocale="zh">
          <ComposerTriggerMenu
            open
            kind="skill"
            skills={skills}
            commands={[]}
            totalSkillsCount={3}
            highlightedIndex={1}
            onHighlightIndex={vi.fn()}
            onSelectSkill={vi.fn()}
            onSelectCommand={vi.fn()}
          />
        </I18nProvider>,
      );
      flushRaf();
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

      // 3. 悬停第 0 项后列表清空再恢复，Tooltip 在空态同步隐藏且恢复后不被残留悬停抢占
      fireEvent.mouseEnter(screen.getAllByRole("option")[0]);
      expect(screen.getByRole("tooltip")).toHaveTextContent(longSkillDesc);
      flushRaf();

      rerender(
        <I18nProvider initialLocale="zh">
          <ComposerTriggerMenu
            open
            kind="skill"
            skills={[]}
            commands={[]}
            totalSkillsCount={3}
            highlightedIndex={1}
            onHighlightIndex={vi.fn()}
            onSelectSkill={vi.fn()}
            onSelectCommand={vi.fn()}
          />
        </I18nProvider>,
      );
      expect(screen.getByText("无匹配技能")).toBeInTheDocument();
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
      flushRaf();
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

      rerender(
        <I18nProvider initialLocale="zh">
          <ComposerTriggerMenu
            open
            kind="skill"
            skills={skills}
            commands={[]}
            totalSkillsCount={3}
            highlightedIndex={1}
            onHighlightIndex={vi.fn()}
            onSelectSkill={vi.fn()}
            onSelectCommand={vi.fn()}
          />
        </I18nProvider>,
      );
      assignWidths(true);
      flushRaf();
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

      // 4. 悬停第 0 项后切换模式到同等条数的 slash-command，同步清理 Tooltip 并清除旧 hoveredIndex 不抢占 highlightedIndex=1
      fireEvent.mouseEnter(screen.getAllByRole("option")[0]);
      expect(screen.getByRole("tooltip")).toHaveTextContent(longSkillDesc);
      flushRaf();

      rerender(
        <I18nProvider initialLocale="zh">
          <ComposerTriggerMenu
            open
            kind="slash-command"
            skills={[]}
            commands={commands}
            totalCommandsCount={3}
            availability="ready"
            highlightedIndex={1}
            onHighlightIndex={vi.fn()}
            onSelectSkill={vi.fn()}
            onSelectCommand={vi.fn()}
          />
        </I18nProvider>,
      );
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
      assignWidths(true);
      flushRaf();
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
      fireEvent.mouseEnter(screen.getAllByRole("option")[0]);
      expect(screen.getByRole("tooltip")).toHaveTextContent(longCmdDesc);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("在 / 原生命令模式隐藏刷新按钮与来源角标并支持点击选词", () => {
    const onSelectCommand = vi.fn();
    const commands = [
      createCommand({
        name: "review",
        description: "Review local changes",
        inputHint: "[instructions]",
      }),
      createCommand({
        name: "compact",
        description: null,
        inputHint: null,
      }),
    ];

    renderMenu({
      kind: "slash-command",
      commands,
      totalCommandsCount: 2,
      availability: "ready",
      highlightedIndex: 0,
      onSelectCommand,
    });

    expect(screen.getByText("原生命令")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "刷新技能" }),
    ).not.toBeInTheDocument();

    expect(screen.getByText("/review")).toBeInTheDocument();
    expect(screen.getByText("[instructions]")).toBeInTheDocument();
    expect(screen.getByText("Review local changes")).toBeInTheDocument();
    expect(screen.getByText("/compact")).toBeInTheDocument();
    expect(screen.queryByText("项目")).not.toBeInTheDocument();
    expect(screen.queryByText("全局")).not.toBeInTheDocument();

    const options = screen.getAllByRole("option");
    fireEvent.mouseDown(options[1]);
    expect(onSelectCommand).toHaveBeenCalledWith(commands[1]);
  });

  it("在 / 模式精准区分 unsupported / pending_connection / ready 无命令 / 查询无匹配四分支", () => {
    const { rerender } = renderMenu({
      kind: "slash-command",
      commands: [],
      totalCommandsCount: 0,
      availability: "unsupported",
    });

    expect(
      screen.getByText("当前 Agent 不支持结构化 / 命令"),
    ).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <ComposerTriggerMenu
          open
          kind="slash-command"
          skills={[]}
          commands={[]}
          totalCommandsCount={0}
          availability="pending_connection"
          highlightedIndex={0}
          onHighlightIndex={vi.fn()}
          onSelectSkill={vi.fn()}
          onSelectCommand={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByText("会话连接建立后自动同步可用命令"),
    ).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <ComposerTriggerMenu
          open
          kind="slash-command"
          skills={[]}
          commands={[]}
          totalCommandsCount={0}
          availability="ready"
          highlightedIndex={0}
          onHighlightIndex={vi.fn()}
          onSelectSkill={vi.fn()}
          onSelectCommand={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("当前 Agent 无可用原生命令")).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <ComposerTriggerMenu
          open
          kind="slash-command"
          skills={[]}
          commands={[]}
          totalCommandsCount={3}
          availability="ready"
          highlightedIndex={0}
          onHighlightIndex={vi.fn()}
          onSelectSkill={vi.fn()}
          onSelectCommand={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("无匹配命令")).toBeInTheDocument();
  });

  it("在 / 模式正确渲染加载态与错误态，以及英文文案", () => {
    const { rerender } = renderMenu(
      {
        kind: "slash-command",
        commands: [],
        totalCommandsCount: 0,
        availability: "pending_connection",
        isLoading: true,
      },
      "en",
    );

    expect(screen.getByText("Slash Commands")).toBeInTheDocument();
    expect(screen.getByText("Loading commands...")).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <ComposerTriggerMenu
          open
          kind="slash-command"
          skills={[]}
          commands={[]}
          totalCommandsCount={0}
          availability="ready"
          isLoading={false}
          error="Failed to load commands"
          highlightedIndex={0}
          onHighlightIndex={vi.fn()}
          onSelectSkill={vi.fn()}
          onSelectCommand={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("Failed to load commands")).toBeInTheDocument();
  });

  it("覆盖可选回调缺省、listbox mouseLeave、scrollIntoView 与斜杠命令超长描述 Tooltip", () => {
    const scrollIntoViewMock = vi.fn();
    const { container, rerender } = renderMenu({
      kind: "skill",
      skills: [createSkill({ name: "tdd", description: "Short" })],
      highlightedIndex: 0,
    });

    // 省略 onRefreshSkills 时点击刷新按钮安全空转
    const refreshBtn = screen.getByRole("button", { name: "刷新技能" });
    fireEvent.click(refreshBtn);

    const firstOption = screen.getByRole("option");
    firstOption.scrollIntoView = scrollIntoViewMock;

    const listbox = screen.getByRole("listbox");
    fireEvent.mouseEnter(firstOption);
    fireEvent.mouseLeave(listbox);

    // 切换到斜杠命令模式并验证超长描述触发 tooltip 与 scrollIntoView
    const longCommandDesc =
      "Long native slash command description exceeding container width";
    rerender(
      <I18nProvider initialLocale="zh">
        <ComposerTriggerMenu
          open
          kind="slash-command"
          skills={[]}
          commands={[
            createCommand({ name: "review", description: longCommandDesc }),
            createCommand({ name: "compact", description: "Compact thread" }),
          ]}
          availability="ready"
          highlightedIndex={0}
          onHighlightIndex={vi.fn()}
          onSelectSkill={vi.fn()}
          onSelectCommand={vi.fn()}
        />
      </I18nProvider>,
    );

    const cmdOptions = screen.getAllByRole("option");
    cmdOptions[1].scrollIntoView = scrollIntoViewMock;
    const descNodes = container.querySelectorAll(
      ".agents-composer__trigger-item-desc",
    );
    Object.defineProperty(descNodes[0], "clientWidth", {
      configurable: true,
      value: 80,
    });
    Object.defineProperty(descNodes[0], "scrollWidth", {
      configurable: true,
      value: 240,
    });

    fireEvent.mouseEnter(cmdOptions[0]);
    fireEvent.mouseEnter(cmdOptions[0]);
    expect(screen.getByRole("tooltip")).toHaveTextContent(longCommandDesc);

    rerender(
      <I18nProvider initialLocale="zh">
        <ComposerTriggerMenu
          open
          kind="slash-command"
          skills={[]}
          commands={[
            createCommand({ name: "review", description: longCommandDesc }),
            createCommand({ name: "compact", description: "Compact thread" }),
          ]}
          availability="ready"
          highlightedIndex={1}
          onHighlightIndex={vi.fn()}
          onSelectSkill={vi.fn()}
          onSelectCommand={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: "nearest" });

    // 关闭弹窗后卸载内部内容
    rerender(
      <I18nProvider initialLocale="zh">
        <ComposerTriggerMenu
          open={false}
          kind="slash-command"
          skills={[]}
          commands={[]}
          highlightedIndex={0}
          onHighlightIndex={vi.fn()}
          onSelectSkill={vi.fn()}
          onSelectCommand={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
