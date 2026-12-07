import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/i18n";
import { loadAppStylesheets } from "../../test/browser-stylesheets";
import { runChromeMeasurement } from "../../test/chrome-measurement";
import { CommittedChangesTimeline } from "./workspace-changes-view";
import type { WorkspaceCommitRecord } from "./workspace-commands";

vi.mock("../toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
    update: vi.fn(),
  },
}));

const CHROME_MEASUREMENT_TIMEOUT_MS = 20_000;
const SIDEBAR_WIDTH_PX = 240;
const TRANSPARENT_PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

interface RowMeasurement {
  width: number;
  scrollWidth: number;
  clientWidth: number;
  avatarWidth: number;
  avatarHeight: number;
  avatarRight: number;
  hasAuthorTextNode: boolean;
  hasImg: boolean;
  imgObjectFit: string | null;
  messageScrollWidth: number;
  messageClientWidth: number;
  messageTextOverflow: string;
  messageHeight: number;
  messageFitsInsideRow: boolean;
  hasTag: boolean;
  overlapsContentAndTag: boolean;
  overlapsContentAndAvatar: boolean;
  overlapsTagAndAvatar: boolean;
}

interface TimelineBrowserMeasurement {
  scrollerRight: number;
  scrollerTop: number;
  rows: RowMeasurement[];
  tooltipFound: boolean;
  tooltipText: string;
  tooltipOutsideScroller: boolean;
  tooltipTop: number;
  tooltipBottom: number;
  tooltipWidth: number;
  tooltipHeight: number;
  tooltipTopMostHit: boolean;
}

function makeCommit(
  overrides: Partial<WorkspaceCommitRecord>,
): WorkspaceCommitRecord {
  return {
    hash: overrides.hash ?? "h",
    shortHash: overrides.shortHash ?? "h",
    message: overrides.message ?? "msg",
    authorName: overrides.authorName ?? "Alice",
    authorEmail: overrides.authorEmail ?? null,
    committedAt: overrides.committedAt ?? 0,
    files: overrides.files ?? [],
    isPushed: overrides.isPushed ?? false,
    pushedTo: overrides.pushedTo ?? null,
    isCreatedInWorktree: overrides.isCreatedInWorktree ?? true,
  };
}

async function renderTimelineAndPortalMarkup(): Promise<{
  timelineHtml: string;
  portalHtml: string;
}> {
  const user = userEvent.setup();
  const commits: WorkspaceCommitRecord[] = [
    makeCommit({
      hash: "c1-short",
      message: "fix: typo",
      authorName: "Alice",
      authorEmail: "alice@example.com",
    }),
    makeCommit({
      hash: "c2-long",
      message:
        "feat: implement very long commit subject line that must truncate cleanly in narrow sidebar",
      authorName: "kafka0102",
      authorEmail: "kafka@example.com",
    }),
    makeCommit({
      hash: "c3-pushed",
      message: "chore: sync upstream changes and verify remote tag alignment",
      authorName: "张三",
      isPushed: true,
      pushedTo: "origin/main",
    }),
    makeCommit({
      hash: "c4-base",
      message: "init: base fork point commit message with long label",
      authorName: "Bob",
      authorEmail: "bob@example.com",
      isCreatedInWorktree: false,
    }),
  ];
  const authorAvatars = new Map<string, string | null>([
    ["email:kafka@example.com", TRANSPARENT_PNG_DATA_URI],
  ]);

  const { container } = render(
    <I18nProvider initialLocale="zh">
      <CommittedChangesTimeline
        authorAvatars={authorAvatars}
        baseBranch="feature/very-long-base-branch-name"
        commits={commits}
        errorMessage={null}
        expandedCommitHashes={new Set()}
        isLoading={false}
        isWorktree={true}
        onOpenCommittedChangedFile={() => {}}
        onToggleCommit={() => {}}
      />
    </I18nProvider>,
  );

  try {
    const firstAvatar = screen.getByRole("img", { name: "Alice" });
    await user.hover(firstAvatar);
    const popup = await screen.findByText("Alice");
    const tooltipContent = popup.closest("[data-slot='tooltip-content']");
    const portalRoot =
      tooltipContent?.closest("[data-base-ui-portal]") ??
      tooltipContent?.parentElement?.parentElement ??
      tooltipContent?.parentElement;

    return {
      timelineHtml: container.innerHTML,
      portalHtml: portalRoot ? portalRoot.outerHTML : "",
    };
  } finally {
    cleanup();
  }
}

