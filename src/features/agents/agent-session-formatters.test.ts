import { describe, expect, it } from "vitest";

import i18n from "../../shared/i18n/i18n-instance";
import { createMessagesProxy } from "../../shared/i18n/messages-bridge";
import { makeAgentSession } from "../../test/agent-session-fixture";
import type { AgentSessionListItem } from "./agent-session-commands";
import {
  formatDuration,
  formatProcessingDuration,
  formatSessionOutputLine,
  formatSessionStatusLabel,
  formatSessionTokenCount,
  formatSessionTokenHitRate,
  getSessionEndedAt,
  getSessionStatusTone,
  isAgentTurnActivelyRunning,
  resolveSessionBranchName,
  shouldShowRunningSpinner,
} from "./agent-session-formatters";

describe("formatDuration", () => {
  it("returns dash for non-positive input", () => {
    expect(formatDuration(0, "zh")).toBe("-");
    expect(formatDuration(999, "en")).toBe("-");
  });

  it("formats seconds", () => {
    expect(formatDuration(1000, "zh")).toBe("1秒");
    expect(formatDuration(59_000, "en")).toBe("59s");
  });

  it("formats minutes and seconds", () => {
    expect(formatDuration(184_000, "en")).toBe("3m 4s");
    expect(formatDuration(184_000, "zh")).toBe("3分4秒");
  });

  it("formats hours, minutes and seconds", () => {
    expect(formatDuration(3_964_000, "en")).toBe("1h 6m 4s");
    expect(formatDuration(3_964_000, "zh")).toBe("1小时6分4秒");
  });
});

describe("getSessionEndedAt", () => {
  const base = makeSession();

  it("returns null while the session is still running", () => {
    expect(
      getSessionEndedAt({
        ...base,
        status: "running",
        closedAt: null,
        lastOutputAt: 1_780_365_826_523,
        startupModel: null,
        tokenInput: null,
        tokenOutput: null,
        tokenCache: null,
      }),
    ).toBeNull();
  });

  it("returns closedAt after the session has ended", () => {
    expect(
      getSessionEndedAt({
        ...base,
        status: "closed",
        closedAt: 1_780_377_000_000,
        lastOutputAt: 1_780_365_826_523,
        startupModel: null,
        tokenInput: null,
        tokenOutput: null,
        tokenCache: null,
      }),
    ).toBe(1_780_377_000_000);
  });
});

