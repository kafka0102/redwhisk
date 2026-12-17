import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Writable } from "node:stream";
import { createRef, type CSSProperties, type ReactElement } from "react";
import { renderToPipeableStream, renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SessionSidePanel } from "../../features/agents/session-side-panel/session-side-panel";
import { SessionTopbarActions } from "../../features/agents/session-pane/session-topbar-actions";
import { SessionWorkspaceTabs } from "../../features/agents/session-workspace/session-workspace-tabs";
import { SingleWindowDraftView } from "../../features/agents/single-window/single-window-draft-view";
import { SingleWindowSessionsPane } from "../../features/agents/single-window/single-window-sessions-pane";
import { IssueEditablePage } from "../../features/issues/issue-detail/issue-editable-page";
import { IssueReadOnlyPage } from "../../features/issues/issue-detail/issue-read-only-page";
import { ChangeRequestDetailHeader } from "../../features/issues/change-request-detail-header";
import { IssueBoardHeader } from "../../features/issues/issue-board-header";
import { EMPTY_FORM } from "../../features/issues/issue-activity-types";
import { UnifiedSettingsActivity } from "../../features/settings/unified-settings-activity";
import { I18nProvider } from "../../shared/i18n/i18n";
import { makeAgentSession } from "../../test/agent-session-fixture";
import { loadAppStylesheets } from "../../test/browser-stylesheets";
import {
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  runChromeMeasurement,
} from "../../test/chrome-measurement";
import { TAURI_DRAG_REGION_BROWSER_SCRIPT } from "../../test/tauri-drag-region";
import type { ProjectSummary } from "../app";
import { SingleWindowActivityBar } from "./single-window-activity-bar";
import { SingleWindowGlobalIssuesBoard } from "./single-window-global-issues-board";
import { SingleWindowHeader } from "./single-window-header";
import { SingleWindowIssuesView } from "./single-window-issues-view";
import { SingleWindowProjectGuide } from "./single-window-project-guide";
import { SingleWindowSidebar } from "./single-window-sidebar";
import { SingleWindowWorkspaceProjectView } from "./single-window-workspace-project-view";

interface DragProbePoint {
  target: string | null;
  dragged: boolean;
}

interface DragRegionBrowserMeasurement {
  headerTrafficLightBlank: DragProbePoint;
  headerBrandLogo: DragProbePoint;
  headerProjectTrigger: DragProbePoint;
  headerRightBlank: DragProbePoint;
  activityBarPrimaryBtn: DragProbePoint;
  activityBarSettingsBtn: DragProbePoint;
  leftSidebarChromeAbsent: boolean;
  leftSidebarHeadBlank: DragProbePoint;
  leftSidebarStatusTab: DragProbePoint;
  leftSidebarCollapseBtn: DragProbePoint;
  sessionTopbarMiddleBlank: DragProbePoint;
  sessionPrimaryTab: DragProbePoint;
  sessionClosableTabText: DragProbePoint;
  sessionClosableTabEdge: DragProbePoint;
  sessionClosableTabCloseBtn: DragProbePoint;
  sessionAddBtn: DragProbePoint;
  sessionRightActionsGap: DragProbePoint;
  sessionRightActionsDisabledBtn: DragProbePoint;
  sessionRightActionsBtn: DragProbePoint;
  sessionSidePanelSplitterTop: DragProbePoint;
  sessionSidePanelTabsBlank: DragProbePoint;
  sessionSidePanelTabBtn: DragProbePoint;
  sessionEmptyTopStrip: DragProbePoint;
  sessionEmptyCenterHint: DragProbePoint;
  draftTopbarBlank: DragProbePoint;
  draftProjectPillName: DragProbePoint;
  draftSegmentedBtn: DragProbePoint;
  draftSegmentedGap: DragProbePoint;
  workspaceCodeGuideTopStrip: DragProbePoint;
  workspaceCodeGuideCardBtn: DragProbePoint;
  globalIssuesHeaderBlank: DragProbePoint;
  globalIssuesHeaderTitle: DragProbePoint;
  globalIssuesActionsGap: DragProbePoint;
  globalIssuesActionBtn: DragProbePoint;
  singleProjectIssuesHeaderBlank: DragProbePoint;
  singleProjectIssuesTitle: DragProbePoint;
  singleProjectIssuesPrBtn: DragProbePoint;
  singleProjectIssuesActionBtn: DragProbePoint;
  singleProjectIssueEditBlank: DragProbePoint;
  singleProjectIssueEditTitle: DragProbePoint;
  singleProjectIssueEditBackBtn: DragProbePoint;
  singleProjectIssueReadonlyBlank: DragProbePoint;
  singleProjectIssueReadonlyTitle: DragProbePoint;
  singleProjectIssueReadonlyBackBtn: DragProbePoint;
  issuesDrillOuterHeaderAbsent: boolean;
  issuesDrillBarAbsent: boolean;
  issuesDrillInnerBoardHeaderAbsent: boolean;
  issuesDrillEditHeaderBlank: DragProbePoint;
  allPrsOuterHeaderAbsent: boolean;
  allPrsDetailInnerHeaderBlank: DragProbePoint;
  prsDetailHeaderBlank: DragProbePoint;
  prsDetailHeaderTitle: DragProbePoint;
  prsDetailBackBtn: DragProbePoint;
  projectGuideTopStrip: DragProbePoint;
  projectGuideCardBtn: DragProbePoint;
  settingsMenuDragStripAbsent: boolean;
  settingsContentDragStripAbsent: boolean;
  settingsMenuTopArea: DragProbePoint;
  settingsMenuFirstItemTargetIsBtn: boolean;
  settingsSplitterTop: DragProbePoint;
  settingsContentTopArea: DragProbePoint;
  settingsSectionHeaderActionBtn: DragProbePoint;
  settingsAboutVerticalCenterDelta: number;
  settingsAboutPanelStretched: boolean;
  collapsedExpandAnchorEdge: DragProbePoint;
  collapsedExpandBtn: DragProbePoint;
  collapsedTopbarRightOfAnchor: DragProbePoint;
}

