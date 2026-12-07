import { act, renderHook } from "@testing-library/react";
import { open } from "@tauri-apps/plugin-dialog";
import type { SetStateAction } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createProject,
  validateProjectRepoPath,
  type CreateProjectInput,
  type ProjectRecord,
  type ValidatedExistingProject,
  type ValidateProjectRepoPathResponse,
} from "../../features/project/project-commands";
import type { ProjectSummary } from "../app";
import { makeSingleWindowProjectItem } from "./single-window-test-fixtures";
import { toSingleWindowProjectSummary } from "./single-window-types";
import { useSingleWindowProjectCreation } from "./use-single-window-project-creation";

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

vi.mock("../../features/project/project-commands", () => ({
  createProject: vi.fn(),
  validateProjectRepoPath: vi.fn(),
}));

const openMock = vi.mocked(open);
const validateProjectRepoPathMock = vi.mocked(validateProjectRepoPath);
const createProjectMock = vi.mocked(createProject);

function makeTranslate() {
  return vi.fn((key: string) => key) as unknown as Parameters<
    typeof useSingleWindowProjectCreation
  >[0]["t"];
}

function makeValidationResult(
  overrides: Partial<ValidateProjectRepoPathResponse> = {},
): ValidateProjectRepoPathResponse {
  return {
    repoPath: "/tmp/demo-repo",
    suggestedName: "demo-repo",
    host: "none",
    completionAction: "merge_to_base",
    confirmCompletionAction: false,
    ...overrides,
  };
}