describe("formatProcessingDuration", () => {
  const base = makeSession();

  it("returns dash for null session", () => {
    expect(formatProcessingDuration(null, "zh")).toBe("-");
  });

  it("returns dash when the wall-clock span is missing or non-positive", () => {
    expect(
      formatProcessingDuration({ ...base, displayMode: "tui" }, "zh"),
    ).toBe("-");
    expect(
      formatProcessingDuration(
        { ...base, displayMode: "tui", startedAt: 1_000, closedAt: 1_000 },
        "en",
      ),
    ).toBe("-");
    expect(
      formatProcessingDuration(
        {
          ...base,
          displayMode: "tui",
          status: "closed",
          startedAt: 1_000,
          closedAt: null,
        },
        "en",
      ),
    ).toBe("-");
  });

  it("shows the accumulated processing duration for a closed json session", () => {
    expect(
      formatProcessingDuration(
        {
          ...base,
          displayMode: "json",
          startedAt: 1_000,
          closedAt: 185_000,
          processingMs: 60_000,
        },
        "en",
      ),
    ).toBe("1m 0s");
    expect(
      formatProcessingDuration(
        {
          ...base,
          displayMode: "json",
          startedAt: 1_000,
          closedAt: 185_000,
          processingMs: 60_000,
        },
        "zh",
      ),
    ).toBe("1分0秒");
  });

  it("shows the accumulated processing duration for a running json session without growing with the wall clock", () => {
    const startedAt = 1_789_352_695_333;
    const session = {
      ...base,
      displayMode: "json",
      status: "running",
      startedAt,
      closedAt: null,
      processingMs: 1_502_399,
    } satisfies AgentSessionListItem;
    expect(
      formatProcessingDuration(session, "zh", startedAt + 24_797_314),
    ).toBe("25分2秒");
    expect(
      formatProcessingDuration(session, "zh", startedAt + 999_999_999),
    ).toBe("25分2秒");
  });

  it("falls back to wall-clock for a tui session", () => {
    expect(
      formatProcessingDuration(
        { ...base, displayMode: "tui", startedAt: 1_000, closedAt: 185_000 },
        "en",
      ),
    ).toBe("3m 4s");
    expect(
      formatProcessingDuration(
        { ...base, displayMode: "tui", startedAt: 1_000, closedAt: 185_000 },
        "zh",
      ),
    ).toBe("3分4秒");
    expect(
      formatProcessingDuration(
        {
          ...base,
          displayMode: "tui",
          status: "running",
          startedAt: 1_000,
          closedAt: null,
        },
        "en",
        185_000,
      ),
    ).toBe("3m 4s");
  });

  it("shows the accumulated processing duration for a tui session when available", () => {
    const startedAt = 1_789_352_695_333;
    const session = {
      ...base,
      displayMode: "tui",
      status: "running",
      startedAt,
      closedAt: null,
      processingMs: 90_000,
    } satisfies AgentSessionListItem;
    expect(
      formatProcessingDuration(session, "zh", startedAt + 24_797_314),
    ).toBe("1分30秒");
    expect(
      formatProcessingDuration(
        { ...session, status: "closed", closedAt: startedAt + 185_000 },
        "zh",
        startedAt + 999_999_999,
      ),
    ).toBe("1分30秒");
  });

  it("falls back to wall-clock when the accumulated duration is zero", () => {
    expect(
      formatProcessingDuration(
        {
          ...base,
          displayMode: "json",
          status: "crashed",
          startedAt: 1_000,
          closedAt: 185_000,
          processingMs: 0,
        },
        "en",
      ),
    ).toBe("3m 4s");
    expect(
      formatProcessingDuration(
        {
          ...base,
          displayMode: "json",
          status: "stopped",
          startedAt: 1_000,
          closedAt: 185_000,
          processingMs: 0,
        },
        "zh",
      ),
    ).toBe("3分4秒");
  });

  it("uses live elapsed time for a running session when the accumulated duration is zero", () => {
    const startedAt = 1_789_352_695_333;
    expect(
      formatProcessingDuration(
        {
          ...base,
          displayMode: "json",
          status: "running",
          startedAt,
          closedAt: null,
          lastOutputAt: startedAt + 13_191_190,
          startupModel: null,
          tokenInput: null,
          tokenOutput: null,
          tokenCache: null,
          processingMs: 0,
        },
        "zh",
        startedAt + 24_797_314,
      ),
    ).toBe("6小时53分17秒");
  });
});

const runningBase = makeSession({
  issueId: 10,
  issueNumber: 1,
  issueTitle: "Merge conflict issue",
  agentType: "claude",
  displayMode: "json",
  status: "running",
});

describe("isAgentTurnActivelyRunning", () => {
  it("is true when status running and isTurnRunning true", () => {
    expect(
      isAgentTurnActivelyRunning({ ...runningBase, isTurnRunning: true }),
    ).toBe(true);
  });

  it("is false when isTurnRunning false (turn idle)", () => {
    expect(
      isAgentTurnActivelyRunning({ ...runningBase, isTurnRunning: false }),
    ).toBe(false);
  });

  it("is false when isTurnRunning undefined (legacy data)", () => {
    expect(isAgentTurnActivelyRunning({ ...runningBase })).toBe(false);
  });

  it("is false when session is not running", () => {
    expect(
      isAgentTurnActivelyRunning({
        ...runningBase,
        status: "closed",
        isTurnRunning: true,
      }),
    ).toBe(false);
  });
});

