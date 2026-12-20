import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import type { ProjectTerminalsActivityState } from "../../features/terminals/project-terminals-activity-state";
import { getDefaultProjectTerminalsActivityState } from "../../features/terminals/project-terminals-activity-state";
import type { ProjectSummary } from "../app";
import { SingleWindowTerminalsHost } from "./single-window-terminals-host";
import { buildRenderedTerminalProjects } from "./single-window-terminals-host-model";
import type { SingleWindowProjectScope } from "./single-window-types";

vi.mock("../../features/terminals/project-terminals-activity", () => ({
  ProjectTerminalsActivity: ({
    projectId,
    isVisible,
  }: {
    projectId: number;
    isVisible?: boolean;
  }) => (
    <div
      data-testid={`lru-terminal:${projectId}`}
      data-visible={String(isVisible)}
    />
  ),
}));

const PROJECTS: ProjectSummary[] = Array.from({ length: 7 }, (_, idx) => ({
  id: idx + 1,
  name: `proj-${idx + 1}`,
  path: `/tmp/proj-${idx + 1}`,
  worktreeLocation: "repo_sibling",
  worktreeSetupCommand: "",
  recentOpenedAt: "2026-12-20T00:00:00Z",
  status: "available",
  codeWorkspaces: [],
}));

describe("SingleWindowTerminalsHost LRU 挂载上限（H4）", () => {
  it("连续访问 7 个项目时，挂载的 ProjectTerminalsActivity 实例数收敛至 <= 4", async () => {
    const user = userEvent.setup();

    function Harness() {
      const [scope, setScope] = useState<SingleWindowProjectScope>(1);
      const [stateByProject, setStateByProject] = useState<
        Record<number, ProjectTerminalsActivityState>
      >({});
      return (
        <I18nProvider fixedLocale="zh">
          {PROJECTS.map((p) => (
            <button key={p.id} type="button" onClick={() => setScope(p.id)}>
              switch-{p.id}
            </button>
          ))}
          <SingleWindowTerminalsHost
            activeView="terminals"
            allSessions={[]}
            mruProjectIds={[]}
            openedTerminalProjectIds={[]}
            projectScope={scope}
            projectTerminalsStateByProjectId={stateByProject}
            projects={PROJECTS}
            onMarkTerminalProjectOpened={vi.fn()}
            onProjectTerminalsStateChange={(pid, next) =>
              setStateByProject((prev) => ({
                ...prev,
                [pid]:
                  typeof next === "function"
                    ? next(
                        prev[pid] ?? getDefaultProjectTerminalsActivityState(),
                      )
                    : next,
              }))
            }
            onRequestAddProject={vi.fn()}
            onSyncTerminalProjectActiveState={vi.fn()}
            onTouchProjectMru={vi.fn()}
          />
        </I18nProvider>
      );
    }

    render(<Harness />);

    for (let id = 2; id <= 7; id += 1) {
      await user.click(screen.getByRole("button", { name: `switch-${id}` }));
    }

    const mounted = screen.getAllByTestId(/^lru-terminal:/);
    expect(mounted.length).toBeLessThanOrEqual(4);
    expect(screen.getByTestId("lru-terminal:7")).toHaveAttribute(
      "data-visible",
      "true",
    );
  });

  it("受保护项目总数超过 maxMountedProjects 时全部保留，且 All 模式跳过隐藏或已水合空项目", () => {
    const projectById = new Map(
      PROJECTS.map((project) => [project.id, project]),
    );
    const protectedOnly = buildRenderedTerminalProjects({
      visitedProjectIds: [1, 2, 3],
      isTerminalsView: true,
      isAllScope: false,
      singleScopeProject: PROJECTS[0]!,
      openedTerminalProjectIds: [],
      pendingCreateProjectId: 2,
      activeVisibleProjectId: 1,
      actionTargetProjectId: 3,
      projectById,
      maxMountedProjects: 2,
    });
    expect(protectedOnly.map((project) => project.id).sort()).toEqual([
      1, 2, 3,
    ]);

    const hiddenProject: ProjectSummary = {
      ...PROJECTS[3]!,
      hiddenInAll: true,
    };
    const allProjectById = new Map(projectById);
    allProjectById.set(hiddenProject.id, hiddenProject);

    const allFiltered = buildRenderedTerminalProjects({
      visitedProjectIds: [],
      isTerminalsView: true,
      isAllScope: true,
      singleScopeProject: null,
      openedTerminalProjectIds: [4, 5, 6, 7],
      pendingCreateProjectId: 6,
      projectTerminalsStateByProjectId: {
        5: {
          ...getDefaultProjectTerminalsActivityState(),
          hasHydrated: true,
          terminalCards: [],
        },
        6: {
          ...getDefaultProjectTerminalsActivityState(),
          hasHydrated: true,
          terminalCards: [],
        },
        7: {
          ...getDefaultProjectTerminalsActivityState(),
          hasHydrated: true,
          terminalCards: [
            {
              configId: 1,
              sessionId: -1,
              name: "term",
              workingDir: "/tmp/proj-7",
              launchCommand: "/bin/zsh",
            },
          ],
        },
      },
      projectById: allProjectById,
      maxMountedProjects: 4,
    });
    expect(allFiltered.map((project) => project.id).sort()).toEqual([6, 7]);
  });
});
