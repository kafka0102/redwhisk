import { describe, expect, it } from "vitest";

import {
  buildSessionStartSteps,
  foldCommandSingleLine,
  formatSessionStartAgentDetail,
  type BuildSessionStartStepsInput,
} from "./session-start-progress";

const baseLabels: BuildSessionStartStepsInput["labels"] = {
  creatingWorktree: "创建工作树",
  worktreeBaseDetail: "基于 main",
  copyingWorktreeIncludes: "复制包含清单",
  runningSetupCommand: "执行初始化命令",
  startingSession: "启动会话",
  sendingInitialMessage: "发送首条消息",
};

describe("foldCommandSingleLine", () => {
  it("按换行拆行、逐行 trim、过滤空行并以分号折叠", () => {
    expect(foldCommandSingleLine("  a \n\n b \r\n c ")).toBe("a ; b ; c");
  });

  it("对单行命令去除首尾空白", () => {
    expect(foldCommandSingleLine("  pnpm install  ")).toBe("pnpm install");
  });

  it("空串或纯空白返回空字符串", () => {
    expect(foldCommandSingleLine("")).toBe("");
    expect(foldCommandSingleLine("  \n\r\n\t  ")).toBe("");
  });
});

describe("formatSessionStartAgentDetail", () => {
  it("双值均非空时以中点连接并 trim", () => {
    expect(
      formatSessionStartAgentDetail(" Claude Code ", " claude-sonnet-4 "),
    ).toBe("Claude Code · claude-sonnet-4");
  });

  it("仅左值非空时返回左值", () => {
    expect(formatSessionStartAgentDetail(" Claude Code ", null)).toBe(
      "Claude Code",
    );
    expect(formatSessionStartAgentDetail("Codex", "   ")).toBe("Codex");
  });

  it("仅右值非空时返回右值", () => {
    expect(formatSessionStartAgentDetail(undefined, " gpt-5 ")).toBe("gpt-5");
    expect(formatSessionStartAgentDetail("  ", "gpt-5")).toBe("gpt-5");
  });

  it("双值均为空或 null/undefined 时返回 null", () => {
    expect(formatSessionStartAgentDetail(null, undefined)).toBeNull();
    expect(formatSessionStartAgentDetail("  ", "")).toBeNull();
  });
});

