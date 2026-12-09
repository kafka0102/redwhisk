import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { listAgentSessions } from "../../features/agents/agent-session-commands";
import {
  listProjectChangeRequests,
  syncProjectChangeRequests,
} from "../../features/issues/change-request-commands";
import { listIssues } from "../../features/issues/issue-commands";
import {
  initializeLocalData,
  listProjects,
} from "../../features/project/project-commands";
import { getProjectIssueSourceSettings } from "../../features/settings/issue-source-commands";
import {
  ensureProjectTerminals,
  listProjectTerminals,
} from "../../features/terminals/project-terminal-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import { WindowModeProvider } from "../../shared/window-mode/window-mode-context";
import type { ProjectSummary } from "../app";
import { SingleWindowQuickJumpDialog } from "./single-window-quick-jump-dialog";
import {
  DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
  makeEmptyChangeRequestListResponse,
  makeSingleWindowProjectItem,
  makeStandaloneSession,
} from "./single-window-test-fixtures";
import { SingleWindowWorkbenchApp } from "./single-window-workbench-app";
import {
  isQuickJumpShortcut,
  useSingleWindowQuickJumpShortcut,
} from "./use-single-window-quick-jump-shortcut";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(vi.fn())),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../../features/agents/agent-session-commands", () => ({
  listAgentSessions: vi.fn(),
  updateAgentSessionTitle: vi.fn(),
}));
vi.mock("../../features/issues/issue-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../features/issues/issue-commands")
    >();
  return {
    ...actual,
    listIssues: vi.fn(),
  };
});
vi.mock("../../features/issues/change-request-commands", () => ({
  CHANGE_REQUEST_SYNC_CHANGED_EVENT: "change-request-sync-changed",
  listProjectChangeRequests: vi.fn(),
  syncProjectChangeRequests: vi.fn(),
}));
vi.mock("../../features/settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: vi.fn(),
}));
vi.mock("../../features/terminals/project-terminal-commands", () => ({
  ensureProjectTerminals: vi.fn(),
  listProjectTerminals: vi.fn(),
}));
vi.mock("../../features/project/project-commands", () => ({
  createProject: vi.fn(),
  getProjectIcon: vi.fn(async ({ projectId }: { projectId: number }) => ({
    projectId,
    dataUri: null,
  })),
  initializeLocalData: vi.fn(),
  listProjects: vi.fn(),
  validateProjectRepoPath: vi.fn(),
}));
vi.mock(
  "../../features/agents/single-window/single-window-sessions-pane",
  () => ({
    SingleWindowSessionsPane: () => (
      <div data-testid="mock-sessions-pane">SessionPane</div>
    ),
  }),
);
vi.mock("../../features/code/code-activity", () => ({
  CodeActivity: ({ projectId }: { projectId: number }) => (
    <div data-testid="mock-code-activity">Code:{projectId}</div>
  ),
}));
vi.mock("../../features/changes/changes-activity", () => ({
  ChangesActivity: ({ projectId }: { projectId: number }) => (
    <div data-testid="mock-changes-activity">Changes:{projectId}</div>
  ),
}));
vi.mock("../../features/terminals/project-terminals-activity", () => ({
  ProjectTerminalsActivity: ({ projectId }: { projectId: number }) => {
    void listProjectTerminals({ projectId });
    void ensureProjectTerminals({ projectId });
    return (
      <div data-testid="mock-terminals-activity">Terminals:{projectId}</div>
    );
  },
}));

const initializeLocalDataMock = vi.mocked(initializeLocalData);
const listProjectsMock = vi.mocked(listProjects);
const listAgentSessionsMock = vi.mocked(listAgentSessions);
const getProjectIssueSourceSettingsMock = vi.mocked(
  getProjectIssueSourceSettings,
);
const listIssuesMock = vi.mocked(listIssues);
const listProjectChangeRequestsMock = vi.mocked(listProjectChangeRequests);
const syncProjectChangeRequestsMock = vi.mocked(syncProjectChangeRequests);
const ensureProjectTerminalsMock = vi.mocked(ensureProjectTerminals);
const listProjectTerminalsMock = vi.mocked(listProjectTerminals);

