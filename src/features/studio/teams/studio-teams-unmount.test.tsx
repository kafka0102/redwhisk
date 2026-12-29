import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentTeamRecord } from "@/shared/commands/agent-team-commands";
import { invokeCommand } from "@/shared/commands/command-client";
import { I18nProvider } from "@/shared/i18n/i18n";
import { selectShadcnOption } from "@/test/select-helpers";
import { StudioTeamsPanel } from "./studio-teams-panel";
import { useStudioTeams } from "./use-studio-teams";

vi.mock("@/shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

vi.mock("@/shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const invokeCommandMock = vi.mocked(invokeCommand);

function makeTeam(): AgentTeamRecord {
  return {
    id: 1,
    name: "小队A",
    description: "",
    isDefault: true,
    enableLeader: true,
    leaderMemberId: 101,
    maxDispatchRounds: 6,
    members: [
      {
        id: 101,
        teamId: 1,
        name: "成员甲",
        abbr: "成",
        avatarColor: "#2563eb",
        summary: "",
        agentProfileId: null,
        defaultModel: null,
        toolPermission: "read_write",
        instructions: "",
        sortOrder: 0,
        requiredSkillIds: [],
        availableSkillIds: [],
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  };
}

describe("StudioTeams 卸载取消与异步竞态隔离", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("卸载时安全取消挂起的团队列表、深链与删除影响请求", async () => {
    let resolveTeams!: (v: { teams: AgentTeamRecord[] }) => void;
    let rejectTeams!: (e: Error) => void;
    invokeCommandMock.mockImplementation(
      (cmd) =>
        new Promise((resolve, reject) => {
          if (cmd === "list_agent_teams") {
            resolveTeams = resolve as (v: { teams: AgentTeamRecord[] }) => void;
            rejectTeams = reject;
          } else if (cmd === "list_agent_profiles") {
            resolve({ profiles: [] });
          } else if (cmd === "list_saved_agent_skills") {
            resolve({ skills: [] });
          } else if (cmd === "list_workflow_definitions") {
            resolve({ workflows: [] });
          } else {
            resolve(undefined);
          }
        }),
    );

    const r1 = render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel />
      </I18nProvider>,
    );
    r1.unmount();
    await act(async () => {
      resolveTeams({ teams: [] });
    });

    const r2 = render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel />
      </I18nProvider>,
    );
    r2.unmount();
    await act(async () => {
      rejectTeams(new Error("late err"));
    });

    let resolveTeamImpact!: (v: unknown) => void;
    let rejectTeamImpact!: (e: Error) => void;
    let resolveMemberImpact!: (v: unknown) => void;
    let rejectMemberImpact!: (e: Error) => void;
    invokeCommandMock.mockImplementation(async (cmd) => {
      if (cmd === "list_agent_teams") return { teams: [makeTeam()] };
      if (cmd === "list_agent_profiles") return { profiles: [] };
      if (cmd === "list_saved_agent_skills") return { skills: [] };
      if (cmd === "list_workflow_definitions") return { workflows: [] };
      if (cmd === "get_agent_team_delete_impact") {
        return new Promise((res, rej) => {
          resolveTeamImpact = res;
          rejectTeamImpact = rej;
        });
      }
      if (cmd === "get_team_member_delete_impact") {
        return new Promise((res, rej) => {
          resolveMemberImpact = res;
          rejectMemberImpact = rej;
        });
      }
      return undefined;
    });

    const user = userEvent.setup();
    const r3 = render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel pendingTarget={{ teamId: 999, nonce: 7 }} />
      </I18nProvider>,
    );
    await user.click(
      await screen.findByRole("button", { name: "查看小队 小队A" }),
    );
    await user.click(await screen.findByRole("button", { name: "删除" }));
    r3.unmount();
    await act(async () => {
      resolveTeamImpact({
        teamId: 1,
        isLastTeam: true,
        isDefault: true,
        boundWorkflowNames: [],
      });
    });

    const r4 = render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel pendingTarget={{ teamId: 1, nonce: 11 }} />
      </I18nProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "删除" }));
    r4.unmount();
    await act(async () => {
      rejectTeamImpact(new Error("impact cancel"));
    });

    const r5 = render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel
          pendingTarget={{ teamId: 1, memberId: 101, nonce: 8 }}
        />
      </I18nProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "移除" }));
    r5.unmount();
    await act(async () => {
      resolveMemberImpact({
        teamId: 1,
        memberId: 101,
        isLeader: false,
        workflowNodeRefs: [],
      });
    });

    const r6 = render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel
          pendingTarget={{ teamId: 1, memberId: 101, nonce: 9 }}
        />
      </I18nProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "移除" }));
    r6.unmount();
    await act(async () => {
      rejectMemberImpact(new Error("member impact cancel"));
    });

    const r7 = render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel pendingTarget={{ teamId: 1, nonce: 10 }} />
      </I18nProvider>,
    );
    await screen.findByRole("button", { name: /新建小队/ });
    r7.unmount();
    await act(async () => {
      await Promise.resolve();
    });
  });

  it("切换智能体模型探测失败或切走后再返回时不覆盖当前选择", async () => {
    const user = userEvent.setup();
    let resolveSlowModels!: (v: unknown) => void;
    invokeCommandMock.mockImplementation(async (cmd, args) => {
      const input = ((args as Record<string, unknown>)?.input ?? {}) as Record<
        string,
        unknown
      >;
      switch (cmd) {
        case "list_agent_teams":
          return { teams: [makeTeam()] };
        case "list_agent_profiles":
          return {
            profiles: [
              {
                id: 11,
                name: "FailAgent",
                agentType: "claude",
                command: "claude",
                scope: "global",
                projectId: null,
                mode: "default",
                dangerous: false,
                defaultSkill: "",
                promptTemplate: "",
                del: 0,
                displayMode: "json",
                enabled: true,
                displayOrder: 0,
              },
              {
                id: 12,
                name: "SlowAgent",
                agentType: "codex",
                command: "codex",
                scope: "global",
                projectId: null,
                mode: "default",
                dangerous: false,
                defaultSkill: "",
                promptTemplate: "",
                del: 0,
                displayMode: "json",
                enabled: true,
                displayOrder: 1,
              },
            ],
          };
        case "list_saved_agent_skills":
          return { skills: [] };
        case "list_workflow_definitions":
          return { workflows: [] };
        case "list_agent_profile_models":
          if (input.agentProfileId === 11) {
            throw new Error("probe fail");
          }
          return new Promise((res) => {
            resolveSlowModels = res;
          });
        default:
          return undefined;
      }
    });

    render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel
          pendingTarget={{ teamId: 1, memberId: 101, nonce: 1 }}
        />
      </I18nProvider>,
    );

    await screen.findByLabelText("成员名称");
    await selectShadcnOption(user, screen, "智能体", "FailAgent");
    await user.click(screen.getByRole("combobox", { name: "默认模型" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "刷新模型" })).toBeEnabled();
    });
    expect(screen.queryByText(/probe fail/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "刷新模型" }));
    expect(await screen.findByText(/probe fail/)).toBeInTheDocument();
    await user.keyboard("{Escape}");

    // 切换到 SlowAgent 后，在返回前立刻切回 未指定
    await selectShadcnOption(user, screen, "智能体", "SlowAgent");
    await selectShadcnOption(user, screen, "智能体", "未指定");
    await act(async () => {
      resolveSlowModels({
        models: [
          {
            modelId: "slow-m1",
            isDefault: true,
            supportedReasoningEfforts: [],
          },
        ],
        isReadOnly: false,
        capabilities: {
          modelTypeLabel: "Model",
          canShowModel: true,
          supportsModelSwitching: true,
          supportsReasoningEffort: false,
          supportsModes: false,
          supportsTuiResume: false,
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByRole("combobox", { name: "默认模型" })).toBeDisabled();
    });
  });

  it("保存/复制/设默认与模型探测在卸载、返回拒绝及 forceRefresh 覆盖时安全忽略过期结果", async () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );
    let resolveAction!: (v: unknown) => void;
    let rejectAction!: (e: Error) => void;
    invokeCommandMock.mockImplementation(async (cmd) => {
      if (
        cmd === "save_agent_team" ||
        cmd === "duplicate_agent_team" ||
        cmd === "set_default_agent_team"
      ) {
        return new Promise((res, rej) => {
          resolveAction = res;
          rejectAction = rej;
        });
      }
      if (cmd === "list_agent_teams") return { teams: [makeTeam()] };
      return { profiles: [], skills: [], workflows: [] };
    });

    for (const run of [
      (r: ReturnType<typeof useStudioTeams>) => r.saveCurrentTeam(),
      (r: ReturnType<typeof useStudioTeams>) => r.duplicateTeam(1),
      (r: ReturnType<typeof useStudioTeams>) => r.setDefaultTeam(1),
    ]) {
      const hook = renderHook(() => useStudioTeams(), { wrapper });
      await waitFor(() => expect(hook.result.current.loadState).toBe("ready"));
      act(() => hook.result.current.openTeamDetail(1));
      let pending!: Promise<unknown>;
      act(() => {
        pending = run(hook.result.current);
      });
      hook.unmount();
      await act(async () => {
        resolveAction(makeTeam());
        await pending;
      });
    }

    // 卸载时 reject 与返回后 reject 均不写入过期错误
    const errHook1 = renderHook(() => useStudioTeams(), { wrapper });
    await waitFor(() =>
      expect(errHook1.result.current.loadState).toBe("ready"),
    );
    act(() => errHook1.result.current.openTeamDetail(1));
    let errP1!: Promise<unknown>;
    act(() => {
      errP1 = errHook1.result.current.saveCurrentTeam();
    });
    errHook1.unmount();
    await act(async () => {
      rejectAction(new Error("unmount err"));
      await errP1;
    });

    const errHook2 = renderHook(() => useStudioTeams(), { wrapper });
    await waitFor(() =>
      expect(errHook2.result.current.loadState).toBe("ready"),
    );
    act(() => errHook2.result.current.openTeamDetail(1));
    let errP2!: Promise<unknown>;
    act(() => {
      errP2 = errHook2.result.current.saveCurrentTeam();
    });
    act(() => errHook2.result.current.backToList());
    await act(async () => {
      rejectAction(new Error("back err"));
      await errP2;
    });
    expect(errHook2.result.current.actionErrorMessage).toBeNull();
  });
});
