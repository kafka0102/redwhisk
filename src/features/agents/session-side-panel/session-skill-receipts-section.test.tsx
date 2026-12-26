import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SkillDeliveryReceiptRecord } from "../../../shared/agent-skills/managed-skill-commands";
import * as managedSkillCommands from "../../../shared/agent-skills/managed-skill-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  clearSessionSkillReceiptsCacheForProject,
  clearSessionSkillReceiptsCacheForTest,
} from "./session-skill-receipts-cache";
import { SessionSkillReceiptsSection } from "./session-skill-receipts-section";

function makeReceipt(
  overrides: Partial<SkillDeliveryReceiptRecord> = {},
): SkillDeliveryReceiptRecord {
  return {
    id: 1,
    sessionId: 101,
    skillId: 11,
    sourceKind: "managed",
    skillName: "tdd",
    deliveryMode: "pointer_cli",
    materializedPath: ".codex/skills/tdd",
    byteSize: 1024,
    contentSha256: "abc123",
    verified: true,
    createdAt: 1_700_000_000,
    ...overrides,
  };
}

function renderSection(sessionId: number | null) {
  return render(
    <I18nProvider initialLocale="zh">
      <SessionSkillReceiptsSection sessionId={sessionId} />
    </I18nProvider>,
  );
}

