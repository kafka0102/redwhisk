import { act, renderHook, waitFor } from "@testing-library/react";
import { open } from "@tauri-apps/plugin-dialog";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SavedAgentSkillRecord } from "../../../../shared/agent-skills/managed-skill-commands";
import type { AgentProfileRecord } from "../../../../shared/commands/agent-profile-commands";
import { invokeCommand } from "../../../../shared/commands/command-client";
import type { DiscoverLocalAgentClisResponse } from "../../../../shared/commands/studio-agent-commands";
import type {
  CreateWorkflowFromWizardResult,
  WorkflowDefinitionRecord,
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
  nodes: WorkflowTemplateSuiteDescriptor["workflows"][number]["nodes"] = [
    {
      id: "impl",
      name: "实现",
      nodeType: "agent",
      optional: false,
      rejectToNodeId: null,
      maxReworks: 1,
      reportMode: "card",
      instruction: "默认提示",
      command: "",
      timeoutSec: 300,
      recommendedAgentType: "codex",
      requiredSkillName: "tdd",
    },
  ],
): WorkflowTemplateSuiteDescriptor {
  return {
    key: "matt",
    name: "Matt Skills",
    tag: "matt",
    description: "suite",
    defaultTeamName: "Matt 小队",
    repoBaseUrl: "https://example.com/matt",
    skills: [
      { name: "tdd", summary: "TDD", gitUrl: "https://example.com/tdd.git" },
    ],
    workflows: [
      {
        key: "standard",
        name: "默认标准",
        defaultWorkflowName: "标准流程",
        description: "desc",
        nodes,
      },
    ],
  };
}

function makeProfile(): AgentProfileRecord {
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
  };
}

function makeSavedSkill(
  overrides: Partial<SavedAgentSkillRecord> = {},
): SavedAgentSkillRecord {
  return {
    id: 10,
    name: "tdd",
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "managed",
    sourceOrigin: "git",
    sourceUrl: "https://example.com/tdd.git",
    managedPath: "/managed/tdd",
    contentSha256: "sha",
    summary: "TDD",
    ...overrides,
  };
}

function makeDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function mockBaseCommands(
  options: {
    suite?: WorkflowTemplateSuiteDescriptor;
    savedSkills?: SavedAgentSkillRecord[];
    discovery?: DiscoverLocalAgentClisResponse;
  } = {},
) {
  const suite = options.suite ?? makeSuite();
  const savedSkills = options.savedSkills ?? [];
  const discovery = options.discovery ?? {
    profileStatuses: [
      { profileId: 1, available: true, version: "1", errorMessage: null },
    ],
    unconfiguredClis: [],
  };
  invokeCommandMock.mockImplementation(async (command: string) => {
    if (command === "list_workflow_template_suites") return { suites: [suite] };
    if (command === "discover_local_agent_clis") return discovery;
    if (command === "list_saved_agent_skills") return { skills: savedSkills };
    if (command === "list_agent_skills") {
      return {
        skills: [],
        globalStatus: "ready",
        projectStatus: "idle",
        lastError: null,
      };
    }
    if (command === "refresh_agent_skills") return { changedCount: 0 };
    return undefined;
  });
}

