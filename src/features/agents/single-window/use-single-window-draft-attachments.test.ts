import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { useSingleWindowDraftAttachments } from "./use-single-window-draft-attachments";

const dialogMocks = vi.hoisted(() => ({
  open: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: dialogMocks.open,
}));

function wrapper({ children }: { children: ReactNode }) {
  return createElement(I18nProvider, { fixedLocale: "zh", children });
}

describe("useSingleWindowDraftAttachments", () => {
  beforeEach(() => {
    dialogMocks.open.mockReset();
  });

  it("ignores handleAddAttachment when disabled", async () => {
    const { result } = renderHook(
      () => useSingleWindowDraftAttachments(1, true),
      { wrapper },
    );

    await act(async () => {
      await result.current.handleAddAttachment();
    });

    expect(dialogMocks.open).not.toHaveBeenCalled();
    expect(result.current.attachments).toEqual([]);
  });

  it("resets stale project state on add and remove after projectId changes", async () => {
    dialogMocks.open
      .mockResolvedValueOnce("/tmp/one.png")
      .mockResolvedValueOnce("/tmp/two.png");

    const { result, rerender } = renderHook(
      ({ projectId }) => useSingleWindowDraftAttachments(projectId, false),
      { initialProps: { projectId: 1 }, wrapper },
    );

    await act(async () => {
      await result.current.handleAddAttachment();
    });
    expect(result.current.attachments).toHaveLength(1);

    rerender({ projectId: 2 });
    expect(result.current.attachments).toEqual([]);

    // 切换项目后首次直接添加，验证丢弃旧项目遗留状态
    await act(async () => {
      await result.current.handleAddAttachment();
    });
    expect(result.current.attachments.map((item) => item.displayName)).toEqual([
      "two.png",
    ]);

    // 再次切换项目后直接触发移除，同样忽略旧项目遗留状态
    rerender({ projectId: 3 });
    act(() => {
      result.current.handleRemoveAttachment("nonexistent");
    });
    expect(result.current.attachments).toEqual([]);
  });
});
