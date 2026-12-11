"use strict";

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
function getLabel(id) { return state.data.labels.find(function (l) { return l.id === id; }) || null; }
function getTeam(id) { return state.data.teams.find(function (t) { return t.id === id; }) || state.data.teams[0]; }
function getTeamMember(team, memberId) { return team ? (team.members.find(function (m) { return m.id === memberId; }) || null) : null; }
function getWorkflow(id) { return state.data.workflows.find(function (w) { return w.id === id; }) || state.data.workflows[0]; }
function getWorkflowStep(wf, stepId) { return wf ? (wf.steps.find(function (s) { return s.id === stepId; }) || wf.steps[0]) : null; }
function getIssue(id) { return state.data.issues.find(function (i) { return i.id === id; }) || null; }
function getPullRequest(id) { return state.data.pullRequests.find(function (pr) { return pr.id === id; }) || null; }
function getExecution(id) { return state.data.executions.find(function (ex) { return ex.id === id; }) || null; }
function getNodeSession(id) { return state.data.nodeSessions.find(function (s) { return s.id === id; }) || null; }
function getSubagent(execId, subId) {
  var ex = getExecution(execId);
  return (ex && ex.subagents) ? (ex.subagents.find(function (s) { return s.id === subId; }) || null) : null;
}
function getSession(id) {
  var ns = getNodeSession(id);
  if (ns) return ns;
  var ex = getExecution(id);
  if (ex) return ex;
  for (var i = 0; i < state.data.executions.length; i++) {
    var subs = state.data.executions[i].subagents || [];
    var hit = subs.find(function (s) { return s.id === id; });
    if (hit) return hit;
  }
  return null;
}
function getActiveRun(iss) { return (iss && iss.runs && iss.runs.length) ? iss.runs[iss.runs.length - 1] : null; }
function getStageMeta(key) { return ISSUE_STAGES.find(function (s) { return s.key === key; }) || ISSUE_STAGES[1]; }

function getEnabledStages() {
  return ISSUE_STAGES.filter(function (s) {
    if (s.key === "planning") return !!state.data.boardStages.planning;
    if (s.key === "blocked") return !!state.data.boardStages.blocked;
    if (s.key === "cancelled") return !!state.data.boardStages.cancelled;
    return true;
  });
}

function getScopedIssues() {
  return state.data.issues.filter(function (iss) {
    return state.projectScope === "all" || iss.projectId === state.projectScope;
  });
}

function getScopedPullRequests() {
  return state.data.pullRequests.filter(function (pr) {
    return state.projectScope === "all" || pr.projectId === state.projectScope;
  });
}

function getScopedExecutions() {
  return state.data.executions.filter(function (ex) {
    return state.projectScope === "all" || ex.projectId === state.projectScope;
  });
}

function countAttentionExecs() {
  return getScopedExecutions().filter(function (ex) { return !!ex.needsAttention; }).length;
}

function acknowledgeExecAttention(execId) {
  var ex = getExecution(execId);
  if (ex && ex.needsAttention) ex.needsAttention = false;
}

function simulateTurnToConfirm() {
  var cand = getScopedExecutions().find(function (ex) { return ex.execStatus === "running"; }) ||
    getScopedExecutions().find(function (ex) { return !ex.needsAttention; });
  if (!cand) { toast("当前均处于待处理关注态"); return; }
  cand.execStatus = "waiting_confirm";
  cand.needsAttention = true;
  cand.updated = "刚刚";
  cand.confirmReason = cand.kind === "team" ? "节点待人工确认" : "等待用户确认";
  if (cand.kind === "team" && cand.issueId) {
    var run = getActiveRun(getIssue(cand.issueId));
    var rn = run && run.nodes.find(function (n) { return n.status === "running"; });
    if (rn) { rn.status = "waiting_approval"; cand.confirmReason = rn.name + " 等待确认"; }
  }
  toast("已模拟转入「需用户确认」：" + cand.title);
}

/* 工作区多 Tab 管理 */
function getExecTabState(execId) {
  if (!execId) return { activeTabId: "main", tabs: [] };
  if (!state.execTabsByExecId[execId]) {
    state.execTabsByExecId[execId] = { activeTabId: "main", tabs: [] };
  }
  return state.execTabsByExecId[execId];
}

function openExecWorkspaceTab(execId, tabObj) {
  var ts = getExecTabState(execId);
  var exists = ts.tabs.find(function (t) { return t.id === tabObj.id; });
  if (!exists) ts.tabs.push(tabObj);
  else {
    exists.label = tabObj.label;
    exists.status = tabObj.status;
  }
  ts.activeTabId = tabObj.id;
}

