"use strict";

function render() {
  document.documentElement.setAttribute("data-theme", state.theme);
  var inboxCount = computeInboxItems().length;
  var h = "";

  // 顶部原型切换条
  h += '<div class="proto-bar"><div class="proto-bar__group"><span class="proto-tag">PROTOTYPE</span>';
  [
    ["board", "看板"],
    ["room", "协作详情"],
    ["inbox", "待我确认"],
    ["sessions", "会话"],
    ["st-agents", "工作室·智能体"],
    ["st-teams", "工作室·小队"],
    ["st-workflows", "工作室·工作流"],
    ["settings", "设置·看板裁剪"]
  ].forEach(function (nav) {
    var cur = (nav[0] === "board" && state.activeView === "issues" && state.issuesTopTab === "issues")
      || (nav[0] === "room" && state.activeView === "issues" && state.issuesTopTab === "detail")
      || (nav[0] === "inbox" && (state.activeView === "inbox" || state.inboxDrawerOpen || state.issuesTopTab === "inbox"))
      || (nav[0] === "sessions" && state.activeView === "sessions")
      || (nav[0] === "st-agents" && state.activeView === "studio" && state.studioSection === "agents")
      || (nav[0] === "st-teams" && state.activeView === "studio" && state.studioSection === "teams")
      || (nav[0] === "st-workflows" && state.activeView === "studio" && state.studioSection === "workflows")
      || (nav[0] === "settings" && state.activeView === "settings");
    h += '<button type="button" class="proto-btn" data-action="proto-nav" data-target="' + nav[0] + '" aria-current="' + (cur ? "true" : "false") + '">' + nav[1] + "</button>";
  });
  h += '</div><div class="proto-bar__group"><button type="button" class="proto-btn" data-action="toggle-theme">' + (state.theme === "dark" ? "亮色" : "暗色") + '</button><button type="button" class="proto-btn" data-action="reset-all">重置</button></div></div>';

  // 主窗口 Header
  h += '<header class="sw-header"><div class="sw-header__left"><div class="brand-mark">RW</div>';
  h += renderDropdown("header-project", state.projectScope, [{ value: "all", label: "All 项目" }].concat(state.data.projects.map(function (p) { return { value: p.id, label: p.name }; })), "header");
  h += '</div><div class="sw-header__right">';
  if (state.inboxVariant === "B") h += '<button type="button" class="btn btn-sm ' + (inboxCount ? "btn-danger" : "") + '" data-action="open-inbox-drawer">' + icon("inbox", "ico-sm") + " 待我确认 (" + inboxCount + ")</button>";
  h += "</div></header>";

  // 应用主体（左侧 48px 主导航：业务图标 + 工作室同级 + 弹性留白 + 沉底设置）
  h += '<div class="app-body"><nav class="activity-bar" aria-label="主导航"><div class="activity-bar__items">';
  h += '<button type="button" class="activity-bar__btn" title="Issues" aria-pressed="' + (state.activeView === "issues" ? "true" : "false") + '" data-action="nav-view" data-view="issues">' + icon("kanban", "ico-lg") + ((state.inboxVariant === "C" && inboxCount > 0) ? '<span class="activity-bar__badge">' + inboxCount + "</span>" : "") + "</button>";
  if (state.inboxVariant === "A") h += '<button type="button" class="activity-bar__btn" title="待我确认" aria-pressed="' + (state.activeView === "inbox" ? "true" : "false") + '" data-action="nav-view" data-view="inbox">' + icon("inbox", "ico-lg") + (inboxCount > 0 ? '<span class="activity-bar__badge">' + inboxCount + "</span>" : "") + "</button>";
  h += '<button type="button" class="activity-bar__btn" title="Sessions" aria-pressed="' + (state.activeView === "sessions" ? "true" : "false") + '" data-action="nav-view" data-view="sessions">' + icon("bot", "ico-lg") + "</button>";
  h += '<button type="button" class="activity-bar__btn" title="Code" aria-pressed="' + (state.activeView === "code" ? "true" : "false") + '" data-action="nav-view" data-view="code">' + icon("code", "ico-lg") + "</button>";
  h += '<button type="button" class="activity-bar__btn" title="Changes" aria-pressed="' + (state.activeView === "changes" ? "true" : "false") + '" data-action="nav-view" data-view="changes">' + icon("git", "ico-lg") + "</button>";
  h += '<button type="button" class="activity-bar__btn" title="Terminals" aria-pressed="' + (state.activeView === "terminals" ? "true" : "false") + '" data-action="nav-view" data-view="terminals">' + icon("terminal", "ico-lg") + "</button>";
  h += '<button type="button" class="activity-bar__btn" title="工作室" aria-pressed="' + (state.activeView === "studio" ? "true" : "false") + '" data-action="nav-view" data-view="studio">' + icon("studio", "ico-lg") + "</button>";
  h += '<div class="activity-bar__spacer"></div>';
  h += '<div class="activity-bar__divider"></div>';
  h += '<button type="button" class="activity-bar__btn" title="设置" aria-pressed="' + (state.activeView === "settings" ? "true" : "false") + '" data-action="nav-view" data-view="settings">' + icon("settings", "ico-lg") + "</button>";
  h += '</div></nav><main class="main-pane">';

  if (state.activeView === "issues") {
    if (state.issuesTopTab === "detail") h += renderWorkspaceView();
    else {
      h += '<header class="surface-header"><div class="board-tabs"><button type="button" class="board-tab" data-action="set-issues-tab" data-tab="issues" aria-selected="' + (state.issuesTopTab === "issues" ? "true" : "false") + '">Issues <span class="tab-count">' + state.data.issues.length + "</span></button>";
      if (state.inboxVariant === "C") h += '<button type="button" class="board-tab" data-action="set-issues-tab" data-tab="inbox" aria-selected="' + (state.issuesTopTab === "inbox" ? "true" : "false") + '">待我确认 <span class="tab-count ' + (inboxCount ? "tab-count--danger" : "") + '">' + inboxCount + "</span></button>";
      h += '<button type="button" class="board-tab" data-action="set-issues-tab" data-tab="prs" aria-selected="' + (state.issuesTopTab === "prs" ? "true" : "false") + '">Pull Requests <span class="tab-count">1</span></button></div></header>';
      if (state.issuesTopTab === "inbox") h += renderInboxBody();
      else if (state.issuesTopTab === "prs") h += '<div class="scroll-body"><div class="card"><div class="card__body">PR #45 (草稿) · GH #128</div></div></div>';
      else h += renderIssuesBoard();
    }
  } else if (state.activeView === "inbox") {
    h += '<header class="surface-header"><div class="board-tabs"><button type="button" class="board-tab" aria-selected="true">待我确认 <span class="tab-count">' + inboxCount + "</span></button></div></header>" + renderInboxBody();
  } else if (state.activeView === "sessions") h += renderSessionsView();
  else if (state.activeView === "studio") h += renderStudioView();
  else if (state.activeView === "settings") h += renderSettingsView();
  else h += '<div class="scroll-body"><div class="card"><div class="card__body muted">' + esc(state.activeView) + "</div></div></div>";
  h += "</main></div>";

  // 底部对比切换条（可折叠，仅保留待定 3 组对比）
  if (state.dockCollapsed) {
    h += '<div class="variant-dock"><button type="button" class="dock-pill-btn" data-action="toggle-dock">方案对比 ▴</button></div>';
  } else {
    var dims = [
      { key: "workspace", label: "工作区", cur: state.workspaceVariant, opts: ["A", "B", "C"], notes: { A: "Issue 内 Tab", B: "Sessions 任务树", C: "三栏分屏" } },
      { key: "inbox", label: "待确认", cur: state.inboxVariant, opts: ["A", "B", "C"], notes: { A: "一级图标", B: "顶栏抽屉", C: "Issues Tab" } },
      { key: "launch", label: "启动", cur: state.launchVariant, opts: ["A", "B"], notes: { A: "统一弹窗", B: "拆分按钮" } }
    ];
    var fd = dims.find(function (d) { return d.key === state.activeDockDimension; }) || dims[0];
    h += '<div class="variant-dock">';
    dims.forEach(function (d, i) {
      if (i > 0) h += '<span class="dock-sep"></span>';
      h += '<div class="dock-dim ' + (d.key === state.activeDockDimension ? "dock-dim--focus" : "") + '"><span style="color:#b8bec9">' + d.label + "</span>";
      d.opts.forEach(function (o) { h += '<button type="button" class="dock-pill-btn" data-action="set-variant" data-dim="' + d.key + '" data-val="' + o + '" aria-pressed="' + (d.cur === o ? "true" : "false") + '">' + o + "</button>"; });
      h += "</div>";
    });
    h += '<span class="dock-sep"></span><span class="dock-note">' + esc(fd.label + " " + fd.cur + "：" + fd.notes[fd.cur]) + '</span><button type="button" class="dock-pill-btn" data-action="toggle-dock">▾</button></div>';
  }

  h += renderModalsAndDrawers();
  document.getElementById("app").innerHTML = h;
  positionOpenDropdowns();
  bindDragHandlers();
}

