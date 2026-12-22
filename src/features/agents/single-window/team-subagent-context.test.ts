import { describe, expect, it } from "vitest";

import { makeAgentSession } from "../../../test/agent-session-fixture";
import type { TeamMemberCardItem } from "../session-side-panel/session-team-members-panel";
import {
  makeTeamSubagentKey,
  parseSubagentTabTarget,
  toSubagentWorkspaceTab,
} from "../session-workspace/session-workspace-types";
import {
  resolveTeamMemberOwnerMeta,
  resolveTeamSubagentContext,
} from "./team-subagent-context";

function makeMember(
  overrides: Partial<TeamMemberCardItem> = {},
): TeamMemberCardItem {
  return {
    nodeId: "node-1",
    name: "开发阶段",
    memberName: "前端专家",
    status: "running",
    sessionId: 501,
    ...overrides,
  };
}

describe("session-workspace-types 跨会话 Subagent Tab 键编解码", () => {
  it("makeTeamSubagentKey 编码为 session:<sid>:<subId> 且 parseSubagentTabTarget 严格解析", () => {
    const key = makeTeamSubagentKey(501, "sub-1");
    expect(key).toBe("session:501:sub-1");
    expect(parseSubagentTabTarget(key)).toEqual({
      sourceSessionId: 501,
      subagentId: "sub-1",
    });
    expect(parseSubagentTabTarget("session:42:nested:sub:id")).toEqual({
      sourceSessionId: 42,
      subagentId: "nested:sub:id",
    });
  });

  it.each([
    "sub-1",
    "session:0:sub-1",
    "session:-1:sub-1",
    "session:01:sub-1",
    "session:abc:sub-1",
    "session:1:",
    "session:9999999999999999999999:sub-1",
    "session::sub-1",
  ])(
    "非法或普通键 %s 一律回退 sourceSessionId=null 并原样保留 subagentId",
    (raw) => {
      expect(parseSubagentTabTarget(raw)).toEqual({
        sourceSessionId: null,
        subagentId: raw,
      });
    },
  );
});

