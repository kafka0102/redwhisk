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
function getIssueLabelMatchedWorkflowIds(iss) {
  var ids = [], seen = {};
  if (!iss || !iss.labels) return ids;
  iss.labels.forEach(function (lid) {
    var lbl = getLabel(lid);
    if (!lbl) return;
    var wids = Array.isArray(lbl.workflowIds) ? lbl.workflowIds : (lbl.workflowId ? [lbl.workflowId] : []);
    wids.forEach(function (wid) {
      if (wid && !seen[wid] && state.data.workflows.some(function (w) { return w.id === wid; })) {
        seen[wid] = true;
        ids.push(wid);
      }
    });
  });
  return ids;
}
function getIssueLabelMatchedSkillIds(iss) {
  var ids = [], seen = {};
  if (!iss || !iss.labels) return ids;
  iss.labels.forEach(function (lid) {
    var lbl = getLabel(lid);
    if (!lbl) return;
    var sids = Array.isArray(lbl.skillIds) ? lbl.skillIds : [];
    sids.forEach(function (sid) {
      if (sid && !seen[sid] && state.data.skills.some(function (s) { return s.id === sid; })) {
        seen[sid] = true;
        ids.push(sid);
      }
    });
  });
  return ids;
}
function getOrderedWorkflowsForIssue(iss) {
  var matchedIds = getIssueLabelMatchedWorkflowIds(iss), matchedMap = {};
  matchedIds.forEach(function (id) { matchedMap[id] = true; });
  var prioritized = matchedIds.map(function (id) { return getWorkflow(id); }).filter(Boolean);
  var rest = state.data.workflows.filter(function (w) { return !matchedMap[w.id]; });
  return { list: prioritized.concat(rest), matchedIds: matchedIds };
}
function getOrderedSkillsForIssue(iss) {
  var matchedIds = getIssueLabelMatchedSkillIds(iss), matchedMap = {};
  matchedIds.forEach(function (id) { matchedMap[id] = true; });
  var prioritized = matchedIds.map(function (id) { return getSkill(id); }).filter(Boolean);
  var rest = state.data.skills.filter(function (s) { return !matchedMap[s.id]; });
  return { list: prioritized.concat(rest), matchedIds: matchedIds };
}
function getTeam(id) { return state.data.teams.find(function (t) { return t.id === id; }) || state.data.teams[0]; }
function getTeamMember(team, memberId) { return team ? (team.members.find(function (m) { return m.id === memberId; }) || null) : null; }
function getTeamMemberById(teamId, memberId) {
  if (!memberId) return null;
  if (teamId) {
    var tm = getTeam(teamId);
    var hit = getTeamMember(tm, memberId);
    if (hit) return hit;
  }
  for (var i = 0; i < state.data.teams.length; i++) {
    var mb = getTeamMember(state.data.teams[i], memberId);
    if (mb) return mb;
  }
  return null;
}
function getStreamingRoomEvent(iss) {
  if (!iss || !iss.roomEvents) return null;
  for (var i = iss.roomEvents.length - 1; i >= 0; i--) {
    var ev = iss.roomEvents[i];
    if (ev.kind === "agent" && ev.phase === "streaming") return ev;
  }
  return null;
}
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
  if (iss.roomEvents) {
    iss.roomEvents.forEach(function (ev) {
      if (ev.kind === "agent" && ev.nodeId === nodeId && (ev.phase === "gate" || ev.phase === "streaming")) {
        ev.phase = "settled";
        ev.justSettled = true;
      }
    });
  }

  var next = null;
  for (var k = idx + 1; k < run.nodes.length; k++) {
    if (run.nodes[k].status === "pending") { next = run.nodes[k]; break; }
  }
  if (!next) {
    iss.status = "review";
    iss.updatedAt = "刚刚";
    iss.roomEvents.push({ id: "ev-" + Date.now(), time: "刚刚", kind: "engine", title: "工作流已完成 · 全部启用节点已跑完，Issue 流转至「待验收」" });
    iss.comments.push({ id: "c-" + Date.now(), kind: "progress", author: "工作流引擎", sourceLabel: "自动进度", time: "刚刚", body: "全部节点执行完毕，已流转至「待验收」。" });
    syncTeamExecutionStatus(iss);
    toast("工作流完成，已移至「待验收」");
    return;
  }
  next.startedAt = "刚刚";
  next.duration = "0m 01s";
  if (next.nodeType === "approval") {
    next.status = "waiting_approval";
    iss.roomEvents.push({ id: "ev-" + Date.now(), time: "刚刚", kind: "engine", title: "停泊人工关口「" + next.name + "」" });
    iss.roomEvents.push({
      id: "ev-nd-" + next.id + "-" + Date.now(), kind: "agent", nodeId: next.id, memberId: next.memberId || "", agentId: next.agentId || "ag-claude",
      sessionId: next.sessionId || null, author: next.name, stageLabel: next.name, time: "刚刚",
      phase: "gate", elapsed: "0m 01s",
      steps: [{ kind: "thinking", label: "汇总上游产出与待人工核验项", time: "刚刚" }],
      conclusion: "等待人工确认后继续推进后续阶段。"
    });
  } else if (next.nodeType === "script") {
    next.status = "running";
    iss.roomEvents.push({ id: "ev-" + Date.now(), time: "刚刚", kind: "engine", title: run.nodes[idx].name + " → " + next.name + " · 启动脚本门禁" });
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
    iss.roomEvents.push({ id: "ev-" + Date.now(), time: "刚刚", kind: "engine", title: run.nodes[idx].name + " → " + next.name + " · 已派发" });
    iss.roomEvents.push({
      id: "ev-nd-" + next.id + "-" + Date.now(), kind: "agent", nodeId: next.id, memberId: next.memberId || "", agentId: next.agentId || "ag-claude",
      sessionId: next.sessionId, author: next.name, stageLabel: next.name, time: "刚刚",
      phase: "streaming", elapsed: "0m 01s",
      liveStatus: "正在加载上下文并分析任务目标…",
      steps: [{ kind: "thinking", label: "读取上游节点结论与工作区差异", time: "刚刚" }],
      streamDraft: "已接手「" + next.name + "」，正在流式分析与执行…"
    });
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
  iss.roomEvents.push({ id: "ev-" + Date.now(), time: "刚刚", kind: "engine", title: "退回至「" + run.nodes[ti].name + "」· " + (reason || "继续返工调整") });
  iss.roomEvents.push({
    id: "ev-rework-" + Date.now(), kind: "agent", nodeId: run.nodes[ti].id, memberId: run.nodes[ti].memberId || "", agentId: run.nodes[ti].agentId || "ag-claude",
    sessionId: run.nodes[ti].sessionId || null, author: run.nodes[ti].name, stageLabel: run.nodes[ti].name, time: "刚刚",
    phase: "streaming", elapsed: "0m 01s",
    liveStatus: "根据打回意见重新执行…",
    steps: [{ kind: "steer", label: "收到上游打回上下文", detail: reason || "继续调整实现细节", time: "刚刚" }],
    streamDraft: "已收到返工意见，正在重新定位并修改…"
  });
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
  iss.roomEvents.push({ id: "ev-" + Date.now(), time: "刚刚", kind: "engine", title: "启动「" + wf.name + "」· 进入「" + (active ? active.name : "-") + "」" });
  if (active) {
    iss.roomEvents.push({
      id: "ev-start-" + Date.now(), kind: "agent", nodeId: active.id, memberId: active.memberId || "", agentId: active.agentId || "ag-claude",
      sessionId: active.sessionId || null, author: active.name, stageLabel: active.name, time: "刚刚",
      phase: active.status === "waiting_approval" ? "gate" : "streaming", elapsed: "0m 05s",
      liveStatus: "正在分析 Issue 上下文并规划执行步骤…",
      steps: [{ kind: "thinking", label: "读取 Issue 标题与验收约束", time: "刚刚" }],
      streamDraft: "已按小队「" + team.name + "」启动「" + active.name + "」…",
      conclusion: active.status === "waiting_approval" ? "已暂停在人工关口等待确认。" : ""
    });
  }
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

function launchDirectForIssue(issueId, agentId, model, skillId) {
  var iss = getIssue(issueId);
  if (!iss) return;
  var ag = getAgent(agentId || "ag-codex") || getAgent("ag-codex");
  var chosenModel = model || (ag.models && ag.models[0]) || "";
  var sk = skillId ? getSkill(skillId) : null;
  iss.executionMode = "direct";
  iss.status = "running";
  iss.updatedAt = "刚刚";
  var exId = "ex-ag-" + iss.id + "-" + Date.now();
  iss.linkedExecId = exId;
  state.data.executions.unshift({
    id: exId, kind: "agent", execStatus: "running", needsAttention: false,
    projectId: iss.projectId, issueId: iss.id, agentId: ag.id, model: chosenModel, skillId: sk ? sk.id : "",
    title: iss.title, updated: "刚刚", startedAt: "刚刚", duration: "0m 05s", worktree: "wt/issue-" + iss.localNumber,
    confirmReason: "", displayMode: ag.displayMode || "json",
    messages: [{ who: "agent", text: "单 Agent 任务已就绪（" + ag.name + (chosenModel ? " · " + chosenModel : "") + (sk ? " · 技能 " + sk.name : "") + "），开始分析并推进 " + iss.displayKey + "。" }],
    tuiLines: [ag.command + (sk ? " --skill " + sk.name : "") + " ready"],
    files: [{ path: "src/main.ts", name: "main.ts", dir: "src", changeKind: "none", content: "// worktree ready" }],
    changes: [], subagents: []
  });
  iss.comments.push({ id: "c-" + Date.now(), kind: "progress", author: ag.name, sourceLabel: "单 Agent", time: "刚刚", body: "已启动单 Agent 会话处理本任务" + (sk ? "（使用技能 `" + sk.name + "`）。" : "。") });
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

function clearLiveDemoTimers() {
  if (state.liveDemoTimers && state.liveDemoTimers.length) {
    state.liveDemoTimers.forEach(function (id) { clearTimeout(id); });
  }
  state.liveDemoTimers = [];
  state.liveDemoActive = false;
}

function scheduleDemoStep(delayMs, fn) {
  var id = setTimeout(function () { fn(); }, delayMs);
  state.liveDemoTimers.push(id);
  return id;
}

function settleStreamingRoomEvent(iss, ev, opts) {
  if (!iss || !ev) return;
  opts = opts || {};
  ev.phase = opts.phase || "settled";
  ev.liveStatus = "";
  ev.streamDraft = "";
  ev.justSettled = true;
  if (opts.elapsed) ev.elapsed = opts.elapsed;
  if (opts.conclusion) ev.conclusion = opts.conclusion;
  else if (!ev.conclusion) ev.conclusion = ev.streamDraft || "本阶段已执行完毕，思考过程与工具调用已折叠归档。";
  if (opts.artifacts) ev.artifacts = opts.artifacts;
  delete state.expandedTraces[ev.id];

  var run = getActiveRun(iss);
  var nd = run ? run.nodes.find(function (n) { return n.id === ev.nodeId; }) : null;
  if (nd && nd.status === "running") {
    nd.status = opts.phase === "gate" ? "waiting_approval" : "succeeded";
    if (opts.elapsed) nd.duration = opts.elapsed;
  }
  if (ev.sessionId) {
    var ns = getNodeSession(ev.sessionId);
    if (ns) ns.status = opts.phase === "gate" ? "waiting_approval" : "completed";
  }
  syncTeamExecutionStatus(iss);
  toast(ev.author + " 阶段完成 · 已折叠过程并重排为结论");
}

function submitTeamDirective(issueId, rawText) {
  var iss = getIssue(issueId), txt = String(rawText || "").trim();
  if (!iss || !txt) return;
  if (iss.linkedExecId) acknowledgeExecAttention(iss.linkedExecId);
  var activeEv = getStreamingRoomEvent(iss);
  var userName = (state.data && state.data.profile && state.data.profile.name) || "你";

  if (activeEv) {
    var userEv = {
      id: "ev-u-" + Date.now(),
      kind: "user",
      time: "刚刚",
      author: userName,
      steerTo: activeEv.author,
      steerMemberId: activeEv.memberId || "",
      receiptStatus: "delivering",
      receiptText: "正在送达 " + activeEv.author + "…",
      body: txt
    };
    iss.roomEvents.push(userEv);
    activeEv.liveStatus = "正在注入用户插话至当前推理轮次…";
    toast("已发送插话给「" + activeEv.author + "」");
    scheduleDemoStep(650, function () {
      userEv.receiptStatus = "delivered";
      userEv.receiptText = activeEv.author + " 已读取";
      activeEv.steps.push({ kind: "steer", label: "已读取用户插话", detail: txt, time: "刚刚" });
      activeEv.steps.push({ kind: "tool", label: "按插话补充核查受影响组件与样式边界", time: "刚刚" });
      activeEv.liveStatus = "已读取插话，正在补充核查…";
      activeEv.streamDraft = "已读取你的插话：「" + txt.slice(0, 36) + (txt.length > 36 ? "…" : "") + "」，正在同步核查并收敛最终结论…";
      if (typeof render === "function") render();
    });
  } else {
    iss.roomEvents.push({ id: "ev-u-" + Date.now(), kind: "user", time: "刚刚", author: userName, body: txt });
    var run = getActiveRun(iss);
    var focusNode = (run && run.nodes.find(function (n) { return n.status === "waiting_approval" || n.status === "running"; })) ||
      (run && run.nodes[run.nodes.length - 1]) || { id: "nd-cr", name: "小队协作", memberId: "m-cr", agentId: "ag-claude", sessionId: null };
    var replyEv = {
      id: "ev-ag-" + Date.now(), kind: "agent", nodeId: focusNode.id, memberId: focusNode.memberId || "m-cr",
      agentId: focusNode.agentId || "ag-claude", sessionId: focusNode.sessionId || null,
      author: focusNode.name, stageLabel: focusNode.name, time: "刚刚",
      phase: "streaming", elapsed: "0m 01s",
      liveStatus: "正在结合你的补充意见重新核查…",
      steps: [
        { kind: "steer", label: "已读取用户评论", detail: txt, time: "刚刚" },
        { kind: "thinking", label: "根据最新要求复核边界与证据", time: "刚刚" }
      ],
      streamDraft: "已收到补充要求，正在复核并返回结论…"
    };
    iss.roomEvents.push(replyEv);
    scheduleDemoStep(1100, function () {
      replyEv.steps.push({ kind: "tool", label: "核验上下文一致性通过", time: "刚刚" });
      settleStreamingRoomEvent(iss, replyEv, {
        phase: "settled",
        elapsed: "0m 03s",
        conclusion: "已按你的指令完成复核：\n- 针对「" + txt + "」已补充校验且无阻塞问题\n- 可继续确认推进或点击右上角查看详情"
      });
      if (typeof render === "function") render();
    });
  }
}

function startTeamStreamDemo() {
  clearLiveDemoTimers();
  var iss = getIssue("iss-131"), ex = getExecution("ex-131");
  if (!iss || !ex) return;

  state.activeView = "executions";
  state.execPanelFocus = "active";
  state.execActiveTab = "all";
  state.selectedExecId = ex.id;
  state.rightRailTab = "agents";
  acknowledgeExecAttention(ex.id);
  var ts = getExecTabState(ex.id);
  ts.activeTabId = "main";

  iss.status = "running";
  ex.execStatus = "running";
  ex.needsAttention = false;
  ex.confirmReason = "";

  var run = getActiveRun(iss);
  if (run) {
    run.nodes.forEach(function (n) {
      if (n.id === "nd-view") { n.status = "running"; n.duration = "0m 01s"; n.startedAt = "刚刚"; }
      if (n.id === "nd-test") { n.status = "pending"; n.duration = "-"; }
    });
  }
  var nsView = getNodeSession("s-131-view");
  if (nsView) nsView.status = "running";

  iss.roomEvents = iss.roomEvents.filter(function (ev) {
    return ev.id === "ev131-clarify" || ev.id === "ev131-dev" || ev.id === "ev131-cr" || ev.id === "ev131-eng";
  });

  var demoEv = {
    id: "ev131-view",
    kind: "agent",
    nodeId: "nd-view",
    memberId: "m-view",
    agentId: "ag-claude",
    sessionId: "s-131-view",
    author: "View 走查",
    stageLabel: "View 走查",
    time: "刚刚",
    phase: "streaming",
    elapsed: "0m 01s",
    liveStatus: "正在解析 tokens.css 变更并建立暗亮对比度基线…",
    steps: [
      { kind: "thinking", label: "初始化暗色/亮色视觉回归清单（WCAG AA >= 4.5:1）", time: "刚刚" }
    ],
    streamDraft: "正在读取暗色主题令牌，准备检查看板标签与列表分隔线…"
  };
  iss.roomEvents.push(demoEv);
  delete state.expandedTraces[demoEv.id];
  state.liveDemoActive = true;
  toast("开始演示：流式输出 → 插话已读取 → 完成后重排折叠");
  if (typeof render === "function") render();

  scheduleDemoStep(900, function () {
    demoEv.elapsed = "0m 02s";
    demoEv.liveStatus = "正在读取 src/shared/styles/tokens.css…";
    demoEv.steps.push({ kind: "tool", label: "读取 src/shared/styles/tokens.css (--color-text-muted / --color-border)", time: "刚刚" });
    demoEv.streamDraft = "已解析暗色模式 `--color-text-muted: #b8bdc7`，继续采样看板标签与执行卡片…";
    if (typeof render === "function") render();
  });

  scheduleDemoStep(1850, function () {
    demoEv.elapsed = "0m 03s";
    demoEv.liveStatus = "正在截取 Dark/Light 看板与执行卡片快照…";
    demoEv.steps.push({ kind: "tool", label: "对比 Dark/Light 看板标签渲染快照（正文对比度 5.2:1 ✓）", time: "刚刚" });
    demoEv.steps.push({ kind: "output", label: "卡片标签与细边框层次清晰，正在继续检查其它工作区按钮…", time: "刚刚" });
    demoEv.streamDraft = "看板小标签在 `#1e2024` 背景下达到 `5.2:1`（满足 WCAG AA），继续检查列表与侧栏态…";
    if (typeof render === "function") render();
  });

  var demoSteerUser = {
    id: "ev131-demo-steer",
    kind: "user",
    time: "刚刚",
    author: "yujianjia",
    steerTo: "View 走查",
    steerMemberId: "m-view",
    receiptStatus: "delivering",
    receiptText: "正在送达 View 走查…",
    body: "顺便复核右侧 38px 窄栏图标激活态在暗色下的对比度，保持柔和中性灰、不要过亮。"
  };

  scheduleDemoStep(2900, function () {
    demoEv.elapsed = "0m 04s";
    iss.roomEvents.push(demoSteerUser);
    demoEv.liveStatus = "检测到用户运行中插话，等待当前工具返回后读取…";
    if (typeof render === "function") render();
  });

  scheduleDemoStep(3750, function () {
    demoEv.elapsed = "0m 05s";
    demoSteerUser.receiptStatus = "delivered";
    demoSteerUser.receiptText = "View 走查 已读取";
    demoEv.steps.push({ kind: "steer", label: "已读取用户插话 · 纳入右侧 38px 窄栏图标激活态核查", detail: demoSteerUser.body, time: "刚刚" });
    demoEv.steps.push({ kind: "tool", label: "检查 .right-rail__btn[aria-pressed=\"true\"] 暗色激活对比度 (6.4:1 ✓)", time: "刚刚" });
    demoEv.liveStatus = "已按插话完成补充走查，正在收拢最终结论…";
    demoEv.streamDraft = "已读取你的插话并复核 `.right-rail__btn` 激活态：柔和中性灰底 + `#e5e8ec` 图标对比度 `6.4:1`，满足要求。";
    if (typeof render === "function") render();
  });

  scheduleDemoStep(5100, function () {
    settleStreamingRoomEvent(iss, demoEv, {
      phase: "settled",
      elapsed: "0m 06s",
      conclusion: "View 走查通过（已响应你的运行中插话）：\n- **看板标签与分隔线**：暗色模式下对比度分别达 `5.2:1` / `3.1:1`，层次清晰且保持极简中性风格\n- **右侧 38px 窄栏激活态**（响应插话）：柔和中性灰底配合主前景色，对比度 `6.4:1`，无刺眼高饱和闪烁\n- 已满足交付标准，可点击上方折叠条回看全部 6 步，或点右上角 `📄` 打开完整会话 Tab",
      artifacts: [
        { kind: "diff", label: "tokens.css (+14 / -6)", meta: "变更 Diff", targetId: "src/shared/styles/tokens.css" }
      ]
    });
    state.liveDemoActive = false;
    if (typeof render === "function") render();
  });
}