function positionOpenDropdowns() {
  if (typeof window === "undefined" || !window.innerHeight) return;
  document.querySelectorAll(".dd-wrap").forEach(function (wrap) {
    var menu = wrap.querySelector(".dd-menu"), trigger = wrap.querySelector(".dd-trigger");
    if (!menu || !trigger || !trigger.getBoundingClientRect) return;
    var r = trigger.getBoundingClientRect(), vw = window.innerWidth || 1280, vh = window.innerHeight;
    var spaceBelow = vh - r.bottom - 12, spaceAbove = r.top - 12;
    var openUp = spaceBelow < 180 && spaceAbove > spaceBelow;
    var maxH = Math.max(96, Math.min(260, openUp ? spaceAbove : spaceBelow));
    menu.style.position = "fixed";
    menu.style.zIndex = "120";
    menu.style.maxHeight = maxH + "px";
    menu.style.minWidth = Math.max(200, Math.round(r.width)) + "px";
    if (menu.classList.contains("dd-menu--right")) {
      menu.style.left = "auto";
      menu.style.right = Math.max(8, Math.round(vw - r.right)) + "px";
    } else {
      menu.style.right = "auto";
      menu.style.left = Math.min(Math.round(r.left), Math.max(8, vw - 240)) + "px";
    }
    if (openUp) {
      menu.style.top = "auto";
      menu.style.bottom = Math.round(vh - r.top + 4) + "px";
    } else {
      menu.style.bottom = "auto";
      menu.style.top = Math.round(r.bottom + 4) + "px";
    }
  });
}

function bindDragHandlers() {
  document.querySelectorAll("[data-drag-issue]").forEach(function (card) {
    card.ondragstart = function () { state.dragIssueId = card.getAttribute("data-drag-issue"); };
    card.ondragend = function () { state.dragIssueId = null; };
  });
  document.querySelectorAll("[data-drop-col]").forEach(function (col) {
    col.ondragover = function (e) { e.preventDefault(); col.classList.add("kanban-col--drag-over"); };
    col.ondragleave = function () { col.classList.remove("kanban-col--drag-over"); };
    col.ondrop = function (e) {
      e.preventDefault(); col.classList.remove("kanban-col--drag-over");
      if (!state.dragIssueId) return;
      moveIssueToStatus(state.dragIssueId, col.getAttribute("data-drop-col"));
      state.dragIssueId = null; render();
    };
  });
  document.querySelectorAll("[data-drag-wf-step]").forEach(function (node) {
    node.ondragstart = function () { state.dragWfStepIdx = Number(node.getAttribute("data-drag-wf-step")); };
    node.ondragend = function () { state.dragWfStepIdx = null; };
    node.ondragover = function (e) { e.preventDefault(); node.classList.add("pipeline-node--drag-over"); };
    node.ondragleave = function () { node.classList.remove("pipeline-node--drag-over"); };
    node.ondrop = function (e) {
      e.preventDefault(); node.classList.remove("pipeline-node--drag-over");
      var toIdx = Number(node.getAttribute("data-drop-wf-step")), fromIdx = state.dragWfStepIdx;
      state.dragWfStepIdx = null;
      if (fromIdx == null || fromIdx === toIdx) return;
      var wf = getWorkflow(node.getAttribute("data-wf-id"));
      var moved = wf.steps.splice(fromIdx, 1)[0];
      wf.steps.splice(toIdx, 0, moved);
      wf.steps.forEach(function (s, idx) {
        if (s.rejectToNodeId) {
          var ri = wf.steps.findIndex(function (u) { return u.id === s.rejectToNodeId; });
          if (ri < 0 || ri >= idx) s.rejectToNodeId = "";
        }
      });
      toast("已调整节点顺序"); render();
    };
  });
}

function applyVariant(dim, val) {
  if (dim === "workspace") {
    state.workspaceVariant = val; state.activeDockDimension = "workspace"; state.drillSessionId = null;
    if (val === "B") { state.activeView = "sessions"; state.selectedSessionId = "room:" + state.selectedIssueId; }
    else { state.activeView = "issues"; state.issuesTopTab = "detail"; }
  } else if (dim === "inbox") {
    state.inboxVariant = val; state.activeDockDimension = "inbox"; state.inboxDrawerOpen = false;
    if (val === "A") state.activeView = "inbox";
    else if (val === "B") { state.activeView = "issues"; state.issuesTopTab = "issues"; state.inboxDrawerOpen = true; }
    else { state.activeView = "issues"; state.issuesTopTab = "inbox"; }
  } else if (dim === "launch") {
    state.launchVariant = val; state.activeDockDimension = "launch"; state.activeView = "issues"; state.issuesTopTab = "issues";
  }
  syncUrlVars(); render();
}

