import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { loadAppStylesheets } from "../../test/browser-stylesheets";
import {
  buildChromeReactAssets,
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  CHROME_REACT_BUILD_TIMEOUT_MS,
  runChromeReactMeasurement,
  type ChromeReactAssets,
} from "../../test/chrome-react-harness";

const ROOT = process.cwd();

function src(path: string): string {
  return JSON.stringify(resolve(ROOT, "src", path));
}

const HARNESS_SOURCE = `
import { useState } from "react";
import { createRoot } from "react-dom/client";
import ${src("app/app.css")};
import ${src("app/single-window/single-window-workbench-styles.css")};
import { I18nProvider } from ${src("shared/i18n/i18n")};
import { IssueReadOnlyPage } from ${src("features/issues/issue-detail/issue-read-only-page")};
import { IssueProjectLinkRow } from ${src("features/issues/issue-detail/issue-project-link-row")};

const out = document.getElementById("out");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitFor(read, label) {
  for (let index = 0; index < 60; index += 1) {
    const value = read();
    if (value) return value;
    await sleep(25);
  }
  throw new Error("timeout waiting for " + label);
}

function press(element) {
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    const Ctor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
    element.dispatchEvent(
      new Ctor(type, { bubbles: true, cancelable: true, button: 0, pointerType: "mouse", isPrimary: true }),
    );
  }
}

function setTextareaValue(textarea, value) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
  descriptor.set.call(textarea, value);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

function checkNoOverflow(el, label, failures, boundRect) {
  const rect = el.getBoundingClientRect();
  if (el.scrollWidth > el.clientWidth + 1) {
    failures.push(label + " overflow: scrollWidth=" + el.scrollWidth + " > clientWidth=" + el.clientWidth);
  }
  if (boundRect && rect.right > boundRect.right + 1) {
    failures.push(label + " exceeds right bound: " + Math.round(rect.right) + " > " + Math.round(boundRect.right));
  }
}

function checkHitVisible(el, label, failures) {
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    failures.push(label + " invisible rect: " + JSON.stringify(rect));
    return;
  }
  if (rect.left < -1 || rect.top < -1 || rect.right > window.innerWidth + 1 || rect.bottom > window.innerHeight + 1) {
    failures.push(label + " clipped outside viewport: " + JSON.stringify(rect));
  }
  const hit = document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
  if (!hit || !el.contains(hit)) {
    failures.push(label + " occluded by " + (hit ? hit.tagName + "." + String(hit.className) : "none"));
  }
}

const LONG_CODE = "const_long_identifier_without_any_whitespace_".repeat(4);
const NOW = Date.now();

let timelineEntries = [
  {
    actionType: "issue_created", source: "local",
    actor: { actorKind: "system", name: "工作流引擎", agentType: null, avatarPath: null, avatarUrl: null },
    commentBody: null, createdAt: NOW - 50000,
  },
  {
    actionType: "issue_comment_added", source: "local",
    actor: { actorKind: "agent", name: "Codex Runner", agentType: "codex", avatarPath: null, avatarUrl: null },
    commentBody: "Agent 检查完成：\\n\\n\`\`\`sh\\n" + LONG_CODE + "\\n\`\`\`", createdAt: NOW - 30000,
  },
  {
    actionType: "issue_comment_added", source: "local",
    actor: { actorKind: "user", name: "Alice", agentType: null, avatarPath: null, avatarUrl: null },
    commentBody: "收到，准备验证细节。", createdAt: NOW - 10000,
  },
];

window.__invoke = async (command, args) => {
  switch (command) {
    case "get_issue_board_stage_settings":
      return { enablePlanningStage: false, enableBlockedStage: false, enableCancelledStage: false, planningCount: 0, blockedCount: 0, cancelledCount: 0 };
    case "list_project_labels":
      return { labels: [] };
    case "get_issue_detail":
    case "refresh_issue_remote_availability":
      return {
        projection: null,
        linkedChangeRequests: [{ provider: "github", url: "https://github.com/org/repo/pull/88", number: 88, state: "open", checksOk: 3, checksFailed: 0, checksPending: 0, title: "feat: 全宽 PR 流", sourceBranch: "feat/pr-flow", targetBranch: "main" }],
        writebackPending: false, writebackError: null, unavailableBanner: null, links: [], availableSources: [],
      };
    case "get_issue_timeline":
      return { entries: timelineEntries };
    case "add_issue_comment":
      timelineEntries = [...timelineEntries, {
        actionType: "issue_comment_added", source: "local",
        actor: { actorKind: "user", name: "Alice", agentType: null, avatarPath: null, avatarUrl: null },
        commentBody: args?.input?.body ?? "", createdAt: Date.now(),
      }];
      return undefined;
    case "list_agent_sessions":
      return {
        sessions: [
          {
            sessionId: 77,
            number: 19,
            projectId: 1,
            projectName: "RedWhisk",
            issueId: 102,
            issueNumber: 19,
            issueTitle: "已完成 Issue 执行按钮高度验证",
            issueStatus: "completed",
            issueSource: "local",
            issueExternalProvider: null,
            agentProfileId: 3,
            agentProfileName: "Antigravity",
            workflowSkillName: "matt-dev-workflow",
            canCompleteClean: false,
            canCompleteAgentCommit: false,
            title: null,
            agentType: "antigravity",
            displayMode: "json",
            status: "closed",
            attention: "none",
            isTurnRunning: false,
            workspaceMode: "worktree",
            workingDir: "/tmp/repo",
            workspacePath: "/tmp/repo/.worktrees/issue-19-redwhisk",
            originBranch: "main",
            targetBranch: null,
            workspaceBranch: "issue-19-redwhisk",
            worktreeOwner: "redwhisk",
            logPath: "/tmp/session.log",
            runtimeLogPath: null,
            latestOutput: null,
            lastActiveAt: NOW - 5000,
            startedAt: NOW - 60000,
            closedAt: NOW - 5000,
            processingMs: 55000,
            lastOutputAt: NOW - 5000,
            startupModel: "gemini-pro-orchestrator-neon",
            startupModelDisplayName: "Orchestrator (Neon)",
            tokenInput: null,
            tokenOutput: null,
            tokenCache: null,
            providerSessionId: null,
            originalSessionUnavailableReason: null,
            sessionKind: "single_execution",
            parentSessionId: null,
            workflowRunNodeId: null,
          },
        ],
      };
    case "list_workflow_runs":
      return { runs: [] };
    default:
      return undefined;
  }
};

function ReadonlyHarness() {
  const [issue, setIssue] = useState(() => ({
    id: 101, number: 18, projectId: 1, title: "详情页真实排版、超长代码块与评论验证",
    description: "### 复现说明\\n\\n\`\`\`ts\\n" + LONG_CODE + "\\n\`\`\`",
    attachments: [],
    labels: [
      { id: 1, name: "bug", scope: "project", projectId: 1, color: "#2563EB", workflowSkill: null, workflowIds: [], skillIds: [] },
      { id: 2, name: "ui", scope: "project", projectId: 1, color: "#16A34A", workflowSkill: null, workflowIds: [], skillIds: [] },
    ],
    status: "backlog",
    linkedSessionId: null, linkedSessionStatus: null, linkedSessionAttention: null,
    linkedSessionLogPath: null, linkedSessionLatestOutput: null,
    linkedSessionAgentProfileId: null, linkedSessionDisplayMode: null,
    linkedSessionProviderSessionId: null, linkedSessionAgentType: null,
    createdAt: NOW - 60000, updatedAt: NOW - 30000, statusChangedAt: NOW - 30000,
  }));
  return (
    <I18nProvider fixedLocale="zh">
      <div style={{ width: "100vw", height: "100vh", display: "grid", gridTemplateRows: "minmax(0, 1fr)" }}>
        <main className="activity-surface activity-surface--issues">
          <IssueReadOnlyPage
            canOpenAgentsActivity
            errorMessage={null}
            form={{ title: issue.title, description: issue.description, attachments: [], labelIds: [] }}
            hasLinkedSession={false}
            isSaving={false}
            projectName="RedWhisk"
            selectedIssue={issue}
            onAdvanceStatus={(status) => setIssue((prev) => ({ ...prev, status }))}
            onBack={() => undefined}
            onDeleteIssue={() => undefined}
            onDownloadAttachment={() => undefined}
            onEditIssue={() => undefined}
            onOpenLinkedSession={() => undefined}
            onPreviewAttachment={() => undefined}
            onRunIssue={() => undefined}
          />
        </main>
      </div>
    </I18nProvider>
  );
}

async function runReadonlyDetail(root) {
  const failures = [];
  root.render(<ReadonlyHarness />);

  const page = await waitFor(() => document.querySelector(".issue-page--readonly"), "readonly page");
  await waitFor(() => document.querySelectorAll(".issue-timeline__entry").length === 3, "3 timeline entries");
  await sleep(60);

  // 1. 精简顶栏左标题组与右状态下拉无重叠
  const header = page.querySelector(".issue-surface-header--fullscreen");
  checkNoOverflow(header, "readonly header", failures, null);
  const headingRect = header.querySelector(".issue-detail-heading").getBoundingClientRect();
  const actionsRect = header.querySelector(".issue-surface-header__actions").getBoundingClientRect();
  if (headingRect.right > actionsRect.left + 1) {
    failures.push("readonly header heading overlaps actions: " + headingRect.right + " > " + actionsRect.left);
  }

  // 2. 打开 IssueStatusMenu 下拉菜单验证浮层真实可见不裁切
  const statusTrigger = header.querySelector(".issue-dialog__status-trigger");
  press(statusTrigger);
  const statusPopup = await waitFor(() => document.querySelector(".issue-dialog__status-popup"), "status menu popup");
  await sleep(40);
  checkHitVisible(statusPopup, "status menu popup", failures);
  press(statusTrigger);

  // 3. 三类头像左置 24x24 对齐
  const avatars = [
    page.querySelector('.issue-timeline__avatar-box[data-avatar-kind="system"]'),
    page.querySelector('.issue-timeline__avatar-box[data-avatar-kind="agent"]'),
    page.querySelector('.issue-timeline__avatar-box[data-avatar-kind="user"]'),
  ];
  if (avatars.some((el) => !el)) {
    failures.push("missing one of 3 avatar kinds");
  } else {
    const lefts = avatars.map((el) => Math.round(el.getBoundingClientRect().left));
    if (Math.max(...lefts) - Math.min(...lefts) > 1) {
      failures.push("avatars not left-aligned: " + lefts.join(","));
    }
    avatars.forEach((el, idx) => {
      const r = el.getBoundingClientRect();
      if (Math.round(r.width) !== 24 || Math.round(r.height) !== 24) {
        failures.push("avatar " + idx + " expected 24x24, got " + r.width + "x" + r.height);
      }
    });
  }

  // 4. 正文与评论超长 <pre> 仅局部滚动，外层卡片/容器不溢出
  const mainCard = page.querySelector(".issue-page__main--readonly");
  const mainRect = mainCard.getBoundingClientRect();
  const bodyRect = page.querySelector(".issue-page__body--readonly-fullscreen").getBoundingClientRect();
  const descPre = page.querySelector(".issue-detail__description pre");
  const commentPre = page.querySelector(".issue-timeline__comment pre");
  if (!descPre || !commentPre) {
    failures.push("missing descPre or commentPre");
  } else {
    if (descPre.scrollWidth <= descPre.clientWidth) failures.push("descPre did not scroll locally");
    if (commentPre.scrollWidth <= commentPre.clientWidth) failures.push("commentPre did not scroll locally");
  }
  const contentShell = page.querySelector(".issue-page__content-shell--readonly");
  if (contentShell) checkNoOverflow(contentShell, "content shell", failures, bodyRect);
  for (const [sel, label] of [
    [".issue-page__main--readonly", "main article"],
    [".issue-detail__description", "description"],
    [".issue-timeline", "timeline"],
    [".issue-timeline__entry--comment", "comment entry"],
    [".issue-timeline__comment", "comment body"],
  ]) {
    const el = page.querySelector(sel);
    if (el) checkNoOverflow(el, label, failures, mainRect);
  }

  // 5. 本地评论输入提交与实时刷新
  const composerInput = page.querySelector(".issue-comment-composer__input");
  const submitBtn = page.querySelector(".issue-comment-composer__submit");
  setTextareaValue(composerInput, "新增浏览器实测评论");
  await waitFor(() => !submitBtn.disabled, "submit enabled");
  press(submitBtn);
  await waitFor(() => page.querySelectorAll(".issue-timeline__entry").length === 4, "4 timeline entries after comment");

  // 6. 右侧边栏「执行状态」唯一按钮、「Issue 属性」标签行及「远端 Issue」+ 关联远端 Portal 弹窗
  const side = page.querySelector(".issue-page__side--readonly");
  if (page.querySelector(".issue-page__main--readonly .issue-detail__readonly-labels")) {
    failures.push("labels should not render inside main description area");
  }
  const propsCard = side.querySelector('[aria-label="Issue 属性"]');
  if (!propsCard) {
    failures.push("missing Issue 属性 card in side panel");
  } else {
    const dtTexts = [...propsCard.querySelectorAll(".session-issue-panel__meta-row dt")].map((n) => n.textContent);
    if (dtTexts.join("|") !== "创建时间|阶段进入|来源|标签") {
      failures.push("unexpected Issue 属性 dt order: " + dtTexts.join("|"));
    }
    const labelGroup = propsCard.querySelector(".issue-detail__readonly-labels");
    if (!labelGroup) {
      failures.push("missing labels group in Issue 属性");
    } else {
      checkNoOverflow(labelGroup, "Issue 属性 labels", failures, propsCard.getBoundingClientRect());
      for (const chip of labelGroup.querySelectorAll(".issue-detail__readonly-label--colored")) {
        const color = window.getComputedStyle(chip).color;
        if (color !== "rgb(255, 255, 255)") {
          failures.push("colored label text color expected rgb(255, 255, 255), got " + color);
        }
      }
    }
  }
  const launchBtns = [...side.querySelectorAll("button")].filter((b) => b.textContent.includes("启动执行"));
  if (launchBtns.length !== 1) {
    failures.push("expected 1 启动执行 button in side panel, got " + launchBtns.length);
  } else {
    const launchBtn = launchBtns[0];
    const launchStyle = window.getComputedStyle(launchBtn);
    const launchHeight = launchBtn.getBoundingClientRect().height;
    const rootFontSize = window.getComputedStyle(document.documentElement).fontSize;
    if (launchStyle.paddingTop !== "4px" || launchStyle.paddingBottom !== "4px") {
      failures.push("launch button expected vertical padding 4px, got top=" + launchStyle.paddingTop + " bottom=" + launchStyle.paddingBottom);
    }
    if (Math.round(launchHeight) !== 33 || launchHeight < 32.5) {
      failures.push("launch button expected height 33px, got " + launchHeight);
    }
    if (launchStyle.fontSize !== rootFontSize) {
      failures.push("launch button expected fontSize " + rootFontSize + ", got " + launchStyle.fontSize);
    }
    checkNoOverflow(launchBtn, "launch button", failures, side.getBoundingClientRect());
  }
  const linkRemoteBtn = [...side.querySelectorAll("button")].find((b) => b.textContent.includes("关联远端"));
  if (!linkRemoteBtn) {
    failures.push("missing 关联远端 button");
  } else {
    press(linkRemoteBtn);
    const linkDialog = await waitFor(() => document.querySelector('[role="dialog"][data-slot="dialog-content"]'), "link remote dialog");
    await sleep(40);
    if (!document.body.contains(linkDialog)) failures.push("link remote dialog not mounted in body");
    checkHitVisible(linkDialog, "link remote dialog", failures);
  }

  return { failures };
}

async function runLinkedBadgeColorCheck(root) {
  const failures = [];
  const linkedMultica = {
    id: 1, trackerKind: "multica", trackerInstance: "multica.app", scope: "acme/redwhisk",
    externalId: "ext-1", externalNumber: 42, externalKey: "RW-42",
    externalUrl: "https://multica.app/acme/redwhisk/issues/42", role: "origin",
    remoteLifecycle: "open", remoteStatusRaw: "open", remoteRevision: null,
    authorLogin: "alice", assignees: [], labels: [], textSync: "off", progressMode: "off",
    syncStatus: "synced", canWrite: true, canEditComment: true,
    pendingOutboxCount: 0, failedOutboxCount: 0, lastOutboxError: null, syncedAt: NOW,
  };
  root.render(
    <I18nProvider fixedLocale="zh">
      <div className="activity-surface activity-surface--issues">
        <span id="muted-color-probe" style={{ color: "var(--color-text-muted)" }}>probe</span>
        <IssueProjectLinkRow
          isBusy={false}
          isProjectionFallback={false}
          link={linkedMultica}
          linkError={null}
          pendingMerge={false}
          writebackError={null}
          writebackPending={false}
          onRefreshCapabilities={() => undefined}
          onRetryOutbox={() => undefined}
        />
      </div>
    </I18nProvider>,
  );
  const badges = await waitFor(() => {
    const els = [...document.querySelectorAll(".issue-project-links__item-title .issue-detail-side-card__badge")];
    return els.length === 2 ? els : null;
  }, "linked project row badges");
  const expectedMuted = window.getComputedStyle(document.getElementById("muted-color-probe")).color;
  const texts = badges.map((el) => el.textContent);
  if (texts.join("|") !== "MUL|来源") {
    failures.push("unexpected linked badges: " + texts.join("|"));
  }
  for (const badge of badges) {
    const color = window.getComputedStyle(badge).color;
    if (color !== expectedMuted) {
      failures.push("linked badge " + badge.textContent + " color expected " + expectedMuted + ", got " + color);
    }
  }
  return failures;
}

async function runCompletedExecutionButtonCheck(root) {
  const failures = [];
  const completedIssue = {
    id: 102, number: 19, projectId: 1, title: "已完成 Issue 执行按钮高度验证",
    description: "验证已完成 Issue 右侧执行状态主按钮高度与上下内边距。",
    attachments: [], labels: [], status: "completed",
    linkedSessionId: 77, linkedSessionStatus: "closed", linkedSessionAttention: "none",
    linkedSessionLogPath: "/tmp/session.log", linkedSessionLatestOutput: null,
    linkedSessionAgentProfileId: 3, linkedSessionDisplayMode: "json",
    linkedSessionProviderSessionId: null, linkedSessionAgentType: "antigravity",
    createdAt: NOW - 60000, updatedAt: NOW - 5000, statusChangedAt: NOW - 5000,
  };
  root.render(
    <I18nProvider fixedLocale="zh">
      <div style={{ width: "100vw", height: "100vh", display: "grid", gridTemplateRows: "minmax(0, 1fr)" }}>
        <main className="activity-surface activity-surface--issues">
          <IssueReadOnlyPage
            canOpenAgentsActivity
            errorMessage={null}
            form={{ title: completedIssue.title, description: completedIssue.description, attachments: [], labelIds: [] }}
            hasLinkedSession
            isSaving={false}
            projectName="RedWhisk"
            selectedIssue={completedIssue}
            onAdvanceStatus={() => undefined}
            onBack={() => undefined}
            onDeleteIssue={() => undefined}
            onDownloadAttachment={() => undefined}
            onEditIssue={() => undefined}
            onOpenLinkedSession={() => undefined}
            onPreviewAttachment={() => undefined}
            onRunIssue={() => undefined}
          />
        </main>
      </div>
    </I18nProvider>,
  );

  const side = await waitFor(() => document.querySelector(".issue-page__side--readonly"), "completed readonly side panel");
  const goBtn = await waitFor(
    () => [...side.querySelectorAll("button")].find((b) => b.textContent.includes("前往执行页处理")) ?? null,
    "前往执行页处理 button",
  );
  const goStyle = window.getComputedStyle(goBtn);
  const goHeight = goBtn.getBoundingClientRect().height;
  const rootFontSize = window.getComputedStyle(document.documentElement).fontSize;
  if (goStyle.paddingTop !== "4px" || goStyle.paddingBottom !== "4px") {
    failures.push("go-to-execution button expected vertical padding 4px, got top=" + goStyle.paddingTop + " bottom=" + goStyle.paddingBottom);
  }
  if (Math.round(goHeight) !== 33 || goHeight < 32.5) {
    failures.push("go-to-execution button expected height 33px, got " + goHeight);
  }
  if (goStyle.fontSize !== rootFontSize) {
    failures.push("go-to-execution button expected fontSize " + rootFontSize + ", got " + goStyle.fontSize);
  }
  checkNoOverflow(goBtn, "go-to-execution button", failures, side.getBoundingClientRect());
  return failures;
}

async function main() {
  const root = createRoot(document.getElementById("root"));
  try {
    const detail = await runReadonlyDetail(root);
    const badgeFailures = await runLinkedBadgeColorCheck(root);
    const completedBtnFailures = await runCompletedExecutionButtonCheck(root);
    out.textContent = JSON.stringify({ failures: [...detail.failures, ...badgeFailures, ...completedBtnFailures] });
  } catch (error) {
    out.textContent = JSON.stringify({
      failures: ["harness error: " + String(error && error.message).replace(/[<>&]/g, "_")],
    });
  } finally {
    document.body.replaceChildren(out);
  }
}

void main();
`;

