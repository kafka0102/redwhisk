import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/i18n";
import enMessages from "../i18n/locales/en.json";
import zhMessages from "../i18n/locales/zh.json";
import "../styles/session-side-panel.css";
import { toast } from "../toast";
import { openCommitOnGithub } from "./open-commit-on-github";
import {
  ChangedFileRow,
  CommittedChangesTimeline,
} from "./workspace-changes-view";
import type {
  WorkspaceChangedFile,
  WorkspaceCommitChangedFile,
  WorkspaceCommitRecord,
} from "./workspace-commands";

vi.mock("../toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock("./open-commit-on-github", () => ({
  openCommitOnGithub: vi.fn(),
}));

const toastSuccessMock = vi.mocked(toast.success);
const toastErrorMock = vi.mocked(toast.error);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider initialLocale="en">{children}</I18nProvider>;
}

function makeCommit(
  overrides: Partial<WorkspaceCommitRecord>,
): WorkspaceCommitRecord {
  return {
    hash: overrides.hash ?? "h",
    shortHash: overrides.shortHash ?? "h",
    message: overrides.message ?? "msg",
    authorName: overrides.authorName ?? "Alice",
    authorEmail: overrides.authorEmail,
    committedAt: overrides.committedAt ?? 0,
    files: overrides.files ?? [],
    isPushed: overrides.isPushed ?? false,
    pushedTo: overrides.pushedTo ?? null,
    isCreatedInWorktree: overrides.isCreatedInWorktree ?? false,
  };
}

const noop = () => {};
const baseProps = {
  errorMessage: null,
  expandedCommitHashes: new Set<string>(),
  isLoading: false,
  onOpenCommittedChangedFile: noop,
  onToggleCommit: noop,
};

describe("CommittedChangesTimeline base branch tag", () => {
  it("renders base tag on the first yellow commit when baseBranch is provided in worktree mode", () => {
    // newest-first：idx0 黄色（fork point）、idx1 新增（蓝）。
    const commits = [
      makeCommit({
        hash: "base",
        message: "base commit",
        isCreatedInWorktree: false,
      }),
      makeCommit({
        hash: "new",
        message: "new commit",
        isCreatedInWorktree: true,
      }),
    ];

    render(
      <CommittedChangesTimeline
        {...baseProps}
        commits={commits}
        isWorktree={true}
        baseBranch="main"
      />,
      { wrapper },
    );

    const baseRow = screen.getByText("base commit").closest("button");
    expect(baseRow).not.toBeNull();
    expect(
      baseRow?.querySelector(".session-commit-row__base-tag"),
    ).not.toBeNull();
    expect(
      baseRow?.querySelector(".session-commit-row__base-tag"),
    ).toHaveTextContent("main");

    // 新增 commit 不渲染 base tag。
    const newRow = screen.getByText("new commit").closest("button");
    expect(newRow?.querySelector(".session-commit-row__base-tag")).toBeNull();
  });

  it("defers pushed tag to the next pushed commit when base and pushed land on the same commit", () => {
    // idx0：同时是首条黄色 + 首条已 push（fork point 已 push）-> base 占位，pushed 顺延。
    // idx1：新增 + 已 push -> pushed Tag 落此。
    const commits = [
      makeCommit({
        hash: "base",
        isCreatedInWorktree: false,
        isPushed: true,
        pushedTo: "origin/main",
      }),
      makeCommit({
        hash: "new",
        isCreatedInWorktree: true,
        isPushed: true,
        pushedTo: "origin/main",
      }),
    ];

    render(
      <CommittedChangesTimeline
        {...baseProps}
        commits={commits}
        isWorktree={true}
        baseBranch="main"
      />,
      { wrapper },
    );

    const rows = screen.getAllByRole("button");
    const baseRow = rows[0];
    const pushedRow = rows[1];

    // 首条 commit：显示 base tag，不显示 pushed tag。
    expect(
      baseRow.querySelector(".session-commit-row__base-tag"),
    ).not.toBeNull();
    expect(baseRow.querySelector(".session-commit-row__remote-tag")).toBeNull();

    // 顺延后：第二条 commit 显示 pushed tag，不显示 base tag。
    expect(
      pushedRow.querySelector(".session-commit-row__remote-tag"),
    ).not.toBeNull();
    expect(pushedRow.querySelector(".session-commit-row__base-tag")).toBeNull();
  });

  it("renders base and pushed tags on their respective commits when they differ", () => {
    // idx0：首条黄色、未 push -> base Tag。
    // idx1：新增、已 push -> pushed Tag。
    const commits = [
      makeCommit({
        hash: "base",
        isCreatedInWorktree: false,
        isPushed: false,
        pushedTo: null,
      }),
      makeCommit({
        hash: "new",
        isCreatedInWorktree: true,
        isPushed: true,
        pushedTo: "origin/main",
      }),
    ];

    render(
      <CommittedChangesTimeline
        {...baseProps}
        commits={commits}
        isWorktree={true}
        baseBranch="main"
      />,
      { wrapper },
    );

    const rows = screen.getAllByRole("button");
    expect(
      rows[0].querySelector(".session-commit-row__base-tag"),
    ).not.toBeNull();
    expect(rows[0].querySelector(".session-commit-row__remote-tag")).toBeNull();
    expect(
      rows[1].querySelector(".session-commit-row__remote-tag"),
    ).not.toBeNull();
    expect(rows[1].querySelector(".session-commit-row__base-tag")).toBeNull();
  });

  it("does not render base tag and keeps pushed tag behavior when baseBranch is absent", () => {
    // 非 worktree（baseBranch 缺省）：不渲染 base Tag；首条已 push commit 显示 pushed Tag。
    const commits = [
      makeCommit({
        hash: "p",
        isPushed: true,
        pushedTo: "origin/main",
      }),
      makeCommit({ hash: "n", isPushed: false, pushedTo: null }),
    ];

    const { container } = render(
      <CommittedChangesTimeline
        {...baseProps}
        commits={commits}
        isWorktree={false}
      />,
      { wrapper },
    );

    expect(container.querySelector(".session-commit-row__base-tag")).toBeNull();

    const rows = screen.getAllByRole("button");
    expect(
      rows[0].querySelector(".session-commit-row__remote-tag"),
    ).not.toBeNull();
    expect(rows[1].querySelector(".session-commit-row__remote-tag")).toBeNull();
  });

  it("renders a pushed commit without a remote name as a purple dot and hides the remote tag", () => {
    const commits = [
      makeCommit({
        hash: "local",
        message: "not pushed",
        isPushed: false,
        pushedTo: null,
      }),
      makeCommit({
        hash: "published",
        message: "pushed without remote name",
        isPushed: true,
        pushedTo: null,
      }),
    ];

    render(
      <CommittedChangesTimeline
        {...baseProps}
        commits={commits}
        isWorktree={false}
      />,
      { wrapper },
    );

    const unpushed = screen.getByText("not pushed").closest("li");
    const pushed = screen.getByText("pushed without remote name").closest("li");
    expect(
      unpushed?.querySelector(".session-commit-timeline__dot--pushed"),
    ).toBeNull();
    expect(
      pushed?.querySelector(".session-commit-timeline__dot--pushed"),
    ).not.toBeNull();
    expect(pushed?.querySelector(".session-commit-row__remote-tag")).toBeNull();
    expect(
      unpushed?.querySelector(".session-commit-row__remote-tag"),
    ).toBeNull();
  });
});