function closeExecWorkspaceTab(execId, tabId) {
  var ts = getExecTabState(execId);
  var idx = ts.tabs.findIndex(function (t) { return t.id === tabId; });
  if (idx < 0) return;
  ts.tabs.splice(idx, 1);
  if (ts.activeTabId === tabId) {
    var nextTab = ts.tabs[idx] || ts.tabs[idx - 1];
    ts.activeTabId = nextTab ? nextTab.id : "main";
  }
}

function getIssueRunSummary(iss) {
  if (iss.status !== "running") return "";
  var run = getActiveRun(iss);
  if (!run || !run.nodes.length) return iss.executionMode === "direct" ? "单 Agent 执行中" : "准备中";
  var idx = run.nodes.findIndex(function (n) { return n.status === "running" || n.status === "waiting_approval"; });
  if (idx < 0) idx = run.nodes.length - 1;
  return run.nodes[idx].name + " · " + (idx + 1) + "/" + run.nodes.length;
}

function getExecStageLabel(ex) {
  if (ex.kind !== "team") return "";
  if (ex.execStatus === "completed") return "已完工";
  var iss = ex.issueId ? getIssue(ex.issueId) : null;
  var run = iss ? getActiveRun(iss) : null;
  if (!run || !run.nodes.length) return "准备中";
  var cur = run.nodes.find(function (n) { return n.status === "waiting_approval" || n.status === "running"; });
  if (cur) return cur.name;
  return iss && iss.status === "review" ? "待验收" : run.nodes[run.nodes.length - 1].name;
}

function syncTeamExecutionStatus(iss) {
  if (!iss || !iss.linkedExecId) return;
  var ex = getExecution(iss.linkedExecId);
  if (!ex || ex.kind !== "team") return;
  var run = getActiveRun(iss);
  var wait = run ? run.nodes.find(function (n) { return n.status === "waiting_approval"; }) : null;
  if (iss.status === "completed" || iss.status === "cancelled") {
    ex.execStatus = "completed";
    ex.needsAttention = false;
    ex.confirmReason = "";
  } else if (iss.status === "review") {
    ex.execStatus = "waiting_confirm";
    ex.needsAttention = true;
    ex.confirmReason = "流程已完工 · 待验收确认";
  } else if (iss.status === "blocked") {
    ex.execStatus = "waiting_confirm";
    ex.needsAttention = true;
    ex.confirmReason = "Issue 已阻塞 · 待处理";
  } else if (wait) {
    ex.execStatus = "waiting_confirm";
    ex.needsAttention = true;
    ex.confirmReason = wait.name + " · 等待人工确认";
  } else {
    ex.execStatus = "running";
    ex.needsAttention = false;
    ex.confirmReason = "";
  }
  ex.updated = "刚刚";
}

function moveIssueToStatus(issueId, targetStatus) {
  var iss = getIssue(issueId);
  if (!iss || iss.status === targetStatus) return;
  var proj = getProject(iss.projectId);
  if (targetStatus === "running" && iss.status !== "running") {
    var run = getActiveRun(iss);
    if (!run && !iss.linkedExecId) {
      var wfId = proj.workflowId || state.data.workflows[0].id;
      var wf = getWorkflow(wfId);
      launchWorkflowForIssue(iss.id, wf.id, wf.teamId, {});
      return;
    }
  }
  iss.status = targetStatus;
  iss.updatedAt = "刚刚";
  var run2 = getActiveRun(iss);
  if (targetStatus === "cancelled" || targetStatus === "completed") {
    if (run2) run2.nodes.forEach(function (n) { if (n.status === "running" || n.status === "waiting_approval") n.status = targetStatus === "cancelled" ? "stale" : "succeeded"; });
    if (iss.linkedExecId) {
      var ex = getExecution(iss.linkedExecId);
      if (ex) { ex.execStatus = "completed"; ex.needsAttention = false; ex.confirmReason = ""; ex.updated = "刚刚"; }
    }
  } else {
    syncTeamExecutionStatus(iss);
  }
  iss.comments.push({ id: "c-" + Date.now(), kind: "event", author: "RedWhisk", sourceLabel: "状态变更", time: "刚刚", body: "状态流转至「" + getStageMeta(targetStatus).title + "」。" });
  toast(iss.displayKey + " 已移至「" + getStageMeta(targetStatus).title + "」");
}

function openIssueExecution(issueId) {
  var iss = getIssue(issueId);
  if (!iss || !iss.linkedExecId) { toast("该 Issue 尚未启动执行任务"); return; }
  var ex = getExecution(iss.linkedExecId);
  if (!ex) { toast("未找到关联执行项"); return; }
  state.activeView = "executions";
  state.selectedExecId = ex.id;
  acknowledgeExecAttention(ex.id);
  if (ex.execStatus === "completed") state.execPanelFocus = "completed";
  else { state.execPanelFocus = "active"; state.execActiveTab = "all"; }
}

