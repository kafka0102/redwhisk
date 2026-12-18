import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { open } from "@tauri-apps/plugin-dialog";

import { I18nProvider } from "../../shared/i18n/i18n";
import {
  USER_PROFILE_CHANGED_EVENT,
  getUserProfile,
  updateUserProfile,
  type UserProfileChangedEvent,
  type UserProfileRecord,
} from "../../shared/commands/user-profile-commands";
import {
  resetUserProfileAvatarStoreForTests,
  useUserProfile,
  useUserProfileAvatar,
} from "../../shared/user-profile/use-user-profile-avatar";
import { UserProfilePanel } from "./user-profile-panel";

const eventMocks = vi.hoisted(() => ({
  listeners: new Map<
    string,
    Set<(event: { payload: UserProfileChangedEvent }) => void>
  >(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (
      eventName: string,
      handler: (event: { payload: UserProfileChangedEvent }) => void,
    ) => {
      const set =
        eventMocks.listeners.get(eventName) ??
        new Set<(event: { payload: UserProfileChangedEvent }) => void>();
      set.add(handler);
      eventMocks.listeners.set(eventName, set);
      return Promise.resolve(() => {
        set.delete(handler);
      });
    },
  ),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (filePath: string) => `asset://${filePath}`,
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

vi.mock("../../shared/commands/user-profile-commands", () => ({
  USER_PROFILE_CHANGED_EVENT: "user-profile-changed",
  getUserProfile: vi.fn(),
  updateUserProfile: vi.fn(),
}));

const openDialogMock = vi.mocked(open);
const getUserProfileMock = vi.mocked(getUserProfile);
const updateUserProfileMock = vi.mocked(updateUserProfile);

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function emitUserProfileChanged(payload: unknown): void {
  const handlers = eventMocks.listeners.get(USER_PROFILE_CHANGED_EVENT);
  if (!handlers) {
    return;
  }
  for (const handler of Array.from(handlers)) {
    handler({ payload: payload as UserProfileChangedEvent });
  }
}

function SharedAvatarProbe() {
  const avatarPath = useUserProfileAvatar();
  return <span data-testid="shared-avatar-probe">{avatarPath ?? "none"}</span>;
}

function SharedProfileProbe() {
  const profile = useUserProfile();
  return (
    <span data-testid="shared-profile-probe">
      {`${profile.name ?? "none"}|${profile.avatarPath ?? "none"}`}
    </span>
  );
}

function renderPanelWithSharedProbe() {
  return render(
    <I18nProvider fixedLocale="zh">
      <UserProfilePanel />
      <SharedAvatarProbe />
    </I18nProvider>,
  );
}

describe("UserProfilePanel", () => {
  beforeEach(() => {
    vi.useRealTimers();
    resetUserProfileAvatarStoreForTests();
    eventMocks.listeners.clear();
    openDialogMock.mockReset();
    getUserProfileMock.mockReset();
    updateUserProfileMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    resetUserProfileAvatarStoreForTests();
  });

  it("uploads avatar via updateUserProfile and immediately syncs shared avatar store consumer", async () => {
    const user = userEvent.setup();
    getUserProfileMock.mockResolvedValue({
      id: 1,
      name: "Alice",
      avatarPath: "/Users/alice/avatars/profile-1-1.png",
    });
    openDialogMock.mockResolvedValueOnce("/tmp/next-avatar.png");
    updateUserProfileMock.mockResolvedValueOnce({
      id: 1,
      name: "Alice",
      avatarPath: "/Users/alice/avatars/profile-2-2.png",
    });

    renderPanelWithSharedProbe();

    await waitFor(() => {
      expect(screen.getByTestId("shared-avatar-probe")).toHaveTextContent(
        "/Users/alice/avatars/profile-1-1.png",
      );
    });

    await user.click(screen.getByRole("button", { name: "选择头像" }));

    expect(updateUserProfileMock).toHaveBeenCalledWith({
      avatarSourcePath: "/tmp/next-avatar.png",
    });
    await waitFor(() => {
      expect(screen.getByTestId("shared-avatar-probe")).toHaveTextContent(
        "/Users/alice/avatars/profile-2-2.png",
      );
    });

    const avatarImg = screen
      .getByRole("button", { name: "选择头像" })
      .querySelector("img");
    expect(avatarImg).toHaveAttribute(
      "src",
      "asset:///Users/alice/avatars/profile-2-2.png",
    );
  });

  it("publishes avatar returned from debounced name save to shared store", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    getUserProfileMock.mockResolvedValue({
      id: 1,
      name: "",
      avatarPath: null,
    });
    updateUserProfileMock.mockResolvedValueOnce({
      id: 1,
      name: "RedWhisk",
      avatarPath: "/Users/alice/avatars/profile-from-save.png",
    });

    renderPanelWithSharedProbe();

    await waitFor(() => {
      expect(screen.getByTestId("shared-avatar-probe")).toHaveTextContent(
        "none",
      );
    });

    const input = screen.getByRole("textbox", { name: "用户名" });
    await user.type(input, "RedWhisk");
    await vi.advanceTimersByTimeAsync(300);

    await waitFor(() => {
      expect(updateUserProfileMock).toHaveBeenCalledWith({ name: "RedWhisk" });
    });
    expect(screen.getByTestId("shared-avatar-probe")).toHaveTextContent(
      "/Users/alice/avatars/profile-from-save.png",
    );
  });

  it("updates name and avatar when cross-window user-profile-changed arrives and ignores stale initial load", async () => {
    let resolveInitial!: (value: UserProfileRecord) => void;
    getUserProfileMock.mockImplementationOnce(
      () =>
        new Promise<UserProfileRecord>((res) => {
          resolveInitial = res;
        }),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <UserProfilePanel />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(eventMocks.listeners.get(USER_PROFILE_CHANGED_EVENT)?.size).toBe(
        1,
      );
    });

    act(() => {
      emitUserProfileChanged({
        profileId: 1,
        name: "Bob",
        avatarPath: "/Users/bob/avatars/profile-9-1.webp",
      });
    });

    expect(screen.getByRole("textbox", { name: "用户名" })).toHaveValue("Bob");
    const avatarImg = screen
      .getByRole("button", { name: "选择头像" })
      .querySelector("img");
    expect(avatarImg).toHaveAttribute(
      "src",
      "asset:///Users/bob/avatars/profile-9-1.webp",
    );

    await act(async () => {
      resolveInitial({
        id: 1,
        name: "StaleName",
        avatarPath: "/Users/stale/avatars/profile-1-1.png",
      });
      await Promise.resolve();
    });

    expect(screen.getByRole("textbox", { name: "用户名" })).toHaveValue("Bob");
    expect(avatarImg).toHaveAttribute(
      "src",
      "asset:///Users/bob/avatars/profile-9-1.webp",
    );
  });

  it("falls back to defaultUserProfile on img error and recovers when a new avatarPath arrives", async () => {
    getUserProfileMock.mockResolvedValue({
      id: 1,
      name: "Alice",
      avatarPath: "/Users/alice/avatars/profile-broken.png",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <UserProfilePanel />
      </I18nProvider>,
    );

    const avatarImg = screen
      .getByRole("button", { name: "选择头像" })
      .querySelector("img");
    if (!avatarImg) {
      throw new Error("头像 img 未渲染");
    }

    await waitFor(() => {
      expect(avatarImg).toHaveAttribute(
        "src",
        "asset:///Users/alice/avatars/profile-broken.png",
      );
    });

    fireEvent.error(avatarImg);
    expect(avatarImg).toHaveAttribute(
      "src",
      expect.stringContaining("default_user_profile.png"),
    );

    // 默认头像时若触发 error，不应破坏当前回退展示
    fireEvent.error(avatarImg);
    expect(avatarImg).toHaveAttribute(
      "src",
      expect.stringContaining("default_user_profile.png"),
    );

    // 收到新的跨窗事件后自动清除失败状态并恢复新头像
    act(() => {
      emitUserProfileChanged({
        profileId: 1,
        name: "Alice",
        avatarPath: "/Users/alice/avatars/profile-fixed.png",
      });
    });

    expect(avatarImg).toHaveAttribute(
      "src",
      "asset:///Users/alice/avatars/profile-fixed.png",
    );
  });

  it("ignores cancelled avatar dialog, surfaces command errors via AlertDialog, and skips stale unmount callbacks", async () => {
    const user = userEvent.setup();
    getUserProfileMock.mockResolvedValueOnce({
      id: 1,
      name: "Alice",
      avatarPath: null,
    });
    openDialogMock.mockResolvedValueOnce(null);

    const firstPanel = render(
      <I18nProvider fixedLocale="zh">
        <UserProfilePanel />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "选择头像" }));
    expect(updateUserProfileMock).not.toHaveBeenCalled();

    openDialogMock.mockResolvedValueOnce("/tmp/bad.gif");
    updateUserProfileMock.mockRejectedValueOnce({
      code: "USER_PROFILE_VALIDATION_FAILED",
      message: "invalid",
      reason: "avatarFormatInvalid",
    });
    await user.click(screen.getByRole("button", { name: "选择头像" }));
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "头像必须是 PNG、JPG 或 WebP 图片。",
    );
    await user.click(screen.getByRole("button", { name: "知道了" }));
    firstPanel.unmount();

    // 卸载时未决的 getUserProfile 不会触发错误或告警
    const pendingReject = Promise.reject(new Error("late failure"));
    getUserProfileMock.mockReturnValueOnce(pendingReject);
    const { unmount } = render(
      <I18nProvider fixedLocale="zh">
        <UserProfilePanel />
      </I18nProvider>,
    );
    unmount();
    await act(async () => {
      await pendingReject.catch(() => undefined);
    });

    // 卸载时未决的 getUserProfile resolve 也不会抛错，且待发防抖定时器在卸载时被清除
    updateUserProfileMock.mockClear();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const timerUser = userEvent.setup({
      advanceTimers: vi.advanceTimersByTime,
    });
    const pendingResolve = createDeferred<UserProfileRecord>();
    getUserProfileMock.mockReturnValueOnce(pendingResolve.promise);
    const unmountPanel = render(
      <I18nProvider fixedLocale="zh">
        <UserProfilePanel />
      </I18nProvider>,
    );
    const unmountInput = screen.getByRole("textbox", { name: "用户名" });
    await timerUser.type(unmountInput, "Draft");
    unmountPanel.unmount();
    await act(async () => {
      pendingResolve.resolve({ id: 1, name: "Late", avatarPath: null });
      await Promise.resolve();
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(updateUserProfileMock).not.toHaveBeenCalled();

    // 初始加载失败（未卸载）通过 AlertDialog 展示错误
    vi.useRealTimers();
    getUserProfileMock.mockRejectedValueOnce(new Error("load failed"));
    render(
      <I18nProvider fixedLocale="zh">
        <UserProfilePanel />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
  });

  it("protects pure debounce window without in-flight save, concurrent saveName ordering, and saveName failure recovery", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    getUserProfileMock.mockResolvedValue({
      id: 1,
      name: "Init",
      avatarPath: "/Users/alice/avatars/profile-init.png",
    });

    const avatarWhileDebouncing = createDeferred<UserProfileRecord>();
    const saveFirst = createDeferred<UserProfileRecord>();
    const saveSecond = createDeferred<UserProfileRecord>();
    updateUserProfileMock
      .mockReturnValueOnce(avatarWhileDebouncing.promise)
      .mockReturnValueOnce(saveFirst.promise)
      .mockReturnValueOnce(saveSecond.promise)
      .mockRejectedValueOnce(new Error("save failed"));
    openDialogMock.mockResolvedValueOnce("/tmp/debounce-avatar.png");

    renderPanelWithSharedProbe();

    const input = screen.getByRole("textbox", { name: "用户名" });
    const avatarImg = screen
      .getByRole("button", { name: "选择头像" })
      .querySelector("img");
    if (!avatarImg) {
      throw new Error("头像 img 未渲染");
    }

    await waitFor(() => {
      expect(input).toHaveValue("Init");
    });

    // 1. 仅存在待发送防抖定时器、无任何在途 saveName 时，外部事件与选头像不得覆盖正在输入的姓名
    await user.clear(input);
    await user.type(input, "Typing");
    act(() => {
      emitUserProfileChanged({
        profileId: 1,
        name: "ExternalBeforeSave",
        avatarPath: "/Users/alice/avatars/profile-ext.png",
      });
    });
    expect(input).toHaveValue("Typing");

    await user.click(screen.getByRole("button", { name: "选择头像" }));
    await act(async () => {
      avatarWhileDebouncing.resolve({
        id: 1,
        name: "Init",
        avatarPath: "/Users/alice/avatars/profile-avatar-1.png",
      });
      await Promise.resolve();
    });
    expect(input).toHaveValue("Typing");

    // 2. 两次 saveName 并发：先发出的旧保存先返回旧头像，不能阻止后发出的最新保存更新为最新头像
    await vi.advanceTimersByTimeAsync(300);
    expect(updateUserProfileMock).toHaveBeenNthCalledWith(2, {
      name: "Typing",
    });

    await user.type(input, "2");
    await vi.advanceTimersByTimeAsync(300);
    expect(updateUserProfileMock).toHaveBeenNthCalledWith(3, {
      name: "Typing2",
    });

    await act(async () => {
      saveFirst.resolve({
        id: 1,
        name: "Typing",
        avatarPath: "/Users/alice/avatars/profile-stale-first.png",
      });
      await Promise.resolve();
    });
    expect(avatarImg).toHaveAttribute(
      "src",
      "asset:///Users/alice/avatars/profile-avatar-1.png",
    );

    await act(async () => {
      saveSecond.resolve({
        id: 1,
        name: "Typing2",
        avatarPath: "/Users/alice/avatars/profile-latest-second.png",
      });
      await Promise.resolve();
    });
    expect(avatarImg).toHaveAttribute(
      "src",
      "asset:///Users/alice/avatars/profile-latest-second.png",
    );
    expect(screen.getByTestId("shared-avatar-probe")).toHaveTextContent(
      "/Users/alice/avatars/profile-latest-second.png",
    );

    // 3. saveName 失败时弹出错误提示并在 finally 释放姓名保护，后续跨窗事件恢复同步
    await user.type(input, "3");
    await vi.advanceTimersByTimeAsync(300);
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: "知道了" }));

    act(() => {
      emitUserProfileChanged({
        profileId: 1,
        name: "Recovered",
        avatarPath: "/Users/alice/avatars/profile-recovered.png",
      });
    });
    expect(input).toHaveValue("Recovered");
  });

  it("prevents early saveName during pending handleAvatarSelect and slow handleAvatarSelect from overwriting newer state", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    getUserProfileMock.mockResolvedValue({
      id: 1,
      name: "Alice",
      avatarPath: "/Users/alice/avatars/profile-init.png",
    });

    const slowSelect1 = createDeferred<UserProfileRecord>();
    const fastSaveDuringSelect1 = createDeferred<UserProfileRecord>();
    const slowSelect2 = createDeferred<UserProfileRecord>();
    updateUserProfileMock
      .mockReturnValueOnce(slowSelect1.promise)
      .mockReturnValueOnce(fastSaveDuringSelect1.promise)
      .mockReturnValueOnce(slowSelect2.promise);
    openDialogMock
      .mockResolvedValueOnce("/tmp/first-select.png")
      .mockResolvedValueOnce("/tmp/second-select.png");

    renderPanelWithSharedProbe();

    const input = screen.getByRole("textbox", { name: "用户名" });
    const avatarImg = screen
      .getByRole("button", { name: "选择头像" })
      .querySelector("img");
    if (!avatarImg) {
      throw new Error("头像 img 未渲染");
    }

    await waitFor(() => {
      expect(input).toHaveValue("Alice");
    });

    // 1. handleAvatarSelect 上传期间，用户改名并先完成 saveName（saveName 返回旧头像）：
    //    不得用旧头像破坏在途选图，且慢返回的 handleAvatarSelect 不得用旧姓名覆盖已完成的新姓名
    await user.click(screen.getByRole("button", { name: "选择头像" }));
    expect(updateUserProfileMock).toHaveBeenNthCalledWith(1, {
      avatarSourcePath: "/tmp/first-select.png",
    });

    await user.clear(input);
    await user.type(input, "AliceEdited");
    await vi.advanceTimersByTimeAsync(300);
    expect(updateUserProfileMock).toHaveBeenNthCalledWith(2, {
      name: "AliceEdited",
    });

    await act(async () => {
      fastSaveDuringSelect1.resolve({
        id: 1,
        name: "AliceEdited",
        avatarPath: "/Users/alice/avatars/profile-old-from-fast-save.png",
      });
      await Promise.resolve();
    });
    expect(avatarImg).toHaveAttribute(
      "src",
      "asset:///Users/alice/avatars/profile-init.png",
    );

    await act(async () => {
      slowSelect1.resolve({
        id: 1,
        name: "Alice",
        avatarPath: "/Users/alice/avatars/profile-selected-wins.png",
      });
      await Promise.resolve();
    });
    expect(input).toHaveValue("AliceEdited");
    expect(avatarImg).toHaveAttribute(
      "src",
      "asset:///Users/alice/avatars/profile-selected-wins.png",
    );
    expect(screen.getByTestId("shared-avatar-probe")).toHaveTextContent(
      "/Users/alice/avatars/profile-selected-wins.png",
    );

    // 2. handleAvatarSelect 上传期间收到更新的跨窗事件，慢选图返回不得覆写新事件头像
    await user.click(screen.getByRole("button", { name: "选择头像" }));
    expect(updateUserProfileMock).toHaveBeenNthCalledWith(3, {
      avatarSourcePath: "/tmp/second-select.png",
    });

    act(() => {
      emitUserProfileChanged({
        profileId: 1,
        name: "AliceEdited",
        avatarPath: "/Users/alice/avatars/profile-newer-event.png",
      });
    });
    expect(avatarImg).toHaveAttribute(
      "src",
      "asset:///Users/alice/avatars/profile-newer-event.png",
    );

    await act(async () => {
      slowSelect2.resolve({
        id: 1,
        name: "AliceEdited",
        avatarPath: "/Users/alice/avatars/profile-stale-select.png",
      });
      await Promise.resolve();
    });
    expect(avatarImg).toHaveAttribute(
      "src",
      "asset:///Users/alice/avatars/profile-newer-event.png",
    );
    expect(screen.getByTestId("shared-avatar-probe")).toHaveTextContent(
      "/Users/alice/avatars/profile-newer-event.png",
    );
  });

  it("protects in-progress name input from stale user-profile-changed echo and avatar selection, then resumes external sync after latest save settles", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    getUserProfileMock.mockResolvedValue({
      id: 1,
      name: "",
      avatarPath: "/Users/alice/avatars/profile-init.png",
    });

    const firstSaveDeferred = createDeferred<UserProfileRecord>();
    const avatarSelectDeferred = createDeferred<UserProfileRecord>();
    const secondSaveDeferred = createDeferred<UserProfileRecord>();
    updateUserProfileMock
      .mockReturnValueOnce(firstSaveDeferred.promise)
      .mockReturnValueOnce(avatarSelectDeferred.promise)
      .mockReturnValueOnce(secondSaveDeferred.promise);
    openDialogMock.mockResolvedValueOnce("/tmp/avatar-mid.png");

    renderPanelWithSharedProbe();

    await waitFor(() => {
      expect(screen.getByTestId("shared-avatar-probe")).toHaveTextContent(
        "/Users/alice/avatars/profile-init.png",
      );
    });

    const input = screen.getByRole("textbox", { name: "用户名" });
    const avatarImg = screen
      .getByRole("button", { name: "选择头像" })
      .querySelector("img");
    if (!avatarImg) {
      throw new Error("头像 img 未渲染");
    }

    // 1. 输入 "Al" 并触发第一次保存（pending）
    await user.type(input, "Al");
    await vi.advanceTimersByTimeAsync(300);
    expect(updateUserProfileMock).toHaveBeenNthCalledWith(1, { name: "Al" });

    // 2. 用户继续输入 "ice"（此时处于新防抖待发送期，同时前次 saveName 仍在途）
    await user.type(input, "ice");
    expect(input).toHaveValue("Alice");

    // 3. 收到前次保存触发的自回声 user-profile-changed({ name: "Al" })：输入框必须保持 "Alice"，头像仍可同步新头像
    act(() => {
      emitUserProfileChanged({
        profileId: 1,
        name: "Al",
        avatarPath: "/Users/alice/avatars/profile-echo.png",
      });
    });
    expect(input).toHaveValue("Alice");
    expect(avatarImg).toHaveAttribute(
      "src",
      "asset:///Users/alice/avatars/profile-echo.png",
    );

    // 4. 输入期间上传头像返回旧用户名 "Al"：也不得覆盖正在输入的 "Alice"
    await user.click(screen.getByRole("button", { name: "选择头像" }));
    expect(updateUserProfileMock).toHaveBeenNthCalledWith(2, {
      avatarSourcePath: "/tmp/avatar-mid.png",
    });
    await act(async () => {
      avatarSelectDeferred.resolve({
        id: 1,
        name: "Al",
        avatarPath: "/Users/alice/avatars/profile-mid.png",
      });
      await Promise.resolve();
    });
    expect(input).toHaveValue("Alice");
    expect(avatarImg).toHaveAttribute(
      "src",
      "asset:///Users/alice/avatars/profile-mid.png",
    );
    expect(screen.getByTestId("shared-avatar-probe")).toHaveTextContent(
      "/Users/alice/avatars/profile-mid.png",
    );

    // 5. 推进防抖，发出第二次最新保存 saveName("Alice")（pending）
    await vi.advanceTimersByTimeAsync(300);
    expect(updateUserProfileMock).toHaveBeenNthCalledWith(3, {
      name: "Alice",
    });

    // 6. 第一次旧保存先行返回，但第二次最新保存仍在途：姓名保护不得提前解除，且旧头像不得覆盖 profile-mid.png
    await act(async () => {
      firstSaveDeferred.resolve({
        id: 1,
        name: "Al",
        avatarPath: "/Users/alice/avatars/profile-stale-save.png",
      });
      await Promise.resolve();
    });
    act(() => {
      emitUserProfileChanged({
        profileId: 1,
        name: "Al",
        avatarPath: "/Users/alice/avatars/profile-mid.png",
      });
    });
    expect(input).toHaveValue("Alice");
    expect(avatarImg).toHaveAttribute(
      "src",
      "asset:///Users/alice/avatars/profile-mid.png",
    );

    // 7. 最新保存完成后解除姓名保护，且 saveTimerRef 已被清零，后续跨窗事件恢复正常同步用户名
    await act(async () => {
      secondSaveDeferred.resolve({
        id: 1,
        name: "Alice",
        avatarPath: "/Users/alice/avatars/profile-mid.png",
      });
      await Promise.resolve();
    });
    act(() => {
      emitUserProfileChanged({
        profileId: 1,
        name: "Charlie",
        avatarPath: "/Users/charlie/avatars/profile-charlie.png",
      });
    });
    expect(input).toHaveValue("Charlie");
    expect(avatarImg).toHaveAttribute(
      "src",
      "asset:///Users/charlie/avatars/profile-charlie.png",
    );
  });

  it("prevents slow saveName from overwriting newer avatarPath from user-profile-changed or handleAvatarSelect", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    getUserProfileMock.mockResolvedValue({
      id: 1,
      name: "Alice",
      avatarPath: "/Users/alice/avatars/profile-init.png",
    });

    const slowSave1 = createDeferred<UserProfileRecord>();
    const slowSave2 = createDeferred<UserProfileRecord>();
    const avatarSelectDeferred = createDeferred<UserProfileRecord>();
    updateUserProfileMock
      .mockReturnValueOnce(slowSave1.promise)
      .mockReturnValueOnce(slowSave2.promise)
      .mockReturnValueOnce(avatarSelectDeferred.promise);
    openDialogMock.mockResolvedValueOnce("/tmp/selected.png");

    renderPanelWithSharedProbe();

    const input = screen.getByRole("textbox", { name: "用户名" });
    const avatarImg = screen
      .getByRole("button", { name: "选择头像" })
      .querySelector("img");
    if (!avatarImg) {
      throw new Error("头像 img 未渲染");
    }

    await waitFor(() => {
      expect(input).toHaveValue("Alice");
      expect(screen.getByTestId("shared-avatar-probe")).toHaveTextContent(
        "/Users/alice/avatars/profile-init.png",
      );
    });

    // 场景 A：saveName 在途期间收到更新的跨窗 user-profile-changed
    await user.clear(input);
    await user.type(input, "Alice 2");
    await vi.advanceTimersByTimeAsync(300);
    expect(updateUserProfileMock).toHaveBeenNthCalledWith(1, {
      name: "Alice 2",
    });

    act(() => {
      emitUserProfileChanged({
        profileId: 1,
        name: "Alice 2",
        avatarPath: "/Users/alice/avatars/profile-newer.png",
      });
    });
    expect(avatarImg).toHaveAttribute(
      "src",
      "asset:///Users/alice/avatars/profile-newer.png",
    );
    expect(screen.getByTestId("shared-avatar-probe")).toHaveTextContent(
      "/Users/alice/avatars/profile-newer.png",
    );

    await act(async () => {
      slowSave1.resolve({
        id: 1,
        name: "Alice 2",
        avatarPath: "/Users/alice/avatars/profile-old.png",
      });
      await Promise.resolve();
    });

    expect(avatarImg).toHaveAttribute(
      "src",
      "asset:///Users/alice/avatars/profile-newer.png",
    );
    expect(screen.getByTestId("shared-avatar-probe")).toHaveTextContent(
      "/Users/alice/avatars/profile-newer.png",
    );

    // 场景 B：saveName 在途期间执行了 handleAvatarSelect
    await user.clear(input);
    await user.type(input, "Alice 3");
    await vi.advanceTimersByTimeAsync(300);
    expect(updateUserProfileMock).toHaveBeenNthCalledWith(2, {
      name: "Alice 3",
    });

    await user.click(screen.getByRole("button", { name: "选择头像" }));
    expect(updateUserProfileMock).toHaveBeenNthCalledWith(3, {
      avatarSourcePath: "/tmp/selected.png",
    });
    await act(async () => {
      avatarSelectDeferred.resolve({
        id: 1,
        name: "Alice 3",
        avatarPath: "/Users/alice/avatars/profile-selected.png",
      });
      await Promise.resolve();
    });
    expect(avatarImg).toHaveAttribute(
      "src",
      "asset:///Users/alice/avatars/profile-selected.png",
    );
    expect(screen.getByTestId("shared-avatar-probe")).toHaveTextContent(
      "/Users/alice/avatars/profile-selected.png",
    );

    await act(async () => {
      slowSave2.resolve({
        id: 1,
        name: "Alice 3",
        avatarPath: "/Users/alice/avatars/profile-old-before-select.png",
      });
      await Promise.resolve();
    });

    expect(avatarImg).toHaveAttribute(
      "src",
      "asset:///Users/alice/avatars/profile-selected.png",
    );
    expect(screen.getByTestId("shared-avatar-probe")).toHaveTextContent(
      "/Users/alice/avatars/profile-selected.png",
    );
  });

  it("ignores null, undefined, non-object, or malformed user-profile-changed payloads without crashing", async () => {
    getUserProfileMock.mockResolvedValue({
      id: 1,
      name: "Alice",
      avatarPath: "/Users/alice/avatars/profile-1.png",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <UserProfilePanel />
      </I18nProvider>,
    );

    const input = screen.getByRole("textbox", { name: "用户名" });
    const avatarImg = screen
      .getByRole("button", { name: "选择头像" })
      .querySelector("img");
    if (!avatarImg) {
      throw new Error("头像 img 未渲染");
    }

    await waitFor(() => {
      expect(input).toHaveValue("Alice");
      expect(avatarImg).toHaveAttribute(
        "src",
        "asset:///Users/alice/avatars/profile-1.png",
      );
    });

    act(() => {
      emitUserProfileChanged(null);
      emitUserProfileChanged(undefined);
      emitUserProfileChanged("invalid-string");
      emitUserProfileChanged(42);
      emitUserProfileChanged([]);
      emitUserProfileChanged({});
      emitUserProfileChanged({ profileId: 1, name: 123, avatarPath: "/x.png" });
      emitUserProfileChanged({ profileId: 1, name: "Bob" });
      emitUserProfileChanged({ profileId: 1, name: "Bob", avatarPath: 123 });
    });

    expect(input).toHaveValue("Alice");
    expect(avatarImg).toHaveAttribute(
      "src",
      "asset:///Users/alice/avatars/profile-1.png",
    );
  });

  it("publishes saved name via useUserProfile without clobbering newer avatar or pending name edits", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    getUserProfileMock.mockResolvedValue({
      id: 1,
      name: "Init",
      avatarPath: "/Users/alice/init.png",
    });

    const slowNameSave = createDeferred<UserProfileRecord>();
    const avatarDeferred = createDeferred<UserProfileRecord>();
    updateUserProfileMock
      .mockResolvedValueOnce({
        id: 1,
        name: "SavedOne",
        avatarPath: "/Users/alice/init.png",
      })
      .mockReturnValueOnce(slowNameSave.promise)
      .mockReturnValueOnce(avatarDeferred.promise);
    openDialogMock.mockResolvedValueOnce("/tmp/avatar-next.png");

    render(
      <I18nProvider fixedLocale="zh">
        <UserProfilePanel />
        <SharedProfileProbe />
      </I18nProvider>,
    );

    const input = screen.getByRole("textbox", { name: "用户名" });
    await waitFor(() => {
      expect(input).toHaveValue("Init");
      expect(screen.getByTestId("shared-profile-probe")).toHaveTextContent(
        "Init|/Users/alice/init.png",
      );
    });

    // 1. 常规名称保存：立即同步 name 与 avatarPath 至 useUserProfile
    await user.clear(input);
    await user.type(input, "SavedOne");
    await vi.advanceTimersByTimeAsync(300);
    await waitFor(() => {
      expect(screen.getByTestId("shared-profile-probe")).toHaveTextContent(
        "SavedOne|/Users/alice/init.png",
      );
    });

    // 2. 名称保存期间外部事件更新头像：仅发布 name，不回退新头像
    await user.clear(input);
    await user.type(input, "SavedTwo");
    await vi.advanceTimersByTimeAsync(300);
    act(() => {
      emitUserProfileChanged({
        profileId: 1,
        name: "SavedOne",
        avatarPath: "/Users/alice/newer-avatar.png",
      });
    });
    expect(screen.getByTestId("shared-profile-probe")).toHaveTextContent(
      "SavedOne|/Users/alice/newer-avatar.png",
    );

    await act(async () => {
      slowNameSave.resolve({
        id: 1,
        name: "SavedTwo",
        avatarPath: "/Users/alice/init.png",
      });
      await Promise.resolve();
    });
    expect(screen.getByTestId("shared-profile-probe")).toHaveTextContent(
      "SavedTwo|/Users/alice/newer-avatar.png",
    );

    // 3. 防抖改名期间上传头像：仅发布 avatarPath，不覆盖在编名称与当前 Store 名称
    await user.clear(input);
    await user.type(input, "DraftThree");
    await user.click(screen.getByRole("button", { name: "选择头像" }));
    await act(async () => {
      avatarDeferred.resolve({
        id: 1,
        name: "SavedOne",
        avatarPath: "/Users/alice/uploaded.png",
      });
      await Promise.resolve();
    });
    expect(input).toHaveValue("DraftThree");
    expect(screen.getByTestId("shared-profile-probe")).toHaveTextContent(
      "SavedTwo|/Users/alice/uploaded.png",
    );
  });

  it("syncs or preserves store name on handleAvatarSelect according to canApplyName", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    getUserProfileMock.mockResolvedValue({
      id: 1,
      name: "Alice",
      avatarPath: "/Users/alice/init.png",
    });

    const slowAvatarDeferred = createDeferred<UserProfileRecord>();
    const nameSaveDeferred = createDeferred<UserProfileRecord>();
    updateUserProfileMock
      .mockResolvedValueOnce({
        id: 1,
        name: "ServerRenamed",
        avatarPath: "/Users/alice/server-renamed.png",
      })
      .mockReturnValueOnce(slowAvatarDeferred.promise)
      .mockReturnValueOnce(nameSaveDeferred.promise);
    openDialogMock
      .mockResolvedValueOnce("/tmp/avatar-1.png")
      .mockResolvedValueOnce("/tmp/avatar-2.png");

    render(
      <I18nProvider fixedLocale="zh">
        <UserProfilePanel />
        <SharedProfileProbe />
      </I18nProvider>,
    );

    const input = screen.getByRole("textbox", { name: "用户名" });
    await waitFor(() => {
      expect(input).toHaveValue("Alice");
      expect(screen.getByTestId("shared-profile-probe")).toHaveTextContent(
        "Alice|/Users/alice/init.png",
      );
    });

    // 正例（canApplyName === true）：无待保存编辑且无改名竞态时，上传头像同步后端返回的新 name 与新 avatarPath
    await user.click(screen.getByRole("button", { name: "选择头像" }));
    expect(updateUserProfileMock).toHaveBeenNthCalledWith(1, {
      avatarSourcePath: "/tmp/avatar-1.png",
    });
    await waitFor(() => {
      expect(input).toHaveValue("ServerRenamed");
      expect(screen.getByTestId("shared-profile-probe")).toHaveTextContent(
        "ServerRenamed|/Users/alice/server-renamed.png",
      );
    });

    // 反例（!canApplyName：上传期间并发改名先完成导致 nameRevision 变化）：仅更新 avatarPath，不回退 Store 名称
    await user.click(screen.getByRole("button", { name: "选择头像" }));
    expect(updateUserProfileMock).toHaveBeenNthCalledWith(2, {
      avatarSourcePath: "/tmp/avatar-2.png",
    });

    await user.clear(input);
    await user.type(input, "LocalRenamed");
    await vi.advanceTimersByTimeAsync(300);
    expect(updateUserProfileMock).toHaveBeenNthCalledWith(3, {
      name: "LocalRenamed",
    });
    await act(async () => {
      nameSaveDeferred.resolve({
        id: 1,
        name: "LocalRenamed",
        avatarPath: "/Users/alice/init.png",
      });
      await Promise.resolve();
    });
    expect(screen.getByTestId("shared-profile-probe")).toHaveTextContent(
      "LocalRenamed|/Users/alice/server-renamed.png",
    );

    await act(async () => {
      slowAvatarDeferred.resolve({
        id: 1,
        name: "ServerRenamed",
        avatarPath: "/Users/alice/final-avatar.png",
      });
      await Promise.resolve();
    });
    expect(input).toHaveValue("LocalRenamed");
    expect(screen.getByTestId("shared-profile-probe")).toHaveTextContent(
      "LocalRenamed|/Users/alice/final-avatar.png",
    );
  });
});
