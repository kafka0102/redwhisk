import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { LinkedIssueDeleteDialog } from "./linked-issue-delete-dialog";

describe("LinkedIssueDeleteDialog", () => {
  it("本地 Issue 仅提示同时删除关联 Issue 与 Session，不展示远程宿主复选框", () => {
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();

    render(
      <I18nProvider fixedLocale="zh">
        <LinkedIssueDeleteDialog
          session={makeAgentSession({
            sessionId: 11,
            issueId: 21,
            issueSource: "local",
            issueExternalProvider: null,
            workspaceMode: "current_branch",
          })}
          onOpenChange={onOpenChange}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("删除关联 Issue")).toBeInTheDocument();
    expect(
      screen.getByText("确认删除关联 Issue 与当前 Session？此操作不可恢复。"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onConfirm).toHaveBeenCalledWith(false);
  });

  it("含 RedWhisk 托管 worktree 时提示包含 Worktree，external worktree 不误提示", () => {
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <LinkedIssueDeleteDialog
          session={makeAgentSession({
            sessionId: 12,
            issueId: 22,
            issueSource: "local",
            workspaceMode: "worktree",
            worktreeOwner: "redwhisk",
          })}
          onOpenChange={vi.fn()}
          onConfirm={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByText(
        "确认删除关联 Issue、当前 Session 及托管 Worktree？此操作不可恢复。",
      ),
    ).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <LinkedIssueDeleteDialog
          session={makeAgentSession({
            sessionId: 13,
            issueId: 23,
            issueSource: "local",
            workspaceMode: "worktree",
            worktreeOwner: "external",
          })}
          onOpenChange={vi.fn()}
          onConfirm={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByText("确认删除关联 Issue 与当前 Session？此操作不可恢复。"),
    ).toBeInTheDocument();
  });

  it.each([
    {
      provider: "github" as const,
      label: "同时删除 GitHub 上的 Issue",
    },
    {
      provider: "gitlab" as const,
      label: "同时删除 GitLab 上的 Issue",
    },
  ])(
    "$provider 远程 Issue 默认勾选宿主删除复选框，取消勾选并重开后重置为默认勾选",
    ({ provider, label }) => {
      const onConfirm = vi.fn();
      const onOpenChange = vi.fn();
      const remoteSession = makeAgentSession({
        sessionId: 30,
        issueId: 40,
        issueSource: "remote",
        issueExternalProvider: provider,
      });

      const { rerender } = render(
        <I18nProvider fixedLocale="zh">
          <LinkedIssueDeleteDialog
            session={remoteSession}
            onOpenChange={onOpenChange}
            onConfirm={onConfirm}
          />
        </I18nProvider>,
      );

      const checkbox = screen.getByRole("checkbox", { name: label });
      expect(checkbox).toBeChecked();

      // 取消勾选后点击取消，不触发确认；重新打开后应重置为默认勾选。
      fireEvent.click(checkbox);
      expect(checkbox).not.toBeChecked();
      fireEvent.click(screen.getByRole("button", { name: "取消" }));
      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(onConfirm).not.toHaveBeenCalled();

      rerender(
        <I18nProvider fixedLocale="zh">
          <LinkedIssueDeleteDialog
            session={null}
            onOpenChange={onOpenChange}
            onConfirm={onConfirm}
          />
        </I18nProvider>,
      );
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

      rerender(
        <I18nProvider fixedLocale="zh">
          <LinkedIssueDeleteDialog
            session={remoteSession}
            onOpenChange={onOpenChange}
            onConfirm={onConfirm}
          />
        </I18nProvider>,
      );
      expect(screen.getByRole("checkbox", { name: label })).toBeChecked();

      fireEvent.click(screen.getByRole("button", { name: "删除" }));
      expect(onConfirm).toHaveBeenCalledWith(true);
    },
  );

  it("取消勾选远程删除复选框直接确认时传递 syncDeleteHost=false", () => {
    const onConfirm = vi.fn();

    render(
      <I18nProvider fixedLocale="zh">
        <LinkedIssueDeleteDialog
          session={makeAgentSession({
            sessionId: 31,
            issueId: 41,
            issueSource: "remote",
            issueExternalProvider: "github",
          })}
          onOpenChange={vi.fn()}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    );

    const checkbox = screen.getByRole("checkbox", {
      name: "同时删除 GitHub 上的 Issue",
    });
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(onConfirm).toHaveBeenCalledWith(false);
  });

  it.each([
    {
      name: "本地 Issue 即使携带 issueExternalProvider=github 也不渲染宿主复选框且提交 syncDeleteHost=false",
      sessionOverrides: {
        sessionId: 32,
        issueId: 42,
        issueSource: "local" as const,
        issueExternalProvider: "github" as const,
      },
    },
    {
      name: "远程 Issue 缺少 issueExternalProvider（null）时不渲染宿主复选框且提交 syncDeleteHost=false",
      sessionOverrides: {
        sessionId: 33,
        issueId: 43,
        issueSource: "remote" as const,
        issueExternalProvider: null,
      },
    },
    {
      name: "issueId 为 null 时也能安全构造弹窗 key，不渲染宿主复选框且提交 syncDeleteHost=false",
      sessionOverrides: {
        sessionId: 34,
        issueId: null,
        issueSource: "local" as const,
        issueExternalProvider: null,
      },
    },
  ])("$name", ({ sessionOverrides }) => {
    const onConfirm = vi.fn();

    render(
      <I18nProvider fixedLocale="zh">
        <LinkedIssueDeleteDialog
          session={makeAgentSession(sessionOverrides)}
          onOpenChange={vi.fn()}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    );

    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(
      screen.queryByText("同时删除 GitHub 上的 Issue"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("同时删除 GitLab 上的 Issue"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(onConfirm).toHaveBeenCalledWith(false);
  });
});