const PROJECTS: ProjectSummary[] = [
  {
    id: 1,
    name: "redwhisk",
    path: "/tmp/redwhisk",
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    recentOpenedAt: "2026-12-07T00:00:00Z",
    status: "available",
  },
];

const SESSION = makeAgentSession({
  sessionId: 101,
  projectId: 1,
  projectName: "redwhisk",
  title: "测试会话",
  status: "running",
});

function noop(): void {}

function stylesheet(): string {
  const base = loadAppStylesheets(
    [
      "src/shared/styles/tokens.css",
      "src/shared/styles/workbench-shell.css",
      "src/shared/styles/settings.css",
      "src/shared/styles/issues-board.css",
      "src/shared/styles/change-request-detail.css",
      "src/shared/styles/issue-detail.css",
      "src/shared/styles/session-shell.css",
      "src/shared/styles/session-side-panel.css",
      "src/shared/styles/global-responsive.css",
    ],
    { includeAppCss: true },
  );
  const singleWindowCss = readFileSync(
    resolve(process.cwd(), "src/app/single-window/single-window-workbench.css"),
    "utf8",
  );
  const draftCss = readFileSync(
    resolve(
      process.cwd(),
      "src/features/agents/single-window/single-window-draft.css",
    ),
    "utf8",
  );
  return `${base}\n${singleWindowCss}\n${draftCss}`;
}

function renderMarkup(node: ReactElement): string {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="zh">{node}</I18nProvider>,
  );
}

function renderMarkupAsync(node: ReactElement): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let settled = false;
    let hasError = false;
    let firstError: unknown = null;
    let abortStream: (() => void) | null = null;

    const writable = new Writable({
      write(chunk: Uint8Array | string, _encoding, callback) {
        chunks.push(
          typeof chunk === "string"
            ? Buffer.from(chunk, "utf8")
            : Buffer.from(chunk),
        );
        callback();
      },
    });

    const fail = (error: unknown): void => {
      if (settled) {
        return;
      }
      settled = true;
      writable.destroy();
      reject(error);
    };

    writable.on("error", fail);
    writable.on("finish", () => {
      if (settled) {
        return;
      }
      if (hasError) {
        fail(firstError);
        return;
      }
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });

    const { pipe, abort } = renderToPipeableStream(
      <I18nProvider initialLocale="zh">{node}</I18nProvider>,
      {
        onAllReady() {
          if (settled) {
            return;
          }
          if (hasError) {
            abortStream?.();
            fail(firstError);
            return;
          }
          pipe(writable);
        },
        onShellError(error) {
          fail(error);
        },
        onError(error) {
          if (!hasError) {
            hasError = true;
            firstError = error;
          }
        },
      },
    );
    abortStream = abort;
  });
}

