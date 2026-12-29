import { act, renderHook, waitFor } from "@testing-library/react";
import { open } from "@tauri-apps/plugin-dialog";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentSkillRecord } from "../../../../shared/agent-skills/agent-skill-commands";
import type { SavedAgentSkillRecord } from "../../../../shared/agent-skills/managed-skill-commands";
import type { AgentProfileRecord } from "../../../../shared/commands/agent-profile-commands";
import type { AgentTeamRecord } from "../../../../shared/commands/agent-team-commands";
import { invokeCommand } from "../../../../shared/commands/command-client";
import type { DiscoverLocalAgentClisResponse } from "../../../../shared/commands/studio-agent-commands";
import type {
  CreateWorkflowFromWizardResult,
  WorkflowDefinitionRecord,
  WorkflowTemplateDescriptor,
  WorkflowTemplateSuiteDescriptor,
} from "../../../../shared/commands/workflow-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import {
  useWorkflowTemplateWizard,
  type UseWorkflowTemplateWizardOptions,
} from "./use-workflow-template-wizard";

vi.mock("../../../../shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

const invokeCommandMock = vi.mocked(invokeCommand);
const openDialogMock = vi.mocked(open);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

function makeSuite(
  key: "matt" | "gstack" = "matt",
): WorkflowTemplateSuiteDescriptor {
  return {
    key,
    name: key === "matt" ? "Matt Skills" : "gstack",
    tag: key,
    description: `${key} suite`,
    defaultTeamName: key === "matt" ? "Matt 小队" : "gstack 小队",
    repoBaseUrl: `https://example.com/${key}`,
    skills: [
      {
        name: "tdd",
        summary: "TDD 规范",
        gitUrl: `https://example.com/${key}/tdd.git`,
      },
      {
        name: "review",
        summary: "评审规范",
        gitUrl: `https://example.com/${key}/review.git`,
      },
      {
        name: "manual-only",
        summary: "无远端",
        gitUrl: "   ",
      },
    ],
    workflows: [
      {
        key: "standard",
        name: "默认标准",
        defaultWorkflowName: `${key} 标准流程`,
        description: "标准流",
        nodes: [
          {
            id: "impl",
            name: "实现",
            nodeType: "agent",
            optional: false,
            rejectToNodeId: null,
            maxReworks: 1,
            reportMode: "card",
            instruction: "默认实现提示",
            command: "",
            timeoutSec: 300,
            recommendedAgentType: "codex",
            requiredSkillName: "tdd",
          },
          {
            id: "check",
            name: "检查",
            nodeType: "script",
            optional: true,
            rejectToNodeId: "impl",
            maxReworks: 0,
            reportMode: "none",
            instruction: "",
            command: "pnpm test",
            timeoutSec: 120,
            recommendedAgentType: null,
            requiredSkillName: null,
          },
          {
            id: "rev",
            name: "评审",
            nodeType: "interactive",
            optional: true,
            rejectToNodeId: "check",
            maxReworks: 1,
            reportMode: "card",
            instruction: "默认评审提示",
            command: "",
            timeoutSec: 300,
            recommendedAgentType: "claude",
            requiredSkillName: "review",
          },
        ],
      },
      {
        key: "bugfix",
        name: "Bug 修复",
        defaultWorkflowName: `${key} Bug 流程`,
        description: "修 Bug 流",
        nodes: [
          {
            id: "fix",
            name: "修复",
            nodeType: "agent",
            optional: false,
            rejectToNodeId: null,
            maxReworks: 1,
            reportMode: "card",
            instruction: "默认修复提示",
            command: "",
            timeoutSec: 300,
            recommendedAgentType: "codex",
            requiredSkillName: "tdd",
          },
        ],
      },
    ],
  };
}

function makeProfile(
  overrides: Partial<AgentProfileRecord> = {},
): AgentProfileRecord {
  return {
    id: 1,
    name: "Codex",
    agentType: "codex",
    command: "codex",
    scope: "global",
    projectId: null,
    mode: "full-access",
    dangerous: true,
    defaultSkill: "",
    promptTemplate: "",
    del: 0,
    displayMode: "json",
    enabled: true,
    displayOrder: 0,
    ...overrides,
  };
}

function makeTeam(overrides: Partial<AgentTeamRecord> = {}): AgentTeamRecord {
  return {
    id: 10,
    name: "Matt 小队",
    description: "",
    isDefault: false,
    enableLeader: false,
    leaderMemberId: null,
    maxDispatchRounds: 6,
    members: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makeSavedSkill(
  overrides: Partial<SavedAgentSkillRecord> = {},
): SavedAgentSkillRecord {
  return {
    id: 100,
    name: "tdd",
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "managed",
    sourceOrigin: "git",
    sourceUrl: "https://example.com/matt/tdd.git",
    managedPath: "/managed/tdd",
    contentSha256: "sha",
    summary: "TDD",
    ...overrides,
  };
}

function makeWorkflow(id = 99): WorkflowDefinitionRecord {
  return {
    id,
    name: "新工作流",
    defaultTeamId: 10,
    templateKey: "matt_standard",
    isDefault: false,
    nodes: [],
    boundProjectNames: [],
    createdAt: 1,
    updatedAt: 1,
  };
}

function makeTemplate(): WorkflowTemplateDescriptor {
  return {
    key: "blank",
    name: "空白模板",
    description: "空",
    nodes: [],
  };
}

function makeDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setupDefaultMocks(
  overrides: {
    suites?: WorkflowTemplateSuiteDescriptor[];
    discovery?: DiscoverLocalAgentClisResponse;
    savedSkills?: SavedAgentSkillRecord[];
    localSkills?: AgentSkillRecord[];
  } = {},
) {
  const suites = overrides.suites ?? [makeSuite("matt"), makeSuite("gstack")];
  const discovery = overrides.discovery ?? {
    profileStatuses: [
      { profileId: 1, available: true, version: "1.0", errorMessage: null },
      { profileId: 2, available: true, version: "2.0", errorMessage: null },
    ],
    unconfiguredClis: [],
  };
  const savedSkills = overrides.savedSkills ?? [];
  const localSkills = overrides.localSkills ?? [];

  invokeCommandMock.mockImplementation(async (command: string) => {
    if (command === "list_workflow_template_suites") {
      return { suites };
    }
    if (command === "discover_local_agent_clis") {
      return discovery;
    }
    if (command === "list_saved_agent_skills") {
      return { skills: savedSkills };
    }
    if (command === "list_agent_skills") {
      return {
        skills: localSkills,
        globalStatus: "ready",
        projectStatus: "idle",
        lastError: null,
      };
    }
    throw new Error(`Unexpected command: ${command}`);
  });
}

function renderWizard(
  overrides: Partial<UseWorkflowTemplateWizardOptions> = {},
) {
  const onCreated = vi.fn();
  const onGenericCreated = vi.fn();
  const options: UseWorkflowTemplateWizardOptions = {
    initialTeams: [makeTeam()],
    initialProfiles: [
      makeProfile({ id: 1, agentType: "codex" }),
      makeProfile({
        id: 2,
        agentType: "claude",
        name: "Claude",
        command: "claude",
      }),
    ],
    templates: [makeTemplate()],
    onCreated,
    onGenericCreated,
    ...overrides,
  };
  const hook = renderHook(() => useWorkflowTemplateWizard(options), {
    wrapper,
  });
  return { ...hook, onCreated, onGenericCreated };
}

describe("useWorkflowTemplateWizard", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    openDialogMock.mockReset();
  });

  it("lazy-loads suites, cli discovery, saved skills, and local skills, and supports failure retry", async () => {
    invokeCommandMock.mockImplementation(async (command: string) => {
      if (command === "list_workflow_template_suites") {
        throw new Error("boom");
      }
      if (command === "discover_local_agent_clis") {
        return { profileStatuses: [], unconfiguredClis: [] };
      }
      if (command === "list_saved_agent_skills") {
        return { skills: [] };
      }
      if (command === "list_agent_skills") {
        return {
          skills: [],
          globalStatus: "ready",
          projectStatus: "idle",
          lastError: null,
        };
      }
      return undefined;
    });
    const { result } = renderWizard();

    await waitFor(() => expect(result.current.loadState).toBe("error"));
    expect(result.current.loadError).toContain("boom");

    setupDefaultMocks({
      savedSkills: [makeSavedSkill({ id: 1, name: "tdd" })],
    });
    await act(async () => {
      await result.current.reload();
    });

    expect(result.current.loadState).toBe("ready");
    expect(result.current.suites.map((s) => s.key)).toEqual(["matt", "gstack"]);
    expect(result.current.selectedSuiteKey).toBe("matt");
    expect(result.current.selectedWorkflowTypeKey).toBe("standard");
    expect(result.current.teamName).toBe("Matt 小队 2");
    expect(result.current.assignments).toEqual({ impl: 1, rev: 2 });
    expect(result.current.selectedReviewNodeId).toBe("impl");
  });

  it("ignores stale responses across rapid reload A -> B -> A and after unmount", async () => {
    const suitesA1 = makeDeferred<{
      suites: WorkflowTemplateSuiteDescriptor[];
    }>();
    const suitesA2 = makeDeferred<{
      suites: WorkflowTemplateSuiteDescriptor[];
    }>();
    const suitesB = makeDeferred<{
      suites: WorkflowTemplateSuiteDescriptor[];
    }>();
    let suitesCall = 0;

    invokeCommandMock.mockImplementation(async (command: string) => {
      if (command === "list_workflow_template_suites") {
        suitesCall += 1;
        if (suitesCall === 1) return suitesA1.promise;
        if (suitesCall === 2) return suitesB.promise;
        return suitesA2.promise;
      }
      if (command === "discover_local_agent_clis") {
        return { profileStatuses: [], unconfiguredClis: [] };
      }
      if (command === "list_saved_agent_skills") {
        return { skills: [] };
      }
      if (command === "list_agent_skills") {
        return {
          skills: [],
          globalStatus: "ready",
          projectStatus: "idle",
          lastError: null,
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const { result, unmount } = renderWizard();
    let reloadB!: Promise<void>;
    let reloadA2!: Promise<void>;
    act(() => {
      reloadB = result.current.reload();
      reloadA2 = result.current.reload();
    });

    await act(async () => {
      suitesA2.resolve({ suites: [makeSuite("gstack")] });
      await reloadA2;
    });
    expect(result.current.activeSuite?.key).toBe("gstack");

    await act(async () => {
      suitesB.resolve({ suites: [makeSuite("matt")] });
      suitesA1.resolve({ suites: [makeSuite("matt")] });
      await reloadB;
    });
    expect(result.current.activeSuite?.key).toBe("gstack");

    const deferredUnmount = makeDeferred<{
      suites: WorkflowTemplateSuiteDescriptor[];
    }>();
    invokeCommandMock.mockImplementation(async (command: string) => {
      if (command === "list_workflow_template_suites") {
        return deferredUnmount.promise;
      }
      if (command === "discover_local_agent_clis") {
        return { profileStatuses: [], unconfiguredClis: [] };
      }
      if (command === "list_saved_agent_skills") {
        return { skills: [] };
      }
      return {
        skills: [],
        globalStatus: "ready",
        projectStatus: "idle",
        lastError: null,
      };
    });
    act(() => {
      void result.current.reload();
    });
    unmount();
    deferredUnmount.resolve({ suites: [makeSuite("matt")] });
  });

  it("switches suites, workflow types, trims only optional nodes, and handles generic workflow creation", async () => {
    setupDefaultMocks();
    const { result, onGenericCreated } = renderWizard({ initialTeams: [] });
    await waitFor(() => expect(result.current.loadState).toBe("ready"));

    act(() => {
      result.current.selectSuite("gstack");
    });
    expect(result.current.activeSuite?.key).toBe("gstack");
    expect(result.current.workflowName).toBe("gstack 标准流程");

    act(() => {
      result.current.selectWorkflowType("bugfix");
    });
    expect(result.current.activeWorkflow?.key).toBe("bugfix");

    act(() => {
      result.current.selectWorkflowType("standard");
    });
    act(() => {
      result.current.toggleOptionalNode("impl", false);
      result.current.toggleOptionalNode("check", false);
    });
    expect(result.current.enabledNodes.map((n) => n.id)).toEqual([
      "impl",
      "rev",
    ]);

    act(() => {
      result.current.selectSuite("generic");
      result.current.selectGenericTemplate("blank");
      result.current.setGenericWorkflowName("自定义空流");
    });
    let genericOk = true;
    await act(async () => {
      genericOk = await result.current.submitGenericWorkflow();
    });
    expect(genericOk).toBe(false);
    expect(invokeCommandMock).not.toHaveBeenCalledWith(
      "create_workflow_from_template",
      expect.anything(),
    );

    const created = makeWorkflow(55);
    invokeCommandMock.mockResolvedValueOnce(created);
    act(() => {
      result.current.setGenericTeamId(10);
    });
    invokeCommandMock.mockClear();
    invokeCommandMock.mockResolvedValueOnce(created);
    await act(async () => {
      genericOk = await result.current.submitGenericWorkflow();
    });
    expect(genericOk).toBe(true);
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "create_workflow_from_template",
      {
        input: {
          templateKey: "blank",
          name: "自定义空流",
          defaultTeamId: 10,
        },
      },
    );
    expect(onGenericCreated).toHaveBeenCalledWith(created);
  });

  it("adds discovered CLIs, auto-fills unassigned or matching nodes, tests manual command, and creates manual agent", async () => {
    setupDefaultMocks({
      discovery: {
        profileStatuses: [],
        unconfiguredClis: [
          {
            agentType: "codex",
            displayName: "Codex CLI",
            command: "/usr/bin/codex",
            version: "1.2",
          },
        ],
      },
    });
    const { result } = renderWizard({ initialProfiles: [] });
    await waitFor(() => expect(result.current.loadState).toBe("ready"));
    expect(result.current.agentEvaluation.ok).toBe(false);

    const addedCodex = makeProfile({
      id: 20,
      agentType: "codex",
      command: "/usr/bin/codex",
    });
    invokeCommandMock.mockClear();
    invokeCommandMock.mockResolvedValueOnce(addedCodex);
    await act(async () => {
      await result.current.addDiscoveredCli({
        agentType: "codex",
        displayName: "Codex CLI",
        command: "/usr/bin/codex",
        version: "1.2",
      });
    });
    expect(invokeCommandMock).toHaveBeenCalledWith("save_agent_profile", {
      input: expect.objectContaining({
        agentType: "codex",
        name: "Codex CLI",
        command: "/usr/bin/codex",
        scope: "global",
        displayMode: "json",
        enabled: true,
      }),
    });
    expect(result.current.unconfiguredClis).toEqual([]);
    expect(result.current.assignments).toEqual({ impl: 20, rev: 20 });
    expect(result.current.agentEvaluation.ok).toBe(true);

    invokeCommandMock.mockResolvedValueOnce({
      command: "claude --version",
      versionOutput: "2.0",
    });
    await act(async () => {
      await result.current.testManualAgentCommand({
        agentType: "claude",
        command: "claude",
      });
    });
    expect(result.current.manualTestResult?.versionOutput).toBe("2.0");

    invokeCommandMock.mockRejectedValueOnce(new Error("bad command"));
    await act(async () => {
      await result.current.testManualAgentCommand({
        agentType: "claude",
        command: "bad",
      });
    });
    expect(result.current.manualTestError).toContain("bad command");

    const manualClaude = makeProfile({
      id: 21,
      agentType: "claude",
      name: "Claude",
      command: "claude",
    });
    invokeCommandMock.mockResolvedValueOnce(manualClaude);
    await act(async () => {
      await result.current.createManualAgent({
        agentType: "claude",
        name: "Claude",
        command: "claude",
        displayMode: "tui",
      });
    });
    expect(result.current.assignments).toEqual({ impl: 20, rev: 21 });

    act(() => {
      result.current.applyAgentToAllNodes(21);
    });
    expect(result.current.assignments).toEqual({ impl: 21, rev: 21 });

    act(() => {
      result.current.restoreRecommendedAgents();
    });
    expect(result.current.assignments).toEqual({ impl: 20, rev: 21 });

    invokeCommandMock.mockClear();
    invokeCommandMock.mockResolvedValueOnce({
      profileStatuses: [
        { profileId: 20, available: true, version: "1.2", errorMessage: null },
      ],
      unconfiguredClis: [],
    });
    await act(async () => {
      await result.current.recheckLocalClis();
    });
    expect(invokeCommandMock).toHaveBeenCalledWith("discover_local_agent_clis");
  });

  it("handles Git single/batch import preserving errors, silent ZIP cancel, local scan import, and gate unlocks", async () => {
    setupDefaultMocks({
      localSkills: [
        {
          name: "review",
          path: "/u/.codex/skills/review",
          agentType: "codex",
          scope: "global",
          projectId: null,
          sourceRoot: "/u/.codex/skills",
          description: null,
          userInvocable: true,
          disableModelInvocation: false,
          overridesGlobal: false,
        },
      ],
    });
    const { result, onCreated } = renderWizard();
    await waitFor(() => expect(result.current.loadState).toBe("ready"));

    expect(result.current.goNext()).toBe(true);
    act(() => {
      result.current.goNext();
    });
    expect(result.current.step).toBe(2);

    act(() => {
      result.current.goToStep(4);
    });
    expect(result.current.step).toBe(2);

    act(() => {
      result.current.goNext();
    });
    expect(result.current.step).toBe(3);
    expect(result.current.skillEvaluation.allReady).toBe(false);

    act(() => {
      result.current.goNext();
    });
    expect(result.current.step).toBe(3);

    invokeCommandMock.mockImplementation(
      async (command: string, args?: unknown) => {
        if (command === "install_skill_from_git") {
          const input = (args as { input: { sourceUrl: string } }).input;
          if (input.sourceUrl.includes("tdd")) {
            return {
              outcome: "installed",
              skill: makeSavedSkill({
                id: 101,
                name: "tdd",
                sourceKind: "managed",
              }),
              message: null,
            };
          }
          throw new Error("git network down");
        }
        if (command === "install_skill_from_zip") {
          return {
            outcome: "overwritten",
            skill: makeSavedSkill({
              id: 102,
              name: "review",
              sourceKind: "managed",
            }),
            message: null,
          };
        }
        if (command === "refresh_agent_skills") {
          return { changedCount: 1 };
        }
        if (command === "list_agent_skills") {
          return {
            skills: [
              {
                name: "review",
                path: "/u/.codex/skills/review",
                agentType: "codex",
                scope: "global",
                projectId: null,
                sourceRoot: "/u/.codex/skills",
                description: null,
                userInvocable: true,
                disableModelInvocation: false,
                overridesGlobal: false,
              },
            ],
            globalStatus: "ready",
            projectStatus: "idle",
            lastError: null,
          };
        }
        if (command === "save_saved_agent_skill") {
          return makeSavedSkill({
            id: 102,
            name: "review",
            sourceKind: "local",
            skillPaths: [
              { agentType: "codex", path: "/u/.codex/skills/review" },
            ],
          });
        }
        if (command === "list_saved_agent_skills") {
          return {
            skills: [
              makeSavedSkill({ id: 101, name: "tdd", sourceKind: "managed" }),
              makeSavedSkill({
                id: 102,
                name: "review",
                sourceKind: "local",
                skillPaths: [
                  { agentType: "codex", path: "/u/.codex/skills/review" },
                ],
              }),
            ],
          };
        }
        if (command === "create_workflow_from_wizard") {
          const resultPayload: CreateWorkflowFromWizardResult = {
            workflow: makeWorkflow(777),
            team: makeTeam({ id: 888, name: "Matt 小队 2" }),
          };
          return resultPayload;
        }
        throw new Error(`Unexpected command: ${command}`);
      },
    );

    let batchOk = true;
    await act(async () => {
      batchOk = await result.current.importAllUnreadySkillsFromGit();
    });
    expect(batchOk).toBe(false);
    expect(result.current.skillErrors.review).toContain("git network down");
    expect(
      result.current.skillEvaluation.items.find((i) => i.skillName === "tdd")
        ?.status,
    ).toBe("ready");
    expect(
      result.current.skillEvaluation.items.find((i) => i.skillName === "review")
        ?.status,
    ).toBe("missing");

    openDialogMock.mockResolvedValueOnce(null);
    let zipOk = true;
    await act(async () => {
      zipOk = await result.current.importSkillFromZip("review");
    });
    expect(zipOk).toBe(false);
    expect(invokeCommandMock).not.toHaveBeenCalledWith(
      "install_skill_from_zip",
      expect.anything(),
    );

    const candidate = await act(async () =>
      result.current.scanLocalSkillsForPrompt("review"),
    );
    expect(candidate?.supportedAgents).toEqual(["codex"]);

    await act(async () => {
      await result.current.importLocalSkillRef(
        "review",
        candidate?.paths ?? [],
      );
    });
    expect(
      result.current.skillEvaluation.items.find((i) => i.skillName === "review")
        ?.status,
    ).toBe("incompatible");
    expect(result.current.skillEvaluation.allReady).toBe(false);

    act(() => {
      result.current.assignNodeAgent("rev", 1);
    });
    expect(result.current.skillEvaluation.allReady).toBe(true);

    openDialogMock.mockResolvedValueOnce("/tmp/review.skill");
    await act(async () => {
      zipOk = await result.current.importSkillFromZip("review");
    });
    expect(zipOk).toBe(true);
    expect(invokeCommandMock).toHaveBeenCalledWith("install_skill_from_zip", {
      input: {
        zipPath: "/tmp/review.skill",
        conflictPolicy: "overwrite",
      },
    });
    expect(openDialogMock).toHaveBeenCalledWith({
      multiple: false,
      filters: [{ name: "Skill Archive", extensions: ["zip", "skill"] }],
    });

    act(() => {
      result.current.goNext();
    });
    expect(result.current.step).toBe(4);

    act(() => {
      result.current.updateNodePrompt("impl", "新实现提示词");
      result.current.updateNodePrompt("check", "pnpm vitest run");
      result.current.resetNodePrompt("check");
      result.current.setWorkflowName("最终工作流");
      result.current.setTeamName("最终小队");
    });

    let createdResult: CreateWorkflowFromWizardResult | null = null;
    await act(async () => {
      createdResult = await result.current.submitWizard();
    });
    expect(createdResult).not.toBeNull();
    expect(onCreated).toHaveBeenCalledWith(createdResult);
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "create_workflow_from_wizard",
      {
        input: {
          suiteKey: "matt",
          workflowTypeKey: "standard",
          workflowName: "最终工作流",
          teamName: "最终小队",
          nodes: [
            {
              nodeId: "impl",
              agentProfileId: 1,
              requiredSkillIds: [101],
              instruction: "新实现提示词",
            },
            {
              nodeId: "check",
            },
            {
              nodeId: "rev",
              agentProfileId: 1,
              requiredSkillIds: [102],
            },
          ],
        },
      },
    );

    act(() => {
      result.current.trimNodeAndJumpToStep1("rev");
    });
    expect(result.current.step).toBe(1);
    expect(result.current.enabledNodes.map((n) => n.id)).toEqual([
      "impl",
      "check",
    ]);

    act(() => {
      result.current.goPrev();
    });
    expect(result.current.step).toBe(1);
  });

  it("keeps draft intact when submitWizard fails and clears error on retry", async () => {
    setupDefaultMocks({
      savedSkills: [
        makeSavedSkill({ id: 1, name: "tdd" }),
        makeSavedSkill({ id: 2, name: "review" }),
      ],
    });
    const { result } = renderWizard();
    await waitFor(() => expect(result.current.loadState).toBe("ready"));

    act(() => {
      result.current.goNext();
    });
    act(() => {
      result.current.goNext();
    });
    act(() => {
      result.current.goNext();
    });
    act(() => {
      result.current.updateNodePrompt("impl", "保留的提示词");
    });
    expect(result.current.step).toBe(4);

    invokeCommandMock.mockImplementation(async (command: string) => {
      if (command === "create_workflow_from_wizard") {
        throw new Error("save failed");
      }
      return undefined;
    });
    let submitted: CreateWorkflowFromWizardResult | null = null;
    await act(async () => {
      submitted = await result.current.submitWizard();
    });
    expect(submitted).toBeNull();
    expect(result.current.submitError).toContain("save failed");
    expect(result.current.instructionOverrides.impl).toBe("保留的提示词");

    const okResult: CreateWorkflowFromWizardResult = {
      workflow: makeWorkflow(123),
      team: makeTeam({ id: 456 }),
    };
    invokeCommandMock.mockResolvedValueOnce(okResult);
    await act(async () => {
      submitted = await result.current.submitWizard();
    });
    expect(submitted).toEqual(okResult);
    expect(result.current.submitError).toBeNull();
  });
});