describe("CommittedChangesTimeline commit context menu", () => {
  const writeTextMock = vi.fn();

  beforeEach(() => {
    toastSuccessMock.mockReset();
    writeTextMock.mockReset();
    writeTextMock.mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: writeTextMock },
    });
  });

  function renderTimeline(
    overrides: Partial<Parameters<typeof CommittedChangesTimeline>[0]> = {},
  ) {
    const commits = [
      makeCommit({
        hash: "abcdef1234567890",
        shortHash: "abcdef1",
        message: "fix: timeline menu",
      }),
    ];
    return render(
      <CommittedChangesTimeline
        {...baseProps}
        commits={commits}
        isWorktree={false}
        {...overrides}
      />,
      { wrapper },
    );
  }

  function openContextMenuOnCommit() {
    const row = screen.getByRole("button", { name: /fix: timeline menu/i });
    fireEvent.contextMenu(row, { clientX: 40, clientY: 80 });
    return row;
  }

  it("opens menu on right-click with details / summary / copy id / copy message in order", async () => {
    renderTimeline();
    openContextMenuOnCommit();

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Open Change Details",
      "Open Change Summary",
      "Copy Commit ID",
      "Copy Commit Message",
    ]);
  });

  it("does not toggle expand on right-click", () => {
    const onToggleCommit = vi.fn();
    renderTimeline({ onToggleCommit });
    openContextMenuOnCommit();
    expect(onToggleCommit).not.toHaveBeenCalled();
  });

  it("still toggles expand on left-click", () => {
    const onToggleCommit = vi.fn();
    renderTimeline({ onToggleCommit });
    fireEvent.click(
      screen.getByRole("button", { name: /fix: timeline menu/i }),
    );
    expect(onToggleCommit).toHaveBeenCalledWith("abcdef1234567890");
  });

  it("copies full commit hash and toasts on success", async () => {
    renderTimeline();
    openContextMenuOnCommit();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Copy Commit ID" }),
    );
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith("abcdef1234567890");
      expect(toastSuccessMock).toHaveBeenCalledWith("Copied to clipboard");
    });
  });

  it("copies commit subject message and toasts on success", async () => {
    renderTimeline();
    openContextMenuOnCommit();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Copy Commit Message" }),
    );
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith("fix: timeline menu");
      expect(toastSuccessMock).toHaveBeenCalledWith("Copied to clipboard");
    });
  });

  it("silently ignores clipboard write failure", async () => {
    writeTextMock.mockRejectedValue(new Error("denied"));
    renderTimeline();
    openContextMenuOnCommit();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Copy Commit ID" }),
    );
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalled();
    });
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });

  it("opens the details view and expands a collapsed commit", async () => {
    const onOpenCommitChanges = vi.fn();
    const onToggleCommit = vi.fn();
    renderTimeline({
      onOpenCommitChanges,
      onToggleCommit,
      expandedCommitHashes: new Set(),
    });
    openContextMenuOnCommit();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Open Change Details" }),
    );

    expect(onOpenCommitChanges).toHaveBeenCalledTimes(1);
    expect(onOpenCommitChanges.mock.calls[0][0]).toMatchObject({
      hash: "abcdef1234567890",
      message: "fix: timeline menu",
    });
    expect(onOpenCommitChanges.mock.calls[0][1]).toBe("details");
    expect(onToggleCommit).toHaveBeenCalledWith("abcdef1234567890");
  });

  it("opens the summary view and expands a collapsed commit", async () => {
    const onOpenCommitChanges = vi.fn();
    const onToggleCommit = vi.fn();
    renderTimeline({
      onOpenCommitChanges,
      onToggleCommit,
      expandedCommitHashes: new Set(),
    });
    openContextMenuOnCommit();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Open Change Summary" }),
    );

    expect(onOpenCommitChanges).toHaveBeenCalledTimes(1);
    expect(onOpenCommitChanges.mock.calls[0][0]).toMatchObject({
      hash: "abcdef1234567890",
      message: "fix: timeline menu",
    });
    expect(onOpenCommitChanges.mock.calls[0][1]).toBe("summary");
    expect(onToggleCommit).toHaveBeenCalledWith("abcdef1234567890");
  });

  it("keeps the current expand state when opening the summary view", async () => {
    const onOpenCommitChanges = vi.fn();
    const onToggleCommit = vi.fn();
    renderTimeline({
      onOpenCommitChanges,
      onToggleCommit,
      expandedCommitHashes: new Set(["abcdef1234567890"]),
    });
    openContextMenuOnCommit();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Open Change Summary" }),
    );

    expect(onOpenCommitChanges).toHaveBeenCalledTimes(1);
    expect(onOpenCommitChanges.mock.calls[0][1]).toBe("summary");
    expect(onToggleCommit).not.toHaveBeenCalled();
  });

  it("hides Open on GitHub when githubRemote is absent regardless of isPushed", async () => {
    renderTimeline({
      commits: [
        makeCommit({
          hash: "abcdef1234567890",
          shortHash: "abcdef1",
          message: "fix: timeline menu",
          isPushed: true,
          pushedTo: "origin/main",
        }),
      ],
      githubRemote: null,
    });
    openContextMenuOnCommit();
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Open Change Details",
      "Open Change Summary",
      "Copy Commit ID",
      "Copy Commit Message",
    ]);
  });

  it("shows Open on GitHub between open and copy when githubRemote is set", async () => {
    renderTimeline({
      commits: [
        makeCommit({
          hash: "abcdef1234567890",
          shortHash: "abcdef1",
          message: "fix: timeline menu",
          isPushed: false,
          pushedTo: null,
        }),
      ],
      githubRemote: { owner: "acme", repo: "widgets" },
    });
    openContextMenuOnCommit();
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Open Change Details",
      "Open Change Summary",
      "Open on GitHub",
      "Copy Commit ID",
      "Copy Commit Message",
    ]);
  });

  it("opens on github and toasts not_found / network_error outcomes", async () => {
    const openOnGithubMock = vi.mocked(openCommitOnGithub);
    openOnGithubMock.mockReset();
    toastErrorMock.mockReset();

    openOnGithubMock.mockResolvedValueOnce("not_found");
    renderTimeline({
      githubRemote: { owner: "acme", repo: "widgets" },
    });
    openContextMenuOnCommit();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Open on GitHub" }),
    );
    await waitFor(() => {
      expect(openOnGithubMock).toHaveBeenCalledWith({
        owner: "acme",
        repo: "widgets",
        commitHash: "abcdef1234567890",
      });
      expect(toastErrorMock).toHaveBeenCalledWith("Commit not found on GitHub");
    });

    openOnGithubMock.mockResolvedValueOnce("network_error");
    toastErrorMock.mockReset();
    openContextMenuOnCommit();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Open on GitHub" }),
    );
    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledWith("Could not reach GitHub");
    });
  });

  it("does not leave the commit message text selectable when the context menu opens", () => {
    renderTimeline();
    const message = screen.getByText("fix: timeline menu");
    const row = message.closest("button");
    expect(row).toHaveClass("session-commit-row");
    fireEvent.contextMenu(row!, { clientX: 40, clientY: 80 });

    // 右键选词发生在浏览器选区层。文件行已用 user-select: none 挡住；
    // 提交消息行必须同样不可选，否则菜单打开后消息会留下蓝色选区。
    // user-select 不继承：消息节点 computed 值保持 auto，used value 跟随父行 none。
    expect(window.getComputedStyle(row!).userSelect).toBe("none");
    expect(window.getComputedStyle(message).userSelect).not.toBe("text");
  });
});

