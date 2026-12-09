import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import { isTauriDragRegionTarget } from "../../test/tauri-drag-region";
import type { ProjectSummary } from "../app";
import { SingleWindowProjectGuide } from "./single-window-project-guide";
import type { SingleWindowProjectScope } from "./single-window-types";
import { SingleWindowWorkspaceProjectView } from "./single-window-workspace-project-view";

const codeActivityPropsCapture = vi.hoisted(() => ({
  latest: null as Record<string, unknown> | null,
}));

const changesActivityPropsCapture = vi.hoisted(() => ({
  latest: null as Record<string, unknown> | null,
}));

vi.mock("../../features/code/code-activity", () => ({
  CodeActivity: (props: {
    projectId: number;
    roots: Array<{ path: string }>;
    branchPrefix?: string;
    branchPrefixDotColor?: string;
    onBackToProjectList?: () => void;
    sourceFileOpenRequest?: {
      filePath: string;
      requestId: number;
      workspacePath: string;
    } | null;
  }) => {
    codeActivityPropsCapture.latest = props;
    return (
      <div data-testid="mock-code-activity">
        <span>
          Code:{props.projectId}:{props.roots.map((r) => r.path).join(",")}
        </span>
        {props.branchPrefix ? (
          <span data-testid="code-branch-prefix">{props.branchPrefix}</span>
        ) : null}
        {props.sourceFileOpenRequest ? (
          <span data-testid="code-source-request">
            {props.sourceFileOpenRequest.workspacePath}:
            {props.sourceFileOpenRequest.filePath}:
            {props.sourceFileOpenRequest.requestId}
          </span>
        ) : null}
        {props.onBackToProjectList ? (
          <button type="button" onClick={props.onBackToProjectList}>
            返回项目列表
          </button>
        ) : null}
      </div>
    );
  },
}));

