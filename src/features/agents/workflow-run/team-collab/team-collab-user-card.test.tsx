import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { UserProfileChangedEvent } from "../../../../shared/commands/user-profile-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import type { Locale } from "../../../../shared/i18n/i18n-constants";
import {
  publishUserProfile,
  resetUserProfileAvatarStoreForTests,
} from "../../../../shared/user-profile/use-user-profile-avatar";
import { readSessionImagePreview } from "../../../../shared/workspace/workspace-commands";
import type { SessionFileLinks } from "../../message-stream/session-file-links";
import { clearSessionImagePreviewCacheForTests } from "../../message-stream/use-session-image-preview";
import type { TeamCollabConversationUserTurn } from "./team-collab-types";
import {
  TeamCollabUserCard,
  type TeamCollabUserCardProps,
} from "./team-collab-user-card";

const mockState = vi.hoisted(() => ({
  listeners: new Map<
    string,
    Set<(event: { payload: UserProfileChangedEvent }) => void>
  >(),
  getUserProfileMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn((path: string) => `asset://${path}`),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (
      name: string,
      cb: (event: { payload: UserProfileChangedEvent }) => void,
    ) => {
      const set = mockState.listeners.get(name) ?? new Set();
      set.add(cb);
      mockState.listeners.set(name, set);
      return Promise.resolve(() => {
        set.delete(cb);
      });
    },
  ),
}));

vi.mock("../../../../shared/commands/user-profile-commands", () => ({
  USER_PROFILE_CHANGED_EVENT: "user-profile-changed",
  getUserProfile: (...args: unknown[]) => mockState.getUserProfileMock(...args),
  updateUserProfile: vi.fn(),
}));

vi.mock("../../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFile: vi.fn().mockResolvedValue({
    exists: true,
    isFile: true,
  }),
  statProjectWorktreeFiles: vi.fn(
    async ({ filePaths }: { filePaths: string[] }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: true })),
    }),
  ),
  readSessionImagePreview: vi.fn(),
  readProjectWorktreeFile: vi.fn().mockRejectedValue(new Error("none")),
}));

vi.mock("../../../../shared/commands/copy-text-to-clipboard", () => ({
  copyTextToClipboard: vi.fn(async () => true),
}));

