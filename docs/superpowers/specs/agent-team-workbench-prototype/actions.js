"use strict";

function readUrlVars() {
  try {
    var sp = new URLSearchParams(window.location.search);
    var w = sp.get("w"), i = sp.get("i"), l = sp.get("l");
    if (w === "A" || w === "B" || w === "C") state.workspaceVariant = w;
    if (i === "A" || i === "B" || i === "C") state.inboxVariant = i;
    if (l === "A" || l === "B") state.launchVariant = l;
  } catch (e) {}
}

function syncUrlVars() {
  try {
    var u = new URL(window.location.href);
    u.searchParams.set("w", state.workspaceVariant);
    u.searchParams.set("i", state.inboxVariant);
    u.searchParams.set("l", state.launchVariant);
    window.history.replaceState(null, "", u.toString());
  } catch (e) {}
}

function toast(msg) {
  var box = document.getElementById("toastStack");
  if (!box) return;
  var el = document.createElement("div");
  el.className = "toast-item";
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 2800);
}

/* 查找器 */
function getProject(id) { return state.data.projects.find(function (p) { return p.id === id; }) || state.data.projects[0]; }
function getAgent(id) { return state.data.agents.find(function (a) { return a.id === id; }) || state.data.agents[0]; }
function getSkill(id) { return state.data.skills.find(function (s) { return s.id === id; }) || null; }
function getTeam(id) { return state.data.teams.find(function (t) { return t.id === id; }) || state.data.teams[0]; }
function getTeamMember(team, memberId) { return team ? (team.members.find(function (m) { return m.id === memberId; }) || null) : null; }
function getWorkflow(id) { return state.data.workflows.find(function (w) { return w.id === id; }) || state.data.workflows[0]; }
function getWorkflowStep(wf, stepId) { return wf ? (wf.steps.find(function (s) { return s.id === stepId; }) || wf.steps[0]) : null; }
function getIssue(id) { return state.data.issues.find(function (i) { return i.id === id; }) || null; }
function getSession(id) { return state.data.sessions.find(function (s) { return s.id === id; }) || null; }
function getActiveRun(iss) { return (iss && iss.runs && iss.runs.length) ? iss.runs[iss.runs.length - 1] : null; }
function getStageMeta(key) { return ISSUE_STAGES.find(function (s) { return s.key === key; }) || ISSUE_STAGES[1]; }

function getEnabledStages() {
  return ISSUE_STAGES.filter(function (s) {
    if (s.key === "planning") return !!state.data.boardStages.planning;
    if (s.key === "cancelled") return !!state.data.boardStages.cancelled;
    return true;
  });
}

function getIssueRunSummary(iss) {
  if (iss.status !== "running") return "";
  var run = getActiveRun(iss);
  if (!run || !run.nodes.length) return iss.executionMode === "direct" ? "单会话执行中" : "准备中";
  var idx = run.nodes.findIndex(function (n) { return n.status === "running" || n.status === "waiting_approval"; });
  if (idx < 0) idx = run.nodes.length - 1;
  return run.nodes[idx].name + " · " + (idx + 1) + "/" + run.nodes.length;
}

function computeInboxItems() {
  var items = [];
  state.data.issues.forEach(function (iss) {
    if (iss.status === "cancelled" || iss.status === "completed") return;
    var run = getActiveRun(iss);
    if (run) {
      run.nodes.forEach(function (n) {
        if (n.status === "waiting_approval") {
          items.push({ key: iss.id + ":" + n.id, issueId: iss.id, nodeId: n.id, kind: "gate", issueKey: iss.displayKey, title: iss.title, nodeName: n.name, summary: n.summary || iss.interventionReason });
        }
      });
    }
    if (iss.links.some(function (l) { return l.syncStatus === "read_only"; })) {
      items.push({ key: iss.id + ":sync", issueId: iss.id, nodeId: null, kind: "sync", issueKey: iss.displayKey, title: iss.title, nodeName: "只读权限", summary: iss.interventionReason });
    }
  });
  return items;
}

function syncIssueIntervention(iss) {
  var run = getActiveRun(iss);
  var wait = run ? run.nodes.find(function (n) { return n.status === "waiting_approval"; }) : null;
  var ro = iss.links.some(function (l) { return l.syncStatus === "read_only"; });
  if (iss.status === "cancelled" || iss.status === "completed") { iss.needsIntervention = false; iss.interventionReason = ""; }
  else if (wait) { iss.needsIntervention = true; iss.interventionReason = wait.name + " · 待确认"; }
  else if (ro) { iss.needsIntervention = true; iss.interventionReason = "远端只读"; }
  else { iss.needsIntervention = false; iss.interventionReason = ""; }
}