const PROJECTS = [
  makeSingleWindowProjectItem(1, "redwhisk"),
  makeSingleWindowProjectItem(2, "acme-api"),
];

const SAMPLE_SUMMARIES: ProjectSummary[] = [
  {
    id: 1,
    name: "Alpha",
    path: "/tmp/alpha",
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    recentOpenedAt: "Opened",
    status: "available",
    hasOpenWindow: false,
  },
  {
    id: 2,
    name: "Beta",
    path: "/tmp/beta",
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    recentOpenedAt: "Opened",
    status: "available",
    hasOpenWindow: false,
  },
];

function ShortcutHarness({
  enabled,
  isMac,
  onToggle,
}: {
  enabled?: boolean;
  isMac?: boolean;
  onToggle: () => void;
}) {
  useSingleWindowQuickJumpShortcut({ enabled, isMac, onToggle });
  return (
    <div>
      <button type="button">outside</button>
      <div className="xterm">
        <textarea aria-label="terminal-input" />
      </div>
    </div>
  );
}

function renderQuickJumpDialog({
  open = true,
  onOpenChange = vi.fn(),
  projects = SAMPLE_SUMMARIES,
  onSelectProjectTab = vi.fn(),
  locale = "zh",
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  projects?: ProjectSummary[];
  onSelectProjectTab?: (
    projectId: number,
    tab: "code" | "changes" | "terminals",
  ) => void;
  locale?: "zh" | "en";
} = {}) {
  return render(
    <I18nProvider initialLocale={locale}>
      <SingleWindowQuickJumpDialog
        open={open}
        onOpenChange={onOpenChange}
        projects={projects}
        onSelectProjectTab={onSelectProjectTab}
      />
    </I18nProvider>,
  );
}

function renderWorkbench() {
  return render(
    <I18nProvider initialLocale="zh">
      <WindowModeProvider
        initialState={{
          runningWindowMode: "single",
          savedWindowMode: "single",
        }}
      >
        <SingleWindowWorkbenchApp />
      </WindowModeProvider>
    </I18nProvider>,
  );
}