describe("session card reflects actual agent running over static issue status", () => {
  // 完成流程 worktree 合并冲突注入 prompt 后：issue 停在 review，但 agent
  // 实际在跑解决冲突的 turn。card 应按实际运行展示 running。
  it("status tone is running when turn actively running despite issueStatus review", () => {
    expect(
      getSessionStatusTone({
        ...runningBase,
        isTurnRunning: true,
        issueStatus: "review",
      }),
    ).toBe("running");
  });

  it("spinner spins when turn actively running despite issueStatus review", () => {
    expect(
      shouldShowRunningSpinner({
        ...runningBase,
        isTurnRunning: true,
        issueStatus: "review",
      }),
    ).toBe(true);
  });

  it("status tone is running when turn actively running despite issueStatus completed", () => {
    expect(
      getSessionStatusTone({
        ...runningBase,
        isTurnRunning: true,
        issueStatus: "completed",
      }),
    ).toBe("running");
  });

  // 回归：turn idle（isTurnRunning false）时回落到静态 issue 状态展示。
  it("status tone falls back to review when idle and issueStatus review", () => {
    expect(
      getSessionStatusTone({
        ...runningBase,
        isTurnRunning: false,
        issueStatus: "review",
      }),
    ).toBe("review");
  });

  it("spinner does not spin when idle and issueStatus review", () => {
    expect(
      shouldShowRunningSpinner({
        ...runningBase,
        isTurnRunning: false,
        issueStatus: "review",
      }),
    ).toBe(false);
  });

  // attention requested 仍优先于 running 展示（保持原语义）。
  it("status tone is attention when requested even if turn actively running", () => {
    expect(
      getSessionStatusTone({
        ...runningBase,
        isTurnRunning: true,
        attention: "requested",
        issueStatus: "review",
      }),
    ).toBe("attention");
  });
});

describe("standalone session status tone and label when turn is idle", () => {
  const zhMessages = createMessagesProxy(i18n.getFixedT("zh"));
  const enMessages = createMessagesProxy(i18n.getFixedT("en"));
  const standaloneIdle = makeSession({
    sessionId: 1563,
    number: 503,
    issueId: null,
    issueNumber: null,
    issueTitle: null,
    issueStatus: null,
    title: "Redwhisk Session Status Display Bug",
    agentType: "antigravity",
    displayMode: "json",
    status: "running",
    attention: "none",
    isTurnRunning: false,
    closedAt: null,
  });

  it("returns in-progress tone and label when standalone session turn is idle", () => {
    expect(getSessionStatusTone(standaloneIdle)).toBe("in-progress");
    expect(formatSessionStatusLabel(zhMessages, standaloneIdle)).toBe(
      zhMessages.agentsFeature.inProgress,
    );
    expect(formatSessionStatusLabel(enMessages, standaloneIdle)).toBe(
      enMessages.agentsFeature.inProgress,
    );
    expect(shouldShowRunningSpinner(standaloneIdle)).toBe(false);
  });

  it("keeps running tone, label and spinner when standalone session turn is active", () => {
    const standaloneActive = {
      ...standaloneIdle,
      isTurnRunning: true,
    };
    expect(getSessionStatusTone(standaloneActive)).toBe("running");
    expect(formatSessionStatusLabel(zhMessages, standaloneActive)).toBe(
      zhMessages.agentsFeature.running,
    );
    expect(shouldShowRunningSpinner(standaloneActive)).toBe(true);
  });

  it("prioritizes attention requested over standalone idle state", () => {
    const standaloneAttention = {
      ...standaloneIdle,
      attention: "requested" as const,
    };
    expect(getSessionStatusTone(standaloneAttention)).toBe("attention");
    expect(formatSessionStatusLabel(zhMessages, standaloneAttention)).toBe(
      zhMessages.agentsFeature.attentionOutputComplete,
    );
    expect(shouldShowRunningSpinner(standaloneAttention)).toBe(false);
  });

  it("keeps closed standalone session as done rather than in-progress", () => {
    const standaloneClosed = {
      ...standaloneIdle,
      status: "closed" as const,
      closedAt: 1_796_611_200_000,
    };
    expect(getSessionStatusTone(standaloneClosed)).toBe("done");
    expect(formatSessionStatusLabel(zhMessages, standaloneClosed)).toBe(
      zhMessages.agentsFeature.sessionClosed,
    );
    expect(shouldShowRunningSpinner(standaloneClosed)).toBe(false);
  });

  it("falls back to running when legacy standalone session omits isTurnRunning", () => {
    const legacyStandalone = { ...standaloneIdle };
    Reflect.deleteProperty(legacyStandalone, "isTurnRunning");

    expect(getSessionStatusTone(legacyStandalone)).toBe("running");
    expect(formatSessionStatusLabel(zhMessages, legacyStandalone)).toBe(
      zhMessages.agentsFeature.running,
    );
  });
});

