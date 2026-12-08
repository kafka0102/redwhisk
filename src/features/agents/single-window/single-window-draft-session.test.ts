import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  deleteAgentSession,
  saveAgentAttachment,
  sendAgentMessage,
  startStandaloneAgentSession,
} from "../agent-session-commands";
import { launchStandaloneDraftSession } from "./single-window-draft-session";

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    deleteAgentSession: vi.fn(),
    saveAgentAttachment: vi.fn(),
    sendAgentMessage: vi.fn(),
    startStandaloneAgentSession: vi.fn(),
  };
});

const startStandaloneMock = vi.mocked(startStandaloneAgentSession);
const saveAttachmentMock = vi.mocked(saveAgentAttachment);
const sendMessageMock = vi.mocked(sendAgentMessage);
const deleteSessionMock = vi.mocked(deleteAgentSession);

describe("launchStandaloneDraftSession", () => {
  beforeEach(() => {
    startStandaloneMock.mockReset();
    saveAttachmentMock.mockReset();
    sendMessageMock.mockReset();
    deleteSessionMock.mockReset();
    startStandaloneMock.mockResolvedValue({ sessionId: 901 });
    saveAttachmentMock.mockImplementation(
      async ({ sessionId, displayName }) => ({
        path: `/data/agent-attachments/${sessionId}/${displayName}`,
        displayName,
        kind: "image",
      }),
    );
    sendMessageMock.mockResolvedValue(undefined);
    deleteSessionMock.mockResolvedValue({ sessionId: 901 });
  });

  it("launches TUI session with initialPrompt without calling sendAgentMessage", async () => {
    const sessionId = await launchStandaloneDraftSession({
      projectId: 42,
      displayMode: "tui",
      baseInput: {
        projectId: 42,
        agentProfileId: 102,
        workspaceMode: "worktree",
        targetBranch: "main",
      },
      initialMessage: "Run TUI",
    });

    expect(sessionId).toBe(901);
    expect(startStandaloneMock).toHaveBeenCalledWith({
      projectId: 42,
      agentProfileId: 102,
      workspaceMode: "worktree",
      targetBranch: "main",
      initialPrompt: "Run TUI",
    });
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it("launches JSON session and delivers initial message", async () => {
    const sessionId = await launchStandaloneDraftSession({
      projectId: 42,
      displayMode: "json",
      baseInput: {
        projectId: 42,
        agentProfileId: 101,
        workspaceMode: "current_branch",
      },
      initialMessage: "Run JSON",
    });

    expect(sessionId).toBe(901);
    expect(sendMessageMock).toHaveBeenCalledWith({
      projectId: 42,
      sessionId: 901,
      message: "Run JSON",
    });
    expect(deleteSessionMock).not.toHaveBeenCalled();
  });

  it("rolls back orphan JSON session on send failure with deleteWorktree=false for current_branch and ignores cleanup rejection", async () => {
    sendMessageMock.mockRejectedValueOnce(new Error("send failed"));
    deleteSessionMock.mockRejectedValueOnce(new Error("cleanup failed"));

    await expect(
      launchStandaloneDraftSession({
        projectId: 42,
        displayMode: "json",
        baseInput: {
          projectId: 42,
          agentProfileId: 101,
          workspaceMode: "current_branch",
        },
        initialMessage: "Fail JSON",
      }),
    ).rejects.toThrow("send failed");

    expect(deleteSessionMock).toHaveBeenCalledWith({
      projectId: 42,
      sessionId: 901,
      deleteWorktree: false,
    });
  });

  it("rolls back orphan JSON session with deleteWorktree=true for worktree mode", async () => {
    sendMessageMock.mockRejectedValueOnce(new Error("worktree send failed"));

    await expect(
      launchStandaloneDraftSession({
        projectId: 42,
        displayMode: "json",
        baseInput: {
          projectId: 42,
          agentProfileId: 101,
          workspaceMode: "worktree",
          targetBranch: "main",
        },
        initialMessage: "Fail worktree JSON",
      }),
    ).rejects.toThrow("worktree send failed");

    expect(deleteSessionMock).toHaveBeenCalledWith({
      projectId: 42,
      sessionId: 901,
      deleteWorktree: true,
    });
  });

  it("calls onSendingInitialMessage after startStandaloneAgentSession and before sendAgentMessage in JSON mode only", async () => {
    const events: string[] = [];
    startStandaloneMock.mockImplementationOnce(async () => {
      events.push("start");
      return { sessionId: 902 };
    });
    sendMessageMock.mockImplementationOnce(async () => {
      events.push("send");
    });

    const sessionId = await launchStandaloneDraftSession({
      projectId: 42,
      displayMode: "json",
      baseInput: {
        projectId: 42,
        agentProfileId: 101,
        workspaceMode: "current_branch",
      },
      initialMessage: "Run JSON with hook",
      onSendingInitialMessage: () => {
        events.push("sending_callback");
      },
    });

    expect(sessionId).toBe(902);
    expect(events).toEqual(["start", "sending_callback", "send"]);

    const tuiCallback = vi.fn();
    await launchStandaloneDraftSession({
      projectId: 42,
      displayMode: "tui",
      baseInput: {
        projectId: 42,
        agentProfileId: 102,
        workspaceMode: "current_branch",
      },
      initialMessage: "Run TUI",
      onSendingInitialMessage: tuiCallback,
    });
    expect(tuiCallback).not.toHaveBeenCalled();

    const failedCallback = vi.fn();
    startStandaloneMock.mockRejectedValueOnce(new Error("create failed"));
    await expect(
      launchStandaloneDraftSession({
        projectId: 42,
        displayMode: "json",
        baseInput: {
          projectId: 42,
          agentProfileId: 101,
          workspaceMode: "current_branch",
        },
        initialMessage: "Fail before send",
        onSendingInitialMessage: failedCallback,
      }),
    ).rejects.toThrow("create failed");
    expect(failedCallback).not.toHaveBeenCalled();
  });

  it("saves attachments and forwards them to sendAgentMessage in JSON mode", async () => {
    const sessionId = await launchStandaloneDraftSession({
      projectId: 42,
      displayMode: "json",
      baseInput: {
        projectId: 42,
        agentProfileId: 101,
        workspaceMode: "current_branch",
      },
      initialMessage: "Check attachment",
      attachments: [{ sourcePath: "/tmp/shot.png", displayName: "shot.png" }],
    });

    expect(sessionId).toBe(901);
    expect(saveAttachmentMock).toHaveBeenCalledWith({
      projectId: 42,
      sessionId: 901,
      sourcePath: "/tmp/shot.png",
      displayName: "shot.png",
    });
    expect(sendMessageMock).toHaveBeenCalledWith({
      projectId: 42,
      sessionId: 901,
      message: "Check attachment",
      attachments: [
        {
          path: "/data/agent-attachments/901/shot.png",
          displayName: "shot.png",
          kind: "image",
        },
      ],
    });
  });

  it("rolls back orphan JSON session when saveAgentAttachment fails", async () => {
    saveAttachmentMock.mockRejectedValueOnce(new Error("disk full"));

    await expect(
      launchStandaloneDraftSession({
        projectId: 42,
        displayMode: "json",
        baseInput: {
          projectId: 42,
          agentProfileId: 101,
          workspaceMode: "worktree",
          targetBranch: "main",
        },
        initialMessage: "Check attachment",
        attachments: [{ sourcePath: "/tmp/shot.png", displayName: "shot.png" }],
      }),
    ).rejects.toThrow("disk full");

    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(deleteSessionMock).toHaveBeenCalledWith({
      projectId: 42,
      sessionId: 901,
      deleteWorktree: true,
    });
  });

  it("passes initialAttachments in TUI mode when attachments are provided and omits when empty", async () => {
    await launchStandaloneDraftSession({
      projectId: 42,
      displayMode: "tui",
      baseInput: {
        projectId: 42,
        agentProfileId: 102,
        workspaceMode: "current_branch",
      },
      initialMessage: "Inspect",
      attachments: [{ sourcePath: "/tmp/spec.pdf", displayName: "spec.pdf" }],
    });

    expect(startStandaloneMock).toHaveBeenLastCalledWith({
      projectId: 42,
      agentProfileId: 102,
      workspaceMode: "current_branch",
      initialPrompt: "Inspect",
      initialAttachments: [
        { sourcePath: "/tmp/spec.pdf", displayName: "spec.pdf" },
      ],
    });

    await launchStandaloneDraftSession({
      projectId: 42,
      displayMode: "tui",
      baseInput: {
        projectId: 42,
        agentProfileId: 102,
        workspaceMode: "current_branch",
      },
      initialMessage: "No attachments",
      attachments: [],
    });

    const lastCall =
      startStandaloneMock.mock.calls[
        startStandaloneMock.mock.calls.length - 1
      ]?.[0];
    expect(lastCall).toEqual({
      projectId: 42,
      agentProfileId: 102,
      workspaceMode: "current_branch",
      initialPrompt: "No attachments",
    });
    expect("initialAttachments" in (lastCall ?? {})).toBe(false);

    await launchStandaloneDraftSession({
      projectId: 42,
      displayMode: "tui",
      baseInput: {
        projectId: 42,
        agentProfileId: 102,
        workspaceMode: "current_branch",
        initialAttachments: [
          { sourcePath: "/tmp/pre.png", displayName: "pre.png" },
        ],
      },
      initialMessage: "From baseInput",
    });

    expect(startStandaloneMock).toHaveBeenLastCalledWith({
      projectId: 42,
      agentProfileId: 102,
      workspaceMode: "current_branch",
      initialPrompt: "From baseInput",
      initialAttachments: [
        { sourcePath: "/tmp/pre.png", displayName: "pre.png" },
      ],
    });
  });
});