vi.mock("../../../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const readSessionImagePreviewMock = vi.mocked(readSessionImagePreview);
const { copyTextToClipboard } =
  await import("../../../../shared/commands/copy-text-to-clipboard");
const copyTextMock = vi.mocked(copyTextToClipboard);

function makeTurn(
  overrides: Partial<TeamCollabConversationUserTurn> = {},
): TeamCollabConversationUserTurn {
  return {
    role: "user",
    id: "turn-u-1",
    text: "请先检查边界条件。",
    timestamp: 1_700_000_000_000,
    isInitialIssuePrompt: false,
    isRework: false,
    receiptStatus: "none",
    ...overrides,
  };
}

function renderCard(props: TeamCollabUserCardProps, locale: Locale = "zh") {
  return render(
    <I18nProvider fixedLocale={locale}>
      <TeamCollabUserCard {...props} />
    </I18nProvider>,
  );
}

beforeEach(() => {
  mockState.listeners.clear();
  mockState.getUserProfileMock.mockReset();
  mockState.getUserProfileMock.mockResolvedValue({
    name: null,
    avatarPath: null,
  });
  readSessionImagePreviewMock.mockReset();
  copyTextMock.mockReset().mockResolvedValue(true);
  resetUserProfileAvatarStoreForTests();
  clearSessionImagePreviewCacheForTests();
});

afterEach(() => {
  resetUserProfileAvatarStoreForTests();
  clearSessionImagePreviewCacheForTests();
});

describe("TeamCollabUserCard", () => {
  it("展示用户档案名称与头像、onError 回退默认头像，且空档案回退 steerAuthorSelf 与 default_user_profile.png", async () => {
    mockState.getUserProfileMock.mockResolvedValue({
      name: "Alice",
      avatarPath: "/tmp/alice.png",
    });

    const { container, unmount } = renderCard({ turn: makeTurn() });

    await waitFor(() => {
      expect(screen.getByText("Alice")).toBeInTheDocument();
      expect(container.querySelector(".tf-avatar--user img")).toHaveAttribute(
        "src",
        "asset:///tmp/alice.png",
      );
    });

    // 头像加载失败回退 default_user_profile.png
    const img = container.querySelector(
      ".tf-avatar--user img",
    ) as HTMLImageElement;
    fireEvent.error(img);
    expect(img).toHaveAttribute(
      "src",
      expect.stringContaining("default_user_profile.png"),
    );

    // 新档案广播到来时恢复为新头像
    act(() => {
      publishUserProfile({ name: "Bob", avatarPath: "/tmp/bob.png" });
    });
    expect(screen.getByText("Bob")).toBeInTheDocument();
    expect(img).toHaveAttribute("src", "asset:///tmp/bob.png");

    // 档案为空时回退 steerAuthorSelf 与 default_user_profile.png
    act(() => {
      publishUserProfile({ name: "  ", avatarPath: null });
    });
    expect(screen.getByText("你")).toBeInTheDocument();
    expect(img).toHaveAttribute(
      "src",
      expect.stringContaining("default_user_profile.png"),
    );
    fireEvent.error(img);
    expect(img).toHaveAttribute(
      "src",
      expect.stringContaining("default_user_profile.png"),
    );
    unmount();

    renderCard({ turn: makeTurn() }, "en");
    expect(screen.getByText("You")).toBeInTheDocument();
  });

  it("支持返工徽标、时间门控、复制文本与发送中/失败回执，绝不渲染 .tf-steer-tag 与 .tf-receipt--delivered", async () => {
    const user = userEvent.setup();
    const { container, rerender, unmount } = renderCard({
      turn: makeTurn({
        text: "Issue #42: 修复边界",
        isRework: true,
        timestamp: 1_700_000_000_000,
        receiptStatus: "delivering",
      }),
    });

    expect(screen.getByText("人工退回重跑")).toBeInTheDocument();
    expect(container.querySelector(".tf-time")).not.toBeNull();
    expect(container.querySelector(".tf-steer-tag")).toBeNull();
    expect(container.querySelector(".tf-receipt--delivered")).toBeNull();
    expect(
      container.querySelector(".tf-receipt--delivering"),
    ).toHaveTextContent("正在发送…");

    await user.click(screen.getByRole("button", { name: "复制用户消息" }));
    expect(copyTextMock).toHaveBeenCalledWith("Issue #42: 修复边界");

    // failed 带自定义错误与回退默认错误；timestamp: null 隐藏时间；英文 locale
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabUserCard
          turn={makeTurn({
            isRework: false,
            timestamp: null,
            receiptStatus: "failed",
            errorMessage: "连接超时",
          })}
        />
      </I18nProvider>,
    );
    expect(screen.queryByText("人工退回重跑")).toBeNull();
    expect(container.querySelector(".tf-time")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("连接超时");
    unmount();

    const { container: enContainer } = renderCard(
      {
        turn: makeTurn({
          isRework: true,
          timestamp: 0,
          receiptStatus: "failed",
          errorMessage: "  ",
        }),
      },
      "en",
    );
    expect(screen.getByText("Returned for rework")).toBeInTheDocument();
    expect(enContainer.querySelector(".tf-time")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Failed to send");
  });

  it("合并去重文本与乐观图片附件并支持灯箱预览，非图片乐观附件渲染芯片且已写入正文时不重复", async () => {
    const user = userEvent.setup();
    readSessionImagePreviewMock.mockResolvedValue({
      mimeType: "image/png",
      bytesBase64: "iVBORw0KGgo=",
      width: 100,
      height: 80,
      displayName: "shot.png",
      resolvedPath: "/data/app/agent-attachments/501/shot.png",
      sizeBytes: 128,
    });

    const sessionFileLinks: SessionFileLinks = {
      projectId: 1,
      sessionId: 501,
      workspacePath: "/repo",
      homePath: null,
      openFilePath: vi.fn(),
    };

    const { container, rerender } = renderCard({
      sessionFileLinks,
      turn: makeTurn({
        text: "请看截图\n[附件] shot.png: /data/app/agent-attachments/501/shot.png\n[附件] readme.txt: /data/app/agent-attachments/501/readme.txt",
        attachments: [
          {
            path: "/data/app/agent-attachments/501/shot.png",
            displayName: "shot.png",
            kind: "image",
          },
          {
            path: "/data/app/agent-attachments/501/opt.png",
            displayName: "opt.png",
            kind: "image",
          },
          {
            path: "/data/app/agent-attachments/501/readme.txt",
            displayName: "readme.txt",
            kind: "text",
          },
          {
            path: "/data/app/agent-attachments/501/spec.pdf",
            displayName: "spec.pdf",
            kind: "pdf",
          },
        ],
      }),
    });

    await waitFor(() => {
      expect(
        container.querySelectorAll(".agents-message__user-thumb-btn"),
      ).toHaveLength(2);
    });
    expect(readSessionImagePreviewMock).toHaveBeenCalledTimes(2);
    expect(container.querySelectorAll(".tf-artifact-chip")).toHaveLength(1);
    expect(container.querySelector(".tf-artifact-chip")).toHaveTextContent(
      "spec.pdf",
    );

    // 未传 onOpenImageLightbox 时内置灯箱打开与关闭
    const thumbBtns = container.querySelectorAll(
      ".agents-message__user-thumb-btn",
    );
    await user.click(thumbBtns[0]);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "关闭图片预览" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    // 传入 onOpenImageLightbox 时交由外部接管，不重复渲染内部灯箱
    const onOpenImageLightbox = vi.fn();
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabUserCard
          sessionFileLinks={sessionFileLinks}
          turn={makeTurn({
            text: "请看截图\n[附件] shot.png: /data/app/agent-attachments/501/shot.png",
          })}
          onOpenImageLightbox={onOpenImageLightbox}
        />
      </I18nProvider>,
    );
    await user.click(
      container.querySelector(".agents-message__user-thumb-btn")!,
    );
    expect(onOpenImageLightbox).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