async function measureDragRegions(): Promise<DragRegionBrowserMeasurement> {
  const headerMarkup = renderMarkup(
    <SingleWindowHeader
      projects={PROJECTS}
      projectScope={1}
      onSelectProjectScope={noop}
      onRequestAddProject={noop}
    />,
  );

  const activityBarMarkup = renderMarkup(
    <SingleWindowActivityBar
      activeView="sessions"
      onSelectPrimaryView={noop}
    />,
  );

  const sidebarMarkup = renderMarkup(
    <SingleWindowSidebar
      projects={PROJECTS}
      allSessions={[SESSION]}
      projectScope="all"
      statusTab="running"
      selectedSessionId={SESSION.sessionId}
      isDraftActive={false}
      onToggleCollapse={noop}
      onStartDraft={noop}
      onSelectStatusTab={noop}
      onSelectSession={noop}
      onRequestAddProject={noop}
    />,
  );

  const sessionWithSidePanelMarkup = renderMarkup(
    <section
      className="agents-workspace agents-workspace--with-side-panel"
      style={{ "--session-side-panel-width": "380px" } as CSSProperties}
    >
      <div className="agents-terminal-pane agents-terminal-pane--single-row">
        <div className="agents-session-main-stack">
          <div className="agents-terminal-host session-workspace-host">
            <SessionWorkspaceTabs
              activeTab="session"
              changeTab={null}
              fileTab={{
                fileName: "app.tsx",
                filePath: "/tmp/redwhisk/src/app.tsx",
                content: null,
                isLoading: false,
                errorMessage: null,
              }}
              projectId={1}
              sessionAgentType="codex"
              sessionContent={<div>Session body</div>}
              sessionId={101}
              singleRowTopbar
              toolTabs={[]}
              rightActions={
                <SessionTopbarActions
                  canRenderSidePanelToggle
                  canRenderTransitionButton
                  canRenderTransitionMenu={false}
                  isDeletingSession={false}
                  isRenamingSessionTitle={false}
                  isSidePanelOpen
                  isStandaloneSession={false}
                  isTransitionMenuOpen={false}
                  isTransitionPending
                  sessionId={101}
                  transitionButtonLabel="待验收"
                  transitionMenuOptions={[]}
                  transitionPhase="running"
                  variant="single-row"
                  onDeleteSession={noop}
                  onRequestRenameSession={noop}
                  onToggleSidePanel={noop}
                  onToggleTransitionMenu={noop}
                  onTransitionAction={noop}
                  onTransitionMainAction={noop}
                />
              }
              onCloseTab={noop}
              onCreateBrowserTab={noop}
              onCreateTerminalTab={noop}
              onSelectTab={noop}
            />
          </div>
        </div>
      </div>
      <div
        className="session-side-panel-splitter"
        role="separator"
        tabIndex={0}
      />
      <SessionSidePanel
        activeTab="issue"
        changes={[]}
        dragRegion
        changesErrorMessage={null}
        commitHistory={[]}
        commitHistoryErrorMessage={null}
        fileTree={[]}
        fileTreeErrorMessage={null}
        isChangesLoading={false}
        isCommitFromWorktree={false}
        isCommitHistoryLoading={false}
        isCommittedChangesExpanded={false}
        isFileTreeLoading={false}
        isUncommittedChangesExpanded={false}
        linkedIssue={null}
        projectId={1}
        session={SESSION}
        isOpeningOriginalSession={false}
        onActiveTabChange={noop}
        onOpenChangedFile={noop}
        onOpenCommittedChangedFile={noop}
        onOpenFile={noop}
        onOpenIssue={noop}
        onToggleCommittedChangesExpanded={noop}
        onToggleUncommittedChangesExpanded={noop}
      />
    </section>,
  );

  const sessionEmptyMarkup = renderMarkup(
    <SingleWindowSessionsPane
      allSessions={[]}
      setAllSessions={noop}
      selectedSession={null}
      refreshSessions={async () => []}
    />,
  );

  const draftMarkup = renderMarkup(
    <SingleWindowDraftView project={PROJECTS[0]} onSessionCreated={noop} />,
  );

  const workspaceCodeGuideMarkup = renderMarkup(
    <SingleWindowWorkspaceProjectView
      mode="code"
      projects={PROJECTS}
      projectScope="all"
      effectiveProject={null}
      onSelectWorkspaceProject={noop}
      onBackToWorkspaceProjectList={noop}
      onRequestAddProject={noop}
    />,
  );

  const globalIssuesMarkup = renderMarkup(
    <SingleWindowGlobalIssuesBoard
      projects={PROJECTS}
      onOpenIssue={noop}
      onCreateIssueInProject={noop}
      onRequestAddProject={noop}
    />,
  );

  const singleProjectIssuesMarkup = renderMarkup(
    <SingleWindowIssuesView
      projects={PROJECTS}
      projectScope={1}
      issuesDrill={null}
      requestedIssue={null}
      issueCreateRequest={null}
      onAnchorProject={noop}
      onRequestAddProject={noop}
      onOpenAgentSession={noop}
      onOpenIssueInProject={noop}
      onCreateIssueInProject={noop}
      onExitIssuesDrill={noop}
      onOpenProjectSettingsLabels={noop}
      onOpenProjectSettings={noop}
    />,
  );

  const singleProjectIssuesWithActionsMarkup = renderMarkup(
    <IssueBoardHeader
      issueCount={2}
      pane="issues"
      dragRegion
      onPaneChange={noop}
      actions={<button type="button">Sync</button>}
    />,
  );

  const singleProjectIssueEditMarkup = renderMarkup(
    <IssueEditablePage
      mode="edit"
      form={EMPTY_FORM}
      dragRegion
      isSaving={false}
      errorMessage={null}
      titleError={null}
      availableLabels={[]}
      isLoadingLabels={false}
      labelsErrorMessage={null}
      titleInputRef={createRef()}
      selectedIssue={null}
      onCancel={noop}
      onSubmit={noop}
      onFormChange={noop}
      onSelectAttachment={async () => null}
      onPreviewAttachment={noop}
      onDownloadAttachment={noop}
      onRemoveAttachment={noop}
      projectId={1}
    />,
  );

  const singleProjectIssueReadonlyMarkup = renderMarkup(
    <IssueReadOnlyPage
      form={EMPTY_FORM}
      selectedIssue={null}
      dragRegion
      isSaving={false}
      errorMessage={null}
      hasLinkedSession={false}
      canOpenAgentsActivity={false}
      onBack={noop}
      onPreviewAttachment={noop}
      onDownloadAttachment={noop}
      onAdvanceStatus={noop}
      onDeleteIssue={noop}
      onEditIssue={noop}
      onOpenLinkedSession={noop}
    />,
  );

  const issuesDrillMarkup = renderMarkup(
    <SingleWindowIssuesView
      projects={PROJECTS}
      projectScope="all"
      issuesDrill={{ projectId: 1 }}
      requestedIssue={null}
      issueCreateRequest={null}
      onAnchorProject={noop}
      onRequestAddProject={noop}
      onOpenAgentSession={noop}
      onOpenIssueInProject={noop}
      onCreateIssueInProject={noop}
      onExitIssuesDrill={noop}
      onOpenProjectSettingsLabels={noop}
      onOpenProjectSettings={noop}
    />,
  );

  const allIssueEditHeaderMarkup = renderMarkup(
    <IssueEditablePage
      mode="edit"
      form={EMPTY_FORM}
      isSaving={false}
      errorMessage={null}
      titleError={null}
      availableLabels={[]}
      isLoadingLabels={false}
      labelsErrorMessage={null}
      titleInputRef={createRef()}
      selectedIssue={null}
      onCancel={noop}
      onSubmit={noop}
      onFormChange={noop}
      onSelectAttachment={async () => null}
      onPreviewAttachment={noop}
      onDownloadAttachment={noop}
      onRemoveAttachment={noop}
      projectId={1}
    />,
  );

  const allPrsDetailMarkup = await renderMarkupAsync(
    <SingleWindowIssuesView
      projects={PROJECTS}
      projectScope="all"
      issuesDrill={null}
      requestedIssue={null}
      issueCreateRequest={null}
      prsOpenDetail={{ projectId: 1, provider: "github", number: 12 }}
      onAnchorProject={noop}
      onRequestAddProject={noop}
      onOpenAgentSession={noop}
      onOpenIssueInProject={noop}
      onCreateIssueInProject={noop}
      onExitIssuesDrill={noop}
      onOpenProjectSettingsLabels={noop}
      onOpenProjectSettings={noop}
    />,
  );

  const prsDetailLoadedHeaderMarkup = renderMarkup(
    <ChangeRequestDetailHeader
      number={12}
      title="修复顶部拖拽"
      url="https://github.com/org/repo/pull/12"
      provider="github"
      state="open"
      showActions
      dragRegion
      onBack={noop}
    />,
  );

  const projectGuideMarkup = renderMarkup(
    <SingleWindowProjectGuide
      projects={PROJECTS}
      onAnchorProject={noop}
      onRequestAddProject={noop}
    />,
  );

  const settingsAgentsMarkup = renderMarkup(
    <UnifiedSettingsActivity
      activeSection="general"
      activeProject={PROJECTS[0]}
      projects={PROJECTS}
    />,
  );

  const settingsAboutMarkup = renderMarkup(
    <UnifiedSettingsActivity
      activeSection="about"
      activeProject={PROJECTS[0]}
      projects={PROJECTS}
    />,
  );

  const viewsPayload = {
    sessionWithSidePanel: sessionWithSidePanelMarkup,
    sessionEmpty: sessionEmptyMarkup,
    draft: draftMarkup,
    workspaceCodeGuide: workspaceCodeGuideMarkup,
    globalIssues: globalIssuesMarkup,
    singleProjectIssues: singleProjectIssuesMarkup,
    singleProjectIssuesWithActions: singleProjectIssuesWithActionsMarkup,
    singleProjectIssueEdit: singleProjectIssueEditMarkup,
    singleProjectIssueReadonly: singleProjectIssueReadonlyMarkup,
    issuesDrill: issuesDrillMarkup,
    allIssueEditHeader: allIssueEditHeaderMarkup,
    allPrsDetail: allPrsDetailMarkup,
    prsDetailLoadedHeader: prsDetailLoadedHeaderMarkup,
    projectGuide: projectGuideMarkup,
    settingsAgents: settingsAgentsMarkup,
    settingsAbout: settingsAboutMarkup,
  };

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${stylesheet()}
html, body, #root { margin: 0; padding: 0; width: 1200px; height: 780px; }
</style>
</head>
<body>
<div id="root">
  <div class="app-shell sw-workbench" id="workbench">
    ${headerMarkup}
    ${activityBarMarkup}
    <div class="workbench__content sw-workbench-body">
      ${sidebarMarkup}
      <main class="sw-main" id="main">
        <div class="sw-main-content" id="slot"></div>
      </main>
    </div>
  </div>
</div>
<pre id="out" style="display:none"></pre>
<script>
const dragCalls = [];
window.__TAURI_INTERNALS__ = {
  invoke(cmd) {
    dragCalls.push(cmd);
    return Promise.resolve();
  }
};
${TAURI_DRAG_REGION_BROWSER_SCRIPT}

const views = ${JSON.stringify(viewsPayload)};
const slot = document.getElementById("slot");
const mainEl = document.getElementById("main");
const workbenchEl = document.getElementById("workbench");

function describeTarget(el) {
  if (!el) return null;
  const cls = typeof el.className === "string" ? el.className.trim() : "";
  return el.tagName.toLowerCase() + (cls ? "." + cls.replace(/\\s+/g, ".") : "");
}

function probePoint(x, y) {
  dragCalls.length = 0;
  const target = document.elementFromPoint(x, y);
  if (!target) return { target: null, dragged: false };
  const ev = new MouseEvent("mousedown", {
    button: 0,
    detail: 1,
    bubbles: true,
    composed: true,
    cancelable: true,
    clientX: x,
    clientY: y,
  });
  target.dispatchEvent(ev);
  return {
    target: describeTarget(target),
    dragged: dragCalls.includes("plugin:window|start_dragging"),
  };
}

function probeRect(el, offsetX, offsetY) {
  const rect = el.getBoundingClientRect();
  const x = offsetX !== undefined ? rect.left + offsetX : rect.left + rect.width / 2;
  const y = offsetY !== undefined ? rect.top + offsetY : rect.top + rect.height / 2;
  return probePoint(Math.round(x), Math.round(y));
}

try {
const swHeader = document.querySelector(".sw-header");
const headerTrafficLightBlank = probeRect(swHeader, 40, 20);
const headerBrandLogo = probeRect(document.querySelector(".sw-header-brand__logo"));
const headerProjectTrigger = probeRect(document.querySelector(".sw-project-trigger--header"));
const headerRightBlank = probeRect(swHeader, Math.round(swHeader.getBoundingClientRect().width - 80), 20);

const activityBarPrimaryBtn = probeRect(document.querySelector(".activity-bar__activities .activity-bar__button"));
const activityBarSettingsBtn = probeRect(document.querySelector(".activity-bar__button--settings"));

slot.innerHTML = views.sessionWithSidePanel;
const leftSidebarChromeAbsent = document.querySelector(".sw-sidebar-chrome") === null;
const sidebarHead = document.querySelector(".sw-sidebar-head");
const statusFilterRect = document.querySelector(".sw-status-filter").getBoundingClientRect();
const headActionsRect = document.querySelector(".sw-sidebar-head__actions").getBoundingClientRect();
const leftSidebarHeadBlank = probePoint(
  Math.round((statusFilterRect.right + headActionsRect.left) / 2),
  Math.round(sidebarHead.getBoundingClientRect().top + 20),
);
const leftSidebarStatusTab = probeRect(document.querySelector(".sw-status-select-trigger"));
const leftSidebarCollapseBtn = probeRect(document.querySelector(".sw-sidebar-collapse-btn"));

const tabsList = document.querySelector(".session-workspace-tabs__list");
const tabsListRect = tabsList.getBoundingClientRect();
const addBtnRect = document.querySelector(".session-workspace-tabs__add").getBoundingClientRect();
const sessionTopbarMiddleBlank = probePoint(
  Math.round((addBtnRect.right + tabsListRect.right) / 2),
  Math.round(tabsListRect.top + tabsListRect.height / 2),
);
const sessionPrimaryTab = probeRect(document.querySelector(".session-workspace-tabs__tab"));
const closableTab = document.querySelector(".session-workspace-tabs__closable-tab");
const sessionClosableTabText = probeRect(closableTab.querySelector(".session-workspace-tabs__label"));
const sessionClosableTabEdge = probeRect(closableTab, 1, 1);
const sessionClosableTabCloseBtn = probeRect(closableTab.querySelector(".session-workspace-tabs__close"));
const sessionAddBtn = probeRect(document.querySelector(".session-workspace-tabs__add"));
const rightActions = document.querySelector(".session-workspace-tabs__right-actions");
const rightActionButtons = rightActions.querySelectorAll("button");
const gapX = Math.round((rightActionButtons[0].getBoundingClientRect().right + rightActionButtons[1].getBoundingClientRect().left) / 2);
const sessionRightActionsGap = probePoint(gapX, Math.round(rightActions.getBoundingClientRect().top + 14));
const sessionRightActionsDisabledBtn = probeRect(rightActions.querySelector("button[disabled]"));
const sessionRightActionsBtn = probeRect(rightActionButtons[rightActionButtons.length - 1]);
const sessionSidePanelSplitterTop = probeRect(document.querySelector(".session-side-panel-splitter"), undefined, 18);
const sidePanelTabs = document.querySelector(".session-side-panel__tabs");
const sidePanelTabBtns = sidePanelTabs.querySelectorAll(".session-side-panel__tab");
const sidePanelBlankX = Math.round((sidePanelTabBtns[sidePanelTabBtns.length - 1].getBoundingClientRect().right + sidePanelTabs.getBoundingClientRect().right) / 2);
const sessionSidePanelTabsBlank = probePoint(sidePanelBlankX, Math.round(sidePanelTabs.getBoundingClientRect().top + 18));
const sessionSidePanelTabBtn = probeRect(sidePanelTabBtns[0]);

slot.innerHTML = views.sessionEmpty;
const sessionEmptyTopStrip = probeRect(document.querySelector(".sw-window-drag-strip"), 200, 18);
const sessionEmptyCenterHint = probeRect(document.querySelector(".single-window-draft__empty-hint"));

slot.innerHTML = views.draft;
const draftTopbar = document.querySelector(".single-window-draft__topbar");
const draftTopbarBlank = probePoint(
  Math.round(draftTopbar.getBoundingClientRect().right - 80),
  Math.round(draftTopbar.getBoundingClientRect().top + 18),
);
const draftProjectPillName = probeRect(document.querySelector(".single-window-draft__project-name"));
const draftSeg = document.querySelector(".single-window-draft__segmented");
const draftSegBtns = draftSeg.querySelectorAll("button");
const draftSegmentedBtn = probeRect(draftSegBtns[0]);
const draftSegmentedGap = probePoint(
  Math.round((draftSegBtns[0].getBoundingClientRect().right + draftSegBtns[1].getBoundingClientRect().left) / 2),
  Math.round(draftSeg.getBoundingClientRect().top + 12),
);

slot.innerHTML = views.workspaceCodeGuide;
const workspaceCodeGuideTopStrip = probeRect(document.querySelector(".sw-window-drag-strip"), 200, 18);
const workspaceCodeGuideCardBtn = probeRect(document.querySelector(".sw-anchor-guide__item"));

slot.innerHTML = views.globalIssues;
const globalHeader = document.querySelector(".sw-global-issues-shell > .issue-surface-header");
const globalIssuesHeaderBlank = probeRect(globalHeader);
const globalIssuesHeaderTitle = probeRect(globalHeader.querySelector(".issue-surface-header__title"));
const globalActions = globalHeader.querySelector(".issue-surface-header__actions");
const globalIssuesActionsGap = probeRect(globalActions, 1, 1);
const globalIssuesActionBtn = probeRect(globalActions.querySelector("button"));

slot.innerHTML = views.singleProjectIssues;
const singleIssuesHeader = document.querySelector(".issue-surface-header--activity");
const singleProjectIssuesHeaderBlank = probeRect(singleIssuesHeader);
const singleProjectIssuesTitle = probeRect(singleIssuesHeader.querySelector(".issue-surface-header__title"));
const singleProjectIssuesPrBtn = probeRect(singleIssuesHeader.querySelector(".issue-board-pr-btn"));
slot.innerHTML = views.singleProjectIssuesWithActions;
const singleProjectIssuesActionBtn = probeRect(document.querySelector(".issue-surface-header__actions button"));

slot.innerHTML = views.singleProjectIssueEdit;
const editHeader = document.querySelector(".issue-surface-header--fullscreen");
const singleProjectIssueEditBlank = probeRect(editHeader);
const singleProjectIssueEditTitle = probeRect(editHeader.querySelector(".issue-surface-header__title"));
const singleProjectIssueEditBackBtn = probeRect(editHeader.querySelector(".issue-detail-heading button"));

slot.innerHTML = views.singleProjectIssueReadonly;
const readonlyHeader = document.querySelector(".issue-surface-header--fullscreen");
const singleProjectIssueReadonlyBlank = probeRect(readonlyHeader);
const singleProjectIssueReadonlyTitle = probeRect(readonlyHeader.querySelector(".issue-surface-header__title"));
const singleProjectIssueReadonlyBackBtn = probeRect(readonlyHeader.querySelector(".issue-detail-heading button"));

slot.innerHTML = views.issuesDrill;
const issuesDrillOuterHeaderAbsent = document.querySelector(".sw-global-issues-shell > .issue-surface-header") === null;
const issuesDrillBarAbsent = document.querySelector(".sw-issues-drill-bar") === null;
const issuesDrillInnerBoardHeaderAbsent = document.querySelector(".activity-surface--issues > .issue-surface-header--activity") === null;
slot.innerHTML = views.allIssueEditHeader;
const issuesDrillEditHeaderBlank = probeRect(document.querySelector(".issue-surface-header--fullscreen"));

slot.innerHTML = views.allPrsDetail;
const allPrsOuterHeaderAbsent = document.querySelector(".sw-global-issues-shell > .issue-surface-header") === null;
const allPrsInnerHeader = document.querySelector(".sw-global-issues-shell > .issue-page--fullscreen .issue-surface-header--fullscreen");
const allPrsDetailInnerHeaderBlank = probeRect(allPrsInnerHeader);

slot.innerHTML = views.prsDetailLoadedHeader;
const prsDetailHeader = document.querySelector(".issue-surface-header--fullscreen");
const prsDetailHeaderBlank = probeRect(prsDetailHeader);
const prsDetailBackBtn = probeRect(prsDetailHeader.querySelector(".issue-detail-heading button"));
const prsDetailHeaderTitle = probeRect(document.querySelector(".issue-surface-header__title"));

slot.innerHTML = views.projectGuide;
const projectGuideTopStrip = probeRect(document.querySelector(".sw-window-drag-strip"), 200, 18);
const projectGuideCardBtn = probeRect(document.querySelector(".sw-anchor-guide__item"));

slot.innerHTML = views.settingsAgents;
const settingsMenuDragStripAbsent = document.querySelector(".settings-menu__drag-strip") === null;
const settingsContentDragStripAbsent = document.querySelector(".settings-drag-strip") === null;
const settingsMenu = document.querySelector(".settings-menu");
const settingsMenuTopArea = probeRect(settingsMenu, undefined, 16);
const firstSettingsMenuBtn = settingsMenu.querySelector(".settings-menu__item");
const firstBtnRect = firstSettingsMenuBtn.getBoundingClientRect();
const firstBtnTarget = document.elementFromPoint(
  Math.round(firstBtnRect.left + firstBtnRect.width / 2),
  Math.round(firstBtnRect.top + firstBtnRect.height / 2),
);
const settingsMenuFirstItemTargetIsBtn = !!(firstBtnTarget && firstSettingsMenuBtn.contains(firstBtnTarget));
const settingsSplitterTop = probeRect(document.querySelector(".settings-splitter"), undefined, 16);
const settingsContent = document.querySelector(".settings-content");
const settingsContentTopArea = probeRect(settingsContent, 120, 18);
const settingsSectionHeaderActionBtn = probeRect(document.querySelector(".settings-section__body button"));

slot.innerHTML = views.settingsAbout;
const aboutPane = document.querySelector(".settings-content--global-about");
const aboutPanel = document.querySelector(".about-panel");
const aboutContent = document.querySelector(".about-panel__content");
const aboutPaneStyle = getComputedStyle(aboutPane);
const aboutPaneRect = aboutPane.getBoundingClientRect();
const aboutPanelRect = aboutPanel.getBoundingClientRect();
const aboutContentRect = aboutContent.getBoundingClientRect();
const aboutPaneVerticalPadding =
  parseFloat(aboutPaneStyle.paddingTop) + parseFloat(aboutPaneStyle.paddingBottom);
const settingsAboutVerticalCenterDelta = Math.abs(
  (aboutContentRect.top + aboutContentRect.height / 2) -
    (aboutPanelRect.top + aboutPanelRect.height / 2),
);
const settingsAboutPanelStretched =
  aboutPanelRect.height >= aboutPaneRect.height - aboutPaneVerticalPadding - 1;

// 侧栏折叠态：在 main 顶部挂载折叠展开按钮锚点并切到工作区顶栏测量
workbenchEl.classList.add("sw-workbench--sidebar-collapsed");
document.querySelector(".sw-sidebar-container").setAttribute("hidden", "");
document.querySelector(".sw-sidebar-container").classList.add("sw-sidebar-container--collapsed");
const expandAnchor = document.createElement("div");
expandAnchor.className = "sw-collapsed-expand-anchor";
expandAnchor.setAttribute("data-tauri-drag-region", "false");
expandAnchor.innerHTML = '<button type="button" class="sw-icon-btn sw-sidebar-expand-btn">E</button>';
mainEl.insertBefore(expandAnchor, slot);
slot.innerHTML = views.sessionEmpty;
const collapsedExpandAnchorEdge = probeRect(expandAnchor, 2, 2);
const collapsedExpandBtn = probeRect(expandAnchor.querySelector("button"));
const collapsedTopbarRightOfAnchor = probePoint(600, Math.round(mainEl.getBoundingClientRect().top + 18));

document.getElementById("out").textContent = JSON.stringify({
  headerTrafficLightBlank,
  headerBrandLogo,
  headerProjectTrigger,
  headerRightBlank,
  activityBarPrimaryBtn,
  activityBarSettingsBtn,
  leftSidebarChromeAbsent,
  leftSidebarHeadBlank,
  leftSidebarStatusTab,
  leftSidebarCollapseBtn,
  sessionTopbarMiddleBlank,
  sessionPrimaryTab,
  sessionClosableTabText,
  sessionClosableTabEdge,
  sessionClosableTabCloseBtn,
  sessionAddBtn,
  sessionRightActionsGap,
  sessionRightActionsDisabledBtn,
  sessionRightActionsBtn,
  sessionSidePanelSplitterTop,
  sessionSidePanelTabsBlank,
  sessionSidePanelTabBtn,
  sessionEmptyTopStrip,
  sessionEmptyCenterHint,
  draftTopbarBlank,
  draftProjectPillName,
  draftSegmentedBtn,
  draftSegmentedGap,
  workspaceCodeGuideTopStrip,
  workspaceCodeGuideCardBtn,
  globalIssuesHeaderBlank,
  globalIssuesHeaderTitle,
  globalIssuesActionsGap,
  globalIssuesActionBtn,
  singleProjectIssuesHeaderBlank,
  singleProjectIssuesTitle,
  singleProjectIssuesPrBtn,
  singleProjectIssuesActionBtn,
  singleProjectIssueEditBlank,
  singleProjectIssueEditTitle,
  singleProjectIssueEditBackBtn,
  singleProjectIssueReadonlyBlank,
  singleProjectIssueReadonlyTitle,
  singleProjectIssueReadonlyBackBtn,
  issuesDrillOuterHeaderAbsent,
  issuesDrillBarAbsent,
  issuesDrillInnerBoardHeaderAbsent,
  issuesDrillEditHeaderBlank,
  allPrsOuterHeaderAbsent,
  allPrsDetailInnerHeaderBlank,
  prsDetailHeaderBlank,
  prsDetailHeaderTitle,
  prsDetailBackBtn,
  projectGuideTopStrip,
  projectGuideCardBtn,
  settingsMenuDragStripAbsent,
  settingsContentDragStripAbsent,
  settingsMenuTopArea,
  settingsMenuFirstItemTargetIsBtn,
  settingsSplitterTop,
  settingsContentTopArea,
  settingsSectionHeaderActionBtn,
  settingsAboutVerticalCenterDelta,
  settingsAboutPanelStretched,
  collapsedExpandAnchorEdge,
  collapsedExpandBtn,
  collapsedTopbarRightOfAnchor,
});
} catch (error) {
  document.getElementById("out").textContent = JSON.stringify({
    __scriptError: String(error && error.stack ? error.stack : error),
  });
}
</script>
</body>
</html>`;

  return runChromeMeasurement<DragRegionBrowserMeasurement>({
    html,
    tempPrefix: "redwhisk-sw-drag-",
    fileName: "drag.html",
    windowSize: "1200,780",
    label: "single-window drag regions",
  });
}

describe("single-window drag region browser measurements", () => {
  it(
    "左右顶栏在真实样式与 Tauri drag.js 下均可拖且不误触交互控件",
    async () => {
      const m = await measureDragRegions();

      expect(m.headerTrafficLightBlank.dragged).toBe(true);
      expect(m.headerBrandLogo.dragged).toBe(true);
      expect(m.headerProjectTrigger.dragged).toBe(false);
      expect(m.headerRightBlank.dragged).toBe(true);
      expect(m.activityBarPrimaryBtn.dragged).toBe(false);
      expect(m.activityBarSettingsBtn.dragged).toBe(false);

      expect(m.leftSidebarChromeAbsent).toBe(true);
      expect(m.leftSidebarHeadBlank.dragged).toBe(false);
      expect(m.leftSidebarStatusTab.dragged).toBe(false);
      expect(m.leftSidebarCollapseBtn.dragged).toBe(false);

      expect(m.sessionTopbarMiddleBlank.dragged).toBe(true);
      expect(m.sessionPrimaryTab.dragged).toBe(false);
      expect(m.sessionClosableTabText.dragged).toBe(false);
      expect(m.sessionClosableTabEdge.dragged).toBe(false);
      expect(m.sessionClosableTabCloseBtn.dragged).toBe(false);
      expect(m.sessionAddBtn.dragged).toBe(false);
      expect(m.sessionRightActionsGap.dragged).toBe(false);
      expect(m.sessionRightActionsDisabledBtn.dragged).toBe(false);
      expect(m.sessionRightActionsBtn.dragged).toBe(false);
      expect(m.sessionSidePanelSplitterTop.dragged).toBe(false);
      expect(m.sessionSidePanelTabsBlank.dragged).toBe(true);
      expect(m.sessionSidePanelTabBtn.dragged).toBe(false);

      expect(m.sessionEmptyTopStrip.dragged).toBe(true);
      expect(m.sessionEmptyCenterHint.dragged).toBe(false);

      expect(m.draftTopbarBlank.dragged).toBe(true);
      expect(m.draftProjectPillName.dragged).toBe(true);
      expect(m.draftSegmentedBtn.dragged).toBe(false);
      expect(m.draftSegmentedGap.dragged).toBe(false);

      expect(m.workspaceCodeGuideTopStrip.dragged).toBe(true);
      expect(m.workspaceCodeGuideCardBtn.dragged).toBe(false);

      expect(m.globalIssuesHeaderBlank.dragged).toBe(true);
      expect(m.globalIssuesHeaderTitle.dragged).toBe(true);
      expect(m.globalIssuesActionsGap.dragged).toBe(false);
      expect(m.globalIssuesActionBtn.dragged).toBe(false);

      expect(m.singleProjectIssuesHeaderBlank.dragged).toBe(true);
      expect(m.singleProjectIssuesTitle.dragged).toBe(true);
      expect(m.singleProjectIssuesPrBtn.dragged).toBe(false);
      expect(m.singleProjectIssuesActionBtn.dragged).toBe(false);

      expect(m.singleProjectIssueEditBlank.dragged).toBe(true);
      expect(m.singleProjectIssueEditTitle.dragged).toBe(true);
      expect(m.singleProjectIssueEditBackBtn.dragged).toBe(false);

      expect(m.singleProjectIssueReadonlyBlank.dragged).toBe(true);
      expect(m.singleProjectIssueReadonlyTitle.dragged).toBe(true);
      expect(m.singleProjectIssueReadonlyBackBtn.dragged).toBe(false);

      expect(m.issuesDrillOuterHeaderAbsent).toBe(true);
      expect(m.issuesDrillBarAbsent).toBe(true);
      expect(m.issuesDrillInnerBoardHeaderAbsent).toBe(true);
      expect(m.issuesDrillEditHeaderBlank.dragged).toBe(false);

      expect(m.allPrsOuterHeaderAbsent).toBe(true);
      expect(m.allPrsDetailInnerHeaderBlank.dragged).toBe(true);

      expect(m.prsDetailHeaderBlank.dragged).toBe(true);
      expect(m.prsDetailHeaderTitle.dragged).toBe(true);
      expect(m.prsDetailBackBtn.dragged).toBe(false);

      expect(m.projectGuideTopStrip.dragged).toBe(true);
      expect(m.projectGuideCardBtn.dragged).toBe(false);

      expect(m.settingsMenuDragStripAbsent).toBe(true);
      expect(m.settingsContentDragStripAbsent).toBe(true);
      expect(m.settingsMenuTopArea.dragged).toBe(false);
      expect(m.settingsMenuFirstItemTargetIsBtn).toBe(true);
      expect(m.settingsSplitterTop.dragged).toBe(false);
      expect(m.settingsContentTopArea.dragged).toBe(false);
      expect(m.settingsSectionHeaderActionBtn.dragged).toBe(false);
      expect(m.settingsAboutVerticalCenterDelta).toBeLessThanOrEqual(1);
      expect(m.settingsAboutPanelStretched).toBe(true);

      expect(m.collapsedExpandAnchorEdge.dragged).toBe(false);
      expect(m.collapsedExpandBtn.dragged).toBe(false);
      expect(m.collapsedTopbarRightOfAnchor.dragged).toBe(true);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