describe("single-window quick jump shortcut", () => {
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
    window.navigator,
    "platform",
  );

  afterEach(() => {
    cleanup();
    if (originalPlatformDescriptor) {
      Object.defineProperty(
        window.navigator,
        "platform",
        originalPlatformDescriptor,
      );
    }
  });

  it("opens on metaKey+K on macOS and rejects ctrlKey+K on macOS", () => {
    expect(
      isQuickJumpShortcut(
        new KeyboardEvent("keydown", { key: "k", metaKey: true }),
        { isMac: true },
      ),
    ).toBe(true);
    expect(
      isQuickJumpShortcut(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true }),
        { isMac: true },
      ),
    ).toBe(false);
  });

  it("opens on ctrlKey+K on non-macOS and rejects metaKey+K on non-macOS", () => {
    expect(
      isQuickJumpShortcut(
        new KeyboardEvent("keydown", { key: "K", ctrlKey: true }),
        { isMac: false },
      ),
    ).toBe(true);
    expect(
      isQuickJumpShortcut(
        new KeyboardEvent("keydown", { key: "k", metaKey: true }),
        { isMac: false },
      ),
    ).toBe(false);
  });

  it("detects platform from navigator.platform when options are omitted", () => {
    Object.defineProperty(window.navigator, "platform", {
      value: "MacIntel",
      configurable: true,
    });
    expect(
      isQuickJumpShortcut(
        new KeyboardEvent("keydown", { key: "k", metaKey: true }),
      ),
    ).toBe(true);
    expect(
      isQuickJumpShortcut(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true }),
      ),
    ).toBe(false);

    Object.defineProperty(window.navigator, "platform", {
      value: "Linux x86_64",
      configurable: true,
    });
    expect(
      isQuickJumpShortcut(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true }),
      ),
    ).toBe(true);
    expect(
      isQuickJumpShortcut(
        new KeyboardEvent("keydown", { key: "k", metaKey: true }),
      ),
    ).toBe(false);
  });

  it("rejects extra modifier keys and wrong key or event type", () => {
    expect(
      isQuickJumpShortcut(
        new KeyboardEvent("keydown", { key: "k", metaKey: true, altKey: true }),
        { isMac: true },
      ),
    ).toBe(false);
    expect(
      isQuickJumpShortcut(
        new KeyboardEvent("keydown", {
          key: "k",
          metaKey: true,
          shiftKey: true,
        }),
        { isMac: true },
      ),
    ).toBe(false);
    expect(
      isQuickJumpShortcut(
        new KeyboardEvent("keydown", {
          key: "k",
          metaKey: true,
          ctrlKey: true,
        }),
        { isMac: true },
      ),
    ).toBe(false);
    expect(
      isQuickJumpShortcut(
        new KeyboardEvent("keydown", {
          key: "k",
          ctrlKey: true,
          metaKey: true,
        }),
        { isMac: false },
      ),
    ).toBe(false);
    expect(
      isQuickJumpShortcut(
        new KeyboardEvent("keydown", { key: "j", metaKey: true }),
        { isMac: true },
      ),
    ).toBe(false);
    expect(
      isQuickJumpShortcut(
        new KeyboardEvent("keyup", { key: "k", metaKey: true }),
        { isMac: true },
      ),
    ).toBe(false);
  });

  it("ignores defaultPrevented, isComposing, and keyCode 229 events", () => {
    const prevented = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: true,
      cancelable: true,
    });
    prevented.preventDefault();
    expect(isQuickJumpShortcut(prevented, { isMac: true })).toBe(false);

    const composing = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: true,
      isComposing: true,
    });
    expect(isQuickJumpShortcut(composing, { isMac: true })).toBe(false);

    const imeKeyCode = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: true,
      keyCode: 229,
    });
    expect(isQuickJumpShortcut(imeKeyCode, { isMac: true })).toBe(false);
  });

  it("ignores ctrl+K inside .xterm on non-macOS while allowing cmd+K inside .xterm on macOS", () => {
    const onToggleNonMac = vi.fn();
    const { unmount } = render(
      <ShortcutHarness isMac={false} onToggle={onToggleNonMac} />,
    );

    const terminalInput = screen.getByLabelText("terminal-input");
    terminalInput.focus();
    fireEvent.keyDown(terminalInput, { key: "k", ctrlKey: true });
    expect(onToggleNonMac).not.toHaveBeenCalled();

    // Even when window dispatches keydown while activeElement is inside .xterm
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(onToggleNonMac).not.toHaveBeenCalled();

    const outsideButton = screen.getByRole("button", { name: "outside" });
    outsideButton.focus();
    fireEvent.keyDown(outsideButton, { key: "k", ctrlKey: true });
    expect(onToggleNonMac).toHaveBeenCalledTimes(1);

    // Node with null parentElement (e.g. document) outside .xterm still triggers on non-macOS
    outsideButton.blur();
    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    expect(onToggleNonMac).toHaveBeenCalledTimes(2);

    unmount();

    const onToggleMac = vi.fn();
    render(<ShortcutHarness isMac={true} onToggle={onToggleMac} />);
    const macTerminalInput = screen.getByLabelText("terminal-input");
    macTerminalInput.focus();
    fireEvent.keyDown(macTerminalInput, { key: "k", metaKey: true });
    expect(onToggleMac).toHaveBeenCalledTimes(1);
  });

  it("rejects unmodified k on macOS", () => {
    expect(
      isQuickJumpShortcut(new KeyboardEvent("keydown", { key: "k" }), {
        isMac: true,
      }),
    ).toBe(false);
  });

  it("rejects unmodified k on non-macOS", () => {
    expect(
      isQuickJumpShortcut(new KeyboardEvent("keydown", { key: "k" }), {
        isMac: false,
      }),
    ).toBe(false);
  });

  it("ignores ctrl+K when event.target is inside .xterm even if document.activeElement is outside", () => {
    const onToggle = vi.fn();
    render(<ShortcutHarness isMac={false} onToggle={onToggle} />);

    const outsideButton = screen.getByRole("button", { name: "outside" });
    outsideButton.focus();
    expect(document.activeElement).toBe(outsideButton);

    const terminalInput = screen.getByLabelText("terminal-input");
    const xtermContainer = terminalInput.closest(".xterm");
    expect(xtermContainer).not.toBeNull();
    const xtermTextNode = document.createTextNode("terminal-text");
    xtermContainer!.appendChild(xtermTextNode);

    const observedResults: boolean[] = [];
    const recordShortcutCheck = (event: KeyboardEvent) => {
      observedResults.push(isQuickJumpShortcut(event, { isMac: false }));
    };
    window.addEventListener("keydown", recordShortcutCheck);

    try {
      terminalInput.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "k",
          ctrlKey: true,
          bubbles: true,
        }),
      );
      xtermTextNode.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "k",
          ctrlKey: true,
          bubbles: true,
        }),
      );
    } finally {
      window.removeEventListener("keydown", recordShortcutCheck);
    }

    expect(observedResults).toEqual([false, false]);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("enables listener by default when enabled prop is omitted and disables when enabled is false", () => {
    const onDefaultToggle = vi.fn();
    const { unmount } = render(
      <ShortcutHarness isMac={true} onToggle={onDefaultToggle} />,
    );

    const event = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: true,
      cancelable: true,
      bubbles: true,
    });
    window.dispatchEvent(event);
    expect(onDefaultToggle).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);

    unmount();

    const onDisabledToggle = vi.fn();
    render(
      <ShortcutHarness
        enabled={false}
        isMac={true}
        onToggle={onDisabledToggle}
      />,
    );
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(onDisabledToggle).not.toHaveBeenCalled();
  });
});