document.getElementById("app").addEventListener("click", function (e) {
  var target = e.target.closest("[data-action]");
  if (!target) {
    if (state.openDropdownId || state.splitLaunchOpenFor || state.agentArgsPopoverId) { state.openDropdownId = null; state.splitLaunchOpenFor = null; state.agentArgsPopoverId = null; render(); }
    return;
  }
  var act = target.getAttribute("data-action");
  if ((act === "close-modals" || act === "close-inbox-drawer") && e.target !== target) return;

  if (act === "toggle-dd") { var id = target.getAttribute("data-dd-id"); state.openDropdownId = state.openDropdownId === id ? null : id; render(); return; }
  if (act === "pick-dd") {
    var ddId = target.getAttribute("data-dd-id"), val = target.getAttribute("data-value");
    state.openDropdownId = null;
    if (ddId === "header-project") state.projectScope = val;
    else if (ddId === "settings-proj") state.settingsProjectId = val;
    else if (ddId.indexOf("lbl-wf-") === 0) { state.data.labels.find(function (l) { return l.id === ddId.slice(7); }).workflowId = val; }
    else if (ddId.indexOf("ag-type-") === 0) {
      var ag = getAgent(ddId.slice(8));
      ag.type = val;
      ag.command = val === "antigravity" ? "agy" : val;
    } else if (ddId === "wf-team") { getWorkflow(state.selectedWorkflowId).teamId = val; }
    else if (ddId === "wf-step-type") {
      var st = getWorkflowStep(getWorkflow(state.selectedWorkflowId), state.selectedWorkflowStepId);
      st.nodeType = val;
      if ((val === "interactive" || val === "agent") && !st.teamMemberId) st.teamMemberId = getTeam(getWorkflow(state.selectedWorkflowId).teamId).members[0].id;
    } else if (ddId === "wf-step-member") {
      var st2 = getWorkflowStep(getWorkflow(state.selectedWorkflowId), state.selectedWorkflowStepId);
      st2.teamMemberId = val; st2.modelOverride = "";
    } else if (ddId === "wf-step-model") { getWorkflowStep(getWorkflow(state.selectedWorkflowId), state.selectedWorkflowStepId).modelOverride = val; }
    else if (ddId === "wf-step-reject") { getWorkflowStep(getWorkflow(state.selectedWorkflowId), state.selectedWorkflowStepId).rejectToNodeId = val; }
    else if (ddId === "wf-step-report") { getWorkflowStep(getWorkflow(state.selectedWorkflowId), state.selectedWorkflowStepId).reportMode = val; }
    else if (ddId === "proj-bind-wf") { getProject(state.settingsProjectId).workflowId = val; }
    else if (ddId.indexOf("move-status-") === 0) { moveIssueToStatus(ddId.slice(12), val); }
    else if (ddId.indexOf("issue-team-") === 0) { getIssue(ddId.slice(11)).teamId = val; }
    else if (ddId === "am-type" && state.agentModal) { state.agentModal.type = val; state.agentModal.command = val; }
    else if (ddId === "am-display" && state.agentModal) state.agentModal.displayMode = val;
    else if (ddId.indexOf("tm-m-agent-") === 0) {
      var tmA = getTeam(state.selectedTeamId), mbA = getTeamMember(tmA, ddId.slice(11));
      if (mbA) { mbA.agentId = val; mbA.model = getAgent(val).models[0]; }
    } else if (ddId.indexOf("tm-m-model-") === 0) {
      var tmM = getTeam(state.selectedTeamId), mbM = getTeamMember(tmM, ddId.slice(11));
      if (mbM) mbM.model = val;
    } else if (ddId.indexOf("tm-leader-") === 0) {
      getTeam(ddId.slice(10)).leaderMemberId = val;
    }
    else if (ddId === "nwm-tpl" && state.newWorkflowModal) state.newWorkflowModal.templateId = val;
    else if (ddId === "nwm-team" && state.newWorkflowModal) state.newWorkflowModal.teamId = val;
    else if (ddId === "nlm-wf" && state.labelModal) state.labelModal.workflowId = val;
    else if (ddId === "nsm-conflict" && state.newSkillModal) state.newSkillModal.conflict = val;
    else if (ddId === "nsm-local-skill" && state.newSkillModal) state.newSkillModal.localSelectedName = val;
    else if (ddId === "launch-wf" && state.launchModal) state.launchModal.workflowId = val;
    else if (ddId === "launch-team" && state.launchModal) state.launchModal.teamId = val;
    else if (ddId.indexOf("lov-ag-") === 0 && state.launchModal) {
      var stid = ddId.slice(7), nag2 = getAgent(val);
      state.launchModal.overrides[stid] = { agentId: val, model: nag2.models[0] };
    } else if (ddId.indexOf("lov-md-") === 0 && state.launchModal) {
      var stid2 = ddId.slice(7);
      state.launchModal.overrides[stid2] = state.launchModal.overrides[stid2] || {};
      state.launchModal.overrides[stid2].model = val;
    } else if (ddId === "promote-wf" && state.promoteModal) state.promoteModal.workflowId = val;
    else if (ddId === "promote-team" && state.promoteModal) state.promoteModal.teamId = val;
    else if (ddId === "pub-tracker" && state.publishModal) state.publishModal.trackerKind = val;
    else if (ddId === "rerun-target" && state.rerunModal) state.rerunModal.targetNodeId = val;
    render(); return;
  }

  if (act === "proto-nav") {
    var tg = target.getAttribute("data-target");
    state.inboxDrawerOpen = false;
    if (tg === "board") { state.activeView = "issues"; state.issuesTopTab = "issues"; }
    else if (tg === "room") { state.activeView = "issues"; state.issuesTopTab = "detail"; state.selectedIssueId = "iss-128"; }
    else if (tg === "inbox") {
      if (state.inboxVariant === "A") state.activeView = "inbox";
      else if (state.inboxVariant === "B") { state.activeView = "issues"; state.inboxDrawerOpen = true; }
      else { state.activeView = "issues"; state.issuesTopTab = "inbox"; }
    } else if (tg === "sessions") { state.activeView = "sessions"; state.selectedSessionId = "s-standalone-1"; }
    else if (tg === "st-agents") { state.activeView = "studio"; state.studioSection = "agents"; }
    else if (tg === "st-teams") { state.activeView = "studio"; state.studioSection = "teams"; state.teamViewMode = "list"; }
    else if (tg === "st-workflows") { state.activeView = "studio"; state.studioSection = "workflows"; state.workflowViewMode = "detail"; }
    else if (tg === "settings") { state.activeView = "settings"; state.settingsSection = "board"; }
    render(); return;
  }
  if (act === "toggle-theme") { state.theme = state.theme === "dark" ? "light" : "dark"; render(); return; }
  if (act === "reset-all") { state.data = createInitialData(); hydrateWorkflows(state.data); toast("已重置"); render(); return; }
  if (act === "toggle-dock") { state.dockCollapsed = !state.dockCollapsed; render(); return; }
  if (act === "set-variant") { applyVariant(target.getAttribute("data-dim"), target.getAttribute("data-val")); return; }
  if (act === "nav-view") { state.activeView = target.getAttribute("data-view"); if (state.activeView === "issues" && state.issuesTopTab === "detail") state.issuesTopTab = "issues"; render(); return; }
  if (act === "set-issues-tab") { state.issuesTopTab = target.getAttribute("data-tab"); render(); return; }
  if (act === "set-source-filter") { state.sourceFilter = target.getAttribute("data-val"); render(); return; }
  if (act === "toggle-only-intervention") { state.onlyIntervention = !state.onlyIntervention; render(); return; }
  if (act === "open-issue") {
    if (e.target.closest("[data-stop-card]") && target.classList.contains("issue-card")) return;
    var iid = target.getAttribute("data-issue-id");
    state.selectedIssueId = iid; state.drillSessionId = null;
    if (state.workspaceVariant === "B" && getIssue(iid).executionMode === "workflow") { state.activeView = "sessions"; state.selectedSessionId = "room:" + iid; }
    else { state.activeView = "issues"; state.issuesTopTab = "detail"; }
    render(); return;
  }
  if (act === "back-to-board") { state.issuesTopTab = "issues"; state.drillSessionId = null; render(); return; }
  if (act === "cancel-issue") { moveIssueToStatus(target.getAttribute("data-issue-id"), "cancelled"); render(); return; }
  if (act === "set-detail-tab") { state.issueDetailTab = target.getAttribute("data-tab"); render(); return; }
  if (act === "set-split-mid") { state.splitMidTab = target.getAttribute("data-tab"); render(); return; }
  if (act === "drill-into-session" || act === "click-step-node") {
    var sid = target.getAttribute("data-session-id");
    if (!sid) {
      var r = getActiveRun(getIssue(target.getAttribute("data-issue-id")));
      var nd = r && r.nodes.find(function (x) { return x.id === target.getAttribute("data-node-id"); });
      sid = nd && nd.sessionId;
    }
    if (!sid) { toast("该节点尚未开启会话"); return; }
    if (state.workspaceVariant === "C") { state.splitRightSessionId = sid; state.splitRightMax = false; }
    else if (state.workspaceVariant === "B") { state.activeView = "sessions"; state.selectedSessionId = sid; }
    else { state.drillSessionId = sid; }
    render(); return;
  }
  if (act === "exit-drill") { state.drillSessionId = null; render(); return; }
  if (act === "toggle-split-max") { state.splitRightMax = !state.splitRightMax; render(); return; }
  if (act === "close-split-right") { state.splitRightSessionId = null; state.splitRightMax = false; render(); return; }
  if (act === "toggle-session-mode") { var ss = getSession(target.getAttribute("data-session-id")); if (ss) ss.displayMode = ss.displayMode === "tui" ? "json" : "tui"; render(); return; }
  if (act === "select-session") { state.selectedSessionId = target.getAttribute("data-session-id"); render(); return; }
  if (act === "select-tree-room") { if (!e.target.closest("[data-action='toggle-tree-group']")) state.selectedSessionId = "room:" + target.getAttribute("data-issue-id"); render(); return; }
  if (act === "toggle-tree-group") { var gid = target.getAttribute("data-issue-id"); state.expandedTreeIssues[gid] = !state.expandedTreeIssues[gid]; render(); return; }
  if (act === "approve-gate") { approveGate(target.getAttribute("data-issue-id"), target.getAttribute("data-node-id")); render(); return; }
  if (act === "open-rerun-modal") {
    var riid = target.getAttribute("data-issue-id"), rnid = target.getAttribute("data-node-id"), rrun = getActiveRun(getIssue(riid));
    var curN = rrun.nodes.find(function (n) { return n.id === rnid; });
    state.rerunModal = { issueId: riid, nodeId: rnid, targetNodeId: (curN && curN.rejectToNodeId) || rrun.nodes[0].id };
    render(); return;
  }
  if (act === "confirm-rerun-modal" && state.rerunModal) {
    var txt = (document.getElementById("rerunContextInput") || {}).value || "";
    rejectToNode(state.rerunModal.issueId, state.rerunModal.nodeId, state.rerunModal.targetNodeId, txt);
    state.rerunModal = null; render(); return;
  }
  if (act === "open-inbox-drawer") { state.inboxDrawerOpen = true; render(); return; }
  if (act === "close-inbox-drawer") { state.inboxDrawerOpen = false; render(); return; }
  if (act === "select-inbox-item") { state.selectedInboxKey = target.getAttribute("data-key"); render(); return; }
  if (act === "fix-readonly-perm") { getIssue(target.getAttribute("data-issue-id")).links.forEach(function (l) { l.syncStatus = "synced"; }); syncIssueIntervention(getIssue(target.getAttribute("data-issue-id"))); toast("已刷新权限"); render(); return; }

  // 工作室 & Markdown
  if (act === "set-studio-sec") { state.studioSection = target.getAttribute("data-sec"); render(); return; }
  if (act === "set-settings-sec") { state.settingsSection = target.getAttribute("data-sec"); render(); return; }
  if (act === "set-md-mode") { state.mdModes[target.getAttribute("data-md-key")] = target.getAttribute("data-mode"); render(); return; }
  if (act === "md-insert") {
    var mk = target.getAttribute("data-md-key"), tk = target.getAttribute("data-token");
    state.mdModes[mk] = "edit";
    var ta = document.querySelector('[data-md-input="' + mk + '"]');
    if (ta) {
      ta.value = (ta.value ? ta.value + "\n" : "") + tk;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    }
    render(); return;
  }

  // 智能体
  if (act === "select-agent") { if (!e.target.closest("[data-stop-card]")) { state.selectedAgentId = target.getAttribute("data-agent-id"); render(); } return; }
  if (act === "toggle-agent-enabled") { var ag1 = getAgent(target.getAttribute("data-agent-id")); ag1.enabled = !ag1.enabled; render(); return; }
  if (act === "move-agent") {
    var aid = target.getAttribute("data-agent-id"), dir = Number(target.getAttribute("data-dir"));
    var ai = state.data.agents.findIndex(function (a) { return a.id === aid; });
    if (ai + dir >= 0 && ai + dir < state.data.agents.length) {
      var tmp = state.data.agents[ai]; state.data.agents[ai] = state.data.agents[ai + dir]; state.data.agents[ai + dir] = tmp;
    }
    render(); return;
  }
  if (act === "toggle-discovered") { state.discoveredExpanded = !state.discoveredExpanded; render(); return; }
  if (act === "toggle-agent-args-pop") { var paid = target.getAttribute("data-agent-id"); state.agentArgsPopoverId = state.agentArgsPopoverId === paid ? null : paid; render(); return; }
  if (act === "copy-agent-args") {
    var cag = getAgent(target.getAttribute("data-agent-id"));
    var fullCmd = cag.command + " " + (cag.launchArgs || []).join(" ");
    if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(fullCmd).catch(function () {}); }
    state.agentArgsPopoverId = null; toast("已复制启动参数"); render(); return;
  }
  if (act === "refresh-agent-probe") { toast("已完成本机 CLI 探测"); render(); return; }
  if (act === "test-agent-cmd") {
    var agT = getAgent(target.getAttribute("data-agent-id"));
    agT.status = "ready"; if (agT.version === "-") agT.version = "1.0.0";
    agT.binaryPath = "/opt/homebrew/bin/" + agT.command;
    agT.lastTestMsg = "测试通过 · v" + agT.version;
    toast(agT.name + " 命令测试通过"); render(); return;
  }
  if (act === "reprobe-agent-models") { toast("已重新探测可用模型"); render(); return; }
  if (act === "register-agent-hook") { getAgent(target.getAttribute("data-agent-id")).hookRegistered = true; toast("TUI Hook 已注册"); render(); return; }
  if (act === "add-discovered-cli") {
    var ct = target.getAttribute("data-cli-type"), di = state.data.discoveredClis.findIndex(function (d) { return d.type === ct; });
    if (di >= 0) {
      var item = state.data.discoveredClis.splice(di, 1)[0], nid = "ag-" + Date.now();
      state.data.agents.push({ id: nid, type: item.type, name: item.name, abbr: item.abbr, command: item.command, binaryPath: item.binaryPath, version: item.version, status: "ready", displayMode: item.displayMode, enabled: true, modelSwitchable: item.modelSwitchable, models: item.models, launchArgs: [], hookSupported: item.hookSupported, hookRegistered: false, lastTestMsg: "探测正常 · v" + item.version });
      state.selectedAgentId = nid; toast("已添加 " + item.name);
    }
    render(); return;
  }
  if (act === "open-agent-modal") { state.agentModal = { type: "claude", name: "", command: "claude", displayMode: "json" }; render(); return; }
  if (act === "save-agent-modal" && state.agentModal) {
    var am = state.agentModal; if (!am.name.trim()) { toast("请输入名称"); return; }
    var nid2 = "ag-" + Date.now(), mdls = am.type === "codex" ? ["gpt-5.3-codex", "o4-mini"] : ["claude-sonnet-4-6", "claude-opus-4-6"];
    state.data.agents.push({ id: nid2, type: am.type, name: am.name.trim(), abbr: am.name.trim().slice(0, 2).toUpperCase(), command: am.command, binaryPath: "/usr/local/bin/" + am.command, version: "1.0.0", status: "ready", displayMode: am.displayMode, enabled: true, modelSwitchable: am.type !== "grok", models: mdls, launchArgs: [], hookSupported: true, hookRegistered: false, lastTestMsg: "新建就绪" });
    state.selectedAgentId = nid2; state.agentModal = null; toast("已新建智能体"); render(); return;
  }
  if (act === "open-delete-agent-modal") {
    var delId = target.getAttribute("data-agent-id"), refs = [];
    state.data.teams.forEach(function (tm) {
      tm.members.forEach(function (mb) { if (mb.agentId === delId) refs.push({ teamName: tm.name, memberName: mb.name }); });
    });
    var runningSessions = state.data.sessions.filter(function (s) { return s.agentId === delId && s.status === "running"; }).length;
    state.deleteAgentModal = { agentId: delId, isLast: state.data.agents.length <= 1, refs: refs, runningSessions: runningSessions };
    render(); return;
  }
  if (act === "confirm-delete-agent" && state.deleteAgentModal) {
    var delId2 = state.deleteAgentModal.agentId;
    if (state.data.agents.length > 1) {
      var delName = getAgent(delId2).name;
      state.data.agents = state.data.agents.filter(function (a) { return a.id !== delId2; });
      state.selectedAgentId = state.data.agents[0].id;
      toast("已删除智能体「" + delName + "」");
    }
    state.deleteAgentModal = null; render(); return;
  }

  // 技能与标签
  // 标签（纯全局 + 支持编辑 + 删除确认）
  if (act === "open-label-modal") {
    var lidE = target.getAttribute("data-label-id");
    var exLbl = lidE ? state.data.labels.find(function (l) { return l.id === lidE; }) : null;
    state.labelModal = exLbl ? { id: exLbl.id, name: exLbl.name, color: exLbl.color, workflowId: exLbl.workflowId || "" } : { id: null, name: "", color: "#2563eb", workflowId: "" };
    render(); return;
  }
  if (act === "pick-lbl-color" && state.labelModal) { state.labelModal.color = target.getAttribute("data-color"); render(); return; }
  if (act === "save-label-modal" && state.labelModal) {
    var lbm = state.labelModal;
    if (!lbm.name.trim()) { toast("请输入标签名称"); return; }
    if (lbm.id) {
      var exL = state.data.labels.find(function (l) { return l.id === lbm.id; });
      if (exL) { exL.name = lbm.name.trim(); exL.color = lbm.color; exL.workflowId = lbm.workflowId; }
      toast("已更新标签");
    } else {
      state.data.labels.push({ id: "lbl-" + Date.now(), name: lbm.name.trim(), color: lbm.color, workflowId: lbm.workflowId });
      toast("已新建标签");
    }
    state.labelModal = null; render(); return;
  }
  if (act === "open-delete-label-modal") {
    state.deleteLabelModal = { labelId: target.getAttribute("data-label-id") };
    render(); return;
  }
  if (act === "confirm-delete-label" && state.deleteLabelModal) {
    var dlId = state.deleteLabelModal.labelId;
    state.data.labels = state.data.labels.filter(function (l) { return l.id !== dlId; });
    state.deleteLabelModal = null; toast("已删除标签"); render(); return;
  }
  if (act === "set-skill-origin") { state.skillOriginFilter = target.getAttribute("data-val"); render(); return; }
  if (act === "select-skill") { state.selectedSkillId = target.getAttribute("data-skill-id"); render(); return; }
  if (act === "update-managed-skill") { toast("已是最新托管版本"); render(); return; }
  if (act === "jump-team-member") {
    state.studioSection = "teams"; state.teamViewMode = "detail"; state.teamDetailTab = "members";
    state.selectedTeamId = target.getAttribute("data-team-id");
    state.selectedTeamMemberId = target.getAttribute("data-member-id");
    render(); return;
  }
  if (act === "scan-local-skills") {
    var cat = state.data.localSkillCatalog || [];
    if (!cat.some(function (c) { return c.name === "pr-summary-writer"; })) {
      cat.unshift({ name: "pr-summary-writer", location: "~/.agents/skills/pr-summary-writer", agents: ["claude", "codex"], summary: "新发现：自动生成结构化 PR 变更摘要。" });
    }
    toast("已刷新本机目录扫描"); render(); return;
  }
  if (act === "open-skill-modal") { state.newSkillModal = { mode: "git", url: "", zipFileName: "", localSelectedName: "", localSearch: "", conflict: "overwrite" }; render(); return; }
  if (act === "set-skill-modal-mode" && state.newSkillModal) { state.newSkillModal.mode = target.getAttribute("data-mode"); state.openDropdownId = null; render(); return; }
  if (act === "pick-mock-zip" && state.newSkillModal) { state.newSkillModal.zipFileName = "api-contract-check.skill.zip"; render(); return; }
  if (act === "save-skill-modal" && state.newSkillModal) {
    var sm = state.newSkillModal, newName = "", newSkId = "sk-" + Date.now();
    if (sm.mode === "git") {
      if (!sm.url.trim()) { toast("请输入仓库或技能地址"); return; }
      newName = sm.url.trim().replace(/\/+$/, "").split("/").pop().replace(/\.git$/, "") || "remote-skill";
      state.data.skills.push({ id: newSkId, name: newName, origin: "managed", sourceLabel: "仓库地址", location: "~/.redwhisk/skills/" + newName, hash: "sha256:new8a12f", agents: ["全部类型"], summary: "从仓库地址拉取的托管技能。", content: "# " + newName + "\n\n来自 `" + sm.url.trim() + "`。" });
    } else if (sm.mode === "zip") {
      if (!sm.zipFileName) { toast("请先选择 .zip 或 .skill 文件"); return; }
      newName = sm.zipFileName.replace(/\.(skill\.zip|zip|skill)$/i, "");
      state.data.skills.push({ id: newSkId, name: newName, origin: "managed", sourceLabel: "ZIP 上传", location: "~/.redwhisk/skills/" + newName, hash: "sha256:zip4c910", agents: ["全部类型"], summary: "从压缩包上传解压的托管技能。", content: "# " + newName + "\n\n解压自 `" + sm.zipFileName + "`。" });
    } else {
      var cand = (state.data.localSkillCatalog || []).find(function (c) { return c.name === sm.localSelectedName; });
      if (!cand) { toast("请先选择要添加的本机技能"); return; }
      newName = cand.name;
      state.data.skills.push({ id: newSkId, name: cand.name, origin: "local", sourceLabel: "本机引用", location: cand.location, hash: "-", agents: cand.agents.slice(), summary: cand.summary, content: "# " + cand.name + "\n\n" + cand.summary + "\n\n本地路径：`" + cand.location + "`" });
    }
    state.selectedSkillId = newSkId; state.newSkillModal = null; state.openDropdownId = null; toast("已添加技能「" + newName + "」"); render(); return;
  }
  if (act === "open-delete-skill-modal") {
    var skId = target.getAttribute("data-skill-id"), skRefs = [];
    state.data.teams.forEach(function (tm) {
      tm.members.forEach(function (mb) {
        if ((mb.requiredSkillIds || []).indexOf(skId) >= 0) skRefs.push({ teamName: tm.name, memberName: mb.name, kind: "必选" });
        else if ((mb.availableSkillIds || []).indexOf(skId) >= 0) skRefs.push({ teamName: tm.name, memberName: mb.name, kind: "可用" });
      });
    });
    state.deleteSkillModal = { skillId: skId, refs: skRefs };
    render(); return;
  }
  if (act === "confirm-delete-skill" && state.deleteSkillModal) {
    var dSkId = state.deleteSkillModal.skillId;
    state.data.skills = state.data.skills.filter(function (s) { return s.id !== dSkId; });
    state.data.teams.forEach(function (tm) {
      tm.members.forEach(function (mb) {
        mb.requiredSkillIds = (mb.requiredSkillIds || []).filter(function (id) { return id !== dSkId; });
        mb.availableSkillIds = (mb.availableSkillIds || []).filter(function (id) { return id !== dSkId; });
      });
    });
    if (state.selectedSkillId === dSkId) state.selectedSkillId = state.data.skills[0] ? state.data.skills[0].id : "";
    state.deleteSkillModal = null; toast("已删除技能"); render(); return;
  }


  // 小队（先全宽列表 → 点进全宽详情工作区）
  if (act === "open-team-detail") {
    var otid = target.getAttribute("data-team-id"), otm = getTeam(otid);
    state.selectedTeamId = otid; state.teamViewMode = "detail"; state.teamDetailTab = "overview";
    state.selectedTeamMemberId = otm.members[0] ? otm.members[0].id : "";
    render(); return;
  }
  if (act === "back-team-list") { state.teamViewMode = "list"; render(); return; }
  if (act === "set-team-tab") { state.teamDetailTab = target.getAttribute("data-tab"); render(); return; }
  if (act === "select-team-member") { if (!e.target.closest("[data-stop-card]")) { state.selectedTeamMemberId = target.getAttribute("data-member-id"); render(); } return; }
  if (act === "set-default-team") { state.data.teams.forEach(function (t) { t.isDefault = t.id === target.getAttribute("data-team-id"); }); render(); return; }
  if (act === "clone-team") {
    var stT = getTeam(target.getAttribute("data-team-id")), ctT = JSON.parse(JSON.stringify(stT));
    ctT.id = "team-" + Date.now(); ctT.name = stT.name + " 副本"; ctT.isDefault = false;
    state.data.teams.push(ctT); state.selectedTeamId = ctT.id; state.teamViewMode = "detail"; state.teamDetailTab = "overview";
    state.selectedTeamMemberId = ctT.members[0] ? ctT.members[0].id : "";
    toast("已复制小队"); render(); return;
  }
  if (act === "open-new-team-modal") { state.newTeamModal = { name: "", description: "" }; render(); return; }
  if (act === "save-new-team-modal" && state.newTeamModal) {
    if (!state.newTeamModal.name.trim()) { toast("请输入小队名称"); return; }
    var ntid = "team-" + Date.now();
    state.data.teams.push({ id: ntid, name: state.newTeamModal.name.trim(), isDefault: false, useLeader: false, leaderMemberId: "", maxDispatchRounds: 6, description: state.newTeamModal.description, members: [] });
    state.selectedTeamId = ntid; state.teamViewMode = "detail"; state.teamDetailTab = "overview"; state.selectedTeamMemberId = ""; state.newTeamModal = null;
    render(); return;
  }
  if (act === "open-delete-team-modal") {
    var dtId = target.getAttribute("data-team-id");
    var boundWfs = state.data.workflows.filter(function (w) { return w.teamId === dtId; });
    state.deleteTeamModal = { teamId: dtId, isLast: state.data.teams.length <= 1, workflows: boundWfs };
    render(); return;
  }
  if (act === "confirm-delete-team" && state.deleteTeamModal) {
    var dtId2 = state.deleteTeamModal.teamId;
    if (state.data.teams.length > 1) {
      state.data.teams = state.data.teams.filter(function (t) { return t.id !== dtId2; });
      var fallbackTm = state.data.teams.find(function (t) { return t.isDefault; }) || state.data.teams[0];
      state.data.workflows.forEach(function (w) { if (w.teamId === dtId2) w.teamId = fallbackTm.id; });
      state.selectedTeamId = fallbackTm.id; state.teamViewMode = "list";
      toast("已删除小队");
    }
    state.deleteTeamModal = null; render(); return;
  }
  if (act === "add-team-member") {
    var atm = getTeam(target.getAttribute("data-team-id")), dag = state.data.agents[0], nmid = "m-" + Date.now();
    atm.members.push({ id: nmid, name: "新成员", summary: "", agentId: dag.id, model: dag.models[0], permission: "读写", requiredSkillIds: [], availableSkillIds: [], instructions: "" });
    state.selectedTeamMemberId = nmid; render(); return;
  }
  if (act === "clone-team-member") {
    var ctm = getTeam(target.getAttribute("data-team-id")), srcM = getTeamMember(ctm, target.getAttribute("data-member-id"));
    if (srcM) {
      var cm = JSON.parse(JSON.stringify(srcM)); cm.id = "m-" + Date.now(); cm.name = srcM.name + " 副本";
      ctm.members.push(cm); state.selectedTeamMemberId = cm.id; toast("已复制成员");
    }
    render(); return;
  }
  if (act === "move-team-member") {
    var mtm = getTeam(target.getAttribute("data-team-id")), idxMb = Number(target.getAttribute("data-idx")), dirMb = Number(target.getAttribute("data-dir"));
    if (idxMb + dirMb >= 0 && idxMb + dirMb < mtm.members.length) {
      var tmpMb = mtm.members[idxMb]; mtm.members[idxMb] = mtm.members[idxMb + dirMb]; mtm.members[idxMb + dirMb] = tmpMb;
    }
    render(); return;
  }
  if (act === "set-member-perm") {
    var ptm = getTeam(target.getAttribute("data-team-id")), pmb = getTeamMember(ptm, target.getAttribute("data-member-id"));
    if (pmb) pmb.permission = target.getAttribute("data-perm");
    render(); return;
  }
  if (act === "cycle-member-skill") {
    var stm = getTeam(target.getAttribute("data-team-id")), smb = getTeamMember(stm, target.getAttribute("data-member-id")), cSkId = target.getAttribute("data-skill-id");
    if (smb) {
      smb.requiredSkillIds = smb.requiredSkillIds || []; smb.availableSkillIds = smb.availableSkillIds || [];
      var ri = smb.requiredSkillIds.indexOf(cSkId), ai2 = smb.availableSkillIds.indexOf(cSkId);
      if (ri >= 0) { smb.requiredSkillIds.splice(ri, 1); smb.availableSkillIds.push(cSkId); }
      else if (ai2 >= 0) { smb.availableSkillIds.splice(ai2, 1); }
      else { smb.requiredSkillIds.push(cSkId); }
    }
    render(); return;
  }
  if (act === "open-delete-member-modal") {
    var dmtId = target.getAttribute("data-team-id"), dmId = target.getAttribute("data-member-id"), nRefs = [];
    state.data.workflows.forEach(function (w) {
      if (w.teamId === dmtId) w.steps.forEach(function (st) { if (st.teamMemberId === dmId) nRefs.push({ wfName: w.name, stepName: st.name }); });
    });
    state.deleteMemberModal = { teamId: dmtId, memberId: dmId, nodeRefs: nRefs };
    render(); return;
  }
  if (act === "confirm-delete-member" && state.deleteMemberModal) {
    var dmm2 = state.deleteMemberModal, tmDel = getTeam(dmm2.teamId);
    tmDel.members = tmDel.members.filter(function (m) { return m.id !== dmm2.memberId; });
    if (tmDel.leaderMemberId === dmm2.memberId) tmDel.leaderMemberId = "";
    state.data.workflows.forEach(function (w) { if (w.teamId === dmm2.teamId) w.steps.forEach(function (st) { if (st.teamMemberId === dmm2.memberId) st.teamMemberId = ""; }); });
    state.selectedTeamMemberId = tmDel.members[0] ? tmDel.members[0].id : "";
    state.deleteMemberModal = null; toast("已移除成员"); render(); return;
  }
  if (act === "jump-workflow-detail") {
    var jwid = target.getAttribute("data-wf-id"), jwf = getWorkflow(jwid);
    state.studioSection = "workflows"; state.workflowViewMode = "detail"; state.selectedWorkflowId = jwid; state.selectedWorkflowStepId = jwf.steps[0].id;
    render(); return;
  }

  // 工作流（仅进行中流水线）
  if (act === "open-workflow-detail") { var wid = target.getAttribute("data-wf-id"), wf = getWorkflow(wid); state.selectedWorkflowId = wid; state.selectedWorkflowStepId = wf.steps[0].id; state.workflowViewMode = "detail"; render(); return; }
  if (act === "back-workflow-list") { state.workflowViewMode = "list"; render(); return; }
  if (act === "open-new-workflow-modal") { state.newWorkflowModal = { templateId: state.data.workflowTemplates[0].id, name: "新研发流水线", teamId: state.data.teams[0].id }; render(); return; }
  if (act === "save-new-workflow-modal" && state.newWorkflowModal) {
    var nwm = state.newWorkflowModal, tpl = state.data.workflowTemplates.find(function (t) { return t.id === nwm.templateId; }) || state.data.workflowTemplates[0];
    var nwid = "wf-" + Date.now(), stepsCopy = JSON.parse(JSON.stringify(tpl.steps));
    state.data.workflows.push({ id: nwid, name: nwm.name.trim() || tpl.name, teamId: nwm.teamId, templateId: tpl.id, isDefault: false, projectIds: [], steps: stepsCopy });
    state.selectedWorkflowId = nwid; state.selectedWorkflowStepId = stepsCopy[0].id; state.workflowViewMode = "detail"; state.newWorkflowModal = null;
    toast("已基于模板创建工作流"); render(); return;
  }
  if (act === "clone-workflow") {
    var swf = getWorkflow(target.getAttribute("data-wf-id")), cwf = JSON.parse(JSON.stringify(swf));
    cwf.id = "wf-" + Date.now(); cwf.name = swf.name + " 副本"; cwf.isDefault = false; cwf.projectIds = [];
    state.data.workflows.push(cwf); state.selectedWorkflowId = cwf.id; state.selectedWorkflowStepId = cwf.steps[0].id; state.workflowViewMode = "detail";
    toast("已复制工作流"); render(); return;
  }
  if (act === "open-delete-workflow-modal") {
    var dwfId = target.getAttribute("data-wf-id");
    var refProjs = state.data.projects.filter(function (p) { return p.workflowId === dwfId; });
    var refLbls = state.data.labels.filter(function (l) { return l.workflowId === dwfId; });
    state.deleteWorkflowModal = { wfId: dwfId, isLast: state.data.workflows.length <= 1, projects: refProjs, labels: refLbls };
    render(); return;
  }
  if (act === "confirm-delete-workflow" && state.deleteWorkflowModal) {
    var dwfId2 = state.deleteWorkflowModal.wfId;
    if (state.data.workflows.length > 1) {
      state.data.workflows = state.data.workflows.filter(function (w) { return w.id !== dwfId2; });
      state.data.projects.forEach(function (p) { if (p.workflowId === dwfId2) p.workflowId = ""; });
      state.data.labels.forEach(function (l) { if (l.workflowId === dwfId2) l.workflowId = ""; });
      if (state.selectedWorkflowId === dwfId2) { state.selectedWorkflowId = state.data.workflows[0].id; state.workflowViewMode = "list"; }
      toast("已删除工作流");
    }
    state.deleteWorkflowModal = null; render(); return;
  }
  if (act === "save-workflow") { toast("已保存工作流"); render(); return; }
  if (act === "select-wf-step") { if (!e.target.closest("[data-stop-card]")) { state.selectedWorkflowStepId = target.getAttribute("data-step-id"); render(); } return; }
  if (act === "append-wf-step") {
    var wfA = getWorkflow(target.getAttribute("data-wf-id")), nsId = "nd-" + Date.now();
    var tmA = getTeam(wfA.teamId);
    wfA.steps.push({ id: nsId, name: "新节点", nodeType: "agent", enabled: true, optional: true, teamMemberId: tmA.members[0] ? tmA.members[0].id : "", modelOverride: "", command: "", timeoutSec: 300, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "", maxReworks: 3, reportMode: "card", instruction: "" });
    state.selectedWorkflowStepId = nsId; toast("已添加到末尾，可拖拽调整顺序"); render(); return;
  }
  if (act === "open-delete-wf-step-modal") {
    var dwfS = getWorkflow(target.getAttribute("data-wf-id")), dStepId = target.getAttribute("data-step-id");
    var rejRefs = dwfS.steps.filter(function (s) { return s.rejectToNodeId === dStepId; });
    state.deleteWfStepModal = { wfId: dwfS.id, stepId: dStepId, rejectRefs: rejRefs };
    render(); return;
  }
  if (act === "confirm-delete-wf-step" && state.deleteWfStepModal) {
    var dwsm2 = state.deleteWfStepModal, wfD = getWorkflow(dwsm2.wfId), dId = dwsm2.stepId;
    if (wfD.steps.length > 1) {
      wfD.steps = wfD.steps.filter(function (s) { return s.id !== dId; });
      wfD.steps.forEach(function (s) { if (s.rejectToNodeId === dId) s.rejectToNodeId = ""; });
      state.selectedWorkflowStepId = wfD.steps[0].id;
      toast("已移除节点");
    }
    state.deleteWfStepModal = null; render(); return;
  }

  // 全局看板阶段裁剪开关
  if (act === "toggle-board-stage") {
    var stKey = target.getAttribute("data-stage");
    if (stKey === "planning" && state.data.boardStages.planning) {
      var pCount = state.data.issues.filter(function (i) { return i.status === "planning"; }).length;
      if (pCount > 0) { state.planningDisableModal = { count: pCount }; render(); return; }
    }
    state.data.boardStages[stKey] = !state.data.boardStages[stKey];
    toast((stKey === "planning" ? "规划中" : "已取消") + "阶段已" + (state.data.boardStages[stKey] ? "开启" : "关闭"));
    render(); return;
  }
  if (act === "confirm-disable-planning") {
    state.data.issues.forEach(function (i) { if (i.status === "planning") i.status = "backlog"; });
    state.data.boardStages.planning = false;
    state.planningDisableModal = null;
    toast("已将规划中 Issue 移入待办并关闭阶段"); render(); return;
  }

  // 启动 & 桥 & 远端
  if (act === "open-launch-modal") {
    var li = getIssue(target.getAttribute("data-issue-id")), lp = getProject(li.projectId);
    state.splitLaunchOpenFor = null;
    state.launchModal = { issueId: li.id, mode: "workflow", workflowId: lp.workflowId || state.data.workflows[0].id, teamId: getWorkflow(lp.workflowId || state.data.workflows[0].id).teamId, overrides: {} };
    render(); return;
  }
  if (act === "set-launch-mode" && state.launchModal) { state.launchModal.mode = target.getAttribute("data-mode"); render(); return; }
  if (act === "confirm-launch-modal" && state.launchModal) {
    var lm2 = state.launchModal; state.launchModal = null;
    if (lm2.mode === "workflow") launchWorkflowForIssue(lm2.issueId, lm2.workflowId, lm2.teamId, lm2.overrides);
    else launchDirectForIssue(lm2.issueId);
    render(); return;
  }
  if (act === "toggle-split-launch") { var sId = target.getAttribute("data-issue-id"); state.splitLaunchOpenFor = state.splitLaunchOpenFor === sId ? null : sId; render(); return; }
  if (act === "quick-direct-launch") { state.splitLaunchOpenFor = null; launchDirectForIssue(target.getAttribute("data-issue-id")); render(); return; }
  if (act === "split-launch-wf") { var wid2 = target.getAttribute("data-wf-id"); state.splitLaunchOpenFor = null; launchWorkflowForIssue(target.getAttribute("data-issue-id"), wid2, getWorkflow(wid2).teamId, {}); render(); return; }
  if (act === "open-promote") { var ps = getSession(target.getAttribute("data-session-id")), pp = getProject(ps.projectId), pwf = getWorkflow(pp.workflowId || state.data.workflows[0].id); state.promoteModal = { sessionId: ps.id, title: ps.title, workflowId: pwf.id, teamId: pwf.teamId }; render(); return; }
  if (act === "confirm-promote-modal" && state.promoteModal) {
    var prm2 = state.promoteModal; state.promoteModal = null;
    var num = 50 + state.data.issues.length, nid3 = "iss-" + num;
    state.data.issues.unshift({ id: nid3, projectId: "p-redwhisk", localNumber: num, displayKey: "#" + num, source: "local", title: prm2.title, body: "", status: "running", executionMode: "workflow", teamId: prm2.teamId, links: [], needsIntervention: false, interventionReason: "", runs: [], roomEvents: [], progressHistory: [] });
    launchWorkflowForIssue(nid3, prm2.workflowId, prm2.teamId, {}); render(); return;
  }
  if (act === "open-publish-modal") { state.publishModal = { issueId: target.getAttribute("data-issue-id"), trackerKind: "github" }; render(); return; }
  if (act === "confirm-publish-modal" && state.publishModal) {
    var i3 = getIssue(state.publishModal.issueId), k3 = state.publishModal.trackerKind === "github" ? "GH #188" : (state.publishModal.trackerKind === "gitlab" ? "GL #88" : "MUL-42");
    i3.links.push({ id: "l-" + Date.now(), kind: state.publishModal.trackerKind, key: k3, role: "published", syncStatus: "synced" });
    state.publishModal = null; toast("已推送 " + k3); render(); return;
  }
  if (act === "close-modals") { state.agentModal = state.deleteAgentModal = state.newTeamModal = state.deleteTeamModal = state.deleteMemberModal = state.newWorkflowModal = state.deleteWorkflowModal = state.deleteWfStepModal = state.labelModal = state.deleteLabelModal = state.newSkillModal = state.deleteSkillModal = state.planningDisableModal = state.launchModal = state.promoteModal = state.publishModal = state.rerunModal = null; render(); return; }
});

