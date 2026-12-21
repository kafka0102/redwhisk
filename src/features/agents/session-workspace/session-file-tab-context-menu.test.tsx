import {
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../../../shared/styles/session-shell.css";
import { I18nProvider } from "../../../shared/i18n/i18n";
import zhLocale from "../../../shared/i18n/locales/zh.json";
import type { ExecutionKind } from "../single-window/execution-card-model";
import { ClosableWorkspaceTab } from "./session-workspace-closable-tab";
import {
  SessionWorkspaceTabs,
  type SessionWorkspaceMemberTab,
  type SessionWorkspaceSubagentTab,
  type SessionWorkspaceToolTab,
} from "./session-workspace-tabs";
import type {
  SessionWorkspaceChangeTab,
  SessionWorkspaceFileTab,
  SessionWorkspaceTabKind,
} from "./session-workspace-types";

const openerMocks = vi.hoisted(() => ({
  openPath: vi.fn<(path: string) => Promise<void>>(),
  revealItemInDir: vi.fn<(path: string) => Promise<void>>(),
}));

const clipboardMocks = vi.hoisted(() => ({
  copyTextToClipboard: vi.fn<(text: string) => Promise<boolean>>(),
}));

const toastMocks = vi.hoisted(() => ({
  success: vi.fn<(message: string) => void>(),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openPath: openerMocks.openPath,
  revealItemInDir: openerMocks.revealItemInDir,
}));

vi.mock("../../../shared/commands/copy-text-to-clipboard", () => ({
  copyTextToClipboard: clipboardMocks.copyTextToClipboard,
}));

vi.mock("../../../shared/toast", () => ({
  toast: {
    success: toastMocks.success,
  },
}));

vi.mock("./session-file-viewer", () => ({
  SessionFileViewer: (props: { tab: SessionWorkspaceFileTab }) => (
    <div data-file-path={props.tab.filePath} data-testid="mock-file-viewer" />
  ),
}));

vi.mock("../../../shared/workspace/multi-diff-viewer", () => ({
  MultiDiffViewer: () => <div data-testid="mock-multi-diff-viewer" />,
}));

vi.mock("./session-change-diff", () => ({
  SessionChangeDiff: (props: { tab: SessionWorkspaceChangeTab }) => (
    <div
      data-file-path={props.tab.mode === "file" ? props.tab.filePath : ""}
      data-testid="mock-change-diff"
    />
  ),
}));

const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
  navigator,
  "platform",
);

function setNavigatorPlatform(value: string): void {
  Object.defineProperty(navigator, "platform", {
    configurable: true,
    value,
  });
}

function restoreNavigatorPlatform(): void {
  if (originalPlatformDescriptor) {
    Object.defineProperty(navigator, "platform", originalPlatformDescriptor);
  }
}

function makeFileTab(filePath: string): SessionWorkspaceFileTab {
  return {
    fileName: filePath.split("/").pop() ?? filePath,
    filePath,
    content: {
      filePath,
      language: "typescript",
      content: "export const ok = true;\n",
      modifiedAt: 1,
      sizeBytes: 24,
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      previewBytesBase64: "",
    },
    isLoading: false,
    errorMessage: null,
  };
}

function makeMultiDiffChangeTab(commitHash: string): SessionWorkspaceChangeTab {
  return {
    mode: "multi",
    label: `${commitHash.slice(0, 7)} commit`,
    commitHash,
    multiDiff: {
      commitHash,
      mode: "details",
      files: [],
    },
  };
}

function makeSingleFileChangeTab(filePath: string): SessionWorkspaceChangeTab {
  const fileName = filePath.split("/").pop() ?? filePath;
  return {
    mode: "file",
    fileName,
    filePath,
    diff: null,
    isLoading: false,
    errorMessage: null,
    change: {
      filePath,
      oldPath: null,
      fileName,
      kind: "modified",
      status: "M",
      additions: 1,
      deletions: 0,
      isBinary: false,
      contentHash: "hash",
      metadataSignature: "sig",
    },
  };
}

function makeMemberTab(): SessionWorkspaceMemberTab {
  return {
    id: "member:10",
    sessionId: 10,
    label: "队员 Alpha",
    status: "running",
    content: <div>member body</div>,
  };
}

