import { beforeEach, describe, expect, it, vi } from "vitest";

import { invokeCommand } from "./command-client";
import { playNativeNotificationSound } from "./notification-sound-commands";

vi.mock("./command-client", () => ({
  invokeCommand: vi.fn(),
}));

const invokeCommandMock = vi.mocked(invokeCommand);

describe("playNativeNotificationSound", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
  });

  it("invokes play_notification_sound with normal urgency", async () => {
    invokeCommandMock.mockResolvedValue({
      played: true,
      backend: "macos_ns_sound",
    });

    const result = await playNativeNotificationSound("normal");

    expect(invokeCommandMock).toHaveBeenCalledWith("play_notification_sound", {
      input: { urgency: "normal" },
    });
    expect(result).toEqual({
      played: true,
      backend: "macos_ns_sound",
    });
  });

  it("invokes play_notification_sound with urgent urgency", async () => {
    invokeCommandMock.mockResolvedValue({
      played: true,
      backend: "macos_system_sound",
    });

    const result = await playNativeNotificationSound("urgent");

    expect(invokeCommandMock).toHaveBeenCalledWith("play_notification_sound", {
      input: { urgency: "urgent" },
    });
    expect(result).toEqual({
      played: true,
      backend: "macos_system_sound",
    });
  });

  it("returns unsupported payload on non-macOS backends", async () => {
    invokeCommandMock.mockResolvedValue({
      played: false,
      backend: "unsupported",
    });

    await expect(playNativeNotificationSound("normal")).resolves.toEqual({
      played: false,
      backend: "unsupported",
    });
  });

  it("propagates command errors to callers", async () => {
    invokeCommandMock.mockRejectedValue(new Error("sound failed"));

    await expect(playNativeNotificationSound("urgent")).rejects.toThrow(
      "sound failed",
    );
  });
});
