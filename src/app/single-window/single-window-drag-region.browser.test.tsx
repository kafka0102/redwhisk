import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRef, type CSSProperties, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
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
import { WindowModeProvider } from "../../shared/window-mode/window-mode-context";
import { makeAgentSession } from "../../test/agent-session-fixture";
import { loadAppStylesheets } from "../../test/browser-stylesheets";
import {
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  runChromeMeasurement,
} from "../../test/chrome-measurement";
import { TAURI_DRAG_REGION_BROWSER_SCRIPT } from "../../test/tauri-drag-region";
import type { ProjectSummary } from "../app";
import { SingleWindowGlobalIssuesBoard } from "./single-window-global-issues-board";
import { SingleWindowIssuesView } from "./single-window-issues-view";
import { SingleWindowProjectGuide } from "./single-window-project-guide";
import { SingleWindowSidebar } from "./single-window-sidebar";
import { SingleWindowWorkspaceView } from "./single-window-workspace-view";

interface DragProbePoint {
  target: string | null;
  dragged: boolean;
}

interface DragRegionBrowserMeasurement {
  leftSidebarBlank: DragProbePoint;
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
  workspaceBarBlank: DragProbePoint;
  workspaceProjectSelect: DragProbePoint;
  workspaceSegmentedBtn: DragProbePoint;
  workspaceSegmentedGap: DragProbePoint;
  globalIssuesHeaderBlank: DragProbePoint;
  globalIssuesHeaderTitle: DragProbePoint;
  globalIssuesActionsGap: DragProbePoint;
  globalIssuesActionBtn: DragProbePoint;
  singleProjectIssuesHeaderBlank: DragProbePoint;
  singleProjectIssuesTabBtn: DragProbePoint;
  singleProjectIssuesTabsGap: DragProbePoint;
  singleProjectIssuesActionBtn: DragProbePoint;
  singleProjectIssueEditBlank: DragProbePoint;
  singleProjectIssueEditTitle: DragProbePoint;
  singleProjectIssueEditBackBtn: DragProbePoint;
  singleProjectIssueReadonlyBlank: DragProbePoint;
  singleProjectIssueReadonlyTitle: DragProbePoint;
  singleProjectIssueReadonlyBackBtn: DragProbePoint;
  issuesDrillHeaderBlank: DragProbePoint;
  issuesDrillTabBtn: DragProbePoint;
  issuesDrillBarAbsent: boolean;
  issuesDrillInnerBoardHeaderAbsent: boolean;
  issuesDrillEditHeaderBlank: DragProbePoint;
  allPrsDetailHeaderBlank: DragProbePoint;
  allPrsDetailTabBtn: DragProbePoint;
  allPrsDetailInnerHeaderBlank: DragProbePoint;
  prsDetailHeaderBlank: DragProbePoint;
  prsDetailHeaderTitle: DragProbePoint;
  prsDetailBackBtn: DragProbePoint;
  projectGuideTopStrip: DragProbePoint;
  projectGuideCardBtn: DragProbePoint;
  settingsMenuTopStrip: DragProbePoint;
  settingsMenuFirstItemTargetIsBtn: boolean;
  settingsSplitterTop: DragProbePoint;
  settingsContentDragStrip: DragProbePoint;
  settingsSectionHeaderActionBtn: DragProbePoint;
  settingsContentScrolledDragStrip: DragProbePoint;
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
    hasOpenWindow: true,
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
    <I18nProvider initialLocale="zh">
      <WindowModeProvider
        initialState={{
          runningWindowMode: "single",
          savedWindowMode: "single",
        }}
      >
        {node}
      </WindowModeProvider>
    </I18nProvider>,
  );
}