function makeSession(
  overrides: Partial<AgentSessionListItem> = {},
): AgentSessionListItem {
  return makeAgentSession({
    sessionId: 1,
    issueId: null,
    issueNumber: null,
    issueTitle: null,
    issueStatus: null,
    agentProfileId: 1,
    agentProfileName: "Test Profile",
    status: "closed",
    originBranch: null,
    workspaceBranch: null,
    startedAt: 0,
    closedAt: 0,
    startupModel: null,
    ...overrides,
  });
}

describe("formatSessionTokenCount", () => {
  it("returns a dash when usage is missing", () => {
    expect(formatSessionTokenCount(null)).toBe("-");
  });

  it("formats zero as 0K", () => {
    expect(formatSessionTokenCount(0)).toBe("0K");
  });

  it("formats values below 1K as 1K", () => {
    expect(formatSessionTokenCount(1)).toBe("1K");
    expect(formatSessionTokenCount(999)).toBe("1K");
  });

  it("formats thousands as integer K floored", () => {
    expect(formatSessionTokenCount(1000)).toBe("1K");
    expect(formatSessionTokenCount(1999)).toBe("1K");
    expect(formatSessionTokenCount(2000)).toBe("2K");
  });

  it("formats millions as M with two decimal places floored", () => {
    expect(formatSessionTokenCount(1_000_000)).toBe("1.00M");
    expect(formatSessionTokenCount(1_234_567)).toBe("1.23M");
    expect(formatSessionTokenCount(1_299_999)).toBe("1.29M");
  });
});

describe("formatSessionTokenHitRate", () => {
  it("returns a dash when usage is missing", () => {
    expect(formatSessionTokenHitRate(null, null)).toBe("-");
  });

  it("returns 0% when usage exists and the denominator is 0", () => {
    expect(formatSessionTokenHitRate(0, 0)).toBe("0%");
  });

  it("returns an integer percentage of cache / (input + cache)", () => {
    expect(formatSessionTokenHitRate(3000, 1000)).toBe("25%");
    expect(formatSessionTokenHitRate(100, 0)).toBe("0%");
  });
});

describe("formatSessionOutputLine", () => {
  it("filters working/thinking/prompt/input noise lines and returns the last meaningful line", () => {
    expect(formatSessionOutputLine(null)).toBe("");
    expect(formatSessionOutputLine("")).toBe("");
    expect(
      formatSessionOutputLine(
        "已初始化上下文\nworking...\nthinking\n> ls -la\n› next\ninput: hello\nprompt: world\nworking\nthinking...",
      ),
    ).toBe("已初始化上下文");
    expect(
      formatSessionOutputLine("第一行\nworking...\n最后一行有效输出\n> 追问"),
    ).toBe("最后一行有效输出");
  });
});