document.getElementById("app").addEventListener("change", function (e) {
  var t = e.target, act = t.getAttribute("data-action");
  if (act === "toggle-team-leader") { getTeam(t.getAttribute("data-team-id")).useLeader = t.checked; render(); }
  else if (act === "toggle-wf-step-enabled") { getWorkflowStep(getWorkflow(t.getAttribute("data-wf-id")), t.getAttribute("data-step-id")).enabled = t.checked; render(); }
  else if (act === "toggle-wf-step-optional") { getWorkflowStep(getWorkflow(t.getAttribute("data-wf-id")), t.getAttribute("data-step-id")).optional = t.checked; render(); }
  else if (act === "toggle-step-confirm") { getWorkflowStep(getWorkflow(t.getAttribute("data-wf-id")), t.getAttribute("data-step-id")).requireConfirmAfter = t.checked; render(); }
});

document.getElementById("app").addEventListener("input", function (e) {
  var t = e.target, act = t.getAttribute("data-action");
  if (act === "edit-agent-name") getAgent(t.getAttribute("data-agent-id")).name = t.value;
  else if (act === "edit-agent-cmd") getAgent(t.getAttribute("data-agent-id")).command = t.value;
  else if (act === "edit-team-name") getTeam(t.getAttribute("data-team-id")).name = t.value;
  else if (act === "edit-team-desc") getTeam(t.getAttribute("data-team-id")).description = t.value;
  else if (act === "edit-step-name") getWorkflowStep(getWorkflow(t.getAttribute("data-wf-id")), t.getAttribute("data-step-id")).name = t.value;
  else if (act === "edit-step-cmd") getWorkflowStep(getWorkflow(t.getAttribute("data-wf-id")), t.getAttribute("data-step-id")).command = t.value;
  else if (act === "edit-step-timeout") getWorkflowStep(getWorkflow(t.getAttribute("data-wf-id")), t.getAttribute("data-step-id")).timeoutSec = Number(t.value) || 300;
  else if (act === "edit-step-checklist") getWorkflowStep(getWorkflow(t.getAttribute("data-wf-id")), t.getAttribute("data-step-id")).approvalChecklist = t.value;
  else if (act === "edit-step-reworks") getWorkflowStep(getWorkflow(t.getAttribute("data-wf-id")), t.getAttribute("data-step-id")).maxReworks = Number(t.value) || 3;
  else if (act === "edit-step-inst") getWorkflowStep(getWorkflow(t.getAttribute("data-wf-id")), t.getAttribute("data-step-id")).instruction = t.value;
  else if (act === "search-skills") { state.skillSearch = t.value; render(); }
  else if (act === "edit-skill-content") { var skE = state.data.skills.find(function (s) { return s.id === t.getAttribute("data-skill-id"); }); if (skE) skE.content = t.value; }
  else if (act === "edit-team-rounds") getTeam(t.getAttribute("data-team-id")).maxDispatchRounds = Number(t.value) || 6;
  else if (act === "edit-member-name") { var mbN = getTeamMember(getTeam(t.getAttribute("data-team-id")), t.getAttribute("data-member-id")); if (mbN) mbN.name = t.value; }
  else if (act === "edit-member-summary") { var mbS = getTeamMember(getTeam(t.getAttribute("data-team-id")), t.getAttribute("data-member-id")); if (mbS) mbS.summary = t.value; }
  else if (act === "edit-member-instructions") { var mbI = getTeamMember(getTeam(t.getAttribute("data-team-id")), t.getAttribute("data-member-id")); if (mbI) mbI.instructions = t.value; }
  else if (act === "edit-am-name" && state.agentModal) state.agentModal.name = t.value;
  else if (act === "edit-am-cmd" && state.agentModal) state.agentModal.command = t.value;
  else if (act === "edit-nt-name" && state.newTeamModal) state.newTeamModal.name = t.value;
  else if (act === "edit-nt-desc" && state.newTeamModal) state.newTeamModal.description = t.value;
  else if (act === "edit-nwm-name" && state.newWorkflowModal) state.newWorkflowModal.name = t.value;
  else if (act === "edit-lbl-name" && state.labelModal) state.labelModal.name = t.value;
  else if (act === "edit-nsm-url" && state.newSkillModal) state.newSkillModal.url = t.value;
  else if (act === "search-local-skill-picker" && state.newSkillModal) {
    state.newSkillModal.localSearch = t.value;
    var q2 = t.value.trim().toLowerCase();
    var menuEl = t.closest(".dd-menu");
    if (menuEl) {
      menuEl.querySelectorAll("[data-local-skill-opt]").forEach(function (btn) {
        var nm = (btn.getAttribute("data-value") || "").toLowerCase();
        btn.style.display = (!q2 || nm.indexOf(q2) >= 0) ? "" : "none";
      });
    }
  }
  else if (act === "edit-promote-title" && state.promoteModal) state.promoteModal.title = t.value;
  else if (act === "edit-profile-name") state.data.profile.name = t.value;
  else if (act === "edit-profile-handle") state.data.profile.remoteHandle = t.value;
  else if (t.name === "directive") state.directiveDraft = t.value;
});