function measureDragRegions(): DragRegionBrowserMeasurement {
  const sidebarMarkup = renderMarkup(
    <SingleWindowSidebar
      projects={PROJECTS}
      allSessions={[SESSION]}
      projectScope="all"
      anchoredProject={PROJECTS[0]}
      statusTab="running"
      activeView="sessions"
      selectedSessionId={SESSION.sessionId}
      isDraftActive={false}
      hasPendingRestart={false}
      onToggleCollapse={noop}
      onSelectProjectScope={noop}
      onStartDraft={noop}
      onSelectStatusTab={noop}
      onSelectSession={noop}
      onSelectPrimaryView={noop}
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

  const workspaceMarkup = renderMarkup(
    <SingleWindowWorkspaceView
      projects={PROJECTS}
      anchoredProject={PROJECTS[0]}
      workspaceTab="code"
      onAnchorProject={noop}
      onRequestAddProject={noop}
      onWorkspaceTabChange={noop}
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
      onDeleteIssue={noop}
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
      onDeleteIssue={noop}
      projectId={1}
    />,
  );

  const allPrsDetailMarkup = renderMarkup(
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
      activeSection="agents"
      activeProject={PROJECTS[0]}
      projects={PROJECTS}
      runningWindowMode="single"
    />,
  );

  const settingsAboutMarkup = renderMarkup(
    <UnifiedSettingsActivity
      activeSection="about"
      activeProject={PROJECTS[0]}
      projects={PROJECTS}
      runningWindowMode="single"
    />,
  );

  const viewsPayload = {
    sessionWithSidePanel: sessionWithSidePanelMarkup,
    sessionEmpty: sessionEmptyMarkup,
    draft: draftMarkup,
    workspace: workspaceMarkup,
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
  <div class="sw-workbench" id="workbench">
    ${sidebarMarkup}
    <main class="sw-main" id="main">
      <div class="sw-main-content" id="slot"></div>
    </main>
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
slot.innerHTML = views.sessionWithSidePanel;
const leftSidebarBlank = probeRect(document.querySelector(".sw-sidebar-chrome"), 40, 18);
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
const sessionEmptyTopStrip = probePoint(700, 18);
const sessionEmptyCenterHint = probeRect(document.querySelector(".single-window-draft__empty-hint"));

slot.innerHTML = views.draft;
const draftTopbar = document.querySelector(".single-window-draft__topbar");
const draftTopbarBlank = probePoint(Math.round(draftTopbar.getBoundingClientRect().right - 80), 18);
const draftProjectPillName = probeRect(document.querySelector(".single-window-draft__project-name"));
const draftSeg = document.querySelector(".single-window-draft__segmented");
const draftSegBtns = draftSeg.querySelectorAll("button");
const draftSegmentedBtn = probeRect(draftSegBtns[0]);
const draftSegmentedGap = probePoint(
  Math.round((draftSegBtns[0].getBoundingClientRect().right + draftSegBtns[1].getBoundingClientRect().left) / 2),
  Math.round(draftSeg.getBoundingClientRect().top + 12),
);

slot.innerHTML = views.workspace;
const workspaceBar = document.querySelector(".sw-workspace-bar");
const workspaceBarBlank = probePoint(Math.round(workspaceBar.getBoundingClientRect().right - 80), 18);
const workspaceProjectSelect = probeRect(document.querySelector(".sw-workspace-project-select"));
const workspaceSeg = document.querySelector(".sw-workspace-segmented");
const workspaceSegBtns = workspaceSeg.querySelectorAll("button");
const workspaceSegmentedBtn = probeRect(workspaceSegBtns[0]);
const workspaceSegmentedGap = probePoint(
  Math.round((workspaceSegBtns[0].getBoundingClientRect().right + workspaceSegBtns[1].getBoundingClientRect().left) / 2),
  Math.round(workspaceSeg.getBoundingClientRect().top + 12),
);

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
const singleIssueTabs = singleIssuesHeader.querySelector(".issue-board-tabs");
const singleIssueTabBtns = singleIssueTabs.querySelectorAll("button");
const singleProjectIssuesTabBtn = probeRect(singleIssueTabBtns[0]);
const singleProjectIssuesTabsGap = probePoint(
  Math.round((singleIssueTabBtns[0].getBoundingClientRect().right + singleIssueTabBtns[1].getBoundingClientRect().left) / 2),
  Math.round(singleIssueTabs.getBoundingClientRect().top + 14),
);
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
const drillOuterHeader = document.querySelector(".sw-global-issues-shell > .issue-surface-header");
const issuesDrillHeaderBlank = probeRect(drillOuterHeader);
const issuesDrillTabBtn = probeRect(drillOuterHeader.querySelector('[role="tab"]'));
const issuesDrillBarAbsent = document.querySelector(".sw-issues-drill-bar") === null;
const issuesDrillInnerBoardHeaderAbsent = document.querySelector(".activity-surface--issues .issue-surface-header") === null;
slot.innerHTML = views.allIssueEditHeader;
const issuesDrillEditHeaderBlank = probeRect(document.querySelector(".issue-surface-header--fullscreen"));

slot.innerHTML = views.allPrsDetail;
const allPrsOuterHeader = document.querySelector(".sw-global-issues-shell > .issue-surface-header");
const allPrsDetailHeaderBlank = probeRect(allPrsOuterHeader);
const allPrsDetailTabBtn = probeRect(allPrsOuterHeader.querySelector('[role="tab"]'));
const allPrsInnerHeader = document.querySelector(".sw-global-issues-shell > .issue-page--fullscreen .issue-surface-header--fullscreen");
const allPrsDetailInnerHeaderBlank = probeRect(allPrsInnerHeader);

slot.innerHTML = views.prsDetailLoadedHeader;
const prsDetailHeader = document.querySelector(".issue-surface-header--fullscreen");
const prsDetailHeaderBlank = probeRect(prsDetailHeader);
const prsDetailBackBtn = probeRect(prsDetailHeader.querySelector(".issue-detail-heading button"));
const prsDetailHeaderTitle = probeRect(document.querySelector(".issue-surface-header__title"));

slot.innerHTML = views.projectGuide;
const projectGuideTopStrip = probePoint(700, 18);
const projectGuideCardBtn = probeRect(document.querySelector(".sw-anchor-guide__item"));

slot.innerHTML = views.settingsAgents;
const settingsMenu = document.querySelector(".settings-menu");
const settingsMenuTopStrip = probeRect(settingsMenu, undefined, 16);
const firstSettingsMenuBtn = settingsMenu.querySelector(".settings-menu__item");
const firstBtnRect = firstSettingsMenuBtn.getBoundingClientRect();
const firstBtnTarget = document.elementFromPoint(
  Math.round(firstBtnRect.left + firstBtnRect.width / 2),
  Math.round(firstBtnRect.top + firstBtnRect.height / 2),
);
const settingsMenuFirstItemTargetIsBtn = !!(firstBtnTarget && firstSettingsMenuBtn.contains(firstBtnTarget));
const settingsSplitterTop = probeRect(document.querySelector(".settings-splitter"), undefined, 16);
const settingsContent = document.querySelector(".settings-content");
const settingsContentDragStrip = probePoint(Math.round(settingsContent.getBoundingClientRect().left + 120), 18);
const settingsSectionHeaderActionBtn = probeRect(document.querySelector(".settings-section__header button"));
const spacer = document.createElement("div");
spacer.style.height = "1600px";
settingsContent.appendChild(spacer);
settingsContent.scrollTop = 400;
const settingsContentScrolledDragStrip = probePoint(Math.round(settingsContent.getBoundingClientRect().left + 120), 18);

slot.innerHTML = views.settingsAbout;
const aboutPane = document.querySelector(".settings-content--global-about");
const aboutPanel = document.querySelector(".about-panel");
const aboutContent = document.querySelector(".about-panel__content");
const aboutPaneRect = aboutPane.getBoundingClientRect();
const aboutPanelRect = aboutPanel.getBoundingClientRect();
const aboutContentRect = aboutContent.getBoundingClientRect();
const settingsAboutVerticalCenterDelta = Math.abs(
  (aboutContentRect.top + aboutContentRect.height / 2) -
    (aboutPanelRect.top + aboutPanelRect.height / 2),
);
const settingsAboutPanelStretched = aboutPanelRect.height >= aboutPaneRect.height - 32;

// 侧栏折叠态：在 main 顶部挂载折叠展开按钮锚点并切到工作区顶栏测量
workbenchEl.classList.add("sw-workbench--sidebar-collapsed");
document.querySelector(".sw-sidebar-container").setAttribute("hidden", "");
document.querySelector(".sw-sidebar-container").classList.add("sw-sidebar-container--collapsed");
const expandAnchor = document.createElement("div");
expandAnchor.className = "sw-collapsed-expand-anchor";
expandAnchor.setAttribute("data-tauri-drag-region", "false");
expandAnchor.innerHTML = '<button type="button" class="sw-icon-btn sw-sidebar-expand-btn">E</button>';
mainEl.insertBefore(expandAnchor, slot);
slot.innerHTML = views.workspace;
const collapsedExpandAnchorEdge = probeRect(expandAnchor, 2, 2);
const collapsedExpandBtn = probeRect(expandAnchor.querySelector("button"));
const collapsedTopbarRightOfAnchor = probePoint(600, 18);

document.getElementById("out").textContent = JSON.stringify({
  leftSidebarBlank,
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
  workspaceBarBlank,
  workspaceProjectSelect,
  workspaceSegmentedBtn,
  workspaceSegmentedGap,
  globalIssuesHeaderBlank,
  globalIssuesHeaderTitle,
  globalIssuesActionsGap,
  globalIssuesActionBtn,
  singleProjectIssuesHeaderBlank,
  singleProjectIssuesTabBtn,
  singleProjectIssuesTabsGap,
  singleProjectIssuesActionBtn,
  singleProjectIssueEditBlank,
  singleProjectIssueEditTitle,
  singleProjectIssueEditBackBtn,
  singleProjectIssueReadonlyBlank,
  singleProjectIssueReadonlyTitle,
  singleProjectIssueReadonlyBackBtn,
  issuesDrillHeaderBlank,
  issuesDrillTabBtn,
  issuesDrillBarAbsent,
  issuesDrillInnerBoardHeaderAbsent,
  issuesDrillEditHeaderBlank,
  allPrsDetailHeaderBlank,
  allPrsDetailTabBtn,
  allPrsDetailInnerHeaderBlank,
  prsDetailHeaderBlank,
  prsDetailHeaderTitle,
  prsDetailBackBtn,
  projectGuideTopStrip,
  projectGuideCardBtn,
  settingsMenuTopStrip,
  settingsMenuFirstItemTargetIsBtn,
  settingsSplitterTop,
  settingsContentDragStrip,
  settingsSectionHeaderActionBtn,
  settingsContentScrolledDragStrip,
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
    () => {
      const m = measureDragRegions();

      expect(m.leftSidebarBlank.dragged).toBe(true);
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

      expect(m.workspaceBarBlank.dragged).toBe(true);
      expect(m.workspaceProjectSelect.dragged).toBe(false);
      expect(m.workspaceSegmentedBtn.dragged).toBe(false);
      expect(m.workspaceSegmentedGap.dragged).toBe(false);

      expect(m.globalIssuesHeaderBlank.dragged).toBe(true);
      expect(m.globalIssuesHeaderTitle.dragged).toBe(true);
      expect(m.globalIssuesActionsGap.dragged).toBe(false);
      expect(m.globalIssuesActionBtn.dragged).toBe(false);

      expect(m.singleProjectIssuesHeaderBlank.dragged).toBe(true);
      expect(m.singleProjectIssuesTabBtn.dragged).toBe(false);
      expect(m.singleProjectIssuesTabsGap.dragged).toBe(false);
      expect(m.singleProjectIssuesActionBtn.dragged).toBe(false);

      expect(m.singleProjectIssueEditBlank.dragged).toBe(true);
      expect(m.singleProjectIssueEditTitle.dragged).toBe(true);
      expect(m.singleProjectIssueEditBackBtn.dragged).toBe(false);

      expect(m.singleProjectIssueReadonlyBlank.dragged).toBe(true);
      expect(m.singleProjectIssueReadonlyTitle.dragged).toBe(true);
      expect(m.singleProjectIssueReadonlyBackBtn.dragged).toBe(false);

      expect(m.issuesDrillHeaderBlank.dragged).toBe(true);
      expect(m.issuesDrillTabBtn.dragged).toBe(false);
      expect(m.issuesDrillBarAbsent).toBe(true);
      expect(m.issuesDrillInnerBoardHeaderAbsent).toBe(true);
      expect(m.issuesDrillEditHeaderBlank.dragged).toBe(false);

      expect(m.allPrsDetailHeaderBlank.dragged).toBe(true);
      expect(m.allPrsDetailTabBtn.dragged).toBe(false);
      expect(m.allPrsDetailInnerHeaderBlank.dragged).toBe(false);

      expect(m.prsDetailHeaderBlank.dragged).toBe(true);
      expect(m.prsDetailHeaderTitle.dragged).toBe(true);
      expect(m.prsDetailBackBtn.dragged).toBe(false);

      expect(m.projectGuideTopStrip.dragged).toBe(true);
      expect(m.projectGuideCardBtn.dragged).toBe(false);

      expect(m.settingsMenuTopStrip.dragged).toBe(true);
      expect(m.settingsMenuFirstItemTargetIsBtn).toBe(true);
      expect(m.settingsSplitterTop.dragged).toBe(false);
      expect(m.settingsContentDragStrip.dragged).toBe(true);
      expect(m.settingsSectionHeaderActionBtn.dragged).toBe(false);
      expect(m.settingsContentScrolledDragStrip.dragged).toBe(true);
      expect(m.settingsAboutVerticalCenterDelta).toBeLessThanOrEqual(1);
      expect(m.settingsAboutPanelStretched).toBe(true);

      expect(m.collapsedExpandAnchorEdge.dragged).toBe(false);
      expect(m.collapsedExpandBtn.dragged).toBe(false);
      expect(m.collapsedTopbarRightOfAnchor.dragged).toBe(true);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
