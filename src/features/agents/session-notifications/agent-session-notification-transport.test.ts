import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isPermissionGranted,
  removeActive,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";

import { toast } from "../../../shared/toast";
import { agentSessionNotificationTransport } from "./agent-session-notification-transport";

vi.mock("../../../shared/toast", () => ({
  toast: {
    dismiss: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: vi.fn(),
  removeActive: vi.fn(),
  requestPermission: vi.fn(),
  sendNotification: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: vi.fn().mockResolvedValue(false),
    requestUserAttention: vi.fn().mockResolvedValue(undefined),
  }),
  UserAttentionType: {
    Critical: "critical",
    Informational: "informational",
  },
}));

const isPermissionGrantedMock = vi.mocked(isPermissionGranted);
const removeActiveMock = vi.mocked(removeActive);
const requestPermissionMock = vi.mocked(requestPermission);
const sendNotificationMock = vi.mocked(sendNotification);
const toastDismissMock = vi.mocked(toast.dismiss);
const toastInfoMock = vi.mocked(toast.info);
const toastWarningMock = vi.mocked(toast.warning);

describe("agentSessionNotificationTransport", () => {
  let consoleInfoSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    consoleInfoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    isPermissionGrantedMock.mockReset();
    removeActiveMock.mockReset();
    requestPermissionMock.mockReset();
    sendNotificationMock.mockReset();
    toastDismissMock.mockReset();
    toastInfoMock.mockReset();
    toastWarningMock.mockReset();
    isPermissionGrantedMock.mockResolvedValue(true);
    removeActiveMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    consoleInfoSpy.mockRestore();
    vi.useRealTimers();
  });

  it("sends large notification content and removes it after the configured duration", async () => {
    await agentSessionNotificationTransport.sendSystemNotification({
      body: "Session finished.\n\nSummary\nImplemented monitor.\n\nRecent messages\nAgent: Done.",
      durationMs: 300_000,
      key: "agent-session-status:8:closed",
      level: "normal",
      title: "RedWhisk session completed",
    });

    expect(sendNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        body: "Session finished.",
        id: expect.any(Number),
        largeBody: expect.stringContaining("Recent messages"),
        title: "RedWhisk session completed",
      }),
    );

    const notificationOptions = sendNotificationMock.mock.calls[0][0];
    if (typeof notificationOptions === "string") {
      throw new Error("Expected object notification options.");
    }
    const notificationId = notificationOptions.id;

    await vi.advanceTimersByTimeAsync(300_000);

    expect(removeActiveMock).toHaveBeenCalledWith([{ id: notificationId }]);
    expect(consoleInfoSpy).not.toHaveBeenCalled();
  });

  it("requests permission before sending a system notification", async () => {
    isPermissionGrantedMock.mockResolvedValue(false);
    requestPermissionMock.mockResolvedValue("granted");

    await agentSessionNotificationTransport.sendSystemNotification({
      body: "Needs approval",
      key: "agent-session:1:epoch:1",
      level: "urgent",
      title: "RedWhisk needs your input",
    });

    expect(requestPermissionMock).toHaveBeenCalledTimes(1);
    expect(sendNotificationMock).toHaveBeenCalled();
    expect(consoleInfoSpy).not.toHaveBeenCalled();
  });

  it("skips sending system notification when permission request is denied without logging console.info", async () => {
    isPermissionGrantedMock.mockResolvedValue(false);
    requestPermissionMock.mockResolvedValue("denied");

    await agentSessionNotificationTransport.sendSystemNotification({
      body: "Needs approval",
      key: "agent-session:1:epoch:2",
      level: "urgent",
      title: "RedWhisk needs your input",
    });

    expect(requestPermissionMock).toHaveBeenCalledTimes(1);
    expect(sendNotificationMock).not.toHaveBeenCalled();
    expect(consoleInfoSpy).not.toHaveBeenCalled();
  });

  it("应用内紧急通知忽略系统通知 5 分钟 durationMs、启用关闭按钮并使用 toastId", () => {
    agentSessionNotificationTransport.showInAppNotification({
      body: "运行 #13 需要人工介入或确认。",
      durationMs: 300_000,
      key: "workflow-run:13:waiting_approval",
      level: "urgent",
      title: "RedWhisk 工作流等待确认",
      toastId: "workflow-run:13",
    });

    expect(toastWarningMock).toHaveBeenCalledWith(
      "运行 #13 需要人工介入或确认。",
      {
        closeButton: true,
        id: "workflow-run:13",
      },
    );
    expect(toastInfoMock).not.toHaveBeenCalled();
    expect(consoleInfoSpy).not.toHaveBeenCalled();
  });

  it("应用内普通通知缺省 toastId 时回落 key 并启用关闭按钮", () => {
    agentSessionNotificationTransport.showInAppNotification({
      body: "运行 #14 已完成，等待验收。",
      durationMs: 300_000,
      key: "workflow-run:14:completed",
      level: "normal",
      title: "RedWhisk 工作流已完成",
    });

    expect(toastInfoMock).toHaveBeenCalledWith("运行 #14 已完成，等待验收。", {
      closeButton: true,
      id: "workflow-run:14:completed",
    });
    expect(toastWarningMock).not.toHaveBeenCalled();
    expect(consoleInfoSpy).not.toHaveBeenCalled();
  });

  it("dismissInAppNotification 调用 toast.dismiss 关闭指定 toastId", () => {
    agentSessionNotificationTransport.dismissInAppNotification(
      "workflow-run:13",
    );

    expect(toastDismissMock).toHaveBeenCalledWith("workflow-run:13");
    expect(consoleInfoSpy).not.toHaveBeenCalled();
  });
});