function makeSubagentTab(): SessionWorkspaceSubagentTab {
  return {
    id: "subagent:sub-1",
    subagentId: "sub-1",
    label: "子智能体",
    isRunning: true,
    content: <div>subagent body</div>,
  };
}

function makeToolTabs(): SessionWorkspaceToolTab[] {
  return [
    {
      id: "terminal:1",
      kind: "terminal",
      label: "终端 1",
      content: <div>terminal body</div>,
    },
    {
      id: "browser:2",
      kind: "browser",
      label: "浏览器 1",
      content: <div>browser body</div>,
    },
  ];
}

function fireCancelableContextMenu(
  element: Element,
  init: { clientX?: number; clientY?: number } = {},
): Event {
  const event = createEvent.contextMenu(element, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 120,
    clientY: init.clientY ?? 40,
  });
  fireEvent(element, event);
  return event;
}

function renderWorkspaceTabs(
  overrides: Partial<{
    activeTab: SessionWorkspaceTabKind;
    changeTab: SessionWorkspaceChangeTab | null;
    fileTab: SessionWorkspaceFileTab | null;
    workspacePath: string | null;
    executionKind: ExecutionKind;
    memberTabs: SessionWorkspaceMemberTab[];
    subagentTabs: SessionWorkspaceSubagentTab[];
    toolTabs: SessionWorkspaceToolTab[];
    singleRowTopbar: boolean;
    onCloseTab: ReturnType<
      typeof vi.fn<(tab: Exclude<SessionWorkspaceTabKind, "session">) => void>
    >;
    onSelectTab: ReturnType<
      typeof vi.fn<(tab: SessionWorkspaceTabKind) => void>
    >;
  }> = {},
) {
  const onCloseTab =
    overrides.onCloseTab ??
    vi.fn<(tab: Exclude<SessionWorkspaceTabKind, "session">) => void>();
  const onSelectTab =
    overrides.onSelectTab ?? vi.fn<(tab: SessionWorkspaceTabKind) => void>();
  const props = {
    activeTab: overrides.activeTab ?? "session",
    changeTab: overrides.changeTab ?? null,
    fileTab:
      overrides.fileTab === undefined
        ? makeFileTab("src/a.ts")
        : overrides.fileTab,
    projectId: 1,
    sessionId: 2,
    workspacePath:
      overrides.workspacePath === undefined ? "/repo" : overrides.workspacePath,
    sessionAgentType: "codex" as const,
    executionKind: overrides.executionKind,
    sessionContent: <div>session body</div>,
    teamCollabContent: <div>team collab body</div>,
    memberTabs: overrides.memberTabs,
    subagentTabs: overrides.subagentTabs,
    toolTabs: overrides.toolTabs ?? [],
    singleRowTopbar: overrides.singleRowTopbar,
    onCloseTab,
    onCreateBrowserTab: vi.fn(),
    onCreateTerminalTab: vi.fn(),
    onSelectTab,
  };
  const view = render(
    <I18nProvider initialLocale="zh">
      <SessionWorkspaceTabs {...props} />
    </I18nProvider>,
  );
  return {
    ...view,
    onCloseTab,
    onSelectTab,
    rerenderTabs: (nextOverrides: Partial<typeof props>) =>
      view.rerender(
        <I18nProvider initialLocale="zh">
          <SessionWorkspaceTabs {...props} {...nextOverrides} />
        </I18nProvider>,
      ),
  };
}

describe("SessionWorkspaceTabs 初始菜单状态（resolveSessionFileMenuTarget menu === null 分支）", () => {
  it("未打开菜单时（menu === null）不弹出文件菜单且无 --menu-target 高亮", () => {
    const { container } = renderWorkspaceTabs({
      fileTab: makeFileTab("src/a.ts"),
      workspacePath: "/repo",
    });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(
      container.querySelector(
        ".session-workspace-tabs__closable-tab--menu-target",
      ),
    ).toBeNull();
  });
});

