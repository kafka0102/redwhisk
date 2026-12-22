import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { IssueCompletionPrompts } from "./issue-completion-prompts";

describe("IssueCompletionPrompts", () => {
  it("省略 remoteCloseRetry 与 onRemoteCloseRetryDecision 时不渲染重试弹窗", () => {
    render(
      <I18nProvider initialLocale="zh">
        <IssueCompletionPrompts
          dirty={null}
          closeout={null}
          onDirtyDecision={vi.fn()}
          onCloseoutDecision={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("仅传 onRemoteCloseRetryDecision 而省略 remoteCloseRetry 时默认关闭弹窗", () => {
    render(
      <I18nProvider initialLocale="zh">
        <IssueCompletionPrompts
          dirty={null}
          closeout={null}
          onDirtyDecision={vi.fn()}
          onCloseoutDecision={vi.fn()}
          onRemoteCloseRetryDecision={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("仅传 remoteCloseRetry 而省略 onRemoteCloseRetryDecision 时不渲染重试弹窗", () => {
    render(
      <I18nProvider initialLocale="zh">
        <IssueCompletionPrompts
          dirty={null}
          closeout={null}
          remoteCloseRetry={{
            attemptId: 1,
            reasonMessage: "远端平台暂时不可用。",
            detail: "owner/repo#42: unavailable",
            failedTargets: ["owner/repo#42"],
          }}
          onDirtyDecision={vi.fn()}
          onCloseoutDecision={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("传入 remoteCloseRetry 与 onRemoteCloseRetryDecision 时挂载弹窗并透传决策", async () => {
    const user = userEvent.setup();
    const onRemoteCloseRetryDecision = vi.fn();

    render(
      <I18nProvider initialLocale="zh">
        <IssueCompletionPrompts
          dirty={null}
          closeout={null}
          remoteCloseRetry={{
            attemptId: 1,
            reasonMessage: "远端平台暂时不可用。",
            detail: "owner/repo#42: unavailable",
            failedTargets: ["owner/repo#42"],
          }}
          onDirtyDecision={vi.fn()}
          onCloseoutDecision={vi.fn()}
          onRemoteCloseRetryDecision={onRemoteCloseRetryDecision}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("远端 Issue 关闭失败");
    await user.click(within(dialog).getByRole("button", { name: "确认" }));
    expect(onRemoteCloseRetryDecision).toHaveBeenCalledWith("retry");
  });
});