document.getElementById("app").addEventListener("submit", function (e) {
  var form = e.target, act = form.getAttribute("data-action");
  if (!act) return;
  e.preventDefault();
  if (act === "send-session-msg") {
    var sess = getSession(form.getAttribute("data-session-id")), inp = form.querySelector("input[name='msg']"), txt = (inp && inp.value.trim()) || "";
    if (!txt || !sess) return;
    sess.messages.push({ who: "user", text: txt });
    sess.messages.push({ who: "agent", text: "收到：" + txt });
    render();
  } else if (act === "submit-directive") {
    var iss = getIssue(form.getAttribute("data-issue-id")), txt2 = state.directiveDraft.trim();
    if (!txt2 || !iss) return;
    state.directiveDraft = "";
    iss.roomEvents.push({ id: "ev-" + Date.now(), time: "刚刚", kind: "engine", author: "你", sessionId: null, title: "发送指令", body: txt2 });
    render();
  }
});

window.addEventListener("keydown", function (e) {
  if (e.key === "Escape") {
    state.openDropdownId = state.splitLaunchOpenFor = state.agentArgsPopoverId = null;
    state.agentModal = state.deleteAgentModal = state.newTeamModal = state.deleteTeamModal = state.deleteMemberModal = state.newWorkflowModal = state.deleteWorkflowModal = state.deleteWfStepModal = state.labelModal = state.deleteLabelModal = state.newSkillModal = state.deleteSkillModal = state.planningDisableModal = state.launchModal = state.promoteModal = state.publishModal = state.rerunModal = null;
    state.inboxDrawerOpen = false; render();
  }
});

readUrlVars();
render();
