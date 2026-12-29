import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SavedAgentSkillRecord } from "../../../../shared/agent-skills/managed-skill-commands";
import type { AgentProfileRecord } from "../../../../shared/commands/agent-profile-commands";
import { invokeCommand } from "../../../../shared/commands/command-client";
import type { DiscoverLocalAgentClisResponse } from "../../../../shared/commands/studio-agent-commands";
import type { WorkflowTemplateSuiteDescriptor } from "../../../../shared/commands/workflow-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import {
  useWorkflowTemplateWizard,
  type UseWorkflowTemplateWizardOptions,
} from "./use-workflow-template-wizard";
import type { WizardSuiteKey } from "./workflow-wizard-utils";

vi.mock("../../../../shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

const invokeCommandMock = vi.mocked(invokeCommand);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

function makeSuite(
  overrides: Partial<WorkflowTemplateSuiteDescriptor> = {},
): WorkflowTemplateSuiteDescriptor {
  return {
    key: "matt",
    name: "Matt Skills",
    tag: "matt",
    description: "suite",
    defaultTeamName: "Matt 小队",
    repoBaseUrl: "https://example.com/matt",
    skills: [
      { name: "ready-skill", summary: "ok", gitUrl: "https://git/ready.git" },
      { name: "blank-url", summary: "manual", gitUrl: "   " },
      { name: "todo-skill", summary: "todo", gitUrl: "https://git/todo.git" },
    ],
    workflows: [
      {
        key: "standard",
        name: "默认标准",
        defaultWorkflowName: "标准流程",
        description: "desc",
        nodes: [
          {
            id: "impl",
            name: "实现",
            nodeType: "agent",
            optional: false,
            rejectToNodeId: null,
            maxReworks: 1,
            reportMode: "card",
            instruction: "默认",
            command: "",
            timeoutSec: 300,
            recommendedAgentType: "codex",
            requiredSkillName: "ready-skill",
          },
          {
            id: "opt",
            name: "可选",
            nodeType: "agent",
            optional: true,
            rejectToNodeId: "impl",
            maxReworks: 1,
            reportMode: "card",
            instruction: "默认",
            command: "",
            timeoutSec: 300,
            recommendedAgentType: "claude",
            requiredSkillName: "todo-skill",
          },
          {
            id: "free",
            name: "无推荐",
            nodeType: "agent",
            optional: true,
            rejectToNodeId: "impl",
            maxReworks: 1,
            reportMode: "card",
            instruction: "默认",
            command: "",
            timeoutSec: 300,
            recommendedAgentType: null,
            requiredSkillName: "blank-url",
          },
        ],
      },
    ],
    ...overrides,
  };
}

function makeProfile(
  overrides: Partial<AgentProfileRecord> = {},
): AgentProfileRecord {
  return {
    id: 1,
    name: "Codex 1",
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

function makeSkill(
  id: number,
  name: string,
  overrides: Partial<SavedAgentSkillRecord> = {},
): SavedAgentSkillRecord {
  return {
    id,
    name,
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "managed",
    sourceOrigin: "git",
    sourceUrl: `https://git/${name}.git`,
    managedPath: `/managed/${name}`,
    contentSha256: "sha",
    summary: name,
    ...overrides,
  };
}

function setupCommands(opts: {
  suites: WorkflowTemplateSuiteDescriptor[];
  savedSkills?: SavedAgentSkillRecord[];
  discovery?: DiscoverLocalAgentClisResponse;
}) {
  invokeCommandMock.mockImplementation(async (command: string) => {
    if (command === "list_workflow_template_suites") {
      return { suites: opts.suites };
    }
    if (command === "discover_local_agent_clis") {
      return (
        opts.discovery ?? {
          profileStatuses: [
            { profileId: 1, available: true, version: "1", errorMessage: null },
          ],
          unconfiguredClis: [],
        }
      );
    }
    if (command === "list_saved_agent_skills") {
      return { skills: opts.savedSkills ?? [] };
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
}

function renderWizard(
  overrides: Partial<UseWorkflowTemplateWizardOptions> = {},
) {
  return renderHook(
    () =>
      useWorkflowTemplateWizard({
        initialTeams: [],
        initialProfiles: [makeProfile()],
        templates: [],
        onCreated: vi.fn(),
        onGenericCreated: vi.fn(),
        ...overrides,
      }),
    { wrapper },
  );
}

describe("useWorkflowTemplateWizard guard isolation", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("handles empty suite list and guards missing suites or workflows on select and step transitions", async () => {
    setupCommands({ suites: [] });
    const { result } = renderWizard();
    await waitFor(() => expect(result.current.loadState).toBe("ready"));
    expect(result.current.activeSuite).toBeNull();

    let nextOk = true;
    act(() => {
      nextOk = result.current.goNext();
    });
    expect(nextOk).toBe(false);
    let emptySubmit: unknown = "unset";
    await act(async () => {
      emptySubmit = await result.current.submitWizard();
    });
    expect(emptySubmit).toBeNull();

    act(() => {
      result.current.selectSuite("unknown" as WizardSuiteKey);
      result.current.selectWorkflowType("bugfix");
    });
    expect(result.current.activeWorkflow).toBeNull();

    setupCommands({ suites: [makeSuite({ workflows: [] })] });
    const emptyWf = renderWizard();
    await waitFor(() => expect(emptyWf.result.current.loadState).toBe("ready"));
    act(() => {
      emptyWf.result.current.selectSuite("matt");
    });
    expect(emptyWf.result.current.activeSuite?.key).toBe("matt");
    expect(emptyWf.result.current.activeWorkflow).toBeNull();

    let emptyWfNext = true;
    act(() => {
      emptyWfNext = emptyWf.result.current.goNext();
    });
    expect(emptyWfNext).toBe(false);

    let emptyWfSubmit: unknown = "unset";
    await act(async () => {
      emptyWfSubmit = await emptyWf.result.current.submitWizard();
    });
    expect(emptyWfSubmit).toBeNull();
  });

  it("preserves initialized draft across reload, guards unknown workflow selection, and enforces Step 4 gates", async () => {
    setupCommands({
      suites: [makeSuite()],
      savedSkills: [
        makeSkill(1, "ready-skill"),
        makeSkill(2, "blank-url"),
        makeSkill(3, "todo-skill", {
          sourceKind: "local",
          skillPaths: [{ agentType: "codex", path: "/u/.codex/skills/todo" }],
        }),
      ],
    });
    const { result } = renderWizard({
      initialProfiles: [
        makeProfile({ id: 1, agentType: "codex" }),
        makeProfile({
          id: 2,
          agentType: "claude",
          name: "Claude",
          command: "claude",
        }),
      ],
    });
    await waitFor(() => expect(result.current.loadState).toBe("ready"));

    act(() => {
      result.current.setWorkflowName("我的草稿");
      result.current.selectWorkflowType("missing");
      result.current.setSelectedReviewNodeId("opt");
    });
    expect(result.current.workflowName).toBe("我的草稿");
    expect(result.current.selectedReviewNodeId).toBe("opt");

    act(() => {
      result.current.toggleOptionalNode("opt", false);
    });
    expect(result.current.selectedReviewNodeId).toBe("impl");

    act(() => {
      result.current.setSelectedReviewNodeId(null);
    });
    expect(result.current.selectedReviewNodeId).toBe("impl");

    await act(async () => {
      await result.current.reload();
    });
    expect(result.current.workflowName).toBe("我的草稿");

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

    act(() => {
      result.current.setWorkflowName("   ");
    });
    let submitRes: unknown = "unset";
    await act(async () => {
      submitRes = await result.current.submitWizard();
    });
    expect(submitRes).toBeNull();

    act(() => {
      result.current.setWorkflowName("我的草稿");
      result.current.setTeamName("   ");
    });
    await act(async () => {
      submitRes = await result.current.submitWizard();
    });
    expect(submitRes).toBeNull();

    act(() => {
      result.current.setTeamName("我的小队");
      result.current.assignNodeAgent("impl", 999);
    });
    await act(async () => {
      submitRes = await result.current.submitWizard();
    });
    expect(submitRes).toBeNull();

    act(() => {
      result.current.assignNodeAgent("impl", 1);
      result.current.toggleOptionalNode("opt", true);
    });
    await act(async () => {
      submitRes = await result.current.submitWizard();
    });
    expect(submitRes).toBeNull();

    act(() => {
      result.current.selectSuite("generic");
    });
    await act(async () => {
      submitRes = await result.current.submitWizard();
    });
    expect(submitRes).toBeNull();
  });

  it("skips ready and blank-url skills in batch import and keeps matching/null-rec profiles untouched on add", async () => {
    setupCommands({
      suites: [makeSuite()],
      savedSkills: [makeSkill(1, "ready-skill")],
      discovery: {
        profileStatuses: [
          { profileId: 1, available: true, version: "1", errorMessage: null },
        ],
        unconfiguredClis: [
          {
            agentType: "codex",
            displayName: "Codex A",
            command: "/usr/bin/codex",
            version: "1",
          },
          {
            agentType: "claude",
            displayName: "Claude Same Cmd",
            command: "/usr/bin/codex",
            version: "1",
          },
          {
            agentType: "codex",
            displayName: "Codex Other Cmd",
            command: "/opt/codex",
            version: "2",
          },
        ],
      },
    });
    const { result } = renderWizard();
    await waitFor(() => expect(result.current.loadState).toBe("ready"));

    const gitCalls: string[] = [];
    invokeCommandMock.mockImplementation(
      async (command: string, args?: unknown) => {
        if (command === "save_agent_profile") {
          return makeProfile({
            id: 2,
            agentType: "codex",
            command: "/usr/bin/codex",
          });
        }
        if (command === "install_skill_from_git") {
          const sourceUrl = (args as { input: { sourceUrl: string } }).input
            .sourceUrl;
          gitCalls.push(sourceUrl);
          return {
            outcome: "installed",
            skill: makeSkill(9, "todo-skill"),
            message: null,
          };
        }
        return undefined;
      },
    );

    await act(async () => {
      await result.current.addDiscoveredCli({
        agentType: "codex",
        displayName: "Codex A",
        command: "/usr/bin/codex",
        version: "1",
      });
    });
    expect(result.current.unconfiguredClis.map((c) => c.displayName)).toEqual([
      "Claude Same Cmd",
      "Codex Other Cmd",
    ]);
    expect(result.current.assignments.impl).toBe(1);
    expect(result.current.assignments.free).toBe(1);

    await act(async () => {
      await result.current.importAllUnreadySkillsFromGit();
    });
    expect(gitCalls).toEqual(["https://git/todo.git"]);

    invokeCommandMock.mockImplementation(async (command: string) => {
      if (command === "save_agent_profile") {
        throw new Error("cli save failed");
      }
      return undefined;
    });
    let failedCli: AgentProfileRecord | null = makeProfile();
    await act(async () => {
      failedCli = await result.current.addDiscoveredCli({
        agentType: "grok",
        displayName: "Grok",
        command: "grok",
        version: "1",
      });
    });
    expect(failedCli).toBeNull();
    expect(result.current.manualAgentError).toContain("cli save failed");
  });
});