function approveGate(issueId, nodeId) {
  var iss = getIssue(issueId), run = getActiveRun(iss);
  if (!iss || !run) return;
  var idx = run.nodes.findIndex(function (n) { return n.id === nodeId; });
  if (idx < 0) return;
  run.nodes[idx].status = "succeeded";
  var nsDone = run.nodes[idx].sessionId ? getNodeSession(run.nodes[idx].sessionId) : null;
  if (nsDone) nsDone.status = "completed";

  var next = null;
  for (var k = idx + 1; k < run.nodes.length; k++) {
    if (run.nodes[k].status === "pending") { next = run.nodes[k]; break; }
  }
  if (!next) {
    iss.status = "review";
    iss.updatedAt = "刚刚";
    iss.roomEvents.push({ id: "ev-" + Date.now(), time: "刚刚", kind: "engine", author: "确定性引擎", sessionId: null, title: "工作流已完成", body: "全部启用节点已跑完，Issue 自动流转至「待验收」。" });
    iss.comments.push({ id: "c-" + Date.now(), kind: "progress", author: "工作流引擎", sourceLabel: "自动进度", time: "刚刚", body: "全部节点执行完毕，已流转至「待验收」。" });
    syncTeamExecutionStatus(iss);
    toast("工作流完成，已移至「待验收」");
    return;
  }
  next.startedAt = "刚刚";
  next.duration = "0m 01s";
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
      state.data.nodeSessions.unshift({
        id: next.sessionId, projectId: iss.projectId, issueId: iss.id, runNodeId: next.id,
        title: next.name, status: "running", agentId: ag.id, model: next.model,
        worktree: "wt/issue-" + iss.localNumber, updated: "刚刚", displayMode: "json",
        messages: [{ who: "agent", text: "开始执行「" + next.name + "」（" + ag.name + "）。" }],
        tuiLines: [ag.command + " ready"]
      });
    }
    iss.roomEvents.push({ id: "ev-" + Date.now(), time: "刚刚", kind: "engine", author: "确定性引擎", sessionId: next.sessionId, title: run.nodes[idx].name + " → " + next.name, body: "已派发至「" + next.name + "」。" });
  }
  iss.updatedAt = "刚刚";
  iss.comments.push({ id: "c-" + Date.now(), kind: "progress", author: "工作流引擎", sourceLabel: "自动进度", time: "刚刚", body: "「" + run.nodes[idx].name + "」已确认，推进至「" + next.name + "」。" });
  syncTeamExecutionStatus(iss);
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
  iss.updatedAt = "刚刚";
  iss.roomEvents.push({ id: "ev-" + Date.now(), time: "刚刚", kind: "engine", author: "确定性引擎", sessionId: run.nodes[ti].sessionId, title: "打回至「" + run.nodes[ti].name + "」", body: reason || "打回重新处理。" });
  iss.comments.push({ id: "c-" + Date.now(), kind: "progress", author: "工作流引擎", sourceLabel: "返工", time: "刚刚", body: "已退回至「" + run.nodes[ti].name + "」：" + (reason || "继续调整") });
  syncTeamExecutionStatus(iss);
  toast("已退回至「" + run.nodes[ti].name + "」");
}

