import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import "../../../shared/styles/issue-detail.css";
import "../../../shared/styles/session-side-panel.css";
import {
  formatIssueDetailTimestamp,
  isPreExecutionIssueStage,
} from "./issue-detail-mode";
import { IssuePropertiesCard } from "./issue-properties-card";

const SAMPLE_CREATED_AT = 1_700_000_000_000;
const SAMPLE_STAGE_ENTERED_AT = 1_700_003_600_000;

function expectedFormattedTimestamp(
  value: number,
  locale: "zh" | "en",
): string {
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(value);
}

describe("isPreExecutionIssueStage", () => {
  it("returns true only for backlog and planning", () => {
    expect(isPreExecutionIssueStage("backlog")).toBe(true);
    expect(isPreExecutionIssueStage("planning")).toBe(true);
  });

  it.each([
    "running",
    "review",
    "blocked",
    "completed",
    "cancelled",
    null,
    undefined,
  ])("returns false for %s", (status) => {
    expect(isPreExecutionIssueStage(status)).toBe(false);
  });
});

describe("formatIssueDetailTimestamp", () => {
  it("formats positive timestamps distinctly for zh and en locales", () => {
    const zhFormatted = formatIssueDetailTimestamp(SAMPLE_CREATED_AT, "zh");
    const enFormatted = formatIssueDetailTimestamp(SAMPLE_CREATED_AT, "en");

    expect(zhFormatted).toBe(
      expectedFormattedTimestamp(SAMPLE_CREATED_AT, "zh"),
    );
    expect(enFormatted).toBe(
      expectedFormattedTimestamp(SAMPLE_CREATED_AT, "en"),
    );
    expect(zhFormatted).not.toBe(enFormatted);
    expect(zhFormatted).not.toBe("—");
  });

  it.each([0, null, undefined, Number.NaN, Number.POSITIVE_INFINITY])(
    "falls back to em-dash for invalid timestamp %s",
    (value) => {
      expect(formatIssueDetailTimestamp(value, "zh")).toBe("—");
      expect(formatIssueDetailTimestamp(value, "en")).toBe("—");
    },
  );
});

describe("IssuePropertiesCard", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders zh region title and createdAt, statusChangedAt, and source rows", () => {
    render(
      <I18nProvider initialLocale="zh">
        <IssuePropertiesCard
          properties={{
            createdAt: SAMPLE_CREATED_AT,
            statusChangedAt: SAMPLE_STAGE_ENTERED_AT,
            sourceLabel: "GitHub",
            labels: [],
          }}
        />
      </I18nProvider>,
    );

    const region = screen.getByRole("region", { name: "Issue 属性" });
    expect(
      within(region).getByRole("heading", { name: "Issue 属性" }),
    ).toBeTruthy();

    const definitions = region.querySelector("dl");
    expect(definitions).not.toBeNull();
    expect(
      Array.from(definitions?.querySelectorAll("dt") ?? []).map(
        (node) => node.textContent,
      ),
    ).toEqual(["创建时间", "阶段进入", "来源"]);
    expect(
      Array.from(definitions?.querySelectorAll("dd") ?? []).map(
        (node) => node.textContent,
      ),
    ).toEqual([
      expectedFormattedTimestamp(SAMPLE_CREATED_AT, "zh"),
      expectedFormattedTimestamp(SAMPLE_STAGE_ENTERED_AT, "zh"),
      "GitHub",
    ]);
    expect(within(region).queryByRole("group", { name: "标签" })).toBeNull();
  });

  it("renders en labels and em-dash fallback when timestamp is 0", () => {
    render(
      <I18nProvider initialLocale="en">
        <IssuePropertiesCard
          properties={{
            createdAt: 0,
            statusChangedAt: SAMPLE_STAGE_ENTERED_AT,
            sourceLabel: "Local",
            labels: [],
          }}
        />
      </I18nProvider>,
    );

    const region = screen.getByRole("region", { name: "Issue Properties" });
    const definitions = region.querySelector("dl");
    expect(definitions).not.toBeNull();
    expect(
      Array.from(definitions?.querySelectorAll("dt") ?? []).map(
        (node) => node.textContent,
      ),
    ).toEqual(["Created", "Stage Entered", "Source"]);
    expect(
      Array.from(definitions?.querySelectorAll("dd") ?? []).map(
        (node) => node.textContent,
      ),
    ).toEqual([
      "—",
      expectedFormattedTimestamp(SAMPLE_STAGE_ENTERED_AT, "en"),
      "Local",
    ]);
    expect(within(region).queryByRole("group", { name: "Labels" })).toBeNull();
  });

  it("renders zh labels row below source with colored and uncolored tag pills", () => {
    render(
      <I18nProvider initialLocale="zh">
        <IssuePropertiesCard
          properties={{
            createdAt: SAMPLE_CREATED_AT,
            statusChangedAt: SAMPLE_STAGE_ENTERED_AT,
            sourceLabel: "GitHub",
            labels: [
              { name: "bug", color: "#E11D48" },
              { name: "feature", color: "#2563EB" },
              { name: "sync", color: null },
            ],
          }}
        />
      </I18nProvider>,
    );

    const region = screen.getByRole("region", { name: "Issue 属性" });
    const definitions = region.querySelector("dl");
    expect(definitions).not.toBeNull();
    expect(
      Array.from(definitions?.querySelectorAll("dt") ?? []).map(
        (node) => node.textContent,
      ),
    ).toEqual(["创建时间", "阶段进入", "来源", "标签"]);

    const dds = Array.from(definitions?.querySelectorAll("dd") ?? []);
    expect(dds).toHaveLength(4);
    const labelGroup = within(dds[3]).getByRole("group", { name: "标签" });
    const chips = Array.from(
      labelGroup.querySelectorAll(".issue-detail__readonly-label"),
    );
    expect(chips.map((chip) => chip.textContent)).toEqual([
      "bug",
      "feature",
      "sync",
    ]);
    expect(chips[0]).toHaveClass("issue-detail__readonly-label--colored");
    expect(chips[0]).toHaveStyle({ backgroundColor: "#E11D48" });
    expect(window.getComputedStyle(chips[0]).color).toBe("rgb(255, 255, 255)");
    expect(chips[1]).toHaveClass("issue-detail__readonly-label--colored");
    expect(chips[1]).toHaveStyle({ backgroundColor: "#2563EB" });
    expect(window.getComputedStyle(chips[1]).color).toBe("rgb(255, 255, 255)");
    expect(chips[2]).not.toHaveClass("issue-detail__readonly-label--colored");
    expect(chips[2].getAttribute("style") ?? "").not.toMatch(/background/i);
  });

  it("renders en Labels row below Source when labels are present", () => {
    render(
      <I18nProvider initialLocale="en">
        <IssuePropertiesCard
          properties={{
            createdAt: SAMPLE_CREATED_AT,
            statusChangedAt: SAMPLE_STAGE_ENTERED_AT,
            sourceLabel: "Local",
            labels: [{ name: "enhancement", color: "#16A34A" }],
          }}
        />
      </I18nProvider>,
    );

    const region = screen.getByRole("region", { name: "Issue Properties" });
    const definitions = region.querySelector("dl");
    expect(
      Array.from(definitions?.querySelectorAll("dt") ?? []).map(
        (node) => node.textContent,
      ),
    ).toEqual(["Created", "Stage Entered", "Source", "Labels"]);
    const labelGroup = within(region).getByRole("group", { name: "Labels" });
    expect(within(labelGroup).getByText("enhancement")).toHaveStyle({
      backgroundColor: "#16A34A",
    });
  });
});