function moveIssueToStatus(issueId, targetStatus) {
  var iss = getIssue(issueId);
  if (!iss || iss.status === targetStatus) return;
  var proj = getProject(iss.projectId);
  if (targetStatus === "running" && iss.status !== "running") {
    var run = getActiveRun(iss);
    if (!run) {
      var wfId = proj.workflowId || state.data.workflows[0].id;
      var wf = getWorkflow(wfId);
      launchWorkflowForIssue(iss.id, wf.id, wf.teamId, {});
      return;
    }
  }
  iss.status = targetStatus;
  var run2 = getActiveRun(iss);
  if (targetStatus === "cancelled" || targetStatus === "completed") {
    if (run2) run2.nodes.forEach(function (n) { if (n.status === "running" || n.status === "waiting_approval") n.status = targetStatus === "cancelled" ? "stale" : "succeeded"; });
  }
  syncIssueIntervention(iss);
  toast(iss.displayKey + " 已移至「" + getStageMeta(targetStatus).title + "」");
}

function approveGate(issueId, nodeId) {
  var iss = getIssue(issueId), run = getActiveRun(iss);
  if (!iss || !run) return;
  var idx = run.nodes.findIndex(function (n) { return n.id === nodeId; });
  if (idx < 0) return;
  run.nodes[idx].status = "succeeded";
  var next = null;
  for (var k = idx + 1; k < run.nodes.length; k++) {
    if (run.nodes[k].status === "pending") { next = run.nodes[k]; break; }
  }
  if (!next) {
    iss.status = "review";
    iss.roomEvents.push({ id: "ev-" + Date.now(), time: "刚刚", kind: "engine", author: "确定性引擎", sessionId: null, title: "工作流已完成", body: "全部启用节点已跑完，Issue 自动流转至「待验收」。" });
    syncIssueIntervention(iss);
    toast("工作流完成，已移至「待验收」");
    return;
  }
  if (next.nodeType === "approval") {
    next.status = "waiting_approval";
    iss.roomEvents.push({ id: "ev-" + Date.now(), time: "刚刚", kind: "gate", nodeId: next.id, author: "确定性引擎", sessionId: null, title: "停泊「" + next.name + "」", body: "等待人工确认后继续推进。" });
  } else if (next.nodeType === "script") {
    next.status = "running";
    iss.roomEvents.push({ id: "ev-" + Date.now(), time: "刚刚", kind: "engine", author: "确定性引擎", sessionId: null, title: run.nodes[idx].name + " → " + next.name, body: "自动执行脚本门禁。" });
  } else {
    next.status = "running";
    var ag = next.agentId ? getAgent(next.agentId) : null;
    if (!next.sessionId && ag) {
      next.sessionId = "s-" + iss.localNumber + "-" + next.id + "-" + Date.now();
      state.data.sessions.unshift({
        id: next.sessionId, projectId: iss.projectId, issueId: iss.id, runNodeId: next.id,
        title: iss.displayKey + " · " + next.name, status: "running", agentId: ag.id, model: next.model,
        worktree: "wt/issue-" + iss.localNumber, updated: "刚刚", displayMode: "json",
        messages: [{ who: "agent", text: "开始执行「" + next.name + "」（" + ag.name + " · " + next.model + "）。" }],
        tuiLines: [ag.command + " (" + next.model + ")"]
      });
    }
    iss.roomEvents.push({ id: "ev-" + Date.now(), time: "刚刚", kind: "engine", author: "确定性引擎", sessionId: next.sessionId, title: run.nodes[idx].name + " → " + next.name, body: "已派发至「" + next.name + "」(" + (ag ? ag.name + " · " + next.model : "脚本") + ")。" });
  }
  syncIssueIntervention(iss);
  toast("已推进至「" + next.name + "」");
}