describe("SingleWindowQuickJumpDialog", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders title without search input and shows project dot, name, and action buttons", () => {
    renderQuickJumpDialog();

    expect(screen.getByText("快速跳转")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("searchbox")).toBeNull();

    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(2);

    const alphaRow = screen.getByRole("listitem", { name: "Alpha" });
    const alphaDot = alphaRow.querySelector(".sw-project-dot");
    expect(alphaDot).not.toBeNull();
    expect(alphaDot).toHaveStyle({
      backgroundColor: getProjectIconColor(SAMPLE_SUMMARIES[0]),
    });
    expect(
      within(alphaRow).getByRole("button", { name: /代码/ }),
    ).toBeInTheDocument();
    expect(
      within(alphaRow).getByRole("button", { name: /变更/ }),
    ).toBeInTheDocument();
    expect(
      within(alphaRow).getByRole("button", { name: /终端/ }),
    ).toBeInTheDocument();
  });

  it("renders empty state when projects list is empty", () => {
    renderQuickJumpDialog({ projects: [] });

    expect(screen.getByText("快速跳转")).toBeInTheDocument();
    expect(screen.getByText("暂无项目")).toBeInTheDocument();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("renders English translations when locale is en", () => {
    renderQuickJumpDialog({ locale: "en" });

    expect(screen.getByText("Quick jump")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Alpha · Code" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Alpha · Changes" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Alpha · Terminals" }),
    ).toBeInTheDocument();
  });

  it("calls onSelectProjectTab for code, changes, and terminals", () => {
    const onSelectProjectTab = vi.fn();
    renderQuickJumpDialog({ onSelectProjectTab });

    fireEvent.click(screen.getByRole("button", { name: "Alpha · 代码" }));
    fireEvent.click(screen.getByRole("button", { name: "Beta · 变更" }));
    fireEvent.click(screen.getByRole("button", { name: "Beta · 终端" }));

    expect(onSelectProjectTab).toHaveBeenNthCalledWith(1, 1, "code");
    expect(onSelectProjectTab).toHaveBeenNthCalledWith(2, 2, "changes");
    expect(onSelectProjectTab).toHaveBeenNthCalledWith(3, 2, "terminals");
  });
});