function makeChangedFile(
  overrides: Partial<WorkspaceChangedFile> = {},
): WorkspaceChangedFile {
  return {
    filePath: overrides.filePath ?? "src/app.ts",
    oldPath: overrides.oldPath ?? null,
    fileName: overrides.fileName ?? "app.ts",
    kind: overrides.kind ?? "modified",
    status: overrides.status ?? "M",
    additions: overrides.additions ?? 1,
    deletions: overrides.deletions ?? 0,
    isBinary: overrides.isBinary ?? false,
    contentHash: overrides.contentHash ?? "hash",
    metadataSignature: overrides.metadataSignature ?? "sig",
  };
}

describe("ChangedFileRow workspace path context menu", () => {
  const writeTextMock = vi.fn();

  beforeEach(() => {
    toastSuccessMock.mockReset();
    writeTextMock.mockReset();
    writeTextMock.mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: writeTextMock },
    });
  });

  function renderChangedRow(
    file: WorkspaceChangedFile = makeChangedFile(),
    workspacePath: string | null = "/repo",
  ): HTMLElement {
    const view = render(
      <ChangedFileRow
        file={file}
        onOpenChangedFile={noop}
        workspacePath={workspacePath}
      />,
      { wrapper },
    );
    return view.getByRole("button");
  }

  it("copies file name, relative path, and absolute path from an uncommitted file row", async () => {
    const row = renderChangedRow();
    fireEvent.contextMenu(row, { clientX: 40, clientY: 80 });

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Copy file name",
      "Copy relative path",
      "Copy absolute path",
    ]);

    fireEvent.click(items[0]);
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith("app.ts");
      expect(toastSuccessMock).toHaveBeenCalledWith("Copied to clipboard");
    });

    fireEvent.contextMenu(row, { clientX: 40, clientY: 80 });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Copy relative path" }),
    );
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith("src/app.ts");
      expect(toastSuccessMock).toHaveBeenCalledWith("Copied to clipboard");
    });

    fireEvent.contextMenu(row, { clientX: 40, clientY: 80 });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Copy absolute path" }),
    );
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith("/repo/src/app.ts");
      expect(toastSuccessMock).toHaveBeenCalledWith("Copied to clipboard");
    });
  });

  it("copies the new filePath for a renamed file, not oldPath", async () => {
    const row = renderChangedRow(
      makeChangedFile({
        fileName: "next.ts",
        filePath: "src/next.ts",
        oldPath: "src/old.ts",
        kind: "renamed",
      }),
    );
    fireEvent.contextMenu(row, { clientX: 40, clientY: 80 });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Copy relative path" }),
    );
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith("src/next.ts");
    });
    expect(writeTextMock).not.toHaveBeenCalledWith("src/old.ts");
  });

  it("still copies the recorded filePath for a deleted file", async () => {
    const row = renderChangedRow(
      makeChangedFile({
        fileName: "gone.ts",
        filePath: "src/gone.ts",
        kind: "deleted",
      }),
    );
    fireEvent.contextMenu(row, { clientX: 40, clientY: 80 });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Copy relative path" }),
    );
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith("src/gone.ts");
    });
  });

  it("hides copy absolute path when workspacePath is missing", async () => {
    const row = renderChangedRow(makeChangedFile(), null);
    fireEvent.contextMenu(row, { clientX: 40, clientY: 80 });

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Copy file name",
      "Copy relative path",
    ]);
    expect(
      screen.queryByRole("menuitem", { name: "Copy absolute path" }),
    ).toBeNull();
  });

  it("shows Open File first for a non-deleted changed file", async () => {
    const onOpenSourceFile = vi.fn();
    const onOpenChangedFile = vi.fn();
    const view = render(
      <ChangedFileRow
        file={makeChangedFile()}
        onOpenChangedFile={onOpenChangedFile}
        onOpenSourceFile={onOpenSourceFile}
        workspacePath="/repo"
      />,
      { wrapper },
    );
    fireEvent.contextMenu(view.getByRole("button"), {
      clientX: 40,
      clientY: 80,
    });

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Open File",
      "Copy file name",
      "Copy relative path",
      "Copy absolute path",
    ]);

    fireEvent.click(items[0]);
    expect(onOpenSourceFile.mock.calls).toEqual([["src/app.ts"]]);
    expect(onOpenChangedFile).not.toHaveBeenCalled();
  });

  it.each([
    "added",
    "modified",
    "renamed",
    "copied",
    "untracked",
    "binary",
  ] as const)(
    "shows Open File first for an uncommitted %s file",
    async (kind) => {
      const view = render(
        <ChangedFileRow
          file={makeChangedFile({
            fileName: `${kind}.ts`,
            filePath: `src/${kind}.ts`,
            kind,
          })}
          onOpenChangedFile={noop}
          onOpenSourceFile={vi.fn()}
          workspacePath="/repo"
        />,
        { wrapper },
      );
      fireEvent.contextMenu(view.getByRole("button"), {
        clientX: 40,
        clientY: 80,
      });

      const items = await screen.findAllByRole("menuitem");
      expect(items.map((item) => item.textContent)).toEqual([
        "Open File",
        "Copy file name",
        "Copy relative path",
        "Copy absolute path",
      ]);
    },
  );

  it("opens the new path for a renamed uncommitted file", async () => {
    const onOpenSourceFile = vi.fn();
    const view = render(
      <ChangedFileRow
        file={makeChangedFile({
          fileName: "next.ts",
          filePath: "src/next.ts",
          oldPath: "src/old.ts",
          kind: "renamed",
        })}
        onOpenChangedFile={noop}
        onOpenSourceFile={onOpenSourceFile}
        workspacePath="/repo"
      />,
      { wrapper },
    );
    fireEvent.contextMenu(view.getByRole("button"), {
      clientX: 40,
      clientY: 80,
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open File" }));
    expect(onOpenSourceFile.mock.calls).toEqual([["src/next.ts"]]);
  });

  it("keeps left click on the diff callback when Open File is available", () => {
    const onOpenChangedFile = vi.fn();
    const onOpenSourceFile = vi.fn();
    const file = makeChangedFile();
    const view = render(
      <ChangedFileRow
        file={file}
        onOpenChangedFile={onOpenChangedFile}
        onOpenSourceFile={onOpenSourceFile}
        workspacePath="/repo"
      />,
      { wrapper },
    );

    fireEvent.click(view.getByRole("button"));

    expect(onOpenChangedFile).toHaveBeenCalledTimes(1);
    expect(onOpenChangedFile).toHaveBeenCalledWith(file);
    expect(onOpenSourceFile).not.toHaveBeenCalled();
  });

  it("labels the open action from the locale catalogs", async () => {
    expect(enMessages.agentsFeature.openChangedSourceFile).toBe("Open File");
    expect(zhMessages.agentsFeature.openChangedSourceFile).toBe("打开文件");

    const view = render(
      <ChangedFileRow
        file={makeChangedFile()}
        onOpenChangedFile={noop}
        onOpenSourceFile={vi.fn()}
        workspacePath="/repo"
      />,
      {
        wrapper: ({ children }) => (
          <I18nProvider initialLocale="zh">{children}</I18nProvider>
        ),
      },
    );
    fireEvent.contextMenu(view.getByRole("button"), {
      clientX: 40,
      clientY: 80,
    });

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "打开文件",
      "复制文件名",
      "复制相对路径",
      "复制绝对路径",
    ]);
  });

  it("hides Open File for a deleted uncommitted file even when status is M", async () => {
    const view = render(
      <ChangedFileRow
        file={makeChangedFile({
          fileName: "gone.ts",
          filePath: "src/gone.ts",
          kind: "deleted",
          status: "M",
        })}
        onOpenChangedFile={noop}
        onOpenSourceFile={vi.fn()}
        workspacePath="/repo"
      />,
      { wrapper },
    );
    fireEvent.contextMenu(view.getByRole("button"), {
      clientX: 40,
      clientY: 80,
    });

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Copy file name",
      "Copy relative path",
      "Copy absolute path",
    ]);
    expect(screen.queryByRole("menuitem", { name: "Open File" })).toBeNull();
  });

  it("hides Open File for an uncommitted file when status is D", async () => {
    const view = render(
      <ChangedFileRow
        file={makeChangedFile({ kind: "modified", status: "D" })}
        onOpenChangedFile={noop}
        onOpenSourceFile={vi.fn()}
        workspacePath="/repo"
      />,
      { wrapper },
    );
    fireEvent.contextMenu(view.getByRole("button"), {
      clientX: 40,
      clientY: 80,
    });

    expect(
      await screen.findByRole("menuitem", { name: "Copy relative path" }),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Open File" })).toBeNull();
  });

  it("hides Open File and absolute path when the workspace root is missing", async () => {
    const view = render(
      <ChangedFileRow
        file={makeChangedFile()}
        onOpenChangedFile={noop}
        onOpenSourceFile={vi.fn()}
        workspacePath={null}
      />,
      { wrapper },
    );
    fireEvent.contextMenu(view.getByRole("button"), {
      clientX: 40,
      clientY: 80,
    });

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Copy file name",
      "Copy relative path",
    ]);
    expect(screen.queryByRole("menuitem", { name: "Open File" })).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: "Copy absolute path" }),
    ).toBeNull();
  });
});