describe("buildSessionStartSteps", () => {
  it("当前分支单步场景仅输出 starting_session", () => {
    const result = buildSessionStartSteps({
      expectsWorktreeCreation: false,
      agentDetail: "  Claude Code · sonnet  ",
      labels: baseLabels,
    });

    expect(result.activeIndex).toBe(0);
    expect(result.steps).toEqual([
      {
        key: "starting_session",
        label: "启动会话",
        detail: "Claude Code · sonnet",
        fullDetail: "Claude Code · sonnet",
        status: "active",
      },
    ]);
  });

  it("agentDetail 为空白或缺失时省略 detail 与 fullDetail", () => {
    const result = buildSessionStartSteps({
      expectsWorktreeCreation: false,
      agentDetail: "   ",
      labels: baseLabels,
    });

    expect(result.steps).toEqual([
      {
        key: "starting_session",
        label: "启动会话",
        detail: undefined,
        fullDetail: undefined,
        status: "active",
      },
    ]);
  });

  it("当前分支含发送首条消息时生成 2 步并折叠多行首条消息", () => {
    const result = buildSessionStartSteps({
      expectsWorktreeCreation: false,
      agentDetail: "Claude Code",
      includeInitialMessageStep: true,
      initialMessagePreview: "  修复登录态\r\n\r\n补充单测  ",
      labels: baseLabels,
    });

    expect(result.activeIndex).toBe(0);
    expect(result.steps.map((step) => step.key)).toEqual([
      "starting_session",
      "sending_initial_message",
    ]);
    expect(result.steps[1]).toEqual({
      key: "sending_initial_message",
      label: "发送首条消息",
      detail: "修复登录态 ; 补充单测",
      fullDetail: "修复登录态\r\n\r\n补充单测",
      status: "pending",
    });
  });

  it("包含首条消息步骤但预览为空时省略 detail 与 fullDetail", () => {
    const result = buildSessionStartSteps({
      expectsWorktreeCreation: false,
      includeInitialMessageStep: true,
      initialMessagePreview: "  \n  ",
      labels: baseLabels,
    });

    expect(result.steps[1]).toEqual({
      key: "sending_initial_message",
      label: "发送首条消息",
      detail: undefined,
      fullDetail: undefined,
      status: "pending",
    });
  });

  it("worktree 无 .worktreeinclude 且无 setup 命令时生成 2 步", () => {
    const result = buildSessionStartSteps({
      expectsWorktreeCreation: true,
      hasWorktreeInclude: false,
      worktreeSetupCommand: "  \n  ",
      agentDetail: "Codex",
      labels: baseLabels,
    });

    expect(result.activeIndex).toBe(0);
    expect(result.steps.map((step) => step.key)).toEqual([
      "creating_worktree",
      "starting_session",
    ]);
    expect(result.steps[0]).toMatchObject({
      key: "creating_worktree",
      label: "创建工作树",
      detail: "基于 main",
      fullDetail: "基于 main",
      status: "active",
    });
  });

  it("worktree 含 .worktreeinclude、多行 setup 与首条消息时严格按 5 步顺序输出", () => {
    const result = buildSessionStartSteps({
      expectsWorktreeCreation: true,
      hasWorktreeInclude: true,
      worktreeSetupCommand: "  pnpm install \n\n pnpm build  ",
      agentDetail: "Claude Code · opus",
      includeInitialMessageStep: true,
      initialMessagePreview: "Hello",
      labels: baseLabels,
    });

    expect(result.activeIndex).toBe(0);
    expect(result.steps.map((step) => step.key)).toEqual([
      "creating_worktree",
      "copying_worktree_includes",
      "running_setup_command",
      "starting_session",
      "sending_initial_message",
    ]);
    expect(result.steps[1]).toEqual({
      key: "copying_worktree_includes",
      label: "复制包含清单",
      detail: ".worktreeinclude",
      fullDetail: ".worktreeinclude",
      status: "pending",
    });
    expect(result.steps[2]).toEqual({
      key: "running_setup_command",
      label: "执行初始化命令",
      detail: "pnpm install ; pnpm build",
      fullDetail: "pnpm install \n\n pnpm build",
      status: "pending",
    });
  });

  it("支持自定义 worktreeIncludeDetail 默认值", () => {
    const result = buildSessionStartSteps({
      expectsWorktreeCreation: true,
      hasWorktreeInclude: true,
      labels: {
        ...baseLabels,
        worktreeIncludeDetail: "自定义 .worktreeinclude",
      },
    });

    expect(result.steps[1]).toMatchObject({
      key: "copying_worktree_includes",
      detail: "自定义 .worktreeinclude",
      fullDetail: "自定义 .worktreeinclude",
    });
  });

  it("copying_worktree_includes 优先采用 commandsByPhase 并对纯空白值沿 3 级回退链降级", () => {
    const fromCommand = buildSessionStartSteps({
      expectsWorktreeCreation: true,
      hasWorktreeInclude: true,
      reachedPhases: ["copying_worktree_includes"],
      commandsByPhase: {
        copying_worktree_includes: " .worktreeinclude.custom ",
      },
      labels: {
        ...baseLabels,
        worktreeIncludeDetail: "自定义 .worktreeinclude",
      },
    });

    expect(fromCommand.steps[1]).toMatchObject({
      key: "copying_worktree_includes",
      detail: ".worktreeinclude.custom",
      fullDetail: ".worktreeinclude.custom",
    });

    const fromLabel = buildSessionStartSteps({
      expectsWorktreeCreation: true,
      hasWorktreeInclude: true,
      reachedPhases: ["copying_worktree_includes"],
      commandsByPhase: {
        copying_worktree_includes: "   ",
      },
      labels: {
        ...baseLabels,
        worktreeIncludeDetail: "自定义 .worktreeinclude",
      },
    });

    expect(fromLabel.steps[1]).toMatchObject({
      key: "copying_worktree_includes",
      detail: "自定义 .worktreeinclude",
      fullDetail: "自定义 .worktreeinclude",
    });

    const fromDefault = buildSessionStartSteps({
      expectsWorktreeCreation: true,
      hasWorktreeInclude: true,
      reachedPhases: ["copying_worktree_includes"],
      commandsByPhase: {
        copying_worktree_includes: "   ",
      },
      labels: {
        ...baseLabels,
        worktreeIncludeDetail: "  \t  ",
      },
    });

    expect(fromDefault.steps[1]).toMatchObject({
      key: "copying_worktree_includes",
      detail: ".worktreeinclude",
      fullDetail: ".worktreeinclude",
    });
  });

  it("hasWorktreeInclude 为 false 时收到 copying_worktree_includes 事件能在正确位置动态插步", () => {
    const result = buildSessionStartSteps({
      expectsWorktreeCreation: true,
      hasWorktreeInclude: false,
      worktreeSetupCommand: "pnpm install",
      agentDetail: "Codex",
      reachedPhases: ["creating_worktree", "copying_worktree_includes"],
      commandsByPhase: {
        creating_worktree: "git worktree add -B feat/a '/tmp/work tree' main",
        copying_worktree_includes: ".worktreeinclude",
      },
      labels: baseLabels,
    });

    expect(result.activeIndex).toBe(1);
    expect(result.steps.map((step) => [step.key, step.status])).toEqual([
      ["creating_worktree", "done"],
      ["copying_worktree_includes", "active"],
      ["running_setup_command", "pending"],
      ["starting_session", "pending"],
    ]);
    expect(result.steps[0]).toMatchObject({
      detail: "git worktree add -B feat/a '/tmp/work tree' main",
      fullDetail: "git worktree add -B feat/a '/tmp/work tree' main",
    });
    expect(result.steps[1].detail).toBe(".worktreeinclude");
  });

  it("重开场景 expectsWorktreeCreation 为 false 时收到运行时建树与拷贝事件能动态插步", () => {
    const result = buildSessionStartSteps({
      expectsWorktreeCreation: false,
      agentDetail: "Claude Code",
      reachedPhases: [
        "creating_worktree",
        "copying_worktree_includes",
        "running_setup_command",
      ],
      commandsByPhase: {
        creating_worktree: "git worktree add /tmp/wt origin/feat",
        running_setup_command: "make setup\nmake check",
      },
      labels: baseLabels,
    });

    expect(result.activeIndex).toBe(2);
    expect(result.steps.map((step) => [step.key, step.status])).toEqual([
      ["creating_worktree", "done"],
      ["copying_worktree_includes", "done"],
      ["running_setup_command", "active"],
      ["starting_session", "pending"],
    ]);
    expect(result.steps[2]).toMatchObject({
      detail: "make setup ; make check",
      fullDetail: "make setup\nmake check",
    });
  });

  it("单调推进：收到更后阶段后再收到乱序旧阶段不回退", () => {
    const result = buildSessionStartSteps({
      expectsWorktreeCreation: true,
      hasWorktreeInclude: true,
      worktreeSetupCommand: "pnpm install",
      agentDetail: "Claude Code",
      reachedPhases: [
        "creating_worktree",
        "running_setup_command",
        "copying_worktree_includes",
        "creating_worktree",
      ],
      labels: baseLabels,
    });

    expect(result.activeIndex).toBe(2);
    expect(result.steps.map((step) => [step.key, step.status])).toEqual([
      ["creating_worktree", "done"],
      ["copying_worktree_includes", "done"],
      ["running_setup_command", "active"],
      ["starting_session", "pending"],
    ]);
  });

  it("重复事件保持相同 activeIndex 并覆盖更新命令明细", () => {
    const result = buildSessionStartSteps({
      expectsWorktreeCreation: true,
      hasWorktreeInclude: true,
      worktreeSetupCommand: "pnpm install",
      reachedPhases: ["running_setup_command", "running_setup_command"],
      commandsByPhase: {
        running_setup_command: "pnpm install --frozen-lockfile\npnpm codegen",
      },
      labels: baseLabels,
    });

    expect(result.activeIndex).toBe(2);
    expect(result.steps[2]).toMatchObject({
      status: "active",
      detail: "pnpm install --frozen-lockfile ; pnpm codegen",
      fullDetail: "pnpm install --frozen-lockfile\npnpm codegen",
    });
  });

  it("运行时收到 running_setup_command 但无命令字符串时省略 detail", () => {
    const result = buildSessionStartSteps({
      expectsWorktreeCreation: false,
      reachedPhases: ["running_setup_command"],
      commandsByPhase: {
        running_setup_command: "   ",
      },
      labels: baseLabels,
    });

    expect(result.activeIndex).toBe(0);
    expect(result.steps[0]).toEqual({
      key: "running_setup_command",
      label: "执行初始化命令",
      detail: undefined,
      fullDetail: undefined,
      status: "active",
    });
  });

  it("expectsWorktreeCreation 为 false 时即使传入 hasWorktreeInclude 与 worktreeSetupCommand 也不预设建树步骤", () => {
    const result = buildSessionStartSteps({
      expectsWorktreeCreation: false,
      hasWorktreeInclude: true,
      worktreeSetupCommand: "pnpm install",
      agentDetail: "Codex",
      labels: baseLabels,
    });

    expect(result.steps.map((step) => step.key)).toEqual(["starting_session"]);
  });

  it("省略 worktreeBaseDetail 与 sendingInitialMessage 时安全回退", () => {
    const result = buildSessionStartSteps({
      expectsWorktreeCreation: true,
      includeInitialMessageStep: true,
      initialMessagePreview: "Ping",
      labels: {
        creatingWorktree: "创建工作树",
        copyingWorktreeIncludes: "复制包含清单",
        runningSetupCommand: "执行初始化命令",
        startingSession: "启动会话",
      },
    });

    expect(result.steps[0].detail).toBeUndefined();
    expect(result.steps[0].fullDetail).toBeUndefined();
    expect(result.steps[2]).toMatchObject({
      key: "sending_initial_message",
      label: "",
      detail: "Ping",
    });
  });
});
