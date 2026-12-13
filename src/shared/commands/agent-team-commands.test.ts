import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.fn();

vi.mock("./command-client", () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
}));

import {
  deleteAgentTeam,
  duplicateAgentTeam,
  getAgentTeam,
  getAgentTeamDeleteImpact,
  getTeamMemberDeleteImpact,
  listAgentTeams,
  saveAgentTeam,
  setDefaultAgentTeam,
} from "./agent-team-commands";

describe("agent-team-commands", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("calls list_agent_teams and get_agent_team", async () => {
    const team = {
      id: 1,
      name: "默认研发小队",
      description: "",
      isDefault: true,
      enableLeader: true,
      leaderMemberId: 10,
      maxDispatchRounds: 6,
      members: [],
      createdAt: 1,
      updatedAt: 1,
    };
    invokeCommandMock.mockResolvedValueOnce({ teams: [team] });
    expect(await listAgentTeams()).toEqual({ teams: [team] });
    expect(invokeCommandMock).toHaveBeenCalledWith("list_agent_teams");

    invokeCommandMock.mockResolvedValueOnce(team);
    expect(await getAgentTeam({ id: 1 })).toEqual(team);
    expect(invokeCommandMock).toHaveBeenCalledWith("get_agent_team", {
      input: { id: 1 },
    });
  });

  it("calls save_agent_team, duplicate_agent_team, and set_default_agent_team", async () => {
    const saved = { id: 2, name: "新小队" };
    invokeCommandMock.mockResolvedValueOnce(saved);
    const input = {
      name: "新小队",
      enableLeader: true,
      leaderClientKey: "lead",
      members: [{ clientKey: "lead", name: "组长" }],
    };
    expect(await saveAgentTeam(input)).toEqual(saved);
    expect(invokeCommandMock).toHaveBeenCalledWith("save_agent_team", {
      input,
    });

    invokeCommandMock.mockResolvedValueOnce(saved);
    await duplicateAgentTeam({ id: 2 });
    expect(invokeCommandMock).toHaveBeenCalledWith("duplicate_agent_team", {
      input: { id: 2 },
    });

    invokeCommandMock.mockResolvedValueOnce(saved);
    await setDefaultAgentTeam({ id: 2 });
    expect(invokeCommandMock).toHaveBeenCalledWith("set_default_agent_team", {
      input: { id: 2 },
    });
  });

  it("calls delete impacts and delete_agent_team and propagates errors", async () => {
    const teamImpact = {
      teamId: 1,
      isLastTeam: true,
      isDefault: true,
      boundWorkflowNames: ["标准研发交付"],
    };
    invokeCommandMock.mockResolvedValueOnce(teamImpact);
    expect(await getAgentTeamDeleteImpact({ id: 1 })).toEqual(teamImpact);
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "get_agent_team_delete_impact",
      { input: { id: 1 } },
    );

    const memberImpact = {
      teamId: 1,
      memberId: 10,
      isLeader: true,
      workflowNodeRefs: [],
    };
    invokeCommandMock.mockResolvedValueOnce(memberImpact);
    expect(
      await getTeamMemberDeleteImpact({ teamId: 1, memberId: 10 }),
    ).toEqual(memberImpact);
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "get_team_member_delete_impact",
      { input: { teamId: 1, memberId: 10 } },
    );

    invokeCommandMock.mockRejectedValueOnce({
      code: "AGENT_PROFILE_VALIDATION_FAILED",
      message: "At least one agent team must remain.",
      reason: "lastAgentTeamCannotDelete",
    });
    await expect(deleteAgentTeam({ id: 1 })).rejects.toMatchObject({
      code: "AGENT_PROFILE_VALIDATION_FAILED",
      reason: "lastAgentTeamCannotDelete",
    });
    expect(invokeCommandMock).toHaveBeenCalledWith("delete_agent_team", {
      input: { id: 1 },
    });
  });
});
