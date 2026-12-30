import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import {
  openShadcnSelect,
  selectShadcnOption,
} from "../../test/select-helpers";
import type { ProjectIssueConnection } from "./issue-source-commands";
import { IssueSourceConnectionCard } from "./settings-issues-connection-card";

function baseConnection(): ProjectIssueConnection {
  return {
    provider: "github",
    hostUrl: "https://github.com",
    repoPath: "acme/redwhisk",
    login: "octocat",
    cliInstalled: true,
    cliAuthenticated: true,
    authStatus: "ready",
    checkedAt: 1700000000,
  };
}

describe("IssueSourceConnectionCard progressMode", () => {
  it("defaults omitted progressMode to card_plus_milestones and stays controlled without onProgressModeChange", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider fixedLocale="zh">
        <IssueSourceConnectionCard
          closeOnComplete
          closeOnMerge
          connection={baseConnection()}
          intervalSeconds={90}
          isInspecting={false}
          isLoading={false}
          label=""
          scope="assigned_to_me"
          syncEnabled
          writebackComment
          onCloseOnCompleteChange={vi.fn()}
          onCloseOnMergeChange={vi.fn()}
          onIntervalChange={vi.fn()}
          onLabelChange={vi.fn()}
          onRelogin={vi.fn()}
          onScopeChange={vi.fn()}
          onSyncEnabledChange={vi.fn()}
          onWritebackCommentChange={vi.fn()}
        />
      </I18nProvider>,
    );

    const trigger = screen.getByRole("combobox", { name: "默认进展回写模式" });
    expect(trigger).toHaveTextContent("进度卡 + 关键里程碑（默认）");

    await selectShadcnOption(user, screen, "默认进展回写模式", "逐条追加评论");
    expect(trigger).toHaveTextContent("进度卡 + 关键里程碑（默认）");
  });

  it("notifies onProgressModeChange when selecting card, append, or off", async () => {
    const user = userEvent.setup();
    const onProgressModeChange = vi.fn();
    render(
      <I18nProvider fixedLocale="en">
        <IssueSourceConnectionCard
          closeOnComplete
          closeOnMerge
          connection={baseConnection()}
          intervalSeconds={90}
          isInspecting={false}
          isLoading={false}
          label=""
          progressMode="card"
          scope="assigned_to_me"
          syncEnabled
          writebackComment
          onCloseOnCompleteChange={vi.fn()}
          onCloseOnMergeChange={vi.fn()}
          onIntervalChange={vi.fn()}
          onLabelChange={vi.fn()}
          onProgressModeChange={onProgressModeChange}
          onRelogin={vi.fn()}
          onScopeChange={vi.fn()}
          onSyncEnabledChange={vi.fn()}
          onWritebackCommentChange={vi.fn()}
        />
      </I18nProvider>,
    );

    const trigger = screen.getByRole("combobox", {
      name: "Default progress write-back mode",
    });
    expect(trigger).toHaveTextContent("In-place progress card only");

    await selectShadcnOption(
      user,
      screen,
      "Default progress write-back mode",
      "Off",
    );
    expect(onProgressModeChange).toHaveBeenCalledWith("off");

    await selectShadcnOption(
      user,
      screen,
      "Default progress write-back mode",
      "Append comments sequentially",
    );
    expect(onProgressModeChange).toHaveBeenCalledWith("append");

    await selectShadcnOption(
      user,
      screen,
      "Default progress write-back mode",
      "Progress card + key milestones (default)",
    );
    expect(onProgressModeChange).toHaveBeenCalledWith("card_plus_milestones");
  });

  it("notifies onProgressModeChange when switching back to card", async () => {
    const user = userEvent.setup();
    const onProgressModeChange = vi.fn();
    render(
      <I18nProvider fixedLocale="en">
        <IssueSourceConnectionCard
          closeOnComplete
          closeOnMerge
          connection={baseConnection()}
          intervalSeconds={90}
          isInspecting={false}
          isLoading={false}
          label=""
          progressMode="off"
          scope="assigned_to_me"
          syncEnabled
          writebackComment
          onCloseOnCompleteChange={vi.fn()}
          onCloseOnMergeChange={vi.fn()}
          onIntervalChange={vi.fn()}
          onLabelChange={vi.fn()}
          onProgressModeChange={onProgressModeChange}
          onRelogin={vi.fn()}
          onScopeChange={vi.fn()}
          onSyncEnabledChange={vi.fn()}
          onWritebackCommentChange={vi.fn()}
        />
      </I18nProvider>,
    );

    await selectShadcnOption(
      user,
      screen,
      "Default progress write-back mode",
      "In-place progress card only",
    );
    expect(onProgressModeChange).toHaveBeenCalledWith("card");
  });
});

describe("IssueSourceConnectionCard sync scope", () => {
  it("lists all_open first in zh and notifies onScopeChange when selecting assigned_to_me", async () => {
    const user = userEvent.setup();
    const onScopeChange = vi.fn();
    render(
      <I18nProvider fixedLocale="zh">
        <IssueSourceConnectionCard
          closeOnComplete
          closeOnMerge
          connection={baseConnection()}
          intervalSeconds={90}
          isInspecting={false}
          isLoading={false}
          label=""
          scope="all_open"
          syncEnabled
          writebackComment
          onCloseOnCompleteChange={vi.fn()}
          onCloseOnMergeChange={vi.fn()}
          onIntervalChange={vi.fn()}
          onLabelChange={vi.fn()}
          onRelogin={vi.fn()}
          onScopeChange={onScopeChange}
          onSyncEnabledChange={vi.fn()}
          onWritebackCommentChange={vi.fn()}
        />
      </I18nProvider>,
    );

    const trigger = screen.getByRole("combobox", { name: "拉取范围" });
    expect(trigger).toHaveTextContent("全部未关闭");

    await openShadcnSelect(user, screen, "拉取范围");
    expect(
      (await screen.findAllByRole("option")).map((option) =>
        option.textContent?.replace(/\s+/g, " ").trim(),
      ),
    ).toEqual(["全部未关闭", "分配给我", "指定标签", "全部含已关闭"]);

    await user.click(screen.getByRole("option", { name: "分配给我" }));
    expect(onScopeChange).toHaveBeenCalledWith("assigned_to_me");
  });

  it("lists All open first in en", async () => {
    const user = userEvent.setup();
    const onScopeChange = vi.fn();
    render(
      <I18nProvider fixedLocale="en">
        <IssueSourceConnectionCard
          closeOnComplete
          closeOnMerge
          connection={baseConnection()}
          intervalSeconds={90}
          isInspecting={false}
          isLoading={false}
          label=""
          scope="all_open"
          syncEnabled
          writebackComment
          onCloseOnCompleteChange={vi.fn()}
          onCloseOnMergeChange={vi.fn()}
          onIntervalChange={vi.fn()}
          onLabelChange={vi.fn()}
          onRelogin={vi.fn()}
          onScopeChange={onScopeChange}
          onSyncEnabledChange={vi.fn()}
          onWritebackCommentChange={vi.fn()}
        />
      </I18nProvider>,
    );

    await openShadcnSelect(user, screen, "Sync scope");
    expect(
      (await screen.findAllByRole("option")).map((option) =>
        option.textContent?.replace(/\s+/g, " ").trim(),
      ),
    ).toEqual(["All open", "Assigned to me", "Label", "All, including closed"]);
    await user.click(screen.getByRole("option", { name: "Assigned to me" }));
    expect(onScopeChange).toHaveBeenCalledWith("assigned_to_me");
  });
});