function renderWizard(
  overrides: Partial<UseWorkflowTemplateWizardOptions> = {},
) {
  const onCreated = vi.fn();
  const onGenericCreated = vi.fn();
  const hook = renderHook(
    () =>
      useWorkflowTemplateWizard({
        initialTeams: [
          {
            id: 5,
            name: "小队 A",
            description: "",
            isDefault: false,
            enableLeader: false,
            leaderMemberId: null,
            maxDispatchRounds: 6,
            members: [],
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        initialProfiles: [makeProfile()],
        templates: [],
        onCreated,
        onGenericCreated,
        ...overrides,
      }),
    { wrapper },
  );
  return { ...hook, onCreated, onGenericCreated };
}

describe("useWorkflowTemplateWizard branches and lifecycle guards", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    openDialogMock.mockReset();
  });

  it("handles empty templates, empty workflow nodes, blank generic name, and generic submit error", async () => {
    mockBaseCommands({ suite: makeSuite([]) });
    const { result, onGenericCreated } = renderWizard();
    await waitFor(() => expect(result.current.loadState).toBe("ready"));

    expect(result.current.genericTemplateKey).toBe("");
    expect(result.current.selectedReviewNodeId).toBeNull();
    let genericOk = true;
    let wizardRes: CreateWorkflowFromWizardResult | null = null;
    await act(async () => {
      genericOk = await result.current.submitGenericWorkflow();
      wizardRes = await result.current.submitWizard();
    });
    expect(genericOk).toBe(false);
    expect(wizardRes).toBeNull();

    act(() => {
      result.current.selectSuite("generic");
      result.current.selectGenericTemplate("blank");
      result.current.setGenericWorkflowName("   ");
    });

    invokeCommandMock.mockImplementation(async (command: string) => {
      if (command === "create_workflow_from_template") {
        throw new Error("generic boom");
      }
      return undefined;
    });
    await act(async () => {
      genericOk = await result.current.submitGenericWorkflow();
    });
    expect(genericOk).toBe(false);
    expect(result.current.genericError).toContain("generic boom");

    const created: WorkflowDefinitionRecord = {
      id: 42,
      name: "默认空流",
      defaultTeamId: 5,
      templateKey: "blank",
      isDefault: false,
      nodes: [],
      boundProjectNames: [],
      createdAt: 1,
      updatedAt: 1,
    };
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
          name: null,
          defaultTeamId: 5,
        },
      },
    );
    expect(onGenericCreated).toHaveBeenCalledWith(created);
  });

  it("handles step navigation goPrev, goNext ceiling, resetNodePrompt for AI nodes, and skill null-record errors", async () => {
    mockBaseCommands({ savedSkills: [makeSavedSkill()] });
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
    expect(result.current.step).toBe(4);
    expect(result.current.unlockedStep).toBe(4);
    let advanced = true;
    act(() => {
      advanced = result.current.goNext();
    });
    expect(advanced).toBe(false);

    act(() => {
      result.current.goPrev();
    });
    expect(result.current.step).toBe(3);
    act(() => {
      result.current.goToStep(4);
    });
    expect(result.current.step).toBe(4);
    act(() => {
      result.current.goPrev();
      result.current.goPrev();
    });
    expect(result.current.step).toBe(2);
    act(() => {
      result.current.goNext();
    });
    expect(result.current.unlockedStep).toBe(4);

    act(() => {
      result.current.updateNodePrompt("impl", "临时改写");
    });
    expect(result.current.instructionOverrides.impl).toBe("临时改写");
    act(() => {
      result.current.resetNodePrompt("impl");
    });
    expect(result.current.instructionOverrides.impl).toBeUndefined();

    invokeCommandMock.mockImplementation(async (command: string) => {
      if (command === "install_skill_from_git") {
        return { outcome: "skipped", skill: null, message: "already skipped" };
      }
      if (command === "save_agent_profile") {
        throw new Error("profile boom");
      }
      return undefined;
    });
    let gitOk = true;
    await act(async () => {
      gitOk = await result.current.importSkillFromGit(
        "tdd",
        "https://example.com/tdd.git",
      );
    });
    expect(gitOk).toBe(false);
    expect(result.current.skillErrors.tdd).toBe("already skipped");

    invokeCommandMock.mockImplementation(async (command: string) => {
      if (command === "install_skill_from_git") {
        return { outcome: "skipped", skill: null, message: null };
      }
      if (command === "save_agent_profile") {
        throw new Error("profile boom");
      }
      return undefined;
    });
    await act(async () => {
      gitOk = await result.current.importSkillFromGit(
        "tdd",
        "https://example.com/tdd.git",
      );
    });
    expect(gitOk).toBe(false);
    expect(result.current.skillErrors.tdd).toBe("技能安装未返回有效记录。");

    let createdProfile: AgentProfileRecord | null = makeProfile();
    await act(async () => {
      createdProfile = await result.current.createManualAgent({
        agentType: "codex",
        name: "bad",
        command: "codex",
        displayMode: "json",
      });
    });
    expect(createdProfile).toBeNull();
    expect(result.current.manualAgentError).toContain("profile boom");
  });

  it("drops stale probe responses and suppresses post-unmount callbacks across all async actions", async () => {
    mockBaseCommands({ savedSkills: [makeSavedSkill()] });
    const { result, unmount, onCreated, onGenericCreated } = renderWizard();
    await waitFor(() => expect(result.current.loadState).toBe("ready"));

    const probe1 = makeDeferred<DiscoverLocalAgentClisResponse>();
    const probe2 = makeDeferred<DiscoverLocalAgentClisResponse>();
    let probeCall = 0;
    const saveProfileDeferred = makeDeferred<AgentProfileRecord>();
    const testCmdDeferred = makeDeferred<{ command: string }>();
    const gitDeferred = makeDeferred<{
      outcome: "installed";
      skill: SavedAgentSkillRecord;
      message: null;
    }>();
    const zipDeferred = makeDeferred<{
      outcome: "installed";
      skill: SavedAgentSkillRecord;
      message: null;
    }>();
    const scanDeferred = makeDeferred<{
      skills: [];
      globalStatus: "ready";
      projectStatus: "idle";
      lastError: null;
    }>();
    const saveRefDeferred = makeDeferred<{ skills: SavedAgentSkillRecord[] }>();
    const submitDeferred = makeDeferred<CreateWorkflowFromWizardResult>();
    const genericDeferred = makeDeferred<WorkflowDefinitionRecord>();

    invokeCommandMock.mockImplementation(async (command: string) => {
      if (command === "discover_local_agent_clis") {
        probeCall += 1;
        return probeCall === 1 ? probe1.promise : probe2.promise;
      }
      if (command === "save_agent_profile") return saveProfileDeferred.promise;
      if (command === "test_agent_command") return testCmdDeferred.promise;
      if (command === "install_skill_from_git") return gitDeferred.promise;
      if (command === "install_skill_from_zip") return zipDeferred.promise;
      if (command === "refresh_agent_skills") return { changedCount: 0 };
      if (command === "list_agent_skills") return scanDeferred.promise;
      if (command === "save_saved_agent_skill") return makeSavedSkill();
      if (command === "list_saved_agent_skills") return saveRefDeferred.promise;
      if (command === "create_workflow_from_wizard") {
        return submitDeferred.promise;
      }
      if (command === "create_workflow_from_template") {
        return genericDeferred.promise;
      }
      return undefined;
    });

    let p1!: Promise<void>;
    let p2!: Promise<void>;
    act(() => {
      p1 = result.current.recheckLocalClis();
      p2 = result.current.recheckLocalClis();
    });
    await act(async () => {
      probe2.resolve({
        profileStatuses: [],
        unconfiguredClis: [
          {
            agentType: "grok",
            displayName: "Grok",
            command: "grok",
            version: "1",
          },
        ],
      });
      await p2;
    });
    await act(async () => {
      probe1.resolve({ profileStatuses: [], unconfiguredClis: [] });
      await p1;
    });
    expect(result.current.unconfiguredClis.map((c) => c.agentType)).toEqual([
      "grok",
    ]);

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
      result.current.selectGenericTemplate("blank");
    });
    openDialogMock.mockResolvedValueOnce("/tmp/tdd.zip");
    const pendingZip = result.current.importSkillFromZip("tdd");
    await waitFor(() =>
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "install_skill_from_zip",
        expect.anything(),
      ),
    );

    const pending = [
      result.current.createManualAgent({
        agentType: "claude",
        name: "Claude",
        command: "claude",
        displayMode: "json",
      }),
      result.current.testManualAgentCommand({
        agentType: "claude",
        command: "claude",
      }),
      result.current.importSkillFromGit("tdd", "https://example.com/tdd.git"),
      pendingZip,
      result.current.scanLocalSkillsForPrompt("tdd"),
      result.current.importLocalSkillRef("tdd", []),
      result.current.submitWizard(),
      result.current.submitGenericWorkflow(),
    ];

    unmount();
    saveProfileDeferred.resolve(makeProfile());
    testCmdDeferred.resolve({ command: "claude" });
    gitDeferred.resolve({
      outcome: "installed",
      skill: makeSavedSkill(),
      message: null,
    });
    zipDeferred.resolve({
      outcome: "installed",
      skill: makeSavedSkill(),
      message: null,
    });
    scanDeferred.resolve({
      skills: [],
      globalStatus: "ready",
      projectStatus: "idle",
      lastError: null,
    });
    saveRefDeferred.resolve({ skills: [makeSavedSkill()] });
    submitDeferred.resolve({
      workflow: {
        id: 1,
        name: "wf",
        defaultTeamId: 5,
        templateKey: "matt_standard",
        isDefault: false,
        nodes: [],
        boundProjectNames: [],
        createdAt: 1,
        updatedAt: 1,
      },
      team: {
        id: 5,
        name: "tm",
        description: "",
        isDefault: false,
        enableLeader: false,
        leaderMemberId: null,
        maxDispatchRounds: 6,
        members: [],
        createdAt: 1,
        updatedAt: 1,
      },
    });
    genericDeferred.resolve({
      id: 2,
      name: "gen",
      defaultTeamId: 5,
      templateKey: "blank",
      isDefault: false,
      nodes: [],
      boundProjectNames: [],
      createdAt: 1,
      updatedAt: 1,
    });

    const settled = await Promise.all(pending);
    expect(settled).toEqual([
      null,
      null,
      false,
      false,
      null,
      false,
      null,
      false,
    ]);
    expect(onCreated).not.toHaveBeenCalled();
    expect(onGenericCreated).not.toHaveBeenCalled();
  });

  it("skips installSkillFromZip when unmounted before file dialog resolves", async () => {
    mockBaseCommands({ savedSkills: [makeSavedSkill()] });
    const dialogDeferred = makeDeferred<string | null>();
    openDialogMock.mockReturnValueOnce(dialogDeferred.promise);

    const { result, unmount } = renderWizard();
    await waitFor(() => expect(result.current.loadState).toBe("ready"));

    invokeCommandMock.mockClear();
    const pendingImport = result.current.importSkillFromZip("tdd");

    unmount();
    dialogDeferred.resolve("/tmp/late.skill");

    const ok = await pendingImport;
    await Promise.resolve();
    expect(ok).toBe(false);
    expect(invokeCommandMock).not.toHaveBeenCalledWith(
      "install_skill_from_zip",
      expect.anything(),
    );
  });
});