describe("resolveSessionBranchName", () => {
  it("prefers workspaceBranch for worktree mode and falls back to originBranch", () => {
    expect(
      resolveSessionBranchName(
        makeSession({
          workspaceMode: "worktree",
          workspaceBranch: "feat/wt",
          originBranch: "main",
        }),
      ),
    ).toBe("feat/wt");
    expect(
      resolveSessionBranchName(
        makeSession({
          workspaceMode: "worktree",
          workspaceBranch: null,
          originBranch: "main",
        }),
      ),
    ).toBe("main");
  });

  it("prefers originBranch for non-worktree mode and falls back to workspaceBranch", () => {
    expect(
      resolveSessionBranchName(
        makeSession({
          workspaceMode: "current_branch",
          originBranch: "develop",
          workspaceBranch: "feat/other",
        }),
      ),
    ).toBe("develop");
    expect(
      resolveSessionBranchName(
        makeSession({
          workspaceMode: "current_branch",
          originBranch: null,
          workspaceBranch: "feat/fallback",
        }),
      ),
    ).toBe("feat/fallback");
    expect(
      resolveSessionBranchName(
        makeSession({
          workspaceMode: "current_branch",
          originBranch: null,
          workspaceBranch: null,
        }),
      ),
    ).toBeNull();
  });
});

describe("7-stage formatter projection for planning / blocked / cancelled", () => {
  const zhMessages = createMessagesProxy(i18n.getFixedT("zh"));

  it("maps cancelled and planning to done tone and stops spinner on planning/blocked/cancelled when idle", () => {
    const cancelledIdle = makeSession({
      status: "running",
      issueId: 1,
      issueStatus: "cancelled",
      isTurnRunning: false,
    });
    expect(formatSessionStatusLabel(zhMessages, cancelledIdle)).toBe(
      zhMessages.agentsFeature.sessionClosed,
    );
    expect(getSessionStatusTone(cancelledIdle)).toBe("done");
    expect(shouldShowRunningSpinner(cancelledIdle)).toBe(false);

    const planningIdle = makeSession({
      status: "running",
      issueId: 2,
      issueStatus: "planning",
      isTurnRunning: false,
    });
    expect(getSessionStatusTone(planningIdle)).toBe("done");
    expect(shouldShowRunningSpinner(planningIdle)).toBe(false);

    const blockedStopped = makeSession({
      status: "stopped",
      issueId: 3,
      issueStatus: "blocked",
      isTurnRunning: false,
    });
    expect(formatSessionStatusLabel(zhMessages, blockedStopped)).toBe(
      zhMessages.agentsFeature.sessionStopped,
    );
    expect(getSessionStatusTone(blockedStopped)).toBe("done");
    expect(shouldShowRunningSpinner(blockedStopped)).toBe(false);

    const blockedIdleRunning = makeSession({
      status: "running",
      issueId: 4,
      issueStatus: "blocked",
      isTurnRunning: false,
    });
    expect(getSessionStatusTone(blockedIdleRunning)).toBe("in-progress");
    expect(shouldShowRunningSpinner(blockedIdleRunning)).toBe(false);

    // 遗留会话（omit isTurnRunning）按 issueStatus 抑制 review/blocked/planning/cancelled 转圈，仅放行 running
    const legacyRunningBase = makeSession({
      status: "running",
      issueId: 5,
    });
    Reflect.deleteProperty(legacyRunningBase, "isTurnRunning");
    expect(
      shouldShowRunningSpinner({
        ...legacyRunningBase,
        issueStatus: "running",
      }),
    ).toBe(true);
    expect(
      shouldShowRunningSpinner({ ...legacyRunningBase, issueStatus: "review" }),
    ).toBe(false);
    expect(
      shouldShowRunningSpinner({
        ...legacyRunningBase,
        issueStatus: "blocked",
      }),
    ).toBe(false);
    expect(
      shouldShowRunningSpinner({
        ...legacyRunningBase,
        issueStatus: "planning",
      }),
    ).toBe(false);
    expect(
      shouldShowRunningSpinner({
        ...legacyRunningBase,
        issueStatus: "cancelled",
      }),
    ).toBe(false);
  });
});