vi.mock("../../features/changes/changes-activity", () => ({
  ChangesActivity: (props: {
    projectId: number;
    roots: Array<{ path: string }>;
    branchPrefix?: string;
    branchPrefixDotColor?: string;
    onBackToProjectList?: () => void;
    onOpenAgentSession?: (sessionId: number, projectId: number) => void;
    onOpenChangedSourceFile?: (request: {
      filePath: string;
      workspacePath: string;
    }) => void;
  }) => {
    changesActivityPropsCapture.latest = props;
    return (
      <div data-testid="mock-changes-activity">
        <span>
          Changes:{props.projectId}:{props.roots.map((r) => r.path).join(",")}
        </span>
        {props.branchPrefix ? (
          <span data-testid="changes-branch-prefix">{props.branchPrefix}</span>
        ) : null}
        {props.onBackToProjectList ? (
          <button type="button" onClick={props.onBackToProjectList}>
            返回项目列表
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => props.onOpenAgentSession?.(888, props.projectId)}
        >
          打开 AI 解决冲突会话
        </button>
        <button
          type="button"
          onClick={() =>
            props.onOpenChangedSourceFile?.({
              filePath: "src/main.ts",
              workspacePath: props.roots[0]?.path ?? "/tmp/redwhisk",
            })
          }
        >
          打开变更源文件
        </button>
      </div>
    );
  },
}));

const PROJECTS: ProjectSummary[] = [
  {
    id: 1,
    name: "redwhisk",
    path: "/tmp/redwhisk",
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    recentOpenedAt: "2026-12-05T00:00:00Z",
    status: "available",
    hasOpenWindow: false,
    codeWorkspaces: [
      { branch: "main", path: "/tmp/redwhisk", isProjectRoot: true },
    ],
  },
  {
    id: 2,
    name: "acme-api",
    path: "/tmp/acme-api",
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    recentOpenedAt: "2026-12-05T00:00:00Z",
    status: "available",
    hasOpenWindow: false,
    codeWorkspaces: [
      { branch: "develop", path: "/tmp/acme-api", isProjectRoot: true },
    ],
  },
];

describe("SingleWindowWorkspaceProjectView", () => {
  beforeEach(() => {
    codeActivityPropsCapture.latest = null;
    changesActivityPropsCapture.latest = null;
  });

  it("All 态无记忆项目时在 code/changes 分别渲染对应标题引导页；选项目后在 All 态传入 branchPrefix/色点/返回回调，单项目锁定态省略三项", async () => {
    const user = userEvent.setup();

    function Harness() {
      const [mode, setMode] = useState<"code" | "changes">("code");
      const [projectScope, setProjectScope] =
        useState<SingleWindowProjectScope>("all");
      const [workspaceProjectId, setWorkspaceProjectId] = useState<
        number | null
      >(null);

      const effectiveProjectId =
        projectScope === "all" ? workspaceProjectId : projectScope;
      const effectiveProject =
        PROJECTS.find((project) => project.id === effectiveProjectId) ?? null;

      return (
        <I18nProvider initialLocale="zh">
          <button type="button" onClick={() => setMode("code")}>
            切代码
          </button>
          <button type="button" onClick={() => setMode("changes")}>
            切变更
          </button>
          <button type="button" onClick={() => setProjectScope(2)}>
            锁定项目 2
          </button>
          <button type="button" onClick={() => setProjectScope("all")}>
            切回 All
          </button>
          <SingleWindowWorkspaceProjectView
            mode={mode}
            projects={PROJECTS}
            projectScope={projectScope}
            effectiveProject={effectiveProject}
            onSelectWorkspaceProject={(pid) => setWorkspaceProjectId(pid)}
            onBackToWorkspaceProjectList={() => setWorkspaceProjectId(null)}
            onRequestAddProject={vi.fn()}
          />
        </I18nProvider>
      );
    }

    const { unmount } = render(<Harness />);

    expect(
      screen.getByRole("region", { name: "选择项目以查看代码" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "切变更" }));
    expect(
      screen.getByRole("region", { name: "选择项目以查看变更" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /redwhisk/ }));
    expect(
      await screen.findByTestId("mock-changes-activity"),
    ).toHaveTextContent("Changes:1:/tmp/redwhisk");
    expect(changesActivityPropsCapture.latest).toMatchObject({
      branchPrefix: "redwhisk",
      branchPrefixDotColor: getProjectIconColor(PROJECTS[0]),
    });
    expect(changesActivityPropsCapture.latest?.onBackToProjectList).toBeTypeOf(
      "function",
    );

    await user.click(screen.getByRole("button", { name: "切代码" }));
    expect(await screen.findByTestId("mock-code-activity")).toHaveTextContent(
      "Code:1:/tmp/redwhisk",
    );
    expect(codeActivityPropsCapture.latest).toMatchObject({
      branchPrefix: "redwhisk",
      branchPrefixDotColor: getProjectIconColor(PROJECTS[0]),
    });
    expect(codeActivityPropsCapture.latest?.onBackToProjectList).toBeTypeOf(
      "function",
    );

    await user.click(screen.getByRole("button", { name: "返回项目列表" }));
    expect(
      screen.getByRole("region", { name: "选择项目以查看代码" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "锁定项目 2" }));
    expect(await screen.findByTestId("mock-code-activity")).toHaveTextContent(
      "Code:2:/tmp/acme-api",
    );
    expect(codeActivityPropsCapture.latest?.branchPrefix).toBeUndefined();
    expect(
      codeActivityPropsCapture.latest?.branchPrefixDotColor,
    ).toBeUndefined();
    expect(
      codeActivityPropsCapture.latest?.onBackToProjectList,
    ).toBeUndefined();

    // codeWorkspaces 为空时回落为 [ { branch: "HEAD", path: effectiveProject.path, isProjectRoot: true } ]
    unmount();
    render(
      <I18nProvider initialLocale="zh">
        <SingleWindowWorkspaceProjectView
          mode="code"
          projects={PROJECTS}
          projectScope={2}
          effectiveProject={{
            ...PROJECTS[1],
            codeWorkspaces: [],
          }}
          onSelectWorkspaceProject={vi.fn()}
          onBackToWorkspaceProjectList={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(await screen.findByText("Code:2:/tmp/acme-api")).toBeInTheDocument();
  });

  it("透传 ChangesActivity 的 onOpenAgentSession 与 onOpenChangedSourceFile，并将 sourceFileOpenRequest 传给 CodeActivity；省略可选回调不报错", async () => {
    const user = userEvent.setup();
    const onOpenAgentSession = vi.fn();
    const onOpenChangedSourceFile = vi.fn();

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowWorkspaceProjectView
          mode="changes"
          projects={PROJECTS}
          projectScope="all"
          effectiveProject={PROJECTS[0]}
          onSelectWorkspaceProject={vi.fn()}
          onBackToWorkspaceProjectList={vi.fn()}
          onRequestAddProject={vi.fn()}
          onOpenAgentSession={onOpenAgentSession}
          onOpenChangedSourceFile={onOpenChangedSourceFile}
        />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "打开 AI 解决冲突会话" }),
    );
    expect(onOpenAgentSession).toHaveBeenCalledWith(888, 1);

    await user.click(screen.getByRole("button", { name: "打开变更源文件" }));
    expect(onOpenChangedSourceFile).toHaveBeenCalledWith({
      filePath: "src/main.ts",
      workspacePath: "/tmp/redwhisk",
    });

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowWorkspaceProjectView
          mode="code"
          projects={PROJECTS}
          projectScope="all"
          effectiveProject={PROJECTS[0]}
          sourceFileOpenRequest={{
            filePath: "src/main.ts",
            requestId: 1,
            workspacePath: "/tmp/redwhisk",
          }}
          onSelectWorkspaceProject={vi.fn()}
          onBackToWorkspaceProjectList={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("code-source-request")).toHaveTextContent(
        "/tmp/redwhisk:src/main.ts:1",
      );
    });

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowWorkspaceProjectView
          mode="changes"
          projects={PROJECTS}
          projectScope="all"
          effectiveProject={PROJECTS[0]}
          onSelectWorkspaceProject={vi.fn()}
          onBackToWorkspaceProjectList={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "打开 AI 解决冲突会话" }),
    );
    expect(screen.getByTestId("mock-changes-activity")).toHaveTextContent(
      "Changes:1:/tmp/redwhisk",
    );
  });

  it("SingleWindowProjectGuide 在 projects 非空时不渲染副标题且支持默认与自定义 title，projects 为空时渲染空引导提示", () => {
    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowProjectGuide
          projects={PROJECTS}
          onAnchorProject={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("region", { name: "选择一个项目以继续" }),
    ).toBeInTheDocument();
    expect(
      container.querySelector(".sw-anchor-guide__hint"),
    ).not.toBeInTheDocument();
    const guideStrip = container.querySelector(".sw-window-drag-strip");
    if (guideStrip) {
      expect(isTauriDragRegionTarget(guideStrip)).toBe(true);
    }

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowProjectGuide
          projects={PROJECTS}
          onAnchorProject={vi.fn()}
          onRequestAddProject={vi.fn()}
          title="选择项目以查看代码"
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("region", { name: "选择项目以查看代码" }),
    ).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowProjectGuide
          projects={[]}
          onAnchorProject={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(container.querySelector(".sw-anchor-guide__hint")).toHaveTextContent(
      "当前尚未添加任何项目，请先添加一个本地 Git 仓库。",
    );
  });
});
