"use strict";

function closeAllModals() {
  state.agentModal = state.deleteAgentModal = state.newTeamModal = state.deleteTeamModal =
    state.deleteMemberModal = state.newWorkflowModal = state.deleteWorkflowModal =
    state.deleteWfStepModal = state.labelModal = state.deleteLabelModal = state.newSkillModal =
    state.deleteSkillModal = state.stageDisableModal = state.newIssueModal = state.renameExecModal =
    state.launchModal = state.promoteModal = state.publishModal = state.rerunModal = null;
}

function render() {
  document.documentElement.setAttribute("data-theme", state.theme);
  var attentionCount = countAttentionExecs();
  var h = "";

  // 顶部原型快速预览条
  h += '<div class="proto-bar"><div class="proto-bar__group"><span class="proto-tag">PROTOTYPE</span>';
  [
    ["executions", "执行"],
    ["board", "看板"],
    ["detail", "Issue 详情"],
    ["prs", "PR 列表"],
    ["st-agents", "工作室·智能体"],
    ["st-teams", "工作室·小队"],
    ["st-workflows", "工作室·工作流"],
    ["settings", "设置·看板裁剪"]
  ].forEach(function (nav) {
    var cur = (nav[0] === "board" && state.activeView === "issues" && state.issuesSubPage === "board")
      || (nav[0] === "detail" && state.activeView === "issues" && state.issuesSubPage === "detail")
      || (nav[0] === "prs" && state.activeView === "issues" && state.issuesSubPage === "prs")
      || (nav[0] === "executions" && state.activeView === "executions")
      || (nav[0] === "st-agents" && state.activeView === "studio" && state.studioSection === "agents")
      || (nav[0] === "st-teams" && state.activeView === "studio" && state.studioSection === "teams")
      || (nav[0] === "st-workflows" && state.activeView === "studio" && state.studioSection === "workflows")
      || (nav[0] === "settings" && state.activeView === "settings");
    h += '<button type="button" class="proto-btn" data-action="proto-nav" data-target="' + nav[0] + '" aria-current="' + (cur ? "true" : "false") + '">' + nav[1] + "</button>";
  });
  h += '</div><div class="proto-bar__group"><button type="button" class="proto-btn" data-action="start-stream-demo" title="一键演示：流式输出 → 运行中插话已读取 → 阶段完成自动重排折叠为结论">演示流式→重排</button><button type="button" class="proto-btn" data-action="simulate-confirm" title="演示运行中转为需用户确认的角标与闪动效果">模拟待确认</button><button type="button" class="proto-btn" data-action="toggle-theme">' + (state.theme === "dark" ? "亮色" : "暗色") + '</button><button type="button" class="proto-btn" data-action="reset-all">重置</button></div></div>';

  // 主窗口通栏顶栏：项目选择器在左，最右保持干净（待处理数字已迁移至左栏「执行」图标）
  h += '<header class="sw-header"><div class="sw-header__left"><div class="brand-mark">RW</div>';
  h += renderDropdown("header-project", state.projectScope, [{ value: "all", label: "All 项目" }].concat(state.data.projects.map(function (p) { return { value: p.id, label: p.name }; })), "header");
  h += '</div><div class="sw-header__right"></div></header>';

  // 应用主体（左侧 48px 主导航：Issues / 执行[带需确认角标] / Code / Changes / Terminals / 工作室 + 沉底设置）
  h += '<div class="app-body"><nav class="activity-bar" aria-label="主导航"><div class="activity-bar__items">';
  h += '<button type="button" class="activity-bar__btn" title="Issues" aria-pressed="' + (state.activeView === "issues" ? "true" : "false") + '" data-action="nav-view" data-view="issues">' + icon("kanban", "ico-lg") + "</button>";
  h += '<button type="button" class="activity-bar__btn" title="执行" aria-pressed="' + (state.activeView === "executions" ? "true" : "false") + '" data-action="nav-view" data-view="executions">' + icon("bot", "ico-lg") + (attentionCount > 0 ? '<span class="activity-bar__badge">' + attentionCount + "</span>" : "") + "</button>";
  h += '<button type="button" class="activity-bar__btn" title="Code" aria-pressed="' + (state.activeView === "code" ? "true" : "false") + '" data-action="nav-view" data-view="code">' + icon("code", "ico-lg") + "</button>";
  h += '<button type="button" class="activity-bar__btn" title="Changes" aria-pressed="' + (state.activeView === "changes" ? "true" : "false") + '" data-action="nav-view" data-view="changes">' + icon("git", "ico-lg") + "</button>";
  h += '<button type="button" class="activity-bar__btn" title="Terminals" aria-pressed="' + (state.activeView === "terminals" ? "true" : "false") + '" data-action="nav-view" data-view="terminals">' + icon("terminal", "ico-lg") + "</button>";
  h += '<button type="button" class="activity-bar__btn" title="工作室" aria-pressed="' + (state.activeView === "studio" ? "true" : "false") + '" data-action="nav-view" data-view="studio">' + icon("studio", "ico-lg") + "</button>";
  h += '<div class="activity-bar__spacer"></div><div class="activity-bar__divider"></div>';
  h += '<button type="button" class="activity-bar__btn" title="设置" aria-pressed="' + (state.activeView === "settings" ? "true" : "false") + '" data-action="nav-view" data-view="settings">' + icon("settings", "ico-lg") + "</button>";
  h += '</div></nav><main class="main-pane">';

  if (state.activeView === "issues") h += renderIssuesSurface();
  else if (state.activeView === "executions") h += renderExecutionsView();
  else if (state.activeView === "studio") h += renderStudioView();
  else if (state.activeView === "settings") h += renderSettingsView();
  else h += '<div class="scroll-body"><div class="card"><div class="card__body muted">' + esc(state.activeView) + "</div></div></div>";
  h += "</main></div>";

  h += renderModalsAndDrawers();
  document.getElementById("app").innerHTML = h;
  positionOpenDropdowns();
  bindDragHandlers();
  if (state.liveDemoActive) {
    var rsEl = document.querySelector(".room-stream");
    if (rsEl) rsEl.scrollTop = rsEl.scrollHeight;
  }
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
    menu.style.minWidth = Math.max(176, Math.round(r.width)) + "px";
    if (menu.classList.contains("dd-menu--right")) {
      menu.style.left = "auto";
      menu.style.right = Math.max(8, Math.round(vw - r.right)) + "px";
    } else {
      menu.style.right = "auto";
      menu.style.left = Math.min(Math.round(r.left), Math.max(8, vw - 240)) + "px";
    }
    if (openUp) { menu.style.top = "auto"; menu.style.bottom = Math.round(vh - r.top + 4) + "px"; }
    else { menu.style.bottom = "auto"; menu.style.top = Math.round(r.bottom + 4) + "px"; }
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

document.getElementById("app").addEventListener("click", function (e) {
  var target = e.target.closest("[data-action]");
  if (!target) {
    if (state.openDropdownId || state.agentArgsPopoverId) { state.openDropdownId = null; state.agentArgsPopoverId = null; render(); }
    return;
  }
  var act = target.getAttribute("data-action");
  if (act === "close-modals" && e.target !== target) return;

  if (act === "toggle-dd") { var id = target.getAttribute("data-dd-id"); state.openDropdownId = state.openDropdownId === id ? null : id; render(); return; }
  if (act === "pick-dd") {
    var ddId = target.getAttribute("data-dd-id"), val = target.getAttribute("data-value");
    state.openDropdownId = null;
    if (ddId === "header-project") state.projectScope = val;
    else if (ddId === "settings-proj") state.settingsProjectId = val;
    else if (ddId === "ni-proj" && state.newIssueModal) state.newIssueModal.projectId = val;
    else if (ddId === "ni-status" && state.newIssueModal) state.newIssueModal.status = val;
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
    else if (ddId === "nsm-conflict" && state.newSkillModal) state.newSkillModal.conflict = val;
    else if (ddId === "nsm-local-skill" && state.newSkillModal) state.newSkillModal.localSelectedName = val;
    else if (ddId === "launch-wf" && state.launchModal) {
      state.launchModal.workflowId = val;
      state.launchModal.teamId = getWorkflow(val).teamId;
      state.launchModal.overrides = {};
    } else if (ddId === "launch-team" && state.launchModal) {
      state.launchModal.teamId = val;
      state.launchModal.overrides = {};
    } else if (ddId === "launch-direct-ag" && state.launchModal) {
      var nagDirect = getAgent(val);
      state.launchModal.directAgentId = val;
      state.launchModal.directModel = (nagDirect.models && nagDirect.models[0]) || "";
    } else if (ddId === "launch-direct-md" && state.launchModal) {
      state.launchModal.directModel = val;
    } else if (ddId === "launch-direct-skill" && state.launchModal) {
      state.launchModal.directSkillId = val;
    }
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
    else if (ddId.indexOf("composer-model-") === 0) {
      var ck = ddId.slice(15), parts = val.split("::"), agNew = parts[0], mdNew = parts[1];
      if (ck.indexOf("team-") === 0) {
        var issC = getIssue(ck.slice(5)), runC = issC ? getActiveRun(issC) : null;
        var stEvC = getStreamingRoomEvent(issC);
        var ndC = runC ? runC.nodes.find(function (n) { return (stEvC && n.id === stEvC.nodeId) || n.status === "waiting_approval" || n.status === "running"; }) : null;
        if (ndC) { ndC.agentId = agNew; ndC.model = mdNew; }
        if (stEvC) stEvC.agentId = agNew;
      } else if (ck.indexOf("sess-") === 0) {
        var sObj = getSession(ck.slice(5));
        if (sObj) { sObj.agentId = agNew; sObj.model = mdNew; }
      }
      toast("已切换至 " + getAgent(agNew).name + " · " + mdNew);
    } else if (ddId.indexOf("composer-effort-") === 0) {
      var ckE = ddId.slice(16);
      if (ckE.indexOf("team-") === 0) {
        var issE = getIssue(ckE.slice(5)), exE = issE && issE.linkedExecId ? getExecution(issE.linkedExecId) : null;
        if (exE) exE.effort = val;
      } else if (ckE.indexOf("sess-") === 0) {
        var sObjE = getSession(ckE.slice(5));
        if (sObjE) sObjE.effort = val;
      }
      toast("推理等级：" + getEffortMeta(val).label);
    }
    render(); return;
  }

  if (act === "proto-nav") {
    var tg = target.getAttribute("data-target");
    if (tg === "board") { state.activeView = "issues"; state.issuesSubPage = "board"; }
    else if (tg === "detail") { state.activeView = "issues"; state.issuesSubPage = "detail"; state.selectedIssueId = "iss-128"; }
    else if (tg === "prs") { state.activeView = "issues"; state.issuesSubPage = "prs"; state.prViewMode = "list"; }
    else if (tg === "executions") { state.activeView = "executions"; }
    else if (tg === "st-agents") { state.activeView = "studio"; state.studioSection = "agents"; }
    else if (tg === "st-teams") { state.activeView = "studio"; state.studioSection = "teams"; state.teamViewMode = "list"; }
    else if (tg === "st-workflows") { state.activeView = "studio"; state.studioSection = "workflows"; state.workflowViewMode = "list"; }
    else if (tg === "settings") { state.activeView = "settings"; state.settingsSection = "board"; }
    render(); return;
  }
  if (act === "start-stream-demo") { startTeamStreamDemo(); return; }
  if (act === "toggle-trace-fold") {
    var evFId = target.getAttribute("data-event-id");
    state.expandedTraces[evFId] = !state.expandedTraces[evFId];
    render(); return;
  }
  if (act === "settle-streaming-now") {
    clearLiveDemoTimers();
    var stIss = getIssue(target.getAttribute("data-issue-id")), stEvId = target.getAttribute("data-event-id");
    var stEv = stIss && stIss.roomEvents ? stIss.roomEvents.find(function (ev) { return ev.id === stEvId; }) : null;
    if (stIss && stEv) {
      settleStreamingRoomEvent(stIss, stEv, {
        conclusion: stEv.streamDraft || (stEv.author + " 已完成当前阶段全部校验与核对，详细思考与工具日志已折叠归档。")
      });
    }
    render(); return;
  }
  if (act === "stop-streaming-event") {
    clearLiveDemoTimers();
    var spIss = getIssue(target.getAttribute("data-issue-id")), spEvId = target.getAttribute("data-event-id");
    var spEv = spIss && spIss.roomEvents ? spIss.roomEvents.find(function (ev) { return ev.id === spEvId; }) : null;
    if (spIss && spEv) {
      settleStreamingRoomEvent(spIss, spEv, {
        conclusion: "已手动停止当前轮次输出，已有步骤记录已折叠保留，可通过底部输入框补充指示后继续。"
      });
    }
    render(); return;
  }
  if (act === "simulate-confirm") { simulateTurnToConfirm(); render(); return; }
  if (act === "toggle-theme") { state.theme = state.theme === "dark" ? "light" : "dark"; render(); return; }
  if (act === "reset-all") { clearLiveDemoTimers(); state.data = createInitialData(); hydrateWorkflows(state.data); state.execTabsByExecId = {}; state.expandedTraces = {}; toast("已重置"); render(); return; }
  if (act === "nav-view") {
    state.activeView = target.getAttribute("data-view");
    if (state.activeView === "issues" && state.issuesSubPage === "detail") state.issuesSubPage = "board";
    render(); return;
  }

  // Issues 看板 / 列表 / PR / 详情
  if (act === "set-issues-view-mode") { state.issuesViewMode = target.getAttribute("data-mode"); render(); return; }
  if (act === "set-issues-list-bucket") { state.issuesListBucket = target.getAttribute("data-bucket"); render(); return; }
  if (act === "open-prs-page") {
    state.activeView = "issues"; state.issuesSubPage = "prs";
    var prId = target.getAttribute("data-pr-id");
    if (prId) { state.selectedPrId = prId; state.prViewMode = "detail"; }
    else state.prViewMode = "list";
    render(); return;
  }
  if (act === "back-to-issues-board" || act === "back-to-board") { state.issuesSubPage = "board"; render(); return; }
  if (act === "open-pr-detail" || act === "select-pr") { state.selectedPrId = target.getAttribute("data-pr-id"); state.prViewMode = "detail"; render(); return; }
  if (act === "back-to-pr-list") { state.prViewMode = "list"; render(); return; }
  if (act === "sync-issues") { state.data.syncStatus.lastText = "刚刚已同步"; toast("已完成本地与远端状态同步"); render(); return; }
  if (act === "open-new-issue-modal") {
    var defProj = state.projectScope === "all" ? state.data.projects[0].id : state.projectScope;
    state.newIssueModal = { projectId: defProj, status: "backlog", title: "", body: "", labels: [] };
    render(); return;
  }
  if (act === "toggle-ni-label" && state.newIssueModal) {
    var lidN = target.getAttribute("data-label-id"), arr = state.newIssueModal.labels, pos = arr.indexOf(lidN);
    if (pos >= 0) arr.splice(pos, 1); else arr.push(lidN);
    render(); return;
  }
  if (act === "save-new-issue-modal" && state.newIssueModal) {
    var nim2 = state.newIssueModal;
    if (!nim2.title.trim()) { toast("请输入 Issue 标题"); return; }
    var nextNum = 210 + state.data.issues.length;
    var nIssId = "iss-" + nextNum;
    state.data.issues.unshift({
      id: nIssId, projectId: nim2.projectId, localNumber: nextNum, displayKey: "#" + nextNum, source: "local",
      title: nim2.title.trim(), body: nim2.body.trim(), status: nim2.status, executionMode: "direct",
      teamId: null, labels: nim2.labels.slice(), updatedAt: "刚刚", links: [],
      linkedExecId: null, linkedPrId: null, runs: [], roomEvents: [],
      comments: [{ id: "c-" + Date.now(), kind: "event", author: state.data.profile.name, sourceLabel: "本地", time: "刚刚", body: "创建 Issue。" }]
    });
    state.newIssueModal = null; toast("已创建 #" + nextNum); render(); return;
  }
  if (act === "open-issue") {
    if (e.target.closest("[data-stop-card]") && (target.classList.contains("issue-card") || target.classList.contains("issue-list-row"))) return;
    state.selectedIssueId = target.getAttribute("data-issue-id");
    state.activeView = "issues";
    state.issuesSubPage = "detail";
    render(); return;
  }
  if (act === "cancel-issue") { moveIssueToStatus(target.getAttribute("data-issue-id"), "cancelled"); render(); return; }
  if (act === "open-issue-exec") { openIssueExecution(target.getAttribute("data-issue-id")); render(); return; }
  if (act === "fix-readonly-perm") {
    var fIss = getIssue(target.getAttribute("data-issue-id"));
    fIss.links.forEach(function (l) { l.syncStatus = "synced"; });
    fIss.comments.push({ id: "c-" + Date.now(), kind: "event", author: "RedWhisk", sourceLabel: "同步", time: "刚刚", body: "已刷新远端权限，恢复同步状态。" });
    toast("已刷新权限"); render(); return;
  }

  // 执行页：左列表 + 多 Tab 工作区 + 统一拆分动作菜单 + 右侧固定栏与抽屉
  if (act === "focus-active-panel") {
    if (e.target.closest("[data-action='create-chat-exec']") || e.target.closest("[data-dd-root='new-chat-proj']") || e.target.closest("[data-action='set-exec-tab']")) return;
    state.execPanelFocus = "active"; render(); return;
  }
  if (act === "set-exec-tab") { state.execPanelFocus = "active"; state.execActiveTab = target.getAttribute("data-tab"); render(); return; }
  if (act === "toggle-completed-panel") { state.execPanelFocus = state.execPanelFocus === "completed" ? "active" : "completed"; render(); return; }
  if (act === "select-exec") {
    var exSelId = target.getAttribute("data-exec-id");
    state.selectedExecId = exSelId;
    acknowledgeExecAttention(exSelId);
    render(); return;
  }
  if (act === "create-chat-exec" || act === "create-chat-for-proj") {
    var defP = act === "create-chat-for-proj" ? target.getAttribute("data-project-id") : state.projectScope;
    if (!defP || defP === "all") defP = state.data.projects[0].id;
    state.openDropdownId = null;
    var exChatId = "ex-chat-" + Date.now();
    var agDef = state.data.agents[0];
    state.data.executions.unshift({
      id: exChatId, kind: "chat", execStatus: "running", needsAttention: false, projectId: defP, issueId: null,
      agentId: agDef.id, model: agDef.models[0], effort: "high", contextUsagePct: 0,
      title: "新自由对话 #" + (state.data.executions.length + 1),
      updated: "刚刚", startedAt: "刚刚", duration: "0m 01s", worktree: "main", confirmReason: "", displayMode: "json",
      messages: [{ who: "agent", text: "你好，请描述你要调研或改造的问题；需要走流水线时可从右上角菜单「转为工作流」。" }],
      tuiLines: [agDef.command + " ready"], files: [], changes: [], subagents: []
    });
    state.execPanelFocus = "active"; state.execActiveTab = "all"; state.selectedExecId = exChatId;
    toast("已新建对话（" + getProject(defP).name + "）"); render(); return;
  }
  if (act === "toggle-right-rail") {
    var rTab = target.getAttribute("data-tab");
    state.rightRailTab = state.rightRailTab === rTab ? null : rTab;
    render(); return;
  }
  if (act === "close-right-drawer") { state.rightRailTab = null; render(); return; }
  if (act === "select-ws-tab") {
    var tsSel = getExecTabState(target.getAttribute("data-exec-id"));
    tsSel.activeTabId = target.getAttribute("data-tab-id");
    render(); return;
  }
  if (act === "close-ws-tab") {
    closeExecWorkspaceTab(target.getAttribute("data-exec-id"), target.getAttribute("data-tab-id"));
    render(); return;
  }
  if (act === "add-tool-tab") {
    var exIdTool = target.getAttribute("data-exec-id"), tKind = target.getAttribute("data-kind");
    state.openDropdownId = null;
    var tsTool = getExecTabState(exIdTool);
    var countSame = tsTool.tabs.filter(function (t) { return t.kind === tKind; }).length + 1;
    openExecWorkspaceTab(exIdTool, { id: tKind + "-" + Date.now(), kind: tKind, label: (tKind === "terminal" ? "终端 " : "浏览器 ") + countSame, targetId: exIdTool });
    render(); return;
  }
  if (act === "open-member-tab") {
    var mIss = getIssue(target.getAttribute("data-issue-id")), mNodeId = target.getAttribute("data-node-id");
    var mRun = mIss ? getActiveRun(mIss) : null;
    var mNode = mRun ? mRun.nodes.find(function (n) { return n.id === mNodeId; }) : null;
    if (!mNode || !mNode.sessionId) { toast("该节点尚未开启会话"); return; }
    var targetExecId = (mIss && mIss.linkedExecId) || state.selectedExecId;
    acknowledgeExecAttention(targetExecId);
    openExecWorkspaceTab(targetExecId, { id: "member-" + mNode.id, kind: "member", label: mNode.name, targetId: mNode.sessionId, nodeId: mNode.id, status: mNode.status });
    render(); return;
  }
  if (act === "open-member-tab-by-session") {
    var msIss = getIssue(target.getAttribute("data-issue-id")), msSid = target.getAttribute("data-session-id");
    var msRun = msIss ? getActiveRun(msIss) : null;
    var msNode = msRun ? msRun.nodes.find(function (n) { return n.sessionId === msSid; }) : null;
    var nsObj = getNodeSession(msSid);
    if (!nsObj) { toast("未找到节点会话"); return; }
    var targetEx = (msIss && msIss.linkedExecId) || state.selectedExecId;
    openExecWorkspaceTab(targetEx, { id: "member-" + (msNode ? msNode.id : msSid), kind: "member", label: msNode ? msNode.name : nsObj.title, targetId: msSid, nodeId: msNode ? msNode.id : "", status: msNode ? msNode.status : "completed" });
    render(); return;
  }
  if (act === "open-subagent-tab") {
    var saExId = target.getAttribute("data-exec-id"), saSubId = target.getAttribute("data-sub-id");
    var saObj = getSubagent(saExId, saSubId);
    if (!saObj) return;
    openExecWorkspaceTab(saExId, { id: "sub-" + saObj.id, kind: "subagent", label: saObj.title, targetId: saObj.id, status: saObj.status });
    render(); return;
  }
  if (act === "open-file-tab") {
    var fExId = target.getAttribute("data-exec-id"), fPath = target.getAttribute("data-path");
    openExecWorkspaceTab(fExId, { id: "file-" + fPath, kind: "file", label: fPath.split("/").pop(), targetId: fPath });
    render(); return;
  }
  if (act === "open-diff-tab") {
    var dExId = target.getAttribute("data-exec-id"), dPath = target.getAttribute("data-path");
    openExecWorkspaceTab(dExId, { id: "diff-" + dPath, kind: "diff", label: "Diff · " + dPath.split("/").pop(), targetId: dPath });
    render(); return;
  }
  if (act === "exec-menu-action") {
    var exAct = getExecution(target.getAttribute("data-exec-id")), mKind = target.getAttribute("data-kind");
    state.openDropdownId = null;
    if (!exAct) return;
    acknowledgeExecAttention(exAct.id);
    var mIss2 = exAct.issueId ? getIssue(exAct.issueId) : null;
    var mRun2 = mIss2 ? getActiveRun(mIss2) : null;
    var waitNd = mRun2 ? mRun2.nodes.find(function (n) { return n.status === "waiting_approval"; }) : null;

    if (mKind === "approve-cur-gate" && mIss2 && waitNd) { approveGate(mIss2.id, waitNd.id); }
    else if (mKind === "rerun" && mIss2 && waitNd) {
      state.rerunModal = { issueId: mIss2.id, nodeId: waitNd.id, targetNodeId: waitNd.rejectToNodeId || mRun2.nodes[0].id };
    } else if (mKind === "move-review") { moveExecutionToReview(exAct.id); }
    else if (mKind === "mark-complete") { completeExecutionItem(exAct.id); }
    else if (mKind === "return-backlog" && mIss2) { moveIssueToStatus(mIss2.id, "backlog"); exAct.execStatus = "completed"; }
    else if (mKind === "view-issue" && mIss2) { state.selectedIssueId = mIss2.id; state.activeView = "issues"; state.issuesSubPage = "detail"; }
    else if (mKind === "toggle-tui") { exAct.displayMode = exAct.displayMode === "tui" ? "json" : "tui"; }
    else if (mKind === "toggle-tab-tui") {
      var tsCur = getExecTabState(exAct.id), tObj = tsCur.tabs.find(function (t) { return t.id === tsCur.activeTabId; });
      var tSess = tObj ? getSession(tObj.targetId) : null;
      if (tSess) tSess.displayMode = tSess.displayMode === "tui" ? "json" : "tui";
    } else if (mKind === "promote") {
      var pPrj = getProject(exAct.projectId), pWf = getWorkflow(pPrj.workflowId || state.data.workflows[0].id);
      state.promoteModal = { sessionId: exAct.id, title: exAct.title, workflowId: pWf.id, teamId: pWf.teamId };
    } else if (mKind === "rename") {
      state.renameExecModal = { execId: exAct.id, title: exAct.title };
    }
    render(); return;
  }
  if (act === "save-rename-exec-modal" && state.renameExecModal) {
    var exRen = getExecution(state.renameExecModal.execId);
    if (exRen && state.renameExecModal.title.trim()) exRen.title = state.renameExecModal.title.trim();
    state.renameExecModal = null; toast("已重命名"); render(); return;
  }
  if (act === "approve-gate") {
    var apIssId = target.getAttribute("data-issue-id"), apNdId = target.getAttribute("data-node-id");
    approveGate(apIssId, apNdId);
    var apIss = getIssue(apIssId);
    if (apIss && apIss.linkedExecId) {
      var tsAp = getExecTabState(apIss.linkedExecId);
      var apTab = tsAp.tabs.find(function (t) { return t.nodeId === apNdId; });
      if (apTab) apTab.status = "succeeded";
    }
    render(); return;
  }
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

  // 工作室 & Markdown
  if (act === "set-studio-sec") {
    state.studioSection = target.getAttribute("data-sec");
    if (state.studioSection === "workflows") state.workflowViewMode = "list";
    render(); return;
  }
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
    var runningSessions = state.data.executions.filter(function (ex) { return ex.agentId === delId && ex.execStatus === "running"; }).length +
      state.data.nodeSessions.filter(function (s) { return s.agentId === delId && s.status === "running"; }).length;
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
  if (act === "open-label-modal") {
    var lidE = target.getAttribute("data-label-id");
    var exLbl = lidE ? state.data.labels.find(function (l) { return l.id === lidE; }) : null;
    state.labelPickerSearch = { wf: "", skill: "" };
    state.labelModal = exLbl ? {
      id: exLbl.id,
      name: exLbl.name,
      color: exLbl.color,
      workflowIds: (Array.isArray(exLbl.workflowIds) ? exLbl.workflowIds : (exLbl.workflowId ? [exLbl.workflowId] : [])).slice(),
      skillIds: (Array.isArray(exLbl.skillIds) ? exLbl.skillIds : []).slice()
    } : { id: null, name: "", color: "#2563eb", workflowIds: [], skillIds: [] };
    render(); return;
  }
  if (act === "pick-lbl-color" && state.labelModal) { state.labelModal.color = target.getAttribute("data-color"); render(); return; }
  if (act === "toggle-lbl-wf" && state.labelModal) {
    var widTog = target.getAttribute("data-wf-id"), wArr = state.labelModal.workflowIds;
    var wIdx = wArr.indexOf(widTog);
    if (wIdx >= 0) wArr.splice(wIdx, 1); else wArr.push(widTog);
    render(); return;
  }
  if (act === "toggle-lbl-skill" && state.labelModal) {
    var sidTog = target.getAttribute("data-skill-id"), sArr = state.labelModal.skillIds;
    var sIdx = sArr.indexOf(sidTog);
    if (sIdx >= 0) sArr.splice(sIdx, 1); else sArr.push(sidTog);
    render(); return;
  }
  if (act === "save-label-modal" && state.labelModal) {
    var lbm = state.labelModal;
    if (!lbm.name.trim()) { toast("请输入标签名称"); return; }
    if (lbm.id) {
      var exL = state.data.labels.find(function (l) { return l.id === lbm.id; });
      if (exL) { exL.name = lbm.name.trim(); exL.color = lbm.color; exL.workflowIds = lbm.workflowIds.slice(); exL.skillIds = lbm.skillIds.slice(); }
      toast("已更新标签");
    } else {
      state.data.labels.push({ id: "lbl-" + Date.now(), name: lbm.name.trim(), color: lbm.color, workflowIds: lbm.workflowIds.slice(), skillIds: lbm.skillIds.slice() });
      toast("已新建标签");
    }
    state.labelModal = null; render(); return;
  }
  if (act === "open-delete-label-modal") { state.deleteLabelModal = { labelId: target.getAttribute("data-label-id") }; render(); return; }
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
    var skLblRefs = state.data.labels.filter(function (l) { return (l.skillIds || []).indexOf(skId) >= 0; });
    state.deleteSkillModal = { skillId: skId, refs: skRefs, labelRefs: skLblRefs }; render(); return;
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
    state.data.labels.forEach(function (l) {
      if (Array.isArray(l.skillIds)) l.skillIds = l.skillIds.filter(function (id) { return id !== dSkId; });
    });
    if (state.selectedSkillId === dSkId) state.selectedSkillId = state.data.skills[0] ? state.data.skills[0].id : "";
    state.deleteSkillModal = null; toast("已删除技能"); render(); return;
  }

  // 小队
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
    state.deleteMemberModal = { teamId: dmtId, memberId: dmId, nodeRefs: nRefs }; render(); return;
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

  // 工作流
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
    var refLbls = state.data.labels.filter(function (l) {
      return (Array.isArray(l.workflowIds) ? l.workflowIds.indexOf(dwfId) >= 0 : l.workflowId === dwfId);
    });
    state.deleteWorkflowModal = { wfId: dwfId, isLast: state.data.workflows.length <= 1, projects: refProjs, labels: refLbls };
    render(); return;
  }
  if (act === "confirm-delete-workflow" && state.deleteWorkflowModal) {
    var dwfId2 = state.deleteWorkflowModal.wfId;
    if (state.data.workflows.length > 1) {
      state.data.workflows = state.data.workflows.filter(function (w) { return w.id !== dwfId2; });
      state.data.projects.forEach(function (p) { if (p.workflowId === dwfId2) p.workflowId = ""; });
      state.data.labels.forEach(function (l) {
        if (Array.isArray(l.workflowIds)) l.workflowIds = l.workflowIds.filter(function (id) { return id !== dwfId2; });
        if (l.workflowId === dwfId2) l.workflowId = "";
      });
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
    wfA.steps.push({ id: nsId, name: "新节点", nodeType: "agent", enabled: true, optional: true, teamMemberId: tmA.members[0] ? tmA.members[0].id : "", modelOverride: "", command: "", timeoutSec: 300, approvalChecklist: "", requireConfirmAfter: false, rejectToNodeId: "", maxReworks: 1, reportMode: "card", instruction: "" });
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

  // 全局看板 3 项可裁剪开关（待规划 / 已阻塞 / 已取消）
  if (act === "toggle-board-stage") {
    var stKey = target.getAttribute("data-stage");
    if ((stKey === "planning" || stKey === "blocked") && state.data.boardStages[stKey]) {
      var stCount = state.data.issues.filter(function (i) { return i.status === stKey; }).length;
      if (stCount > 0) { state.stageDisableModal = { stage: stKey, count: stCount }; render(); return; }
    }
    state.data.boardStages[stKey] = !state.data.boardStages[stKey];
    toast("「" + getStageMeta(stKey).title + "」阶段已" + (state.data.boardStages[stKey] ? "开启" : "关闭"));
    render(); return;
  }
  if (act === "confirm-disable-stage" && state.stageDisableModal) {
    var sdmStage = state.stageDisableModal.stage;
    state.data.issues.forEach(function (i) { if (i.status === sdmStage) i.status = "backlog"; });
    state.data.boardStages[sdmStage] = false;
    state.stageDisableModal = null;
    toast("已将「" + getStageMeta(sdmStage).title + "」Issue 移入待办并关闭阶段"); render(); return;
  }

  // 启动 & 桥 & 远端
  if (act === "open-launch-modal") {
    var li = getIssue(target.getAttribute("data-issue-id")), lp = getProject(li.projectId);
    var wfOrdInit = getOrderedWorkflowsForIssue(li);
    var skOrdInit = getOrderedSkillsForIssue(li);
    var wfDefId = wfOrdInit.matchedIds[0] || lp.workflowId || state.data.workflows[0].id;
    var enabledAgents = state.data.agents.filter(function (a) { return a.enabled; });
    var defAg = enabledAgents.find(function (a) { return a.id === "ag-codex"; }) || enabledAgents[0] || state.data.agents[0];
    state.launchModal = {
      issueId: li.id,
      mode: "workflow",
      workflowId: wfDefId,
      teamId: getWorkflow(wfDefId).teamId,
      directAgentId: defAg.id,
      directModel: (defAg.models && defAg.models[0]) || "",
      directSkillId: skOrdInit.matchedIds[0] || "",
      showAdvanced: false,
      overrides: {}
    };
    render(); return;
  }
  if (act === "set-launch-mode" && state.launchModal) { state.launchModal.mode = target.getAttribute("data-mode"); render(); return; }
  if (act === "toggle-launch-advanced" && state.launchModal) { state.launchModal.showAdvanced = !state.launchModal.showAdvanced; render(); return; }
  if (act === "reset-launch-overrides" && state.launchModal) { state.launchModal.overrides = {}; toast("已恢复小队默认配置"); render(); return; }
  if (act === "confirm-launch-modal" && state.launchModal) {
    var lm2 = state.launchModal; state.launchModal = null;
    if (lm2.mode === "workflow") launchWorkflowForIssue(lm2.issueId, lm2.workflowId, lm2.teamId, lm2.overrides);
    else launchDirectForIssue(lm2.issueId, lm2.directAgentId, lm2.directModel, lm2.directSkillId);
    render(); return;
  }
  if (act === "confirm-promote-modal" && state.promoteModal) {
    var prm2 = state.promoteModal; state.promoteModal = null;
    var num = 210 + state.data.issues.length, nid3 = "iss-" + num;
    var prjId = (getSession(prm2.sessionId) && getSession(prm2.sessionId).projectId) || state.data.projects[0].id;
    state.data.issues.unshift({ id: nid3, projectId: prjId, localNumber: num, displayKey: "#" + num, source: "local", title: prm2.title, body: "", status: "running", executionMode: "workflow", teamId: prm2.teamId, labels: ["lbl-feature"], updatedAt: "刚刚", links: [], linkedExecId: null, linkedPrId: null, runs: [], roomEvents: [], comments: [] });
    launchWorkflowForIssue(nid3, prm2.workflowId, prm2.teamId, {}); render(); return;
  }
  if (act === "open-publish-modal") { state.publishModal = { issueId: target.getAttribute("data-issue-id"), trackerKind: "github" }; render(); return; }
  if (act === "confirm-publish-modal" && state.publishModal) {
    var i3 = getIssue(state.publishModal.issueId), k3 = state.publishModal.trackerKind === "github" ? "GH #188" : (state.publishModal.trackerKind === "gitlab" ? "GL #88" : "MUL-42");
    i3.links.push({ id: "l-" + Date.now(), kind: state.publishModal.trackerKind, key: k3, role: "published", syncStatus: "synced" });
    i3.comments.push({ id: "c-" + Date.now(), kind: "event", author: "RedWhisk", sourceLabel: "推送", time: "刚刚", body: "已推送关联 " + k3 + "。" });
    state.publishModal = null; toast("已推送 " + k3); render(); return;
  }
  if (act === "composer-add-attachment") {
    var cKey = target.getAttribute("data-composer-key");
    state.composerAttachments[cKey] = state.composerAttachments[cKey] || [];
    var samples = ["ui-contrast-audit.png", "outbox-trace.log", "migration-0065.sql"];
    var nextName = samples[state.composerAttachments[cKey].length % samples.length];
    state.composerAttachments[cKey].push({ name: nextName });
    toast("已添加附件 " + nextName);
    render(); return;
  }
  if (act === "composer-remove-attachment") {
    var rKey = target.getAttribute("data-composer-key"), rIdx = Number(target.getAttribute("data-idx"));
    if (state.composerAttachments[rKey]) state.composerAttachments[rKey].splice(rIdx, 1);
    render(); return;
  }
  if (act === "close-modals") { closeAllModals(); render(); return; }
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
  if (act === "search-issues") { state.issueSearchQuery = t.value; render(); }
  else if (act === "edit-ni-title" && state.newIssueModal) state.newIssueModal.title = t.value;
  else if (act === "edit-ni-body" && state.newIssueModal) state.newIssueModal.body = t.value;
  else if (act === "edit-rem-title" && state.renameExecModal) state.renameExecModal.title = t.value;
  else if (act === "edit-agent-name") getAgent(t.getAttribute("data-agent-id")).name = t.value;
  else if (act === "edit-agent-cmd") getAgent(t.getAttribute("data-agent-id")).command = t.value;
  else if (act === "edit-team-name") getTeam(t.getAttribute("data-team-id")).name = t.value;
  else if (act === "edit-team-desc") getTeam(t.getAttribute("data-team-id")).description = t.value;
  else if (act === "edit-step-name") getWorkflowStep(getWorkflow(t.getAttribute("data-wf-id")), t.getAttribute("data-step-id")).name = t.value;
  else if (act === "edit-step-cmd") getWorkflowStep(getWorkflow(t.getAttribute("data-wf-id")), t.getAttribute("data-step-id")).command = t.value;
  else if (act === "edit-step-timeout") getWorkflowStep(getWorkflow(t.getAttribute("data-wf-id")), t.getAttribute("data-step-id")).timeoutSec = Number(t.value) || 300;
  else if (act === "edit-step-checklist") getWorkflowStep(getWorkflow(t.getAttribute("data-wf-id")), t.getAttribute("data-step-id")).approvalChecklist = t.value;
  else if (act === "edit-step-reworks") {
    var parsedRw = parseInt(t.value, 10);
    getWorkflowStep(getWorkflow(t.getAttribute("data-wf-id")), t.getAttribute("data-step-id")).maxReworks = (!isNaN(parsedRw) && parsedRw >= 0) ? parsedRw : 1;
  }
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
  else if (act === "search-lbl-wf-picker" && state.labelModal) {
    state.labelPickerSearch.wf = t.value;
    var qWf = t.value.trim().toLowerCase(), menuWf = t.closest(".dd-menu");
    if (menuWf) {
      menuWf.querySelectorAll("[data-lbl-wf-opt]").forEach(function (btn) {
        var lb = (btn.getAttribute("data-label") || "").toLowerCase();
        btn.style.display = (!qWf || lb.indexOf(qWf) >= 0) ? "" : "none";
      });
    }
  }
  else if (act === "search-lbl-skill-picker" && state.labelModal) {
    state.labelPickerSearch.skill = t.value;
    var qSkP = t.value.trim().toLowerCase(), menuSkP = t.closest(".dd-menu");
    if (menuSkP) {
      menuSkP.querySelectorAll("[data-lbl-skill-opt]").forEach(function (btn) {
        var lb = (btn.getAttribute("data-label") || "").toLowerCase();
        btn.style.display = (!qSkP || lb.indexOf(qSkP) >= 0) ? "" : "none";
      });
    }
  }
  else if (act === "composer-input") {
    var cMode = t.getAttribute("data-composer-mode"), ckIn = t.getAttribute("data-composer-key");
    if (cMode === "team") state.directiveDraft = t.value;
    else state.composerDrafts[ckIn] = t.value;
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
  if (act === "submit-unified-composer") {
    var cModeS = form.getAttribute("data-composer-mode"), cKeyS = form.getAttribute("data-composer-key");
    var taEl = form.querySelector("textarea[name='composerText']");
    var rawVal = ((taEl && taEl.value) || (cModeS === "team" ? state.directiveDraft : state.composerDrafts[cKeyS]) || "").trim();
    var atts = (state.composerAttachments[cKeyS] || []).slice();
    if (!rawVal && !atts.length) return;
    var bodyWithAtt = rawVal + (atts.length ? (" [" + atts.map(function (a) { return a.name; }).join(", ") + "]") : "");
    state.composerAttachments[cKeyS] = [];
    if (cModeS === "team") {
      var issIdS = form.getAttribute("data-issue-id");
      state.directiveDraft = "";
      submitTeamDirective(issIdS, bodyWithAtt);
      render();
    } else {
      var sessS = getSession(form.getAttribute("data-session-id"));
      var exIdS = form.getAttribute("data-exec-id");
      if (!sessS) return;
      if (exIdS) acknowledgeExecAttention(exIdS);
      state.composerDrafts[cKeyS] = "";
      sessS.messages = sessS.messages || [];
      sessS.messages.push({ who: "user", text: bodyWithAtt });
      sessS.messages.push({ who: "agent", text: "收到（" + getEffortMeta(sessS.effort || "high").label + "推理）：" + bodyWithAtt });
      render();
    }
  } else if (act === "send-session-msg") {
    var sess = getSession(form.getAttribute("data-session-id")), inp = form.querySelector("input[name='msg']"), txt = (inp && inp.value.trim()) || "";
    var exIdMsg = form.getAttribute("data-exec-id");
    if (!txt || !sess) return;
    if (exIdMsg) acknowledgeExecAttention(exIdMsg);
    sess.messages.push({ who: "user", text: txt });
    sess.messages.push({ who: "agent", text: "收到：" + txt });
    render();
  } else if (act === "submit-directive") {
    var iss = getIssue(form.getAttribute("data-issue-id")), txt2 = state.directiveDraft.trim();
    if (!txt2 || !iss) return;
    state.directiveDraft = "";
    submitTeamDirective(iss.id, txt2);
    render();
  } else if (act === "submit-issue-comment") {
    var cIss = getIssue(form.getAttribute("data-issue-id")), cInp = form.querySelector("input[name='comment']"), cTxt = (cInp && cInp.value.trim()) || "";
    if (!cTxt || !cIss) return;
    cIss.comments.push({ id: "c-" + Date.now(), kind: "comment", author: state.data.profile.name, sourceLabel: "本地评论", time: "刚刚", body: cTxt });
    cIss.updatedAt = "刚刚";
    toast("已发表评论"); render();
  }
});

window.addEventListener("keydown", function (e) {
  if (e.key === "Escape") {
    state.openDropdownId = state.agentArgsPopoverId = null;
    closeAllModals(); render();
  }
});

render();
