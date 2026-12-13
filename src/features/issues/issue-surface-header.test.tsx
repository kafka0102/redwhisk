import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../shared/i18n/i18n";
import { isTauriDragRegionTarget } from "../../test/tauri-drag-region";
import { ChangeRequestDetailHeader } from "./change-request-detail-header";
import { IssueDetailHeading } from "./issue-detail/issue-detail-heading";
import { IssueSurfaceHeader } from "./issue-surface-header";

describe("IssueSurfaceHeader", () => {
  it("dragRegion 省略或为 false 时不输出 data-tauri-drag-region，为 true 时输出 deep 且 actions 阻断拖拽", () => {
    const { container, rerender } = render(
      <IssueSurfaceHeader
        title="标题"
        variant="activity"
        actions={<button type="button">操作</button>}
      />,
    );

    const header = container.querySelector("header.issue-surface-header")!;
    const title = container.querySelector(".issue-surface-header__title")!;
    const actions = container.querySelector(".issue-surface-header__actions")!;
    expect(header).not.toBeNull();
    expect(header).not.toHaveAttribute("data-tauri-drag-region");
    expect(actions).not.toHaveAttribute("data-tauri-drag-region");
    expect(isTauriDragRegionTarget(header)).toBe(false);

    rerender(
      <IssueSurfaceHeader
        title="标题"
        variant="activity"
        dragRegion={false}
        actions={<button type="button">操作</button>}
      />,
    );
    expect(header).not.toHaveAttribute("data-tauri-drag-region");
    expect(actions).not.toHaveAttribute("data-tauri-drag-region");
    expect(isTauriDragRegionTarget(header)).toBe(false);

    rerender(
      <IssueSurfaceHeader
        title="标题"
        variant="activity"
        dragRegion={true}
        actions={<button type="button">操作</button>}
      />,
    );
    expect(header).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(actions).toHaveAttribute("data-tauri-drag-region", "false");
    expect(isTauriDragRegionTarget(header)).toBe(true);
    expect(isTauriDragRegionTarget(title)).toBe(true);
    expect(isTauriDragRegionTarget(actions)).toBe(false);
    expect(isTauriDragRegionTarget(actions.querySelector("button")!)).toBe(
      false,
    );
  });

  it("IssueDetailHeading 与 ChangeRequestDetailHeader 均渲染带 ChevronLeft 与可见纯「返回」/「Back」文案的按钮", () => {
    const onIssueBack = vi.fn();
    const onPrBack = vi.fn();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueDetailHeading
          backLabel="返回"
          numberLabel="#12"
          title="Issue 标题"
          onBack={onIssueBack}
        />
      </I18nProvider>,
    );

    const issueBackBtn = screen.getByRole("button", { name: "返回" });
    expect(issueBackBtn).toHaveTextContent("返回");
    expect(issueBackBtn.querySelector("svg")).not.toBeNull();
    fireEvent.click(issueBackBtn);
    expect(onIssueBack).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider fixedLocale="en">
        <IssueDetailHeading
          backLabel="Back"
          numberLabel="#12"
          title="Issue title"
          onBack={onIssueBack}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "Back" })).toHaveTextContent(
      "Back",
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <ChangeRequestDetailHeader
          number={42}
          title="PR 标题"
          provider="github"
          state="open"
          showActions={false}
          onBack={onPrBack}
        />
      </I18nProvider>,
    );

    const prBackBtn = screen.getByRole("button", { name: "返回" });
    expect(prBackBtn).toHaveTextContent("返回");
    expect(prBackBtn).not.toHaveTextContent("返回列表");
    expect(prBackBtn.querySelector("svg")).not.toBeNull();
    fireEvent.click(prBackBtn);
    expect(onPrBack).toHaveBeenCalledTimes(1);
  });

  it("IssueDetailHeading 省略 backLabel 时回退默认「返回」/「Back」，传入自定义文案时渲染该文案", () => {
    const onBack = vi.fn();
    const { rerender } = render(
      <I18nProvider key="zh" fixedLocale="zh">
        <IssueDetailHeading
          numberLabel="#12"
          title="Issue 标题"
          onBack={onBack}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "返回" })).toHaveTextContent(
      "返回",
    );

    rerender(
      <I18nProvider key="en" fixedLocale="en">
        <IssueDetailHeading
          numberLabel="#12"
          title="Issue title"
          onBack={onBack}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "Back" })).toHaveTextContent(
      "Back",
    );

    rerender(
      <I18nProvider key="zh" fixedLocale="zh">
        <IssueDetailHeading
          backLabel="返回看板"
          numberLabel="#12"
          title="Issue 标题"
          onBack={onBack}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "返回看板" })).toHaveTextContent(
      "返回看板",
    );
    expect(screen.queryByRole("button", { name: "返回" })).toBeNull();
  });

  it("IssueDetailHeading 省略 sourceMirror/status 时不渲染来源标与状态徽标，传入时渲染", () => {
    const onBack = vi.fn();
    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueDetailHeading
          numberLabel="#12"
          title="默认标题"
          onBack={onBack}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".issue-source-mark")).toBeNull();
    expect(
      container.querySelector(".issue-detail-heading__status-badge"),
    ).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueDetailHeading
          numberLabel="#12"
          sourceMirror={{
            source: "remote",
            externalNumber: 12,
            provider: "github",
            pullRequestUrl: null,
            remoteLabels: [],
            syncStatus: null,
            remoteClosedWhileRunning: false,
            remoteReopened: false,
          }}
          status="planning"
          title="默认标题"
          onBack={onBack}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".issue-source-mark")).toHaveAttribute(
      "data-kind",
      "github",
    );
    expect(
      container.querySelector(".issue-detail-heading__status-badge"),
    ).toHaveTextContent("待规划");
  });
});