function launchWorkflowForIssue(issueId, workflowId, teamId, overrides) {
  var iss = getIssue(issueId), wf = getWorkflow(workflowId), team = getTeam(teamId || wf.teamId);
  if (!iss || !wf || !team) return;
  iss.executionMode = "workflow";
  iss.teamId = team.id;
  iss.status = "running";
  iss.updatedAt = "刚刚";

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
      startedAt: idx === 0 ? "刚刚" : "-", duration: idx === 0 ? "0m 05s" : "-",
      rejectToNodeId: stStep.rejectToNodeId, summary: ""
    };
  });

  var active = nodes[0];
  if (active && active.sessionId && active.agentId) {
    var ag = getAgent(active.agentId);
    state.data.nodeSessions.unshift({
      id: active.sessionId, projectId: iss.projectId, issueId: iss.id, runNodeId: active.id,
      title: active.name, status: "running", agentId: ag.id, model: active.model,
      worktree: "wt/issue-" + iss.localNumber, updated: "刚刚", displayMode: "json",
      messages: [{ who: "agent", text: "已按「" + team.name + "」启动「" + active.name + "」。" }],
      tuiLines: [ag.command + " ready"]
    });
  }
  iss.runs.push({ id: "run-" + Date.now(), workflowId: wf.id, teamId: team.id, version: 1, nodes: nodes });
  iss.roomEvents.push({ id: "ev-" + Date.now(), time: "刚刚", kind: "engine", author: "确定性引擎", sessionId: active ? active.sessionId : null, title: "启动「" + wf.name + "」", body: "Issue 进入「进行中」，当前节点「" + (active ? active.name : "-") + "」。" });
  iss.comments.push({ id: "c-" + Date.now(), kind: "progress", author: "工作流引擎", sourceLabel: "已启动", time: "刚刚", body: "按小队「" + team.name + "」启动流水线「" + wf.name + "」。" });

  var exId = "ex-team-" + iss.id + "-" + Date.now();
  iss.linkedExecId = exId;
  var waitNow = active && active.status === "waiting_approval";
  state.data.executions.unshift({
    id: exId, kind: "team", execStatus: waitNow ? "waiting_confirm" : "running", needsAttention: waitNow,
    projectId: iss.projectId, issueId: iss.id, teamId: team.id,
    title: iss.title, updated: "刚刚", startedAt: "刚刚", duration: "0m 05s", worktree: "wt/issue-" + iss.localNumber,
    confirmReason: waitNow ? (active.name + " · 等待人工确认") : "",
    files: [{ path: "src/app/workbench.ts", name: "workbench.ts", dir: "src/app", changeKind: "none", content: "// worktree ready" }],
    changes: [], subagents: []
  });
  state.selectedIssueId = iss.id;
  state.activeView = "executions";
  state.execPanelFocus = "active";
  state.execActiveTab = "all";
  state.selectedExecId = exId;
  state.rightRailTab = "agents";
  toast("已启动小队工作流 · " + iss.displayKey);
}

function launchDirectForIssue(issueId) {
  var iss = getIssue(issueId);
  if (!iss) return;
  iss.executionMode = "direct";
  iss.status = "running";
  iss.updatedAt = "刚刚";
  var exId = "ex-ag-" + iss.id + "-" + Date.now();
  iss.linkedExecId = exId;
  state.data.executions.unshift({
    id: exId, kind: "agent", execStatus: "running", needsAttention: false,
    projectId: iss.projectId, issueId: iss.id, agentId: "ag-codex", model: "gpt-5.3-codex",
    title: iss.title, updated: "刚刚", startedAt: "刚刚", duration: "0m 05s", worktree: "wt/issue-" + iss.localNumber,
    confirmReason: "", displayMode: "json",
    messages: [{ who: "agent", text: "单 Agent 任务已就绪，开始分析并推进 " + iss.displayKey + "。" }],
    tuiLines: ["codex ready"],
    files: [{ path: "src/main.ts", name: "main.ts", dir: "src", changeKind: "none", content: "// worktree ready" }],
    changes: [], subagents: []
  });
  iss.comments.push({ id: "c-" + Date.now(), kind: "progress", author: "Codex", sourceLabel: "单 Agent", time: "刚刚", body: "已启动单 Agent 会话处理本任务。" });
  state.selectedIssueId = iss.id;
  state.activeView = "executions";
  state.execPanelFocus = "active";
  state.execActiveTab = "all";
  state.selectedExecId = exId;
  toast("已启动单 Agent 执行 · " + iss.displayKey);
}

function completeExecutionItem(execId) {
  var ex = getExecution(execId);
  if (!ex) return;
  ex.execStatus = "completed";
  ex.needsAttention = false;
  ex.confirmReason = "";
  ex.updated = "刚刚";
  if (ex.issueId) {
    var iss = getIssue(ex.issueId);
    if (iss && iss.status !== "completed" && iss.status !== "cancelled") {
      iss.status = "completed";
      iss.updatedAt = "刚刚";
      var run = getActiveRun(iss);
      if (run) run.nodes.forEach(function (n) { if (n.status === "running" || n.status === "waiting_approval") n.status = "succeeded"; });
      iss.comments.push({ id: "c-" + Date.now(), kind: "event", author: "RedWhisk", sourceLabel: "完成验收", time: "刚刚", body: "已确认完成，Issue 移至「已完成」。" });
    }
  }
  toast("已归入「已完成」");
}

function moveExecutionToReview(execId) {
  var ex = getExecution(execId);
  if (!ex) return;
  ex.execStatus = "waiting_confirm";
  ex.needsAttention = false;
  ex.confirmReason = "已移至待验收 · 待确认";
  ex.updated = "刚刚";
  if (ex.issueId) {
    var iss = getIssue(ex.issueId);
    if (iss) {
      iss.status = "review";
      iss.updatedAt = "刚刚";
      iss.comments.push({ id: "c-" + Date.now(), kind: "event", author: "RedWhisk", sourceLabel: "状态变更", time: "刚刚", body: "已移至「待验收」。" });
    }
  }
  toast("已移至「待验收」");
}
