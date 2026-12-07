import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { TooltipProvider } from "../../components/ui/tooltip";
import { CommitAuthorAvatar } from "./commit-author-avatar";
import {
  commitAuthorKey,
  extractCommitAuthorInitial,
  getCommitAuthorToneIndex,
} from "./commit-author-avatar-model";

function renderWithTooltip(ui: React.ReactElement) {
  return render(<TooltipProvider delay={0}>{ui}</TooltipProvider>);
}

describe("commitAuthorKey", () => {
  it("prefers trimmed lowercase email when present", () => {
    expect(commitAuthorKey("Alice", " Alice@Example.com ")).toBe(
      "email:alice@example.com",
    );
  });

  it("falls back to trimmed lowercase authorName when email is omitted, null, or blank", () => {
    expect(commitAuthorKey("Bob")).toBe("name:bob");
    expect(commitAuthorKey("  张三 ", null)).toBe("name:张三");
    expect(commitAuthorKey("Bob", "   ")).toBe("name:bob");
  });

  it("returns empty string when both authorName and authorEmail are blank", () => {
    expect(commitAuthorKey("   ", "  ")).toBe("");
  });
});

describe("extractCommitAuthorInitial", () => {
  it("extracts uppercase ASCII initial and preserves Chinese, digit, or emoji first code point", () => {
    expect(extractCommitAuthorInitial("kafka0102")).toBe("K");
    expect(extractCommitAuthorInitial("  alice")).toBe("A");
    expect(extractCommitAuthorInitial("Alice")).toBe("A");
    expect(extractCommitAuthorInitial("张三")).toBe("张");
    expect(extractCommitAuthorInitial("42bot")).toBe("4");
    expect(extractCommitAuthorInitial("🚀rocket")).toBe("🚀");
  });

  it("returns empty string for blank authorName", () => {
    expect(extractCommitAuthorInitial("   ")).toBe("");
  });
});

describe("getCommitAuthorToneIndex", () => {
  it("maps trimmed lowercase authorName deterministically into 0..5", () => {
    const first = getCommitAuthorToneIndex("Alice");
    const second = getCommitAuthorToneIndex("  alice ");
    const different = [
      "alice",
      "bob",
      "charlie",
      "david",
      "eve",
      "frank",
      "grace",
      "heidi",
      "张三",
      "李四",
    ].map((name) => getCommitAuthorToneIndex(name));

    expect(first).toBe(second);
    expect(Number.isInteger(first)).toBe(true);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThanOrEqual(5);
    for (const index of different) {
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThanOrEqual(5);
    }
    expect(new Set(different).size).toBeGreaterThan(1);
  });
});

describe("CommitAuthorAvatar", () => {
  it("renders fallback initial avatar when avatarUrl prop is omitted (default = null)", () => {
    renderWithTooltip(<CommitAuthorAvatar authorName="kafka0102" />);

    const avatar = screen.getByRole("img", { name: "kafka0102" });
    expect(avatar.tagName).toBe("SPAN");
    expect(avatar).toHaveClass("session-commit-row__avatar");
    expect(avatar).not.toHaveAttribute("title");
    expect(avatar.getAttribute("data-tone")).toMatch(/^[0-5]$/);
    expect(avatar).toHaveTextContent("K");
    expect(avatar.querySelector("img")).toBeNull();
  });

  it("renders nothing when authorName is blank, and renders initial when avatarUrl is whitespace", () => {
    const { container } = renderWithTooltip(
      <>
        <CommitAuthorAvatar
          authorName="   "
          avatarUrl="https://example.com/a.png"
        />
        <CommitAuthorAvatar authorName="Alice" avatarUrl="   " />
      </>,
    );

    const avatars = container.querySelectorAll(".session-commit-row__avatar");
    expect(avatars).toHaveLength(1);
    expect(avatars[0]).toHaveAttribute("aria-label", "Alice");
    expect(avatars[0].querySelector("img")).toBeNull();
    expect(avatars[0]).toHaveTextContent("A");
  });

  it("renders image without data-tone, falls back on error, and recovers when avatarUrl changes", () => {
    const { rerender } = renderWithTooltip(
      <CommitAuthorAvatar
        authorName="Alice"
        avatarUrl="https://example.com/alice.png"
      />,
    );

    const avatar = screen.getByRole("img", { name: "Alice" });
    expect(avatar).not.toHaveAttribute("data-tone");
    const img = avatar.querySelector("img.session-commit-row__avatar-img");
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute("alt", "");
    expect(img).toHaveAttribute("src", "https://example.com/alice.png");

    fireEvent.error(img!);
    expect(avatar.getAttribute("data-tone")).toMatch(/^[0-5]$/);
    expect(avatar.querySelector("img")).toBeNull();
    expect(avatar).toHaveTextContent("A");

    rerender(
      <TooltipProvider delay={0}>
        <CommitAuthorAvatar
          authorName="Alice"
          avatarUrl="https://example.com/alice-v2.png"
        />
      </TooltipProvider>,
    );

    const updatedAvatar = screen.getByRole("img", { name: "Alice" });
    expect(updatedAvatar).toBe(avatar);
    expect(updatedAvatar).not.toHaveAttribute("data-tone");
    const nextImg = updatedAvatar.querySelector(
      "img.session-commit-row__avatar-img",
    );
    expect(nextImg).toHaveAttribute("src", "https://example.com/alice-v2.png");
  });

  it("shows Base UI portal tooltip on hover and focus without native title attribute", async () => {
    const user = userEvent.setup();
    renderWithTooltip(<CommitAuthorAvatar authorName="  张三  " />);

    const avatar = screen.getByRole("img", { name: "张三" });
    expect(avatar).not.toHaveAttribute("title");

    await user.hover(avatar);
    expect(await screen.findByText("张三")).toBeInTheDocument();

    await user.unhover(avatar);
    fireEvent.focus(avatar);
    expect(await screen.findByText("张三")).toBeInTheDocument();
  });
});