function makeCommittedFile(
  overrides: Partial<WorkspaceCommitChangedFile> = {},
): WorkspaceCommitChangedFile {
  return {
    filePath: overrides.filePath ?? "src/app.ts",
    oldPath: overrides.oldPath ?? null,
    fileName: overrides.fileName ?? "app.ts",
    kind: overrides.kind ?? "modified",
    status: overrides.status ?? "M",
  };
}

describe("CommittedFileRow workspace path context menu", () => {
  const writeTextMock = vi.fn();

  beforeEach(() => {
    toastSuccessMock.mockReset();
    writeTextMock.mockReset();
    writeTextMock.mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: writeTextMock },
    });
  });

  function renderExpandedTimeline(
    files: WorkspaceCommitChangedFile[] = [makeCommittedFile()],
    workspacePath: string | null = "/repo",
  ) {
    return render(
      <CommittedChangesTimeline
        {...baseProps}
        commits={[
          makeCommit({
            hash: "abcdef1234567890",
            shortHash: "abcdef1",
            message: "fix: timeline menu",
            files,
          }),
        ]}
        expandedCommitHashes={new Set(["abcdef1234567890"])}
        isWorktree={false}
        workspacePath={workspacePath}
      />,
      { wrapper },
    );
  }

  it("copies file name, relative path, and absolute path from a committed file row", async () => {
    renderExpandedTimeline();
    const fileRow = screen.getByRole("button", { name: "app.ts src M" });
    fireEvent.contextMenu(fileRow, { clientX: 40, clientY: 80 });

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Copy file name",
      "Copy relative path",
      "Copy absolute path",
    ]);
    expect(
      screen.queryByRole("menuitem", { name: "Open Change Details" }),
    ).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: "Copy Commit ID" }),
    ).toBeNull();

    fireEvent.click(items[0]);
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith("app.ts");
      expect(toastSuccessMock).toHaveBeenCalledWith("Copied to clipboard");
    });

    fireEvent.contextMenu(fileRow, { clientX: 40, clientY: 80 });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Copy relative path" }),
    );
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith("src/app.ts");
    });

    fireEvent.contextMenu(fileRow, { clientX: 40, clientY: 80 });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Copy absolute path" }),
    );
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith("/repo/src/app.ts");
    });
  });

  it("shows Open File first for a non-deleted committed file", async () => {
    const onOpenSourceFile = vi.fn();
    render(
      <CommittedChangesTimeline
        {...baseProps}
        commits={[
          makeCommit({
            hash: "abcdef1234567890",
            shortHash: "abcdef1",
            message: "fix: timeline menu",
            files: [makeCommittedFile()],
          }),
        ]}
        expandedCommitHashes={new Set(["abcdef1234567890"])}
        isWorktree={false}
        onOpenSourceFile={onOpenSourceFile}
        workspacePath="/repo"
      />,
      { wrapper },
    );
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "app.ts src M" }),
      { clientX: 40, clientY: 80 },
    );

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Open File",
      "Copy file name",
      "Copy relative path",
      "Copy absolute path",
    ]);

    fireEvent.click(items[0]);
    expect(onOpenSourceFile.mock.calls).toEqual([["src/app.ts"]]);
  });

  it.each(["A", "M", "R", "C", "T", "U", "X"] as const)(
    "shows Open File first for a committed %s file",
    async (status) => {
      render(
        <CommittedChangesTimeline
          {...baseProps}
          commits={[
            makeCommit({
              hash: "abcdef1234567890",
              shortHash: "abcdef1",
              message: "fix: timeline menu",
              files: [
                makeCommittedFile({
                  kind: "modified",
                  status,
                }),
              ],
            }),
          ]}
          expandedCommitHashes={new Set(["abcdef1234567890"])}
          isWorktree={false}
          onOpenSourceFile={vi.fn()}
          workspacePath="/repo"
        />,
        { wrapper },
      );
      fireEvent.contextMenu(
        screen.getByRole("button", { name: `app.ts src ${status}` }),
        { clientX: 40, clientY: 80 },
      );

      const items = await screen.findAllByRole("menuitem");
      expect(items.map((item) => item.textContent)).toEqual([
        "Open File",
        "Copy file name",
        "Copy relative path",
        "Copy absolute path",
      ]);
    },
  );

  it("opens the new path for a renamed committed file", async () => {
    const onOpenSourceFile = vi.fn();
    render(
      <CommittedChangesTimeline
        {...baseProps}
        commits={[
          makeCommit({
            hash: "abcdef1234567890",
            shortHash: "abcdef1",
            message: "fix: timeline menu",
            files: [
              makeCommittedFile({
                fileName: "next.ts",
                filePath: "src/next.ts",
                oldPath: "src/old.ts",
                kind: "renamed",
                status: "R",
              }),
            ],
          }),
        ]}
        expandedCommitHashes={new Set(["abcdef1234567890"])}
        isWorktree={false}
        onOpenSourceFile={onOpenSourceFile}
        workspacePath="/repo"
      />,
      { wrapper },
    );
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "next.ts src R" }),
      { clientX: 40, clientY: 80 },
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open File" }));
    expect(onOpenSourceFile.mock.calls).toEqual([["src/next.ts"]]);
  });

  it("keeps left click on the committed diff callback when Open File is available", () => {
    const onOpenCommittedChangedFile = vi.fn();
    const onOpenSourceFile = vi.fn();
    const file = makeCommittedFile();
    render(
      <CommittedChangesTimeline
        {...baseProps}
        commits={[
          makeCommit({
            hash: "abcdef1234567890",
            shortHash: "abcdef1",
            message: "fix: timeline menu",
            files: [file],
          }),
        ]}
        expandedCommitHashes={new Set(["abcdef1234567890"])}
        isWorktree={false}
        onOpenCommittedChangedFile={onOpenCommittedChangedFile}
        onOpenSourceFile={onOpenSourceFile}
        workspacePath="/repo"
      />,
      { wrapper },
    );

    fireEvent.click(screen.getByRole("button", { name: "app.ts src M" }));

    expect(onOpenCommittedChangedFile).toHaveBeenCalledTimes(1);
    expect(onOpenCommittedChangedFile).toHaveBeenCalledWith(
      "abcdef1234567890",
      file,
    );
    expect(onOpenSourceFile).not.toHaveBeenCalled();
  });

  it("does not show Open File on the commit message row", async () => {
    render(
      <CommittedChangesTimeline
        {...baseProps}
        commits={[
          makeCommit({
            hash: "abcdef1234567890",
            shortHash: "abcdef1",
            message: "fix: timeline menu",
            files: [makeCommittedFile()],
          }),
        ]}
        expandedCommitHashes={new Set(["abcdef1234567890"])}
        isWorktree={false}
        onOpenSourceFile={vi.fn()}
        workspacePath="/repo"
      />,
      { wrapper },
    );
    fireEvent.contextMenu(
      screen.getByRole("button", { name: /fix: timeline menu/i }),
      { clientX: 40, clientY: 80 },
    );

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Open Change Details",
      "Open Change Summary",
      "Copy Commit ID",
      "Copy Commit Message",
    ]);
    expect(screen.queryByRole("menuitem", { name: "Open File" })).toBeNull();
  });

  it("hides Open File for a committed deletion by status D or kind deleted", async () => {
    const onOpenSourceFile = vi.fn();
    const { unmount } = render(
      <CommittedChangesTimeline
        {...baseProps}
        commits={[
          makeCommit({
            hash: "abcdef1234567890",
            shortHash: "abcdef1",
            message: "fix: timeline menu",
            files: [makeCommittedFile({ kind: "modified", status: "D" })],
          }),
        ]}
        expandedCommitHashes={new Set(["abcdef1234567890"])}
        isWorktree={false}
        onOpenSourceFile={onOpenSourceFile}
        workspacePath="/repo"
      />,
      { wrapper },
    );
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "app.ts src D" }),
      { clientX: 40, clientY: 80 },
    );
    expect(
      await screen.findByRole("menuitem", { name: "Copy relative path" }),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Open File" })).toBeNull();
    unmount();

    render(
      <CommittedChangesTimeline
        {...baseProps}
        commits={[
          makeCommit({
            hash: "abcdef1234567890",
            shortHash: "abcdef1",
            message: "fix: timeline menu",
            files: [
              makeCommittedFile({
                fileName: "gone.ts",
                filePath: "src/gone.ts",
                kind: "deleted",
                status: "M",
              }),
            ],
          }),
        ]}
        expandedCommitHashes={new Set(["abcdef1234567890"])}
        isWorktree={false}
        onOpenSourceFile={onOpenSourceFile}
        workspacePath="/repo"
      />,
      { wrapper },
    );
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "gone.ts src M" }),
      { clientX: 40, clientY: 80 },
    );
    expect(
      await screen.findByRole("menuitem", { name: "Copy relative path" }),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Open File" })).toBeNull();
  });

  it("hides Open File and absolute path for a committed file without a workspace root", async () => {
    render(
      <CommittedChangesTimeline
        {...baseProps}
        commits={[
          makeCommit({
            hash: "abcdef1234567890",
            shortHash: "abcdef1",
            message: "fix: timeline menu",
            files: [makeCommittedFile()],
          }),
        ]}
        expandedCommitHashes={new Set(["abcdef1234567890"])}
        isWorktree={false}
        onOpenSourceFile={vi.fn()}
        workspacePath={null}
      />,
      { wrapper },
    );
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "app.ts src M" }),
      { clientX: 40, clientY: 80 },
    );

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Copy file name",
      "Copy relative path",
    ]);
    expect(screen.queryByRole("menuitem", { name: "Open File" })).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: "Copy absolute path" }),
    ).toBeNull();
  });

  it("copies the new filePath for a renamed committed file", async () => {
    renderExpandedTimeline([
      makeCommittedFile({
        fileName: "next.ts",
        filePath: "src/next.ts",
        oldPath: "src/old.ts",
        kind: "renamed",
        status: "R",
      }),
    ]);
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "next.ts src R" }),
      { clientX: 40, clientY: 80 },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Copy relative path" }),
    );
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith("src/next.ts");
    });
    expect(writeTextMock).not.toHaveBeenCalledWith("src/old.ts");
  });

  it("hides copy absolute path when workspacePath is missing", async () => {
    renderExpandedTimeline([makeCommittedFile()], null);
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "app.ts src M" }),
      {
        clientX: 40,
        clientY: 80,
      },
    );

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Copy file name",
      "Copy relative path",
    ]);
    expect(
      screen.queryByRole("menuitem", { name: "Copy absolute path" }),
    ).toBeNull();
  });

  it("still opens the commit context menu on the commit message row", async () => {
    renderExpandedTimeline();
    fireEvent.contextMenu(
      screen.getByRole("button", { name: /fix: timeline menu/i }),
      { clientX: 40, clientY: 80 },
    );

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Open Change Details",
      "Open Change Summary",
      "Copy Commit ID",
      "Copy Commit Message",
    ]);
  });
});

