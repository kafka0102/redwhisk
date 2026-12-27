import {
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentMessageAttachment } from "../../../shared/commands/standalone-agent-session-commands";
import { I18nProvider, useI18n } from "../../../shared/i18n/i18n";
import type { AgentSessionListItem } from "../agent-session-commands";
import { AgentTuiArchiveMarkdownView } from "../session-pane/agent-tui-archive-markdown-view";
import { splitReviewCards } from "../session-pane/agent-tui-archive-path";
import { ReviewCards } from "../session-pane/archive-review-cards";
import { JsonSessionWorkspaceHost } from "../session-pane/json-session-workspace-host";
import { SessionWorkspacePane } from "../session-pane/session-workspace-pane";
import { useSingleWindowSessionActions } from "../single-window/use-single-window-session-actions";
import { AgentMessageCards } from "./agent-message-cards";
import type { SessionFileLinks } from "./session-file-links";
import { clearSessionImagePreviewCacheForTests } from "./use-session-image-preview";
import { UserMessageAttachments } from "./user-message-attachments";

const openPath = vi.hoisted(() => vi.fn());
const commandMocks = vi.hoisted(() => ({
  readSessionImagePreview: vi.fn(),
  readAgentSessionTerminal: vi.fn(),
  readAgentTimeline: vi.fn(),
}));
const toastMocks = vi.hoisted(() => ({
  error: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(vi.fn())),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openPath,
}));

vi.mock("../../../shared/workspace/workspace-commands", () => ({
  readSessionImagePreview: commandMocks.readSessionImagePreview,
  statProjectWorktreeFile: vi.fn(() => Promise.reject(new Error("not found"))),
  statProjectWorktreeFiles: vi.fn(
    async ({ filePaths }: { filePaths: string[] }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: false })),
    }),
  ),
  readProjectWorktreeFile: vi.fn(() => Promise.reject(new Error("not found"))),
}));

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    readAgentSessionTerminal: commandMocks.readAgentSessionTerminal,
    readAgentTimeline: commandMocks.readAgentTimeline,
  };
});

vi.mock("../../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: toastMocks.error,
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("../../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => true,
  useWindowFocusState: () => ({ isFocused: true, isNativeSupported: true }),
}));

const SESSION_LINKS: SessionFileLinks = {
  projectId: 7,
  sessionId: 88,
  workspacePath: "/Users/dev/repo",
  homePath: "/Users/dev",
  issueNumber: 641,
  openFilePath: () => {},
};

const ISSUE_IMAGE: AgentMessageAttachment = {
  path: "/data/app/issues/641/attachments/diagram.png",
  displayName: "架构草图.png",
  kind: "image",
};

const PDF_FILE: AgentMessageAttachment = {
  path: "/data/app/agent-attachments/88/design.pdf",
  displayName: "design.pdf",
  kind: "pdf",
};

const WORD_FILE: AgentMessageAttachment = {
  path: "/data/app/agent-attachments/88/plan.docx",
  displayName: "plan.docx",
  kind: "word",
};

const TEXT_FILE: AgentMessageAttachment = {
  path: "/data/app/agent-attachments/88/notes.txt",
  displayName: "notes.txt",
  kind: "text",
};

const GENERIC_FILE: AgentMessageAttachment = {
  path: "/data/app/agent-attachments/88/archive.zip",
  displayName: "archive.zip",
  kind: "generic",
};

function mockLoadedImage(displayName = "diagram.png") {
  commandMocks.readSessionImagePreview.mockResolvedValue({
    resolvedPath: ISSUE_IMAGE.path,
    displayName,
    mimeType: "image/png",
    bytesBase64: "iVBORw0KGgo=",
    sizeBytes: 8,
    width: 120,
    height: 90,
  });
}

