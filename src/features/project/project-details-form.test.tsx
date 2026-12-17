import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ProjectDetailsForm } from "./project-details-form";

describe("ProjectDetailsForm", () => {
  it("renders auxiliary and submit buttons with different emphasis", () => {
    render(
      <ProjectDetailsForm
        ariaStatusLabel="Status"
        chooseFolderLabel="Choose folder"
        errorMessage={null}
        isChoosingRepoPath={false}
        isSubmitting={false}
        onChooseRepoPath={vi.fn()}
        onNameChange={vi.fn()}
        onWorktreeLocationChange={vi.fn()}
        onSubmit={vi.fn()}
        projectName="RedWhisk"
        projectNameLabel="Project Name"
        repoPath="/tmp/redwhisk"
        repoPathLabel="Repository path"
        submitDisabled={false}
        submitLabel="Save"
        submittingLabel="Saving..."
      />,
    );

    const chooseFolderButton = screen.getByRole("button", {
      name: "Choose folder",
    });
    const saveButton = screen.getByRole("button", { name: "Save" });

    expect(chooseFolderButton.className).toContain("bg-background");
    expect(chooseFolderButton.className).not.toContain("bg-primary");
    expect(saveButton.className).toContain("bg-primary");
  });

  it("renders worktree location choices derived from the repository path", async () => {
    const user = userEvent.setup();
    const onWorktreeLocationChange = vi.fn();

    render(
      <ProjectDetailsForm
        ariaStatusLabel="Status"
        chooseFolderLabel="Choose folder"
        errorMessage={null}
        isChoosingRepoPath={false}
        isSubmitting={false}
        onChooseRepoPath={vi.fn()}
        onNameChange={vi.fn()}
        onWorktreeLocationChange={onWorktreeLocationChange}
        onSubmit={vi.fn()}
        projectName="RedWhisk"
        projectNameLabel="Project Name"
        repoPath="/Users/me/workspace/kafka/redwhisk"
        repoPathLabel="Repository path"
        submitDisabled={false}
        submitLabel="Save"
        submittingLabel="Saving..."
        worktreeLocation="repo_sibling"
        worktreeLocationLabel="Worktree path"
      />,
    );

    expect(screen.getByLabelText("Worktree path")).toHaveTextContent(
      "~/workspace/kafka/redwhisk.worktrees",
    );

    await user.click(screen.getByRole("combobox", { name: "Worktree path" }));

    expect(
      await screen.findByRole("option", {
        name: "~/workspace/kafka/redwhisk.worktrees",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", {
        name: "~/workspace/kafka/redwhisk/.worktrees",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", {
        name: "~/.redwhisk/worktrees/redwhisk",
      }),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("option", {
        name: "~/workspace/kafka/redwhisk/.worktrees",
      }),
    );

    expect(onWorktreeLocationChange).toHaveBeenCalledWith("repo_internal");
  });

  it("shows a detected setup command as the textarea value", () => {
    render(
      <ProjectDetailsForm
        ariaStatusLabel="Status"
        chooseFolderLabel="Choose folder"
        errorMessage={null}
        isChoosingRepoPath={false}
        isSubmitting={false}
        onChooseRepoPath={vi.fn()}
        onNameChange={vi.fn()}
        onSubmit={vi.fn()}
        projectName="RedWhisk"
        projectNameLabel="Project Name"
        repoPath="/Users/me/workspace/kafka/redwhisk"
        repoPathLabel="Repository path"
        submitDisabled={false}
        submitLabel="Save"
        submittingLabel="Saving..."
        worktreeSetupCommand="pnpm install"
        worktreeSetupCommandLabel="Worktree setup after creation"
        worktreeSetupCommandPlaceholder="Enter initialization steps to run after creating the worktree"
      />,
    );

    const setupCommand = screen.getByLabelText("Worktree setup after creation");

    expect(setupCommand).toHaveValue("pnpm install");
    expect(setupCommand).toHaveAttribute(
      "placeholder",
      "Enter initialization steps to run after creating the worktree",
    );
  });

  it("renders afterWorktreeLocation slot when provided and omits cleanly by default", () => {
    const { rerender } = render(
      <ProjectDetailsForm
        ariaStatusLabel="Status"
        chooseFolderLabel="Choose folder"
        errorMessage={null}
        isChoosingRepoPath={false}
        isSubmitting={false}
        onChooseRepoPath={vi.fn()}
        onNameChange={vi.fn()}
        onSubmit={vi.fn()}
        projectName="RedWhisk"
        projectNameLabel="Project Name"
        repoPath="/tmp/redwhisk"
        repoPathLabel="Repository path"
        submitDisabled={false}
        submitLabel="Save"
        submittingLabel="Saving..."
      />,
    );

    expect(screen.queryByTestId("after-worktree-slot")).not.toBeInTheDocument();

    rerender(
      <ProjectDetailsForm
        ariaStatusLabel="Status"
        chooseFolderLabel="Choose folder"
        errorMessage={null}
        isChoosingRepoPath={false}
        isSubmitting={false}
        onChooseRepoPath={vi.fn()}
        onNameChange={vi.fn()}
        onSubmit={vi.fn()}
        projectName="RedWhisk"
        projectNameLabel="Project Name"
        repoPath="/tmp/redwhisk"
        repoPathLabel="Repository path"
        submitDisabled={false}
        submitLabel="Save"
        submittingLabel="Saving..."
        afterWorktreeLocation={
          <div data-testid="after-worktree-slot">Default workflow slot</div>
        }
      />,
    );

    expect(screen.getByTestId("after-worktree-slot")).toHaveTextContent(
      "Default workflow slot",
    );
  });

  const baseWorktreeHelpProps = {
    ariaStatusLabel: "Status",
    chooseFolderLabel: "Choose folder",
    errorMessage: null,
    isChoosingRepoPath: false,
    isSubmitting: false,
    onChooseRepoPath: vi.fn(),
    onNameChange: vi.fn(),
    onSubmit: vi.fn(),
    projectName: "RedWhisk",
    projectNameLabel: "Project Name",
    repoPath: "/tmp/redwhisk",
    repoPathLabel: "Repository path",
    submitDisabled: false,
    submitLabel: "Save",
    submittingLabel: "Saving...",
    worktreeSetupCommandLabel: "Worktree setup after creation",
  };

  it("omits the worktree setup help button when worktreeSetupCommandHint is not provided", () => {
    render(<ProjectDetailsForm {...baseWorktreeHelpProps} />);

    expect(
      screen.queryByRole("button", {
        name: "Worktree setup after creation",
      }),
    ).not.toBeInTheDocument();
  });

  it("falls back the worktree setup help button aria-label to worktreeSetupCommandLabel when hint label is omitted", () => {
    render(
      <ProjectDetailsForm
        {...baseWorktreeHelpProps}
        worktreeSetupCommandHint="Create a .worktreeinclude file in the repository root."
      />,
    );

    expect(
      screen.getByRole("button", {
        name: "Worktree setup after creation",
      }),
    ).toBeInTheDocument();
  });

  it("opens the worktree setup hint popover with custom label without submitting the form", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((event) => event.preventDefault());

    render(
      <ProjectDetailsForm
        {...baseWorktreeHelpProps}
        onSubmit={onSubmit}
        worktreeSetupCommandHint="Create a .worktreeinclude file in the repository root to copy ignored files."
        worktreeSetupCommandHintLabel="Worktree setup help"
      />,
    );

    const helpButton = screen.getByRole("button", {
      name: "Worktree setup help",
    });

    expect(
      screen.queryByText(
        "Create a .worktreeinclude file in the repository root to copy ignored files.",
      ),
    ).not.toBeInTheDocument();

    await user.click(helpButton);

    expect(
      await screen.findByText(
        "Create a .worktreeinclude file in the repository root to copy ignored files.",
      ),
    ).toBeVisible();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