function stylesheet(): string {
  return loadAppStylesheets(
    [
      "src/shared/styles/tokens.css",
      "src/shared/styles/code-workspace.css",
      "src/shared/styles/session-side-panel.css",
    ],
    { includeAppCss: true },
  );
}

async function measureNarrowTimelineInChrome(): Promise<TimelineBrowserMeasurement> {
  const { timelineHtml, portalHtml } = await renderTimelineAndPortalMarkup();

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
@layer utilities {
  .isolate { isolation: isolate; }
  .z-50 { z-index: 50; }
  .inline-flex { display: inline-flex; }
  .w-fit { width: fit-content; }
  .max-w-xs { max-width: 20rem; }
  .items-center { align-items: center; }
  .gap-1\\.5 { gap: 6px; }
  .rounded-md { border-radius: 6px; }
  .bg-foreground { background-color: var(--foreground); }
  .px-3 { padding-inline: 12px; }
  .py-1\\.5 { padding-block: 6px; }
  .text-xs { font-size: 12px; line-height: 16px; }
  .text-background { color: var(--background); }
}
${stylesheet()}
html, body { width: 800px; height: 600px; margin: 0; }
.measure-stage {
  padding: 48px 20px 20px;
}
.measure-sidebar {
  width: ${SIDEBAR_WIDTH_PX}px;
  height: 200px;
}
</style>
</head>
<body>
<div class="measure-stage">
  <aside class="code-workspace__sidebar measure-sidebar">
    <div id="scroller" class="code-workspace__changes-view">
      ${timelineHtml}
    </div>
  </aside>
</div>
${portalHtml}
<pre id="out" style="display:none"></pre>
<script>
const epsilon = 0.5;
const scroller = document.getElementById("scroller");
const scrollerRect = scroller.getBoundingClientRect();
const rowEls = [...scroller.querySelectorAll(".session-commit-row")];

const overlaps = (a, b) =>
  a.left < b.right - epsilon &&
  a.right > b.left + epsilon &&
  a.top < b.bottom - epsilon &&
  a.bottom > b.top + epsilon;

const rows = rowEls.map((row) => {
  const rowRect = row.getBoundingClientRect();
  const content = row.querySelector(".session-commit-row__content");
  const message = row.querySelector(".session-commit-row__message");
  const tag = row.querySelector(".session-commit-row__remote-tag, .session-commit-row__base-tag");
  const avatar = row.querySelector(".session-commit-row__avatar");
  const img = avatar?.querySelector("img.session-commit-row__avatar-img") ?? null;

  const contentRect = content.getBoundingClientRect();
  const messageRect = message.getBoundingClientRect();
  const avatarRect = avatar.getBoundingClientRect();
  const tagRect = tag ? tag.getBoundingClientRect() : null;

  return {
    width: rowRect.width,
    scrollWidth: row.scrollWidth,
    clientWidth: row.clientWidth,
    avatarWidth: avatarRect.width,
    avatarHeight: avatarRect.height,
    avatarRight: avatarRect.right,
    hasAuthorTextNode: row.querySelector(".session-commit-row__author") !== null,
    hasImg: img !== null,
    imgObjectFit: img ? getComputedStyle(img).objectFit : null,
    messageScrollWidth: message.scrollWidth,
    messageClientWidth: message.clientWidth,
    messageTextOverflow: getComputedStyle(message).textOverflow,
    messageHeight: messageRect.height,
    messageFitsInsideRow:
      messageRect.right <= rowRect.right + epsilon &&
      contentRect.right <= rowRect.right + epsilon,
    hasTag: tag !== null,
    overlapsContentAndTag: tagRect ? overlaps(contentRect, tagRect) : false,
    overlapsContentAndAvatar: overlaps(contentRect, avatarRect),
    overlapsTagAndAvatar: tagRect ? overlaps(tagRect, avatarRect) : false,
  };
});

const tooltipPopup = document.querySelector("[data-slot='tooltip-content']");
let tooltipStats = {
  tooltipFound: false,
  tooltipText: "",
  tooltipOutsideScroller: false,
  tooltipTop: -1,
  tooltipBottom: -1,
  tooltipWidth: 0,
  tooltipHeight: 0,
  tooltipTopMostHit: false,
};

if (tooltipPopup && rowEls[0]) {
  const firstAvatarRect = rowEls[0].querySelector(".session-commit-row__avatar").getBoundingClientRect();
  const positioner = tooltipPopup.parentElement;
  positioner.style.position = "fixed";
  positioner.style.transform = "none";
  positioner.style.margin = "0";
  positioner.style.left = "0px";
  positioner.style.top = "0px";
  const initialRect = tooltipPopup.getBoundingClientRect();
  positioner.style.left = Math.round(firstAvatarRect.right - initialRect.width) + "px";
  positioner.style.top = Math.round(firstAvatarRect.top - initialRect.height - 4) + "px";

  const finalRect = tooltipPopup.getBoundingClientRect();
  const centerHit = document.elementFromPoint(
    Math.round((finalRect.left + finalRect.right) / 2),
    Math.round((finalRect.top + finalRect.bottom) / 2),
  );
  tooltipStats = {
    tooltipFound: true,
    tooltipText: tooltipPopup.textContent.trim(),
    tooltipOutsideScroller: !scroller.contains(tooltipPopup),
    tooltipTop: finalRect.top,
    tooltipBottom: finalRect.bottom,
    tooltipWidth: finalRect.width,
    tooltipHeight: finalRect.height,
    tooltipTopMostHit: !!(centerHit && tooltipPopup.contains(centerHit)),
  };
}

document.getElementById("out").textContent = JSON.stringify({
  scrollerRight: scrollerRect.right,
  scrollerTop: scrollerRect.top,
  rows,
  ...tooltipStats,
});
</script>
</body>
</html>`;

  return runChromeMeasurement<TimelineBrowserMeasurement>({
    html,
    tempPrefix: "redwhisk-commit-avatar-",
    fileName: "layout.html",
    windowSize: "800,600",
    extraArgs: ["--force-device-scale-factor=1"],
    timeoutMs: CHROME_MEASUREMENT_TIMEOUT_MS,
    label: "commit row avatar layout",
  });
}

describe("提交行作者头像与标签真实浏览器布局", { retry: 1 }, () => {
  it(
    "240px 窄侧栏下 4 类提交行右对齐 16×16 头像、不重叠且 Portal Tooltip 不被滚动容器裁切",
    async () => {
      const measured = await measureNarrowTimelineInChrome();

      expect(measured.rows).toHaveLength(4);
      const avatarRights = measured.rows.map((row) => row.avatarRight);
      const rightSpread = Math.max(...avatarRights) - Math.min(...avatarRights);
      expect(rightSpread).toBeLessThanOrEqual(1);

      for (const row of measured.rows) {
        expect(row.hasAuthorTextNode).toBe(false);
        expect(Math.abs(row.avatarWidth - 16)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(row.avatarHeight - 16)).toBeLessThanOrEqual(0.5);
        expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
        expect(row.messageFitsInsideRow).toBe(true);
        expect(row.overlapsContentAndTag).toBe(false);
        expect(row.overlapsContentAndAvatar).toBe(false);
        expect(row.overlapsTagAndAvatar).toBe(false);
      }

      const [, longRow, pushedRow, baseRow] = measured.rows;
      expect(longRow.hasImg).toBe(true);
      expect(longRow.imgObjectFit).toBe("cover");
      expect(longRow.messageTextOverflow).toBe("ellipsis");
      expect(longRow.messageScrollWidth).toBeGreaterThan(
        longRow.messageClientWidth,
      );
      expect(longRow.messageHeight).toBeLessThan(24);
      expect(pushedRow.hasTag).toBe(true);
      expect(baseRow.hasTag).toBe(true);

      expect(measured.tooltipFound).toBe(true);
      expect(measured.tooltipText).toBe("Alice");
      expect(measured.tooltipOutsideScroller).toBe(true);
      expect(measured.tooltipWidth).toBeGreaterThan(0);
      expect(measured.tooltipHeight).toBeGreaterThan(0);
      expect(measured.tooltipTop).toBeGreaterThanOrEqual(0);
      expect(measured.tooltipTop).toBeLessThan(measured.scrollerTop);
      expect(measured.tooltipTopMostHit).toBe(true);
    },
    CHROME_MEASUREMENT_TIMEOUT_MS,
  );
});