function makeSessionListItem(
  overrides: Partial<AgentSessionListItem> = {},
): AgentSessionListItem {
  return {
    projectId: 7,
    projectName: "RedWhisk",
    sessionId: 88,
    issueId: 42,
    issueNumber: 641,
    issueTitle: "Attachments",
    issueStatus: "running",
    agentType: "codex",
    agentProfileId: null,
    agentProfileName: null,
    displayMode: "json",
    status: "running",
    attention: "none",
    isTurnRunning: false,
    title: "Session",
    titleSource: "manual",
    logPath: "/data/app/session-logs/runtime/project-7/s-88.jsonl",
    runtimeLogPath: "/data/app/session-logs/runtime/project-7/s-88.jsonl",
    workspacePath: "/Users/dev/repo",
    createdAt: 1,
    lastActiveAt: 1,
    ...overrides,
  } as AgentSessionListItem;
}

beforeEach(() => {
  clearSessionImagePreviewCacheForTests();
  openPath.mockReset();
  openPath.mockResolvedValue(undefined);
  commandMocks.readSessionImagePreview.mockReset();
  commandMocks.readAgentSessionTerminal.mockReset();
  commandMocks.readAgentTimeline.mockReset();
  toastMocks.error.mockReset();
});

describe("UserMessageAttachments", () => {
  it("renders thumbnail with single-line filename, path title, and opens lightbox with structured displayName", async () => {
    mockLoadedImage("server-file-name.png");
    const onOpenLightbox = vi.fn();

    render(
      <I18nProvider initialLocale="zh">
        <UserMessageAttachments
          images={[
            {
              path: ISSUE_IMAGE.path,
              displayName: ISSUE_IMAGE.displayName,
            },
          ]}
          sessionFileLinks={SESSION_LINKS}
          onOpenImageLightbox={onOpenLightbox}
        />
      </I18nProvider>,
    );

    const openBtn = await screen.findByRole("button", {
      name: "放大查看图片 架构草图.png",
    });
    expect(openBtn).toHaveAttribute("title", ISSUE_IMAGE.path);
    expect(screen.getByText("架构草图.png")).toHaveAttribute(
      "title",
      ISSUE_IMAGE.path,
    );

    fireEvent.click(openBtn);
    expect(onOpenLightbox).toHaveBeenCalledTimes(1);
    const [images, index] = onOpenLightbox.mock.calls[0]!;
    expect(index).toBe(0);
    expect(images[0]).toMatchObject({
      id: ISSUE_IMAGE.path,
      alt: "架构草图.png",
      title: "架构草图.png",
    });
  });

  it("renders loading and error fallbacks with filename and full path title", async () => {
    commandMocks.readSessionImagePreview.mockRejectedValueOnce(
      new Error("missing"),
    );

    render(
      <I18nProvider initialLocale="zh">
        <UserMessageAttachments
          images={[
            {
              path: ISSUE_IMAGE.path,
              displayName: "missing.png",
            },
          ]}
          sessionFileLinks={SESSION_LINKS}
          onOpenImageLightbox={vi.fn()}
        />
      </I18nProvider>,
    );

    const loadingStatus = screen.getByText("正在加载图片 missing.png…");
    expect(loadingStatus).toHaveAttribute("title", ISSUE_IMAGE.path);

    const errorStatus = await screen.findByText("图片加载失败：missing.png");
    expect(errorStatus).toHaveAttribute("title", ISSUE_IMAGE.path);
  });

  it("keeps backward compatibility with legacy paths prop and trailing-slash fallback label", async () => {
    mockLoadedImage("legacy.png");

    render(
      <I18nProvider initialLocale="zh">
        <UserMessageAttachments
          paths={[
            "/data/app/agent-attachments/88/legacy.png",
            "/data/app/agent-attachments/88/",
          ]}
          sessionFileLinks={SESSION_LINKS}
          onOpenImageLightbox={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      await screen.findByRole("button", { name: "放大查看图片 legacy.png" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("图片加载失败：/data/app/agent-attachments/88/"),
    ).toBeInTheDocument();
  });

  it("returns null when both images and files are empty", () => {
    const { container } = render(
      <I18nProvider initialLocale="zh">
        <UserMessageAttachments
          sessionFileLinks={SESSION_LINKS}
          onOpenImageLightbox={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(container.firstChild).toBeNull();
  });

  it("falls back to preview displayName then filename when structured displayName is empty", async () => {
    mockLoadedImage("server-name.png");
    const onOpenLightbox = vi.fn();

    const first = render(
      <I18nProvider initialLocale="zh">
        <UserMessageAttachments
          images={[{ path: ISSUE_IMAGE.path, displayName: "" }]}
          sessionFileLinks={SESSION_LINKS}
          onOpenImageLightbox={onOpenLightbox}
        />
      </I18nProvider>,
    );
    const openBtn = await screen.findByRole("button", {
      name: "放大查看图片 server-name.png",
    });
    expect(openBtn).toBeInTheDocument();
    fireEvent.click(openBtn);
    expect(onOpenLightbox).toHaveBeenCalledTimes(1);
    expect(onOpenLightbox.mock.calls[0]?.[0]?.[0]).toMatchObject({
      id: ISSUE_IMAGE.path,
      alt: "server-name.png",
      title: "server-name.png",
    });
    first.unmount();

    clearSessionImagePreviewCacheForTests();
    mockLoadedImage("");
    render(
      <I18nProvider initialLocale="zh">
        <UserMessageAttachments
          images={[{ path: ISSUE_IMAGE.path, displayName: "" }]}
          sessionFileLinks={SESSION_LINKS}
          onOpenImageLightbox={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("button", { name: "放大查看图片 diagram.png" }),
    ).toBeInTheDocument();
  });

  it("renders file chips with FileText for pdf/word/text, Paperclip for generic, opens path, and toasts on failure", async () => {
    render(
      <I18nProvider initialLocale="zh">
        <UserMessageAttachments
          files={[PDF_FILE, WORD_FILE, TEXT_FILE, GENERIC_FILE]}
          sessionFileLinks={SESSION_LINKS}
          onOpenImageLightbox={vi.fn()}
        />
      </I18nProvider>,
    );

    const pdfBtn = screen.getByRole("button", { name: "打开附件 design.pdf" });
    const wordBtn = screen.getByRole("button", { name: "打开附件 plan.docx" });
    const textBtn = screen.getByRole("button", { name: "打开附件 notes.txt" });
    const genericBtn = screen.getByRole("button", {
      name: "打开附件 archive.zip",
    });

    expect(pdfBtn).toHaveAttribute("title", PDF_FILE.path);
    expect(pdfBtn.querySelector("svg.lucide-file-text")).not.toBeNull();
    expect(wordBtn.querySelector("svg.lucide-file-text")).not.toBeNull();
    expect(textBtn.querySelector("svg.lucide-file-text")).not.toBeNull();
    expect(genericBtn.querySelector("svg.lucide-paperclip")).not.toBeNull();

    fireEvent.click(pdfBtn);
    await waitFor(() => {
      expect(openPath).toHaveBeenCalledWith(PDF_FILE.path);
    });

    openPath.mockRejectedValueOnce(new Error("boom"));
    fireEvent.click(genericBtn);
    await waitFor(() => {
      expect(toastMocks.error).toHaveBeenCalledWith(
        "无法打开附件：archive.zip",
      );
    });
  });
});

describe("UserMessageCard and archive review cards with attachments", () => {
  it("renders attachment-only UserMessageCard without copy button and shows both image and file", async () => {
    mockLoadedImage();

    render(
      <I18nProvider initialLocale="zh">
        <AgentMessageCards
          entries={[
            {
              id: "u-1",
              kind: "user_message",
              item: {
                type: "user_message",
                text: "",
                attachments: [ISSUE_IMAGE, PDF_FILE],
              },
            },
          ]}
          sessionFileLinks={SESSION_LINKS}
        />
      </I18nProvider>,
    );

    expect(
      screen.queryByRole("button", { name: "复制用户消息" }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "放大查看图片 架构草图.png" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "打开附件 design.pdf" }),
    ).toBeInTheDocument();
  });

  it("renders file-only UserMessageCard and file-only ReviewCards without images", () => {
    const first = render(
      <I18nProvider initialLocale="zh">
        <AgentMessageCards
          entries={[
            {
              id: "u-file-only",
              kind: "user_message",
              item: {
                type: "user_message",
                text: "",
                attachments: [PDF_FILE],
              },
            },
          ]}
          sessionFileLinks={SESSION_LINKS}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("button", { name: "打开附件 design.pdf" }),
    ).toBeInTheDocument();
    first.unmount();

    render(
      <I18nProvider initialLocale="zh">
        <ReviewCards
          cards={[{ kind: "user", text: "", attachments: [PDF_FILE] }]}
          sessionFileLinks={SESSION_LINKS}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("button", { name: "打开附件 design.pdf" }),
    ).toBeInTheDocument();
  });

  it("renders archive ReviewCards with image lightbox and file chip", async () => {
    mockLoadedImage();

    expect(splitReviewCards("› hello\nworld\n› second\ndone")).toEqual([
      { kind: "user", text: "hello" },
      { kind: "assistant", text: "world" },
      { kind: "user", text: "second" },
      { kind: "assistant", text: "done" },
    ]);

    render(
      <I18nProvider initialLocale="zh">
        <ReviewCards
          cards={[
            { kind: "user", text: "", attachments: [ISSUE_IMAGE, PDF_FILE] },
          ]}
          sessionFileLinks={SESSION_LINKS}
        />
      </I18nProvider>,
    );

    const openBtn = await screen.findByRole("button", {
      name: "放大查看图片 架构草图.png",
    });
    expect(
      screen.getByRole("button", { name: "打开附件 design.pdf" }),
    ).toBeInTheDocument();

    fireEvent.click(openBtn);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("passes sessionFileLinks through AgentTuiArchiveMarkdownView for archive image preview", async () => {
    mockLoadedImage();
    commandMocks.readAgentSessionTerminal.mockResolvedValueOnce({
      snapshot: JSON.stringify({
        event: {
          type: "timeline",
          item: {
            type: "user_message",
            text: "",
            attachments: [ISSUE_IMAGE],
          },
        },
      }),
      isActive: false,
    });

    render(
      <I18nProvider initialLocale="zh">
        <AgentTuiArchiveMarkdownView
          projectId={7}
          sessionId={88}
          sessionFileLinks={SESSION_LINKS}
        />
      </I18nProvider>,
    );

    expect(
      await screen.findByRole("button", { name: "放大查看图片 架构草图.png" }),
    ).toBeInTheDocument();
  });

  it("passes sessionFileLinks through ReadyArchive TUI review cards and SessionWorkspacePane", async () => {
    mockLoadedImage();
    commandMocks.readAgentSessionTerminal.mockResolvedValueOnce({
      snapshot: `› [附件] diagram.png: ${ISSUE_IMAGE.path}\n\ndone`,
      isActive: false,
    });

    const first = render(
      <I18nProvider initialLocale="zh">
        <AgentTuiArchiveMarkdownView
          projectId={7}
          sessionId={88}
          sessionFileLinks={SESSION_LINKS}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("button", { name: "放大查看图片 diagram.png" }),
    ).toBeInTheDocument();
    first.unmount();

    clearSessionImagePreviewCacheForTests();
    mockLoadedImage();
    commandMocks.readAgentSessionTerminal.mockResolvedValueOnce({
      snapshot: JSON.stringify({
        event: {
          type: "timeline",
          item: {
            type: "user_message",
            text: "",
            attachments: [ISSUE_IMAGE],
          },
        },
      }),
      isActive: false,
    });
    render(
      <I18nProvider initialLocale="zh">
        <SessionWorkspacePane
          isCurrent
          projectId={7}
          workspace={{
            sessionId: 88,
            projectId: 7,
            issueId: 42,
            issueNumber: 641,
            agentType: "codex",
            sessionStatus: "closed",
            issueStatus: "completed",
            isTurnRunning: false,
            displayMode: "tui",
            logPath: "/data/app/session-logs/archive/project-7/a.log",
            runtimeLogPath: null,
            activeWorkspaceTab: "session",
            changeTab: null,
            fileTab: null,
            toolTabs: [],
            workspacePath: "/Users/dev/repo",
          }}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("button", { name: "放大查看图片 架构草图.png" }),
    ).toBeInTheDocument();
  });

  it("passes issueNumber through JsonSessionWorkspaceHost to AgentSessionView for issue attachment preview", async () => {
    mockLoadedImage();
    commandMocks.readAgentTimeline.mockResolvedValueOnce({
      items: [
        {
          item: {
            type: "user_message",
            text: "",
            attachments: [ISSUE_IMAGE],
          },
        },
      ],
      effort: null,
      model: null,
    });

    render(
      <I18nProvider initialLocale="zh">
        <JsonSessionWorkspaceHost
          completed
          isCurrent
          projectId={7}
          workspace={{
            sessionId: 889,
            projectId: 7,
            issueId: 42,
            issueNumber: 641,
            agentType: "codex",
            sessionStatus: "closed",
            issueStatus: "completed",
            isTurnRunning: false,
            displayMode: "json",
            logPath: "/data/app/session-logs/archive/project-7/a.jsonl",
            runtimeLogPath: null,
            activeWorkspaceTab: "session",
            changeTab: null,
            fileTab: null,
            toolTabs: [],
            workspacePath: "/Users/dev/repo",
          }}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      await screen.findByRole("button", { name: "放大查看图片 架构草图.png" }),
    ).toBeInTheDocument();
  });
});

describe("useSingleWindowSessionActions issueNumber propagation", () => {
  it("writes issueNumber into SessionWorkspaceEntry and invalidates memoized entry when issueNumber changes", () => {
    const firstSession = makeSessionListItem({ issueNumber: 641 });
    const tabState = {
      activeWorkspaceTab: "session" as const,
      changeTab: null,
      fileTab: null,
      openSubagentIds: [],
    };
    const baseProps = {
      selectedSession: firstSession,
      setAllSessions: vi.fn(),
      refreshSessions: vi.fn(async () => [firstSession]),
      setIsTransitionMenuOpen: vi.fn(),
      showCommandErrorAlert: vi.fn(),
      workspaceCacheVersion: 0,
      getWorkspaceTabState: () => tabState,
      terminalPanelStateBySessionId: {},
      browserTabsBySessionId: {},
      clearToolTabsForSession: vi.fn(),
      clearSubagentsForSession: vi.fn(),
    };

    const { result, rerender } = renderHook(
      ({ session }: { session: AgentSessionListItem }) => {
        const { messages } = useI18n();
        return useSingleWindowSessionActions({
          ...baseProps,
          messages,
          sessionsById: new Map([[session.sessionId, session]]),
        });
      },
      {
        initialProps: { session: firstSession },
        wrapper: ({ children }) => (
          <I18nProvider initialLocale="zh">{children}</I18nProvider>
        ),
      },
    );

    const initialEntry = result.current.sessionWorkspaces[0];
    expect(initialEntry?.issueNumber).toBe(641);

    rerender({ session: { ...firstSession } });
    expect(result.current.sessionWorkspaces[0]).toBe(initialEntry);

    rerender({ session: makeSessionListItem({ issueNumber: 999 }) });
    const updatedEntry = result.current.sessionWorkspaces[0];
    expect(updatedEntry).not.toBe(initialEntry);
    expect(updatedEntry?.issueNumber).toBe(999);
  });
});
