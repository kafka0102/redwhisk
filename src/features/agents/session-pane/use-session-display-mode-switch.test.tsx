import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentDisplayMode } from "../../../shared/agents/agent-display-mode";
import type { AgentType } from "../../../shared/agents/agent-type";
import { I18nProvider, useI18n } from "../../../shared/i18n/i18n";
import {
  switchAgentSessionDisplayMode,
  type AgentSessionStatus,
} from "../agent-session-commands";
import { useSessionDisplayModeSwitch } from "./use-session-display-mode-switch";

vi.mock("../agent-session-commands", () => ({
  switchAgentSessionDisplayMode: vi.fn(),
}));

const switchDisplayModeMock = vi.mocked(switchAgentSessionDisplayMode);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

interface HookProps {
  projectId: number | null;
  sessionId: number | null;
  agentType: AgentType | null;
  displayMode: AgentDisplayMode;
  sessionStatus: AgentSessionStatus;
  isCompleted: boolean;
  showAlert: (options: { message: string; type: "error" }) => void;
  onDisplayModeSwitchError?: (error: unknown) => void;
}

function renderDisplayModeHook(overrides: Partial<HookProps> = {}) {
  const showAlert = overrides.showAlert ?? vi.fn();
  const initialProps: HookProps = {
    projectId: 1,
    sessionId: 10,
    agentType: "codex",
    displayMode: "json",
    sessionStatus: "stopped",
    isCompleted: false,
    showAlert,
    onDisplayModeSwitchError: overrides.onDisplayModeSwitchError,
    ...overrides,
  };

  return {
    ...renderHook(
      (props: HookProps) => {
        const { t } = useI18n();
        return useSessionDisplayModeSwitch({
          ...props,
          t,
        });
      },
      { wrapper, initialProps },
    ),
    showAlert,
    initialProps,
  };
}

describe("useSessionDisplayModeSwitch", () => {
  beforeEach(() => {
    switchDisplayModeMock.mockReset();
    switchDisplayModeMock.mockResolvedValue({
      sessionId: 10,
      displayMode: "tui",
      providerSessionId: "p-10",
    });
  });

  it("打开确认弹窗后切换 sessionId 或变为已完成态时，确认弹窗自动关闭", () => {
    const { result, rerender, initialProps } = renderDisplayModeHook({
      sessionStatus: "running",
      sessionId: 10,
      isCompleted: false,
    });

    act(() => {
      result.current.handleRequestDisplayModeSwitch();
    });
    expect(result.current.isSwitchConfirmOpen).toBe(true);

    // 切换 sessionId 后重置确认弹窗
    rerender({ ...initialProps, sessionId: 20 });
    expect(result.current.isSwitchConfirmOpen).toBe(false);

    // 同 sessionId 下重新打开，再变为已完成态也自动重置
    act(() => {
      result.current.handleRequestDisplayModeSwitch();
    });
    expect(result.current.isSwitchConfirmOpen).toBe(true);

    rerender({ ...initialProps, sessionId: 20, isCompleted: true });
    expect(result.current.isSwitchConfirmOpen).toBe(false);
  });

  it("isSwitchingDisplayMode 与同步重入期间阻断重复切换并拦截关闭确认弹窗", async () => {
    let resolveSwitch: (() => void) | null = null;
    switchDisplayModeMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSwitch = () =>
            resolve({
              sessionId: 10,
              displayMode: "tui",
              providerSessionId: "p-10",
            });
        }),
    );

    const { result } = renderDisplayModeHook({
      sessionStatus: "running",
      displayMode: "tui",
    });
    expect(result.current.switchModeLabel).toBe("切换到消息");

    act(() => {
      result.current.handleRequestDisplayModeSwitch();
    });
    expect(result.current.isSwitchConfirmOpen).toBe(true);

    // 同一渲染 tick 内同步连续触发（测试 isSwitchingRef.current）并尝试关闭弹窗
    act(() => {
      void result.current.executeDisplayModeSwitch();
      void result.current.executeDisplayModeSwitch();
      result.current.closeSwitchConfirm();
    });
    expect(switchDisplayModeMock).toHaveBeenCalledTimes(1);
    expect(result.current.isSwitchingDisplayMode).toBe(true);
    expect(result.current.isSwitchConfirmOpen).toBe(true);

    // React 重渲染进入 isSwitchingDisplayMode === true 后，再次触发与关闭弹窗均被拦截
    act(() => {
      result.current.handleRequestDisplayModeSwitch();
      void result.current.executeDisplayModeSwitch();
      result.current.closeSwitchConfirm();
    });
    expect(switchDisplayModeMock).toHaveBeenCalledTimes(1);
    expect(result.current.isSwitchConfirmOpen).toBe(true);

    // 切换完成后恢复可关闭确认弹窗
    await act(async () => {
      resolveSwitch?.();
    });
    expect(result.current.isSwitchingDisplayMode).toBe(false);

    act(() => {
      result.current.closeSwitchConfirm();
    });
    expect(result.current.isSwitchConfirmOpen).toBe(false);
  });

  it("省略 projectId / sessionId / agentType、不支持切换或已完成态时早退不发命令", async () => {
    const cases: Array<Partial<HookProps>> = [
      { projectId: null },
      { sessionId: null },
      { agentType: null },
      { agentType: "deepseek" },
      { isCompleted: true },
    ];

    for (const overrides of cases) {
      const { result, unmount } = renderDisplayModeHook({
        sessionStatus: "stopped",
        ...overrides,
      });
      expect(result.current.switchModeLabel).toBeNull();

      await act(async () => {
        result.current.handleRequestDisplayModeSwitch();
        await result.current.executeDisplayModeSwitch();
      });
      expect(result.current.isSwitchConfirmOpen).toBe(false);
      expect(switchDisplayModeMock).not.toHaveBeenCalled();
      unmount();
    }

    // 非 running 合法配置下直接触发切换而不弹确认框
    const valid = renderDisplayModeHook({
      sessionStatus: "stopped",
      displayMode: "json",
    });
    expect(valid.result.current.switchModeLabel).toBe("切换到 TUI");
    await act(async () => {
      valid.result.current.handleRequestDisplayModeSwitch();
    });
    expect(valid.result.current.isSwitchConfirmOpen).toBe(false);
    expect(switchDisplayModeMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
    });
  });

  it("失败时优先调用 onDisplayModeSwitchError，省略时回退 showAlert 展示错误", async () => {
    const onDisplayModeSwitchError = vi.fn();
    const error1 = new Error("回调错误");
    switchDisplayModeMock.mockRejectedValueOnce(error1);

    const withCallback = renderDisplayModeHook({
      onDisplayModeSwitchError,
    });
    await act(async () => {
      await withCallback.result.current.executeDisplayModeSwitch();
    });
    expect(onDisplayModeSwitchError).toHaveBeenCalledWith(error1);
    expect(withCallback.showAlert).not.toHaveBeenCalled();
    withCallback.unmount();

    switchDisplayModeMock.mockRejectedValueOnce(new Error("兜底弹窗错误"));
    const withoutCallback = renderDisplayModeHook({
      onDisplayModeSwitchError: undefined,
    });
    await act(async () => {
      await withoutCallback.result.current.executeDisplayModeSwitch();
    });
    expect(withoutCallback.showAlert).toHaveBeenCalledWith({
      message: "兜底弹窗错误",
      type: "error",
    });
  });
});