function rejectToNode(issueId, fromNodeId, targetNodeId, reason) {
  var iss = getIssue(issueId), run = getActiveRun(iss);
  if (!iss || !run) return;
  var fi = run.nodes.findIndex(function (n) { return n.id === fromNodeId; });
  var ti = run.nodes.findIndex(function (n) { return n.id === targetNodeId; });
  if (fi < 0 || ti < 0 || ti >= fi) { toast("请选择上游节点"); return; }
  for (var k = ti + 1; k <= fi; k++) { if (run.nodes[k].status !== "skipped") run.nodes[k].status = "stale"; }
  run.nodes[ti].status = "running";
  iss.status = "running";
  iss.roomEvents.push({ id: "ev-" + Date.now(), time: "刚刚", kind: "engine", author: "确定性引擎", sessionId: run.nodes[ti].sessionId, title: "打回至「" + run.nodes[ti].name + "」", body: reason || "打回重新处理。" });
  syncIssueIntervention(iss);
  toast("已退回至「" + run.nodes[ti].name + "」");
}

function launchWorkflowForIssue(issueId, workflowId, teamId, overrides) {
  var iss = getIssue(issueId), wf = getWorkflow(workflowId), team = getTeam(teamId || wf.teamId);
  if (!iss || !wf || !team) return;
  iss.executionMode = "workflow";
  iss.teamId = team.id;
  iss.status = "running";

  var activeSteps = wf.steps.filter(function (s) { return s.enabled; });
  var nodes = activeSteps.map(function (stStep, idx) {
    var mem = stStep.teamMemberId ? getTeamMember(team, stStep.teamMemberId) : null;
    var ov = overrides && overrides[stStep.id];
    var agId = (ov && ov.agentId) || (mem ? mem.agentId : "");
    var md = (ov && ov.model) || stStep.modelOverride || (mem ? mem.model : "");
    return {
      id: stStep.id, name: stStep.name, nodeType: stStep.nodeType, memberId: mem ? mem.id : "", agentId: agId, model: md,
      status: idx === 0 ? (stStep.nodeType === "approval" ? "waiting_approval" : "running") : "pending",
      sessionId: (idx === 0 && agId) ? ("s-" + iss.localNumber + "-" + stStep.id + "-" + Date.now()) : null,
      rejectToNodeId: stStep.rejectToNodeId, summary: ""
    };
  });

  var active = nodes[0];
  if (active && active.sessionId && active.agentId) {
    var ag = getAgent(active.agentId);
    state.data.sessions.unshift({
      id: active.sessionId, projectId: iss.projectId, issueId: iss.id, runNodeId: active.id,
      title: iss.displayKey + " · " + active.name, status: "running", agentId: ag.id, model: active.model,
      worktree: "wt/issue-" + iss.localNumber, updated: "刚刚", displayMode: "json",
      messages: [{ who: "agent", text: "已按「" + team.name + "」启动「" + active.name + "」(" + ag.name + " · " + active.model + ")。" }],
      tuiLines: [ag.command + " (" + active.model + ")"]
    });
  }
  iss.runs.push({ id: "run-" + Date.now(), workflowId: wf.id, teamId: team.id, version: 1, nodes: nodes });
  iss.roomEvents.push({ id: "ev-" + Date.now(), time: "刚刚", kind: "engine", author: "确定性引擎", sessionId: active ? active.sessionId : null, title: "启动「" + wf.name + "」", body: "Issue 进入「进行中」，当前节点「" + (active ? active.name : "-") + "」。" });
  syncIssueIntervention(iss);
  state.selectedIssueId = iss.id;
  state.activeView = state.workspaceVariant === "B" ? "sessions" : "issues";
  if (state.workspaceVariant === "B") state.selectedSessionId = "room:" + iss.id;
  else state.issuesTopTab = "detail";
  toast("已启动 " + iss.displayKey);
}

function launchDirectForIssue(issueId) {
  var iss = getIssue(issueId);
  if (!iss) return;
  iss.executionMode = "direct";
  iss.status = "running";
  var sid = "s-direct-" + Date.now();
  state.data.sessions.unshift({
    id: sid, projectId: iss.projectId, issueId: iss.id, runNodeId: null,
    title: iss.displayKey + " · " + iss.title, status: "running", agentId: "ag-codex", model: "gpt-5.3-codex",
    worktree: "wt/issue-" + iss.localNumber, updated: "刚刚", displayMode: "json",
    messages: [{ who: "agent", text: "单会话已启动。" }], tuiLines: ["codex direct ready"]
  });
  state.selectedSessionId = sid; state.activeView = "sessions";
  toast("已启动单会话");
}
