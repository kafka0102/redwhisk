import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/i18n";
import { WorkspaceShell } from "./workspace-shell";

// radix DropdownMenu 在 jsdom 下无法靠点击真正展开（pointer capture 等缺失），
// 这里把它扁平化为「内容常驻」的占位结构，聚焦测 WorkspaceShell 自身的 props 接线
// （选中分支文案、sidebar/main slot、splitter、onSelectRoot 回调）。
vi.mock("../../components/ui", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuTrigger: ({
    children,
    ...props
  }: {
    children: ReactNode;
    className?: string;
  }) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  DropdownMenuContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuItem: ({
    children,
    onClick,
  }: {
    children: ReactNode;
    onClick: () => void;
  }) => (
    <button type="button" role="menuitem" onClick={onClick}>
      {children}
    </button>
  ),
}));

const projectRoot = { branch: "main", path: "/tmp/repo", isProjectRoot: true };
const featureRoot = {
  branch: "issue-1",
  path: "/tmp/repo.wt/issue-1",
  isProjectRoot: false,
};

describe("WorkspaceShell", () => {
  it("renders the selected branch, sidebar slot, main slot and splitter", () => {
    render(
      <WorkspaceShell
        ariaLabel="Code"
        loadingBranchText="Loading"
        roots={[projectRoot]}
        selectedRoot={projectRoot}
        onSelectRoot={() => {}}
        sidebarWidth={400}
        onBeginResize={() => {}}
        sidebar={<div>sidebar content</div>}
        main={<div>main content</div>}
      />,
    );

    // 选中分支同时出现在 trigger 与菜单项中。
    expect(screen.getAllByText("main").length).toBeGreaterThan(0);
    expect(screen.getByText("sidebar content")).toBeInTheDocument();
    expect(screen.getByText("main content")).toBeInTheDocument();
    expect(screen.getByRole("separator")).toHaveAttribute(
      "aria-valuenow",
      "400",
    );
  });

  it("shows the loading text when no root is selected", () => {
    render(
      <WorkspaceShell
        ariaLabel="Code"
        loadingBranchText="Loading branches"
        roots={[]}
        selectedRoot={null}
        onSelectRoot={() => {}}
        sidebarWidth={400}
        onBeginResize={() => {}}
        sidebar={null}
        main={null}
      />,
    );

    expect(screen.getByText("Loading branches")).toBeInTheDocument();
  });

  it("lists all roots and fires onSelectRoot on pick", async () => {
    const user = userEvent.setup();
    const onSelectRoot = vi.fn();
    render(
      <WorkspaceShell
        ariaLabel="Code"
        loadingBranchText="Loading"
        roots={[projectRoot, featureRoot]}
        selectedRoot={projectRoot}
        onSelectRoot={onSelectRoot}
        sidebarWidth={400}
        onBeginResize={() => {}}
        sidebar={null}
        main={null}
      />,
    );

    await user.click(screen.getByRole("menuitem", { name: "issue-1" }));

    expect(onSelectRoot).toHaveBeenCalledWith(featureRoot);
  });

  it("renders an optional branch-bar trailing slot without requiring it", () => {
    const { rerender } = render(
      <WorkspaceShell
        ariaLabel="Code"
        loadingBranchText="Loading"
        roots={[projectRoot]}
        selectedRoot={projectRoot}
        onSelectRoot={() => {}}
        sidebarWidth={400}
        onBeginResize={() => {}}
        sidebar={<div>sidebar content</div>}
        main={<div>main content</div>}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Search in files" }),
    ).not.toBeInTheDocument();

    rerender(
      <WorkspaceShell
        ariaLabel="Code"
        loadingBranchText="Loading"
        roots={[projectRoot]}
        selectedRoot={projectRoot}
        onSelectRoot={() => {}}
        sidebarWidth={400}
        onBeginResize={() => {}}
        branchBarTrailing={
          <button type="button" aria-label="Search in files">
            Search
          </button>
        }
        sidebar={<div>sidebar content</div>}
        main={<div>main content</div>}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Search in files" }),
    ).toBeInTheDocument();
  });

  it("omits back button, prefix dot, and prefix separator by default", () => {
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <WorkspaceShell
          ariaLabel="Code"
          loadingBranchText="Loading"
          roots={[projectRoot]}
          selectedRoot={projectRoot}
          onSelectRoot={() => {}}
          sidebarWidth={320}
          onBeginResize={() => {}}
          sidebar={<div>sidebar content</div>}
          main={<div>main content</div>}
        />
      </I18nProvider>,
    );

    expect(
      container.querySelector(".code-workspace__back-project"),
    ).not.toBeInTheDocument();
    expect(
      container.querySelector(".code-workspace__branch-dot"),
    ).not.toBeInTheDocument();
    expect(
      container.querySelector(".code-workspace__branch"),
    ).toHaveTextContent("main");
    expect(
      container.querySelector(".code-workspace__branch"),
    ).not.toHaveTextContent("/");
  });

  it("renders back button and invokes onBackToProjectList when provided", async () => {
    const user = userEvent.setup();
    const onBackToProjectList = vi.fn();
    render(
      <I18nProvider fixedLocale="zh">
        <WorkspaceShell
          ariaLabel="Code"
          loadingBranchText="Loading"
          roots={[projectRoot]}
          selectedRoot={projectRoot}
          onSelectRoot={() => {}}
          sidebarWidth={320}
          onBeginResize={() => {}}
          onBackToProjectList={onBackToProjectList}
          sidebar={<div>sidebar content</div>}
          main={<div>main content</div>}
        />
      </I18nProvider>,
    );

    const backButton = screen.getByRole("button", { name: "返回" });
    expect(backButton).toHaveTextContent("返回");
    expect(backButton).not.toHaveTextContent("返回项目列表");
    expect(backButton).toHaveClass("code-workspace__back-project");
    expect(backButton.querySelector("svg")).not.toBeNull();
    await user.click(backButton);
    expect(onBackToProjectList).toHaveBeenCalledTimes(1);
  });

  it("formats branch trigger with branchPrefix when branch is non-empty and falls back when branch is empty or null", () => {
    const { container, rerender } = render(
      <WorkspaceShell
        ariaLabel="Code"
        loadingBranchText="Loading"
        roots={[projectRoot]}
        selectedRoot={projectRoot}
        onSelectRoot={() => {}}
        sidebarWidth={320}
        onBeginResize={() => {}}
        branchPrefix="alpha-app"
        sidebar={null}
        main={null}
      />,
    );

    expect(
      container.querySelector(".code-workspace__branch"),
    ).toHaveTextContent("alpha-app / main");
    expect(
      container.querySelector(".code-workspace__branch-dot"),
    ).not.toBeInTheDocument();

    rerender(
      <WorkspaceShell
        ariaLabel="Code"
        loadingBranchText="Loading"
        roots={[{ branch: "", path: "/tmp/repo", isProjectRoot: true }]}
        selectedRoot={{ branch: "", path: "/tmp/repo", isProjectRoot: true }}
        onSelectRoot={() => {}}
        sidebarWidth={320}
        onBeginResize={() => {}}
        branchPrefix="alpha-app"
        sidebar={null}
        main={null}
      />,
    );

    expect(
      container.querySelector(".code-workspace__branch"),
    ).toHaveTextContent("alpha-app");
    expect(
      container.querySelector(".code-workspace__branch"),
    ).not.toHaveTextContent("/");

    rerender(
      <WorkspaceShell
        ariaLabel="Code"
        loadingBranchText="Loading"
        roots={[]}
        selectedRoot={null}
        onSelectRoot={() => {}}
        sidebarWidth={320}
        onBeginResize={() => {}}
        branchPrefix="alpha-app"
        sidebar={null}
        main={null}
      />,
    );

    expect(
      container.querySelector(".code-workspace__branch"),
    ).toHaveTextContent("alpha-app");
  });

  it("renders branchPrefixDotColor dot only when provided", () => {
    const { container } = render(
      <WorkspaceShell
        ariaLabel="Code"
        loadingBranchText="Loading"
        roots={[projectRoot]}
        selectedRoot={projectRoot}
        onSelectRoot={() => {}}
        sidebarWidth={320}
        onBeginResize={() => {}}
        branchPrefix="alpha-app"
        branchPrefixDotColor="rgb(59, 130, 246)"
        sidebar={null}
        main={null}
      />,
    );

    const dot = container.querySelector(".code-workspace__branch-dot");
    expect(dot).toBeInTheDocument();
    expect(dot).toHaveAttribute("aria-hidden", "true");
    expect(dot).toHaveStyle({ backgroundColor: "rgb(59, 130, 246)" });
  });
});