describe("ClosableWorkspaceTab", () => {
  it("isMenuTarget 省略或为 false 时无 --menu-target 类，为 true 时包含该类", () => {
    const { container, rerender } = render(
      <ClosableWorkspaceTab
        closeLabel="关闭 a.ts"
        label="a.ts"
        selected={false}
        tab="file"
        onCloseTab={vi.fn()}
        onSelectTab={vi.fn()}
      />,
    );
    const wrapper = container.firstElementChild as HTMLElement;
    expect(
      wrapper.classList.contains(
        "session-workspace-tabs__closable-tab--menu-target",
      ),
    ).toBe(false);

    rerender(
      <ClosableWorkspaceTab
        closeLabel="关闭 a.ts"
        isMenuTarget={false}
        label="a.ts"
        selected={false}
        tab="file"
        onCloseTab={vi.fn()}
        onSelectTab={vi.fn()}
      />,
    );
    expect(
      wrapper.classList.contains(
        "session-workspace-tabs__closable-tab--menu-target",
      ),
    ).toBe(false);

    rerender(
      <ClosableWorkspaceTab
        closeLabel="关闭 a.ts"
        isMenuTarget
        label="a.ts"
        selected={false}
        tab="file"
        onCloseTab={vi.fn()}
        onSelectTab={vi.fn()}
      />,
    );
    expect(
      wrapper.classList.contains(
        "session-workspace-tabs__closable-tab--menu-target",
      ),
    ).toBe(true);
  });

  it("onContextMenu 省略时不阻断默认右键事件，传入时触发回调", () => {
    const onContextMenu = vi.fn();
    const { rerender } = render(
      <ClosableWorkspaceTab
        closeLabel="关闭 a.ts"
        label="a.ts"
        selected={false}
        tab="file"
        onCloseTab={vi.fn()}
        onSelectTab={vi.fn()}
      />,
    );
    const tabButton = screen.getByRole("tab", { name: "a.ts" });
    const defaultEvent = fireCancelableContextMenu(tabButton);
    expect(defaultEvent.defaultPrevented).toBe(false);

    rerender(
      <ClosableWorkspaceTab
        closeLabel="关闭 a.ts"
        label="a.ts"
        selected={false}
        tab="file"
        onCloseTab={vi.fn()}
        onContextMenu={onContextMenu}
        onSelectTab={vi.fn()}
      />,
    );
    fireCancelableContextMenu(tabButton);
    expect(onContextMenu).toHaveBeenCalledTimes(1);
  });

  it("disableDragRegion 省略时默认 false（不写 data-tauri-drag-region），为 true 时写入 false", () => {
    const { container, rerender } = render(
      <ClosableWorkspaceTab
        closeLabel="关闭 a.ts"
        label="a.ts"
        selected={false}
        tab="file"
        onCloseTab={vi.fn()}
        onSelectTab={vi.fn()}
      />,
    );
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.getAttribute("data-tauri-drag-region")).toBeNull();

    rerender(
      <ClosableWorkspaceTab
        closeLabel="关闭 a.ts"
        disableDragRegion
        label="a.ts"
        selected={false}
        tab="file"
        onCloseTab={vi.fn()}
        onSelectTab={vi.fn()}
      />,
    );
    expect(wrapper.getAttribute("data-tauri-drag-region")).toBe("false");
  });

  it("selected 为 true 时包含 --selected 类，且点击标签与关闭按钮分别回调", () => {
    const onSelectTab = vi.fn();
    const onCloseTab = vi.fn();
    const { container } = render(
      <ClosableWorkspaceTab
        closeLabel="关闭 a.ts"
        label="a.ts"
        selected
        tab="file"
        onCloseTab={onCloseTab}
        onSelectTab={onSelectTab}
      />,
    );
    const wrapper = container.firstElementChild as HTMLElement;
    expect(
      wrapper.classList.contains(
        "session-workspace-tabs__closable-tab--selected",
      ),
    ).toBe(true);

    fireEvent.click(screen.getByRole("tab", { name: "a.ts" }));
    expect(onSelectTab).toHaveBeenCalledTimes(1);
    expect(onSelectTab).toHaveBeenCalledWith("file");

    fireEvent.click(screen.getByRole("button", { name: "关闭 a.ts" }));
    expect(onCloseTab).toHaveBeenCalledTimes(1);
    expect(onCloseTab).toHaveBeenCalledWith("file");
  });
});