describe("SessionSkillReceiptsSection", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    clearSessionSkillReceiptsCacheForTest();
  });

  it("loads receipts for non-null sessionId and renders skillName, deliveryMode, and verified status", async () => {
    const spy = vi
      .spyOn(managedSkillCommands, "listSessionSkillReceipts")
      .mockResolvedValue({
        receipts: [
          makeReceipt({
            id: 1,
            skillName: "tdd",
            deliveryMode: "pointer_cli",
            verified: true,
          }),
          makeReceipt({
            id: 2,
            skillName: "code-review",
            deliveryMode: "worktree_native_fallback",
            verified: false,
          }),
        ],
      });

    renderSection(101);

    expect(spy).toHaveBeenCalledWith({ sessionId: 101 });
    expect(await screen.findByText("tdd")).toBeInTheDocument();
    expect(screen.getByText("code-review")).toBeInTheDocument();
    expect(screen.getByText(/pointer_cli/)).toBeInTheDocument();
    expect(screen.getByText(/worktree_native_fallback/)).toBeInTheDocument();
    expect(screen.getByTestId("skill-receipt-verified-1")).toHaveAttribute(
      "data-verified",
      "true",
    );
    expect(screen.getByTestId("skill-receipt-verified-2")).toHaveAttribute(
      "data-verified",
      "false",
    );
  });

  it("does not request receipts when sessionId is null", () => {
    const spy = vi
      .spyOn(managedSkillCommands, "listSessionSkillReceipts")
      .mockResolvedValue({ receipts: [] });

    renderSection(null);

    expect(spy).not.toHaveBeenCalled();
    expect(
      screen.getByTestId("session-skill-receipts-empty"),
    ).toBeInTheDocument();
  });

  it("does not request receipts and renders empty state for sessionId <= 0 (0 and -30), including after a positive session", async () => {
    const spy = vi
      .spyOn(managedSkillCommands, "listSessionSkillReceipts")
      .mockResolvedValue({
        receipts: [makeReceipt({ id: 1, sessionId: 101, skillName: "tdd" })],
      });

    for (const nonPositiveId of [0, -30]) {
      const { unmount } = renderSection(nonPositiveId);
      expect(spy).not.toHaveBeenCalled();
      expect(screen.queryByTestId("session-skill-receipts-loading")).toBeNull();
      expect(
        screen.getByTestId("session-skill-receipts-empty"),
      ).toBeInTheDocument();
      unmount();
    }

    const { rerender } = renderSection(101);
    expect(await screen.findByText("tdd")).toBeInTheDocument();
    expect(spy).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSkillReceiptsSection sessionId={-30} />
      </I18nProvider>,
    );
    expect(spy).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("session-skill-receipts-loading")).toBeNull();
    expect(screen.queryByText("tdd")).toBeNull();
    expect(
      screen.getByTestId("session-skill-receipts-empty"),
    ).toBeInTheDocument();
  });

  it("renders empty state safely when receipts list is empty", async () => {
    vi.spyOn(
      managedSkillCommands,
      "listSessionSkillReceipts",
    ).mockResolvedValue({
      receipts: [],
    });

    renderSection(202);

    await waitFor(() => {
      expect(
        screen.getByTestId("session-skill-receipts-empty"),
      ).toBeInTheDocument();
    });
  });

  it("renders readable fallback error state when request rejects", async () => {
    vi.spyOn(
      managedSkillCommands,
      "listSessionSkillReceipts",
    ).mockRejectedValue(new Error("database locked"));

    renderSection(303);

    const errorEl = await screen.findByTestId("session-skill-receipts-error");
    expect(errorEl).toBeInTheDocument();
    expect(errorEl.textContent).toMatch(/database locked/);
  });

  it("ignores stale responses when sessionId changes or component unmounts", async () => {
    let resolveFirst!: (value: {
      receipts: SkillDeliveryReceiptRecord[];
    }) => void;
    let resolveSecond!: (value: {
      receipts: SkillDeliveryReceiptRecord[];
    }) => void;

    const spy = vi
      .spyOn(managedSkillCommands, "listSessionSkillReceipts")
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );

    const { rerender, unmount } = render(
      <I18nProvider initialLocale="zh">
        <SessionSkillReceiptsSection sessionId={1} />
      </I18nProvider>,
    );

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSkillReceiptsSection sessionId={2} />
      </I18nProvider>,
    );

    expect(spy).toHaveBeenNthCalledWith(1, { sessionId: 1 });
    expect(spy).toHaveBeenNthCalledWith(2, { sessionId: 2 });

    resolveSecond({
      receipts: [makeReceipt({ id: 20, sessionId: 2, skillName: "new-skill" })],
    });
    expect(await screen.findByText("new-skill")).toBeInTheDocument();

    resolveFirst({
      receipts: [
        makeReceipt({ id: 10, sessionId: 1, skillName: "stale-skill" }),
      ],
    });
    await waitFor(() => {
      expect(screen.getByText("new-skill")).toBeInTheDocument();
    });
    expect(screen.queryByText("stale-skill")).not.toBeInTheDocument();

    unmount();
  });

  it("reuses cached receipts across remount and scopes invalidation by optional projectId", async () => {
    const spy = vi
      .spyOn(managedSkillCommands, "listSessionSkillReceipts")
      .mockResolvedValueOnce({
        receipts: [makeReceipt({ id: 1, sessionId: 501, skillName: "cached" })],
      })
      .mockResolvedValueOnce({
        receipts: [makeReceipt({ id: 2, sessionId: 501, skillName: "fresh" })],
      });

    const first = render(
      <I18nProvider initialLocale="zh">
        <SessionSkillReceiptsSection projectId={9} sessionId={501} />
      </I18nProvider>,
    );
    expect(await screen.findByText("cached")).toBeInTheDocument();
    first.unmount();

    const second = render(
      <I18nProvider initialLocale="zh">
        <SessionSkillReceiptsSection sessionId={501} />
      </I18nProvider>,
    );
    expect(await screen.findByText("cached")).toBeInTheDocument();
    expect(spy).toHaveBeenCalledTimes(1);
    second.unmount();

    // Unrelated project clear keeps session 501 cached.
    clearSessionSkillReceiptsCacheForProject(10);
    const third = render(
      <I18nProvider initialLocale="zh">
        <SessionSkillReceiptsSection sessionId={501} />
      </I18nProvider>,
    );
    expect(await screen.findByText("cached")).toBeInTheDocument();
    expect(spy).toHaveBeenCalledTimes(1);
    third.unmount();

    clearSessionSkillReceiptsCacheForProject(9);
    render(
      <I18nProvider initialLocale="zh">
        <SessionSkillReceiptsSection projectId={9} sessionId={501} />
      </I18nProvider>,
    );
    expect(await screen.findByText("fresh")).toBeInTheDocument();
    expect(spy).toHaveBeenCalledTimes(2);
  });
});