interface DetailMeasurement {
  failures: string[];
}

describe("Issues T05 详情页真实排版、局部滚动与浮层验证", () => {
  let assets: ChromeReactAssets;

  beforeAll(async () => {
    assets = await buildChromeReactAssets({
      entryPath: "src/__issues-t05-detail-harness__.jsx",
      entrySource: HARNESS_SOURCE,
      tempPrefix: "redwhisk-issues-t05-detail-build-",
      moduleStubs: {
        "/command-client":
          "export async function invokeCommand(command, args) { return window.__invoke(command, args); }",
        "@tauri-apps/api/core":
          "export async function invoke(command, args) { return window.__invoke(command, args); } export function convertFileSrc(p) { return p; }",
        "@tauri-apps/api/event":
          "export async function listen() { return () => undefined; }",
        "@tauri-apps/plugin-dialog":
          "export async function open() { return null; } export async function save() { return null; }",
        "@tauri-apps/plugin-opener":
          "export async function openUrl() { return undefined; } export async function openPath() { return undefined; }",
      },
    });
  }, CHROME_REACT_BUILD_TIMEOUT_MS + 10_000);

  it("harness CSS 包含 issue-detail.css 关键排版与浮层布局类", () => {
    const css = loadAppStylesheets(["src/shared/styles/issue-detail.css"]);
    expect(css).toContain(".issue-dialog__status-popup");
    expect(css).toContain(".issue-timeline__avatar-box");
    expect(assets.css).toContain(".issue-dialog__status-popup");
  });

  it(
    "顶栏状态菜单浮层不裁切、三类头像左置对齐、超长 pre 局部滚动、本地评论提交与关联远端 Portal 弹窗",
    async () => {
      const measured = await runChromeReactMeasurement<DetailMeasurement>({
        assets,
        tempPrefix: "redwhisk-issues-t05-detail-",
        windowSize: "1280,800",
        label: "issues t05 readonly detail",
      });
      expect(measured.failures).toEqual([]);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