describe("SessionWorkspaceTabs 文件 Tab 右键菜单与防选中", () => {
  beforeEach(() => {
    setNavigatorPlatform("MacIntel");
    openerMocks.openPath.mockResolvedValue(undefined);
    openerMocks.revealItemInDir.mockResolvedValue(undefined);
    clipboardMocks.copyTextToClipboard.mockResolvedValue(true);
    toastMocks.success.mockReset();
    openerMocks.openPath.mockClear();
    openerMocks.revealItemInDir.mockClear();
    clipboardMocks.copyTextToClipboard.mockClear();
  });

  afterEach(() => {
    restoreNavigatorPlatform();
  });

  it("全部 Tab 按钮的计算样式 userSelect 均为 none（含小队协作）", () => {
    const { unmount } = renderWorkspaceTabs({
      memberTabs: [makeMemberTab()],
      subagentTabs: [makeSubagentTab()],
      toolTabs: makeToolTabs(),
      fileTab: makeFileTab("src/a.ts"),
      changeTab: makeSingleFileChangeTab("src/diff.ts"),
    });
    const standardTabs = screen.getAllByRole("tab");
    expect(standardTabs.length).toBe(7);
    for (const tab of standardTabs) {
      expect(getComputedStyle(tab).userSelect).toBe("none");
    }
    unmount();

    renderWorkspaceTabs({
      executionKind: "team",
      fileTab: makeFileTab("src/a.ts"),
    });
    const teamTab = screen.getByRole("tab", {
      name: zhLocale.agentsFeature.teamCollabTab,
    });
    expect(getComputedStyle(teamTab).userSelect).toBe("none");
  });

  it("macOS 且有 workspacePath 时右键 fileTab 弹出 5 项与 1 条分隔线，不切激活 Tab 且高亮目标", () => {
    const { onCloseTab, onSelectTab } = renderWorkspaceTabs({
      activeTab: "session",
      fileTab: makeFileTab("src/a.ts"),
      workspacePath: "/repo",
    });
    const fileTabButton = screen.getByRole("tab", { name: "a.ts" });
    const fileTabWrapper = fileTabButton.closest(
      ".session-workspace-tabs__closable-tab",
    ) as HTMLElement;

    const event = fireCancelableContextMenu(fileTabButton);
    expect(event.defaultPrevented).toBe(true);
    expect(onSelectTab).not.toHaveBeenCalled();
    expect(
      fileTabWrapper.classList.contains(
        "session-workspace-tabs__closable-tab--menu-target",
      ),
    ).toBe(true);

    const items = screen
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(items).toEqual([
      zhLocale.agentsFeature.closeTabAction,
      zhLocale.agentsFeature.copyFileName,
      zhLocale.agentsFeature.copyRelativePath,
      zhLocale.agentsFeature.copyAbsolutePath,
      zhLocale.agentsFeature.openInFinder,
    ]);
    expect(screen.getAllByRole("separator")).toHaveLength(1);
    expect(
      screen.queryByRole("menuitem", {
        name: zhLocale.agentsFeature.closeOtherTabs,
      }),
    ).toBeNull();
    expect(
      screen.queryByRole("menuitem", {
        name: zhLocale.agentsFeature.closeTabsToRight,
      }),
    ).toBeNull();
    expect(
      screen.queryByRole("menuitem", {
        name: zhLocale.agentsFeature.closeAllTabs,
      }),
    ).toBeNull();
    expect(
      screen.queryByRole("menuitem", {
        name: zhLocale.agentsFeature.deleteEntry,
      }),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole("menuitem", {
        name: zhLocale.agentsFeature.closeTabAction,
      }),
    );
    expect(onCloseTab).toHaveBeenCalledTimes(1);
    expect(onCloseTab).toHaveBeenCalledWith("file");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(
      fileTabWrapper.classList.contains(
        "session-workspace-tabs__closable-tab--menu-target",
      ),
    ).toBe(false);
  });

  it("非 macOS 时隐藏在 Finder 中打开，仅显示 4 项", () => {
    setNavigatorPlatform("Win32");
    renderWorkspaceTabs({
      fileTab: makeFileTab("src/a.ts"),
      workspacePath: "/repo",
    });

    fireCancelableContextMenu(screen.getByRole("tab", { name: "a.ts" }));
    const items = screen
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(items).toEqual([
      zhLocale.agentsFeature.closeTabAction,
      zhLocale.agentsFeature.copyFileName,
      zhLocale.agentsFeature.copyRelativePath,
      zhLocale.agentsFeature.copyAbsolutePath,
    ]);
  });

  it("无 workspacePath 时隐藏复制绝对路径与在 Finder 中打开，仅显示 3 项", () => {
    renderWorkspaceTabs({
      fileTab: makeFileTab("src/a.ts"),
      workspacePath: null,
    });

    fireCancelableContextMenu(screen.getByRole("tab", { name: "a.ts" }));
    const items = screen
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(items).toEqual([
      zhLocale.agentsFeature.closeTabAction,
      zhLocale.agentsFeature.copyFileName,
      zhLocale.agentsFeature.copyRelativePath,
    ]);
  });

  it("复制文件名/相对路径/绝对路径累计触发 toast.success，并在 Finder 中揭示精确路径", async () => {
    renderWorkspaceTabs({
      fileTab: makeFileTab("src/a.ts"),
      workspacePath: "/repo",
    });
    const fileTabButton = screen.getByRole("tab", { name: "a.ts" });

    fireCancelableContextMenu(fileTabButton);
    fireEvent.click(
      screen.getByRole("menuitem", {
        name: zhLocale.agentsFeature.copyFileName,
      }),
    );
    await waitFor(() => {
      expect(toastMocks.success).toHaveBeenCalledTimes(1);
    });
    expect(clipboardMocks.copyTextToClipboard).toHaveBeenNthCalledWith(
      1,
      "a.ts",
    );
    expect(toastMocks.success).toHaveBeenNthCalledWith(
      1,
      zhLocale.agentsFeature.copiedToClipboard,
    );

    fireCancelableContextMenu(fileTabButton);
    fireEvent.click(
      screen.getByRole("menuitem", {
        name: zhLocale.agentsFeature.copyRelativePath,
      }),
    );
    await waitFor(() => {
      expect(toastMocks.success).toHaveBeenCalledTimes(2);
    });
    expect(clipboardMocks.copyTextToClipboard).toHaveBeenNthCalledWith(
      2,
      "src/a.ts",
    );
    expect(toastMocks.success).toHaveBeenNthCalledWith(
      2,
      zhLocale.agentsFeature.copiedToClipboard,
    );

    fireCancelableContextMenu(fileTabButton);
    fireEvent.click(
      screen.getByRole("menuitem", {
        name: zhLocale.agentsFeature.copyAbsolutePath,
      }),
    );
    await waitFor(() => {
      expect(toastMocks.success).toHaveBeenCalledTimes(3);
    });
    expect(clipboardMocks.copyTextToClipboard).toHaveBeenNthCalledWith(
      3,
      "/repo/src/a.ts",
    );
    expect(toastMocks.success).toHaveBeenNthCalledWith(
      3,
      zhLocale.agentsFeature.copiedToClipboard,
    );

    fireCancelableContextMenu(fileTabButton);
    fireEvent.click(
      screen.getByRole("menuitem", {
        name: zhLocale.agentsFeature.openInFinder,
      }),
    );
    await waitFor(() => {
      expect(openerMocks.revealItemInDir).toHaveBeenCalledTimes(1);
    });
    expect(openerMocks.revealItemInDir).toHaveBeenCalledWith("/repo/src/a.ts");
  });

  it("按 Escape 关闭菜单后清除高亮", () => {
    renderWorkspaceTabs({
      fileTab: makeFileTab("src/a.ts"),
      workspacePath: "/repo",
    });
    const fileTabButton = screen.getByRole("tab", { name: "a.ts" });
    const fileTabWrapper = fileTabButton.closest(
      ".session-workspace-tabs__closable-tab",
    ) as HTMLElement;

    fireCancelableContextMenu(fileTabButton);
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(
      fileTabWrapper.classList.contains(
        "session-workspace-tabs__closable-tab--menu-target",
      ),
    ).toBe(true);

    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(
      fileTabWrapper.classList.contains(
        "session-workspace-tabs__closable-tab--menu-target",
      ),
    ).toBe(false);
  });

  it("菜单打开期间 fileTab 变为 null 时自动关闭且重开同名文件不复活幽灵菜单", () => {
    const { rerenderTabs } = renderWorkspaceTabs({
      fileTab: makeFileTab("src/a.ts"),
      workspacePath: "/repo",
    });
    fireCancelableContextMenu(screen.getByRole("tab", { name: "a.ts" }));
    expect(screen.getByRole("menu")).toBeTruthy();

    rerenderTabs({ fileTab: null });
    expect(screen.queryByRole("menu")).toBeNull();

    rerenderTabs({ fileTab: makeFileTab("src/a.ts") });
    expect(screen.queryByRole("menu")).toBeNull();
    const reopenedWrapper = screen
      .getByRole("tab", { name: "a.ts" })
      .closest(".session-workspace-tabs__closable-tab") as HTMLElement;
    expect(
      reopenedWrapper.classList.contains(
        "session-workspace-tabs__closable-tab--menu-target",
      ),
    ).toBe(false);
  });

  it("菜单打开期间 fileTab.filePath 切换为另一路径时自动关闭且切回原路径不复活幽灵菜单", () => {
    const { rerenderTabs } = renderWorkspaceTabs({
      fileTab: makeFileTab("src/a.ts"),
      workspacePath: "/repo",
    });
    fireCancelableContextMenu(screen.getByRole("tab", { name: "a.ts" }));
    expect(screen.getByRole("menu")).toBeTruthy();

    rerenderTabs({ fileTab: makeFileTab("src/b.ts") });
    expect(screen.queryByRole("menu")).toBeNull();
    const bWrapper = screen
      .getByRole("tab", { name: "b.ts" })
      .closest(".session-workspace-tabs__closable-tab") as HTMLElement;
    expect(
      bWrapper.classList.contains(
        "session-workspace-tabs__closable-tab--menu-target",
      ),
    ).toBe(false);

    rerenderTabs({ fileTab: makeFileTab("src/a.ts") });
    expect(screen.queryByRole("menu")).toBeNull();
    const aWrapper = screen
      .getByRole("tab", { name: "a.ts" })
      .closest(".session-workspace-tabs__closable-tab") as HTMLElement;
    expect(
      aWrapper.classList.contains(
        "session-workspace-tabs__closable-tab--menu-target",
      ),
    ).toBe(false);
  });

  it("右键受保护的非文件 Tab（主会话/小队协作/成员/子智能体/工具/多文件与单文件变更）不拦截默认事件且不弹菜单", () => {
    const { onCloseTab, container, unmount } = renderWorkspaceTabs({
      executionKind: "agent",
      memberTabs: [makeMemberTab()],
      subagentTabs: [makeSubagentTab()],
      toolTabs: makeToolTabs(),
      fileTab: makeFileTab("src/a.ts"),
      changeTab: makeSingleFileChangeTab("src/changed.ts"),
    });

    const protectedNames = [
      zhLocale.agentsFeature.mainSessionTab,
      "队员 Alpha",
      "子智能体",
      "终端 1",
      "浏览器 1",
      "changed.ts",
    ];
    for (const name of protectedNames) {
      const event = fireCancelableContextMenu(
        screen.getByRole("tab", { name }),
      );
      expect(event.defaultPrevented).toBe(false);
      expect(screen.queryByRole("menu")).toBeNull();
    }
    expect(
      container.querySelector(
        ".session-workspace-tabs__closable-tab--menu-target",
      ),
    ).toBeNull();
    expect(onCloseTab).not.toHaveBeenCalled();
    unmount();

    const teamView = renderWorkspaceTabs({
      executionKind: "team",
      fileTab: makeFileTab("src/a.ts"),
      changeTab: makeMultiDiffChangeTab("abcdef1234567"),
    });
    const teamEvent = fireCancelableContextMenu(
      screen.getByRole("tab", { name: zhLocale.agentsFeature.teamCollabTab }),
    );
    expect(teamEvent.defaultPrevented).toBe(false);
    expect(screen.queryByRole("menu")).toBeNull();

    const multiDiffEvent = fireCancelableContextMenu(
      screen.getByRole("tab", { name: "abcdef1 commit" }),
    );
    expect(multiDiffEvent.defaultPrevented).toBe(false);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(teamView.onCloseTab).not.toHaveBeenCalled();
  });
});