describe("SingleWindowWorkbenchApp quick jump integration", () => {
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
    window.navigator,
    "platform",
  );

  beforeEach(() => {
    Object.defineProperty(window.navigator, "platform", {
      value: "MacIntel",
      configurable: true,
    });
    initializeLocalDataMock.mockReset().mockResolvedValue({
      databaseExists: true,
      currentVersion: "1",
      appliedVersions: ["1"],
    });
    listProjectsMock.mockReset().mockResolvedValue({ projects: PROJECTS });
    listAgentSessionsMock.mockReset().mockResolvedValue({
      sessions: [
        makeStandaloneSession({
          sessionId: 101,
          projectId: 1,
          projectName: "redwhisk",
          title: "测试会话",
        }),
      ],
    });
    getProjectIssueSourceSettingsMock
      .mockReset()
      .mockResolvedValue(DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS);
    listIssuesMock.mockReset().mockResolvedValue({
      issues: [],
      statusTotals: { backlog: 0, running: 0, review: 0, completed: 0 },
    });
    listProjectChangeRequestsMock
      .mockReset()
      .mockResolvedValue(makeEmptyChangeRequestListResponse());
    syncProjectChangeRequestsMock.mockReset().mockResolvedValue({
      outcome: "skipped",
      errorCode: null,
    });
    ensureProjectTerminalsMock.mockReset();
    listProjectTerminalsMock.mockReset();
  });

  afterEach(() => {
    cleanup();
    if (originalPlatformDescriptor) {
      Object.defineProperty(
        window.navigator,
        "platform",
        originalPlatformDescriptor,
      );
    }
  });

  it("toggles quick jump on Cmd+K and jumps to code and changes without loading terminals", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await screen.findByRole("region", { name: "全局 Issues 看板" });

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(await screen.findByText("快速跳转")).toBeInTheDocument();

    // Pressing Cmd+K again closes the quick jump dialog
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    await waitFor(() => {
      expect(screen.queryByText("快速跳转")).not.toBeInTheDocument();
    });

    // Jump to project 1 code tab (keeps All scope in topbar)
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    await user.click(
      await screen.findByRole("button", { name: "redwhisk · 代码" }),
    );
    await waitFor(() => {
      expect(screen.queryByText("快速跳转")).not.toBeInTheDocument();
      expect(screen.getByTestId("mock-code-activity")).toHaveTextContent(
        "Code:1",
      );
    });
    expect(
      screen.getByRole("button", { name: /^所有项目$/ }),
    ).toBeInTheDocument();
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalled();
    expect(listProjectTerminalsMock).not.toHaveBeenCalled();

    // Jump to project 2 changes tab
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    await user.click(
      await screen.findByRole("button", { name: "acme-api · 变更" }),
    );
    await waitFor(() => {
      expect(screen.queryByText("快速跳转")).not.toBeInTheDocument();
      expect(screen.getByTestId("mock-changes-activity")).toHaveTextContent(
        "Changes:2",
      );
    });
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalled();
    expect(listProjectTerminalsMock).not.toHaveBeenCalled();

    // From single-project scope (redwhisk), jumping to another project (acme-api) switches topbar scope too
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    await user.click(screen.getByRole("button", { name: "redwhisk" }));
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    await user.click(
      await screen.findByRole("button", { name: "acme-api · 变更" }),
    );
    expect(
      await screen.findByTestId("mock-changes-activity"),
    ).toHaveTextContent("Changes:2");
    expect(
      screen.getByRole("button", { name: /^acme-api \(切换项目范围\)$/ }),
    ).toBeInTheDocument();
  });

  it("loads terminals only for the jumped project on cold start when clicking terminals", async () => {
    const user = userEvent.setup();
    renderWorkbench();

    await screen.findByRole("region", { name: "全局 Issues 看板" });
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalled();
    expect(listProjectTerminalsMock).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    await user.click(
      await screen.findByRole("button", { name: "acme-api · 终端" }),
    );

    await waitFor(() => {
      expect(screen.queryByText("快速跳转")).not.toBeInTheDocument();
      expect(screen.getByTestId("mock-terminals-activity")).toHaveTextContent(
        "Terminals:2",
      );
    });

    expect(listProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 2 });
    expect(listProjectTerminalsMock).not.toHaveBeenCalledWith({
      projectId: 1,
    });
    expect(ensureProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 2 });
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalledWith({
      projectId: 1,
    });
  });
});