describe("CommittedChangesTimeline author avatar", () => {
  it("renders initial fallback avatar and omits inline .session-commit-row__author when authorAvatars is omitted (default = EMPTY_AUTHOR_AVATARS)", () => {
    const commits = [
      makeCommit({
        hash: "c1",
        message: "feat: release",
        authorName: "kafka0102",
        authorEmail: "kafka@example.com",
      }),
    ];

    const { container } = render(
      <CommittedChangesTimeline
        {...baseProps}
        commits={commits}
        isWorktree={false}
      />,
      { wrapper },
    );

    expect(container.querySelector(".session-commit-row__author")).toBeNull();
    const avatar = screen.getByRole("img", { name: "kafka0102" });
    expect(avatar).toHaveClass("session-commit-row__avatar");
    expect(avatar.getAttribute("data-tone")).toMatch(/^[0-5]$/);
    expect(avatar).toHaveTextContent("K");
    expect(avatar.querySelector("img")).toBeNull();
  });

  it("renders mapped avatar image from authorAvatars alongside branch tags", () => {
    const commits = [
      makeCommit({
        hash: "base-1",
        message: "base commit",
        authorName: "Alice",
        authorEmail: "Alice@Example.com",
        isCreatedInWorktree: false,
      }),
      makeCommit({
        hash: "pushed-1",
        message: "pushed commit",
        authorName: "Bob",
        authorEmail: null,
        isCreatedInWorktree: true,
        isPushed: true,
        pushedTo: "origin/main",
      }),
    ];
    const authorAvatars = new Map<string, string | null>([
      ["email:alice@example.com", "https://avatars.example/alice.png"],
      ["name:bob", null],
    ]);

    render(
      <CommittedChangesTimeline
        {...baseProps}
        authorAvatars={authorAvatars}
        baseBranch="main"
        commits={commits}
        isWorktree={true}
      />,
      { wrapper },
    );

    const rows = screen.getAllByRole("button");
    const baseRowChildren = Array.from(rows[0].children);
    const baseTag = rows[0].querySelector(".session-commit-row__base-tag");
    const aliceAvatar = rows[0].querySelector(".session-commit-row__avatar");
    expect(baseTag).not.toBeNull();
    expect(aliceAvatar).not.toBeNull();
    expect(baseRowChildren.indexOf(baseTag!)).toBeLessThan(
      baseRowChildren.indexOf(aliceAvatar!),
    );
    const aliceImg = aliceAvatar?.querySelector(
      "img.session-commit-row__avatar-img",
    );
    expect(aliceImg).toHaveAttribute(
      "src",
      "https://avatars.example/alice.png",
    );

    const pushedRowChildren = Array.from(rows[1].children);
    const remoteTag = rows[1].querySelector(".session-commit-row__remote-tag");
    const bobAvatar = rows[1].querySelector(".session-commit-row__avatar");
    expect(remoteTag).not.toBeNull();
    expect(bobAvatar).not.toBeNull();
    expect(pushedRowChildren.indexOf(remoteTag!)).toBeLessThan(
      pushedRowChildren.indexOf(bobAvatar!),
    );
    expect(bobAvatar).toHaveTextContent("B");
  });

  it("bubbles click and contextmenu from avatar to commit row expand and context menu", async () => {
    const onToggleCommit = vi.fn();
    const commits = [
      makeCommit({
        hash: "c-bubble",
        message: "feat: bubble check",
        authorName: "Alice",
      }),
    ];

    render(
      <CommittedChangesTimeline
        {...baseProps}
        commits={commits}
        isWorktree={false}
        onToggleCommit={onToggleCommit}
      />,
      { wrapper },
    );

    const avatar = screen.getByRole("img", { name: "Alice" });
    fireEvent.click(avatar);
    expect(onToggleCommit).toHaveBeenCalledTimes(1);
    expect(onToggleCommit).toHaveBeenCalledWith("c-bubble");

    fireEvent.contextMenu(avatar, { clientX: 40, clientY: 80 });
    expect(
      await screen.findByRole("menuitem", { name: "Open Change Details" }),
    ).toBeInTheDocument();
  });
});