describe("resolveTeamSubagentContext", () => {
  it("非小队模式直返 currentSessionId 与原始 subagentId，且 owner 字段均为 null", () => {
    const sessionsById = new Map([
      [10, makeAgentSession({ sessionId: 10, agentProfileName: "普通助手" })],
    ]);

    expect(
      resolveTeamSubagentContext({
        isTeamMode: false,
        currentSessionId: 10,
        activeWorkspaceTab: toSubagentWorkspaceTab("sub-plain"),
        teamMembers: [makeMember({ sessionId: 501, status: "running" })],
        sessionsById,
      }),
    ).toEqual({
      targetSessionId: 10,
      activeSubagentId: "sub-plain",
      ownerLabel: null,
      ownerTitle: null,
      ownerStatus: null,
      contextKey: "session:10",
    });

    expect(
      resolveTeamSubagentContext({
        isTeamMode: false,
        currentSessionId: null,
        activeWorkspaceTab: "session",
        sessionsById,
      }),
    ).toEqual({
      targetSessionId: null,
      activeSubagentId: null,
      ownerLabel: null,
      ownerTitle: null,
      ownerStatus: null,
      contextKey: "none",
    });
  });

  it("小队模式严格按 subagent:session:<sid>:<subId> > member:<sid> > running 成员优先级解析", () => {
    const runningMember = makeMember({
      nodeId: "n-run",
      name: "运行节点",
      memberName: "运行成员",
      status: "running",
      sessionId: 501,
    });
    const doneMember = makeMember({
      nodeId: "n-done",
      name: "完成节点",
      memberName: "审查成员",
      status: "succeeded",
      sessionId: 502,
    });
    const subTargetMember = makeMember({
      nodeId: "n-sub",
      name: "历史节点",
      memberName: "架构师",
      status: "failed",
      sessionId: 503,
    });
    const sessionsById = new Map([
      [501, makeAgentSession({ sessionId: 501, agentProfileName: "运行档案" })],
      [502, makeAgentSession({ sessionId: 502, agentProfileName: "审查档案" })],
      [503, makeAgentSession({ sessionId: 503, agentProfileName: "架构档案" })],
    ]);

    // 1. 跨会话 Subagent Tab 最高优先级
    expect(
      resolveTeamSubagentContext({
        isTeamMode: true,
        currentSessionId: 100,
        activeWorkspaceTab: toSubagentWorkspaceTab(
          makeTeamSubagentKey(503, "sub-arch"),
        ),
        teamMembers: [runningMember, doneMember, subTargetMember],
        sessionsById,
      }),
    ).toEqual({
      targetSessionId: 503,
      activeSubagentId: "sub-arch",
      ownerLabel: "架构师",
      ownerTitle: "历史节点 · 架构师",
      ownerStatus: "failed",
      contextKey: "team:503",
    });

    // 2. 成员 Tab（含已完成节点）优先于 running 成员
    expect(
      resolveTeamSubagentContext({
        isTeamMode: true,
        currentSessionId: 100,
        activeWorkspaceTab: "member:502",
        teamMembers: [runningMember, doneMember],
        sessionsById,
      }),
    ).toEqual({
      targetSessionId: 502,
      activeSubagentId: null,
      ownerLabel: "审查成员",
      ownerTitle: "完成节点 · 审查成员",
      ownerStatus: "succeeded",
      contextKey: "team:502",
    });

    // 3. 总览或其他非成员 Tab 取首个 status===running 且 sessionId>0 的成员
    const invalidRunning = makeMember({
      nodeId: "n-zero",
      name: "无会话运行",
      status: "running",
      sessionId: 0,
    });
    const nullRunning = makeMember({
      nodeId: "n-null",
      name: "空会话运行",
      status: "running",
      sessionId: null,
    });
    expect(
      resolveTeamSubagentContext({
        isTeamMode: true,
        currentSessionId: 100,
        activeWorkspaceTab: "session",
        teamMembers: [nullRunning, invalidRunning, runningMember, doneMember],
        sessionsById,
      }),
    ).toEqual({
      targetSessionId: 501,
      activeSubagentId: null,
      ownerLabel: "运行成员",
      ownerTitle: "运行节点 · 运行成员",
      ownerStatus: "running",
      contextKey: "team:501",
    });

    // 4. 非跨会话的普通 subagent Tab 在小队模式下不锁到锚点会话，回退 running 成员
    expect(
      resolveTeamSubagentContext({
        isTeamMode: true,
        currentSessionId: 100,
        activeWorkspaceTab: toSubagentWorkspaceTab("sub-plain"),
        teamMembers: [runningMember],
        sessionsById,
      }),
    ).toEqual({
      targetSessionId: 501,
      activeSubagentId: null,
      ownerLabel: "运行成员",
      ownerTitle: "运行节点 · 运行成员",
      ownerStatus: "running",
      contextKey: "team:501",
    });
  });

  it("小队模式无运行中成员且停在总览时返回 targetSessionId=null 与 contextKey=team:none", () => {
    expect(
      resolveTeamSubagentContext({
        isTeamMode: true,
        currentSessionId: 100,
        activeWorkspaceTab: "session",
        teamMembers: [
          makeMember({ status: "succeeded", sessionId: 501 }),
          makeMember({ nodeId: "n-2", status: "running", sessionId: null }),
          makeMember({ nodeId: "n-3", status: "running", sessionId: -5 }),
        ],
        sessionsById: new Map(),
      }),
    ).toEqual({
      targetSessionId: null,
      activeSubagentId: null,
      ownerLabel: null,
      ownerTitle: null,
      ownerStatus: null,
      contextKey: "team:none",
    });

    expect(
      resolveTeamSubagentContext({
        isTeamMode: true,
        currentSessionId: 100,
        activeWorkspaceTab: "changes",
        teamMembers: undefined,
        sessionsById: new Map(),
      }),
    ).toEqual({
      targetSessionId: null,
      activeSubagentId: null,
      ownerLabel: null,
      ownerTitle: null,
      ownerStatus: null,
      contextKey: "team:none",
    });
  });

  it("逐级隔离 ownerLabel 优先级、ownerTitle 拼接条件及未匹配 member 的 session 回退", () => {
    const session = makeAgentSession({
      sessionId: 601,
      agentProfileName: "  档案名  ",
    });

    // 三级均非空且互不相同：memberName 优先
    expect(
      resolveTeamMemberOwnerMeta(
        makeMember({
          memberName: "  快照名  ",
          name: "  节点名  ",
          status: "running",
        }),
        session,
      ),
    ).toEqual({
      ownerLabel: "快照名",
      ownerTitle: "节点名 · 快照名",
      ownerStatus: "running",
    });

    // memberName 空白：回退 session.agentProfileName
    expect(
      resolveTeamMemberOwnerMeta(
        makeMember({
          memberName: "   ",
          name: "节点名",
          status: "succeeded",
        }),
        session,
      ),
    ).toEqual({
      ownerLabel: "档案名",
      ownerTitle: "节点名 · 档案名",
      ownerStatus: "succeeded",
    });

    // memberName 与 agentProfileName 均空白：回退 member.name，且相等时不拼接中点
    expect(
      resolveTeamMemberOwnerMeta(
        makeMember({
          memberName: null,
          name: "  节点名  ",
          status: "waiting_approval",
        }),
        makeAgentSession({ sessionId: 601, agentProfileName: "  " }),
      ),
    ).toEqual({
      ownerLabel: "节点名",
      ownerTitle: "节点名",
      ownerStatus: "waiting_approval",
    });

    // member.name 与 ownerLabel 相同（即使 memberName 有值）：ownerTitle === ownerLabel
    expect(
      resolveTeamMemberOwnerMeta(
        makeMember({
          memberName: "审查",
          name: "审查",
          status: "running",
        }),
        session,
      ),
    ).toEqual({
      ownerLabel: "审查",
      ownerTitle: "审查",
      ownerStatus: "running",
    });

    // 三级全空：ownerLabel 与 ownerTitle 均为 null
    expect(
      resolveTeamMemberOwnerMeta(
        makeMember({ memberName: "", name: "  ", status: "pending" }),
        makeAgentSession({ sessionId: 601, agentProfileName: "" }),
      ),
    ).toEqual({
      ownerLabel: null,
      ownerTitle: null,
      ownerStatus: "pending",
    });

    // nodeName 为空但 memberName 非空：ownerTitle 不拼中点，直接为 ownerLabel
    expect(
      resolveTeamMemberOwnerMeta(
        makeMember({ memberName: "快照名", name: "   ", status: "running" }),
        makeAgentSession({ sessionId: 601, agentProfileName: "" }),
      ),
    ).toEqual({
      ownerLabel: "快照名",
      ownerTitle: "快照名",
      ownerStatus: "running",
    });

    // 未匹配到 member 但有 targetSessionId：回退 session.agentProfileName，ownerStatus=null
    expect(
      resolveTeamSubagentContext({
        isTeamMode: true,
        currentSessionId: 100,
        activeWorkspaceTab: "member:601",
        teamMembers: [makeMember({ sessionId: 501, status: "succeeded" })],
        sessionsById: new Map([[601, session]]),
      }),
    ).toEqual({
      targetSessionId: 601,
      activeSubagentId: null,
      ownerLabel: "档案名",
      ownerTitle: "档案名",
      ownerStatus: null,
      contextKey: "team:601",
    });

    // 未匹配到 member 且无 session（或 agentProfileName 空白）：ownerLabel/ownerTitle 均为 null
    expect(
      resolveTeamSubagentContext({
        isTeamMode: true,
        currentSessionId: 100,
        activeWorkspaceTab: "member:999",
        teamMembers: [],
        sessionsById: new Map(),
      }),
    ).toEqual({
      targetSessionId: 999,
      activeSubagentId: null,
      ownerLabel: null,
      ownerTitle: null,
      ownerStatus: null,
      contextKey: "team:999",
    });

    expect(
      resolveTeamSubagentContext({
        isTeamMode: true,
        currentSessionId: 100,
        activeWorkspaceTab: "member:602",
        teamMembers: [],
        sessionsById: new Map([
          [602, makeAgentSession({ sessionId: 602, agentProfileName: "  " })],
        ]),
      }),
    ).toEqual({
      targetSessionId: 602,
      activeSubagentId: null,
      ownerLabel: null,
      ownerTitle: null,
      ownerStatus: null,
      contextKey: "team:602",
    });
  });
});