describe("useSingleWindowProjectCreation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("取消目录选择时直接返回且不调用 validateProjectRepoPath", async () => {
    openMock.mockResolvedValueOnce(null);
    const setProjects = vi.fn();
    const setAnchoredProjectId = vi.fn();
    const setNoticeError = vi.fn();
    const t = makeTranslate();

    const { result } = renderHook(() =>
      useSingleWindowProjectCreation({
        setProjects,
        setAnchoredProjectId,
        setNoticeError,
        t,
      }),
    );

    await act(async () => {
      await result.current.handleRequestAddProject();
    });

    expect(openMock).toHaveBeenCalledWith({
      directory: true,
      multiple: false,
      title: "projectHome.selectGitRepository",
    });
    expect(validateProjectRepoPathMock).not.toHaveBeenCalled();
    expect(result.current.createProjectDraft).toBeNull();
  });

  it("目录选择进行中重复触发会被并发重入守卫拦截", async () => {
    let resolveOpen!: (value: string | null) => void;
    openMock.mockReturnValueOnce(
      new Promise<string | null>((resolve) => {
        resolveOpen = resolve;
      }),
    );
    validateProjectRepoPathMock.mockResolvedValueOnce(makeValidationResult());

    const setNoticeError = vi.fn();
    const { result } = renderHook(() =>
      useSingleWindowProjectCreation({
        setProjects: vi.fn(),
        setAnchoredProjectId: vi.fn(),
        setNoticeError,
        t: makeTranslate(),
      }),
    );

    let firstPromise!: Promise<void>;
    await act(async () => {
      firstPromise = result.current.handleRequestAddProject();
      await result.current.handleRequestAddProject();
    });

    expect(openMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveOpen("/tmp/demo-repo");
      await firstPromise;
    });

    expect(result.current.createProjectDraft?.repoPath).toBe("/tmp/demo-repo");
  });

  it("分别映射 github、gitlab 与非标准 host 回落到 none，并处理 optional 字段默认值", async () => {
    const existingProject: ValidatedExistingProject = {
      id: 7,
      removed: true,
      name: "archived-repo",
      worktreeLocation: "repo_sibling",
      worktreeSetupCommand: "pnpm install",
      issueSourceMode: "local",
      issueSyncScope: "all_open",
      issueSyncLabel: null,
      issueSyncEnabled: false,
      issueSyncIntervalSeconds: 90,
      issueWritebackCloseOnComplete: false,
      issueWritebackCloseOnPrMerge: false,
      issueWritebackComment: false,
      completionAction: "merge_to_base",
      prTarget: "issue_base",
      prDraft: false,
      confirmCompletionAction: false,
    };

    const { result } = renderHook(() =>
      useSingleWindowProjectCreation({
        setProjects: vi.fn(),
        setAnchoredProjectId: vi.fn(),
        setNoticeError: vi.fn(),
        t: makeTranslate(),
      }),
    );

    openMock.mockResolvedValueOnce("/tmp/gh-repo");
    validateProjectRepoPathMock.mockResolvedValueOnce(
      makeValidationResult({
        repoPath: "/tmp/gh-repo",
        suggestedName: "gh-repo",
        host: "github",
        existingProject,
        repoDefaultBranch: "main",
      }),
    );
    await act(async () => {
      await result.current.handleRequestAddProject();
    });
    expect(result.current.createProjectDraft).toMatchObject({
      host: "github",
      existingProject,
      repoDefaultBranch: "main",
    });

    openMock.mockResolvedValueOnce("/tmp/gl-repo");
    validateProjectRepoPathMock.mockResolvedValueOnce(
      makeValidationResult({
        repoPath: "/tmp/gl-repo",
        suggestedName: "gl-repo",
        host: "gitlab",
      }),
    );
    await act(async () => {
      await result.current.handleRequestAddProject();
    });
    expect(result.current.createProjectDraft).toMatchObject({
      host: "gitlab",
      existingProject: null,
      repoDefaultBranch: null,
    });

    openMock.mockResolvedValueOnce("/tmp/other-repo");
    validateProjectRepoPathMock.mockResolvedValueOnce(
      makeValidationResult({
        repoPath: "/tmp/other-repo",
        suggestedName: "other-repo",
        host: "bitbucket" as unknown as ValidateProjectRepoPathResponse["host"],
      }),
    );
    await act(async () => {
      await result.current.handleRequestAddProject();
    });
    expect(result.current.createProjectDraft?.host).toBe("none");
  });

  it("open 或 validateProjectRepoPath 抛错时写入 setNoticeError 并释放守卫允许重试", async () => {
    openMock.mockRejectedValueOnce(new Error("选择目录失败"));
    const setNoticeError = vi.fn();
    const { result } = renderHook(() =>
      useSingleWindowProjectCreation({
        setProjects: vi.fn(),
        setAnchoredProjectId: vi.fn(),
        setNoticeError,
        t: makeTranslate(),
      }),
    );

    await act(async () => {
      await result.current.handleRequestAddProject();
    });
    expect(setNoticeError).toHaveBeenLastCalledWith("选择目录失败");

    openMock.mockResolvedValueOnce("/tmp/bad-repo");
    validateProjectRepoPathMock.mockRejectedValueOnce(new Error("非 Git 仓库"));
    await act(async () => {
      await result.current.handleRequestAddProject();
    });
    expect(setNoticeError).toHaveBeenLastCalledWith("非 Git 仓库");

    openMock.mockResolvedValueOnce("/tmp/ok-repo");
    validateProjectRepoPathMock.mockResolvedValueOnce(
      makeValidationResult({ repoPath: "/tmp/ok-repo", suggestedName: "ok" }),
    );
    await act(async () => {
      await result.current.handleRequestAddProject();
    });
    expect(result.current.createProjectDraft?.repoPath).toBe("/tmp/ok-repo");
  });

  it("handleCreateProjectConfirmed 合并新项目到列表头部、锚定项目并清空草稿", async () => {
    let projects: ProjectSummary[] = [
      toSingleWindowProjectSummary(makeSingleWindowProjectItem(1, "existing")),
    ];
    const setProjects = vi.fn((updater: SetStateAction<ProjectSummary[]>) => {
      projects = typeof updater === "function" ? updater(projects) : updater;
    });
    const setAnchoredProjectId = vi.fn();

    const createdRecord: ProjectRecord = {
      id: 9,
      name: "new-repo",
      repoPath: "/tmp/new-repo",
      worktreeLocation: "repo_sibling",
      worktreeSetupCommand: "",
      completionAction: "merge_to_base",
      prTarget: "issue_base",
      prDraft: false,
      confirmCompletionAction: false,
      createdAt: 1_700_000_000_000,
      lastOpenedAt: 1_700_000_000_000,
      codeWorkspaces: [],
    };
    createProjectMock.mockResolvedValueOnce(createdRecord);

    openMock.mockResolvedValueOnce("/tmp/new-repo");
    validateProjectRepoPathMock.mockResolvedValueOnce(
      makeValidationResult({
        repoPath: "/tmp/new-repo",
        suggestedName: "new-repo",
      }),
    );

    const { result } = renderHook(() =>
      useSingleWindowProjectCreation({
        setProjects,
        setAnchoredProjectId,
        setNoticeError: vi.fn(),
        t: makeTranslate(),
      }),
    );

    await act(async () => {
      await result.current.handleRequestAddProject();
    });
    expect(result.current.createProjectDraft).not.toBeNull();

    const input: CreateProjectInput = {
      name: "new-repo",
      repoPath: "/tmp/new-repo",
      worktreeLocation: "repo_sibling",
      worktreeSetupCommand: "",
    };
    await act(async () => {
      await result.current.handleCreateProjectConfirmed(input);
    });

    expect(createProjectMock).toHaveBeenCalledWith(input);
    expect(projects.map((p) => p.id)).toEqual([9, 1]);
    expect(setAnchoredProjectId).toHaveBeenCalledWith(9);
    expect(result.current.createProjectDraft).toBeNull();
  });
});
