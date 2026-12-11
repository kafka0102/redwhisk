"use strict";

/* Dropdown 组件 */
function renderDropdown(id, currentVal, options, extraCls, onRight) {
  var cur = options.find(function (o) { return o.value === currentVal; }) || options[0] || { label: "-" };
  var isOpen = state.openDropdownId === id;
  var h = '<div class="dd-wrap ' + (extraCls || "") + '" data-dd-root="' + esc(id) + '">';
  h += '<button type="button" class="dd-trigger ' + (extraCls === "header" ? "dd-trigger--header" : "") + '" data-action="toggle-dd" data-dd-id="' + esc(id) + '" aria-expanded="' + (isOpen ? "true" : "false") + '">';
  h += '<span class="truncate">' + esc(cur.label) + "</span>" + icon("chevronDown", "ico-sm");
  h += "</button>";
  if (isOpen) {
    h += '<div class="dd-menu ' + (onRight ? "dd-menu--right" : "") + '">';
    options.forEach(function (opt) {
      h += '<button type="button" class="dd-item" data-action="pick-dd" data-dd-id="' + esc(id) + '" data-value="' + esc(opt.value) + '" aria-selected="' + (opt.value === currentVal ? "true" : "false") + '">';
      h += '<span class="truncate">' + esc(opt.label) + "</span>";
      if (opt.sub) h += '<span class="dd-item__sub">' + esc(opt.sub) + "</span>";
      h += "</button>";
    });
    h += "</div>";
  }
  h += "</div>";
  return h;
}

function renderStatusBadge(status, labelOverride) {
  var map = {
    planning: ["badge", "规划中"],
    backlog: ["badge", "待办"],
    running: ["badge badge--running", "进行中"],
    review: ["badge badge--review", "待验收"],
    completed: ["badge badge--completed", "已完成"],
    cancelled: ["badge badge--cancelled", "已取消"],
    waiting_approval: ["badge badge--danger", "待确认"],
    succeeded: ["badge badge--review", "已完成"],
    skipped: ["badge", "已跳过"],
    pending: ["badge", "等待"],
    stale: ["badge", "已退回"]
  };
  var pair = map[status] || ["badge", status];
  return '<span class="' + pair[0] + '">' + esc(labelOverride || pair[1]) + "</span>";
}

function renderSessionPane(sessionId, extraBtns) {
  var sess = getSession(sessionId);
  if (!sess) return '<div class="card__body muted">暂无会话</div>';
  var ag = getAgent(sess.agentId), iss = sess.issueId ? getIssue(sess.issueId) : null, run = iss ? getActiveRun(iss) : null;
  var node = (run && sess.runNodeId) ? run.nodes.find(function (n) { return n.id === sess.runNodeId; }) : null;
  var h = '<div class="session-pane"><div class="session-pane__head"><div class="row-gap" style="min-width:0">' + (extraBtns || "") + '<strong class="truncate">' + esc(sess.title) + "</strong>";
  h += '<span class="badge">' + esc(ag.name) + '</span><span class="badge mono">' + esc(sess.model) + '</span><span class="badge mono">' + esc(sess.worktree) + "</span></div>";
  h += '<div class="row-gap">';
  if (!iss || iss.executionMode === "direct") h += '<button type="button" class="btn btn-sm btn-primary" data-action="open-promote" data-session-id="' + esc(sess.id) + '">转为工作流</button>';
  if (node && (node.status === "waiting_approval" || node.status === "running")) h += '<button type="button" class="btn btn-sm btn-primary" data-action="approve-gate" data-issue-id="' + esc(iss.id) + '" data-node-id="' + esc(node.id) + '">完成本阶段</button>';
  h += '<button type="button" class="btn btn-sm" data-action="toggle-session-mode" data-session-id="' + esc(sess.id) + '">' + (sess.displayMode === "tui" ? "结构化" : "TUI") + "</button></div></div>";
  if (sess.displayMode === "tui") h += '<div class="tui-surface">' + esc(sess.tuiLines.join("\n")) + "\n$ _</div>";
  else {
    h += '<div class="session-stream">';
    sess.messages.forEach(function (m) {
      h += '<div class="chat-bubble ' + (m.who === "user" ? "chat-bubble--user" : "") + '"><div class="subtle" style="font-weight:600;margin-bottom:2px">' + (m.who === "user" ? "你" : esc(ag.name)) + "</div><div>" + esc(m.text) + "</div></div>";
    });
    h += "</div>";
  }
  h += '<form class="session-input-bar" data-action="send-session-msg" data-session-id="' + esc(sess.id) + '"><input class="input" name="msg" placeholder="发送消息…" /><button type="submit" class="btn btn-primary">' + icon("send", "ico-sm") + " 发送</button></form></div>";
  return h;
}

/* 固定 4~6 列看板（个人 · 本地 · 全局） */
function renderIssuesBoard() {
  var list = state.data.issues.filter(function (iss) {
    if (state.projectScope !== "all" && iss.projectId !== state.projectScope) return false;
    if (state.onlyIntervention && !iss.needsIntervention) return false;
    if (state.sourceFilter === "local" && iss.source !== "local") return false;
    if (state.sourceFilter !== "all" && state.sourceFilter !== "local" && !iss.links.some(function (l) { return l.kind === state.sourceFilter; })) return false;
    return true;
  });

  var stages = getEnabledStages();
  var needCount = state.data.issues.filter(function (i) { return i.needsIntervention; }).length;
  var h = '<div class="filter-toolbar"><div class="filter-chips">';
  [["all", "全部"], ["local", "仅本地"], ["github", "GitHub"], ["gitlab", "GitLab"], ["multica", "Multica"]].forEach(function (pair) {
    h += '<button type="button" class="chip" data-action="set-source-filter" data-val="' + pair[0] + '" aria-pressed="' + (state.sourceFilter === pair[0] ? "true" : "false") + '">' + pair[1] + "</button>";
  });
  h += '<button type="button" class="chip" data-action="toggle-only-intervention" aria-pressed="' + (state.onlyIntervention ? "true" : "false") + '">需介入 (' + needCount + ")</button></div>";
  h += '<div class="subtle">' + stages.length + ' 列 · 仅「进行中」由 AI 处理</div></div>';

  h += '<div class="kanban-wrap"><div class="kanban-grid-fixed">';
  stages.forEach(function (col) {
    var cards = list.filter(function (iss) { return iss.status === col.key; });
    h += '<section class="kanban-col" data-drop-col="' + esc(col.key) + '">';
    h += '<div class="kanban-col__head"><div class="kanban-col__head-top"><span class="row-gap"><span class="lane-dot lane-dot--' + col.key + '"></span>' + esc(col.title) + '</span><span class="tab-count">' + cards.length + "</span></div>";
    h += '<div class="subtle">' + esc(col.owner) + "</div></div><div class='kanban-col__list'>";
    cards.forEach(function (iss) {
      var proj = getProject(iss.projectId), runSum = getIssueRunSummary(iss);
      h += '<div class="issue-card" draggable="true" data-drag-issue="' + esc(iss.id) + '" data-action="open-issue" data-issue-id="' + esc(iss.id) + '" tabindex="0">';
      h += '<div class="issue-card__top"><span class="row-gap"><span class="issue-key">' + esc(iss.displayKey) + '</span></span><span class="row-gap"><span class="proj-dot" style="background:' + esc(proj.color) + '"></span><span>' + esc(proj.name) + "</span></span></div>";
      h += '<div class="issue-card__title">' + esc(iss.title) + '</div><div class="issue-card__badges">';
      if (runSum) h += '<span class="badge badge--running">' + esc(runSum) + "</span>";
      if (iss.needsIntervention) h += '<span class="badge badge--danger">' + icon("alert", "ico-sm") + " 需介入</span>";
      iss.links.forEach(function (l) { h += '<span class="badge ' + (l.syncStatus === "read_only" ? "badge--danger" : "") + '">' + esc(l.key) + "</span>"; });
      h += '</div><div class="issue-card__foot" data-stop-card="1"><span class="truncate">' + esc(iss.interventionReason || (runSum || col.title)) + "</span>";
      if (iss.status === "backlog") h += renderLaunchActionControl(iss, true);
      else h += '<button type="button" class="btn btn-xs" data-action="open-issue" data-issue-id="' + esc(iss.id) + '">打开</button>';
      h += "</div></div>";
    });
    h += "</div></section>";
  });
  return h + "</div></div>";
}

function renderLaunchActionControl(iss, small) {
  var sz = small ? "btn-xs" : "btn-sm";
  if (state.launchVariant === "A") return '<button type="button" class="btn ' + sz + ' btn-primary" data-action="open-launch-modal" data-issue-id="' + esc(iss.id) + '">' + icon("play", "ico-sm") + " 启动</button>";
  var isOpen = state.splitLaunchOpenFor === iss.id;
  var h = '<div class="split-btn" data-dd-root="split-' + esc(iss.id) + '"><button type="button" class="btn ' + sz + ' btn-primary" data-action="quick-direct-launch" data-issue-id="' + esc(iss.id) + '">直接启动</button><button type="button" class="btn ' + sz + ' btn-primary" data-action="toggle-split-launch" data-issue-id="' + esc(iss.id) + '">' + icon("chevronDown", "ico-sm") + "</button>";
  if (isOpen) {
    h += '<div class="dd-menu dd-menu--right" style="min-width:210px">';
    state.data.workflows.forEach(function (wf) {
      h += '<button type="button" class="dd-item" data-action="split-launch-wf" data-issue-id="' + esc(iss.id) + '" data-wf-id="' + esc(wf.id) + '"><span>' + esc(wf.name) + "</span></button>";
    });
    h += '<div class="divider"></div><button type="button" class="dd-item" data-action="open-launch-modal" data-issue-id="' + esc(iss.id) + '"><span>自定义小队与模型…</span></button></div>';
  }
  return h + "</div>";
}

/* 协作工作区 W-A/B/C */
function renderIssueHeaderBar(iss, backBtn) {
  var run = getActiveRun(iss), team = run ? getTeam(run.teamId) : (iss.teamId ? getTeam(iss.teamId) : null);
  var stages = getEnabledStages();
  var h = '<div class="detail-topbar"><div class="detail-topbar__left">';
  if (backBtn) h += '<button type="button" class="btn btn-sm" data-action="back-to-board">' + icon("chevronLeft", "ico-sm") + " 返回</button>";
  h += '<span class="issue-key">' + esc(iss.displayKey) + '</span><span class="detail-title truncate">' + esc(iss.title) + "</span>";
  h += renderStatusBadge(iss.status);
  if (team && iss.executionMode === "workflow") h += '<span class="badge">' + esc(team.name) + "</span>";
  h += '</div><div class="row-gap">';
  if (iss.status === "backlog") h += renderLaunchActionControl(iss, false);
  if (iss.status !== "cancelled" && iss.status !== "completed") {
    h += renderDropdown("move-status-" + iss.id, iss.status, stages.map(function (s) { return { value: s.key, label: "移至：" + s.title }; }), "", true);
  }
  h += '<button type="button" class="btn btn-sm" data-action="open-publish-modal" data-issue-id="' + esc(iss.id) + '">' + icon("upload", "ico-sm") + " 推送/关联</button>";
  if (state.data.boardStages.cancelled && iss.status !== "cancelled" && iss.status !== "completed") {
    h += '<button type="button" class="btn btn-sm btn-danger" data-action="cancel-issue" data-issue-id="' + esc(iss.id) + '">' + icon("ban", "ico-sm") + " 取消</button>";
  }
  return h + "</div></div>";
}

function renderRunStepper(iss) {
  var run = getActiveRun(iss);
  if (!run) return "";
  var h = '<div class="stepper-strip">';
  run.nodes.forEach(function (n, idx) {
    if (idx > 0) h += '<span class="step-arrow">→</span>';
    var ag = n.agentId ? getAgent(n.agentId) : null;
    var cls = "step-pill" + (n.status === "waiting_approval" ? " step-pill--wait" : "") + ((n.status === "skipped" || n.status === "stale") ? " step-pill--skip" : "");
    h += '<button type="button" class="' + cls + '" data-action="click-step-node" data-issue-id="' + esc(iss.id) + '" data-node-id="' + esc(n.id) + '"><span>' + esc(n.name) + "</span>";
    if (ag) h += '<span class="subtle">· ' + esc(ag.name) + "</span>";
    h += "</button>";
  });
  return h + "</div>";
}

function renderGateActionBar(iss, n) {
  var h = '<div class="row-gap" style="margin-top:6px"><button type="button" class="btn btn-sm btn-primary" data-action="approve-gate" data-issue-id="' + esc(iss.id) + '" data-node-id="' + esc(n.id) + '">' + icon("check", "ico-sm") + " 批准继续</button>";
  h += '<button type="button" class="btn btn-sm btn-danger" data-action="open-rerun-modal" data-issue-id="' + esc(iss.id) + '" data-node-id="' + esc(n.id) + '">退回上游</button>';
  if (n.sessionId) h += '<button type="button" class="btn btn-sm btn-ghost" data-action="drill-into-session" data-issue-id="' + esc(iss.id) + '" data-session-id="' + esc(n.sessionId) + '">打开 Session →</button>';
  return h + "</div>";
}

function renderTeamRoomStream(iss) {
  var run = getActiveRun(iss), h = '<div class="room-layout"><div class="room-stream">';
  iss.roomEvents.forEach(function (ev) {
    h += '<div class="room-msg ' + (ev.kind === "gate" ? "room-msg--gate" : "") + '"><div class="room-msg__head"><span class="room-msg__author">' + esc(ev.author) + ' <span class="subtle">' + esc(ev.time) + "</span></span>";
    if (ev.sessionId) h += '<button type="button" class="btn btn-xs" data-action="drill-into-session" data-issue-id="' + esc(iss.id) + '" data-session-id="' + esc(ev.sessionId) + '">打开 Session</button>';
    h += '</div><div style="font-weight:600">' + esc(ev.title) + '</div><div class="muted">' + esc(ev.body) + "</div>";
    if (ev.nodeId && run) {
      var n = run.nodes.find(function (x) { return x.id === ev.nodeId; });
      if (n && n.status === "waiting_approval") h += renderGateActionBar(iss, n);
    }
    h += "</div>";
  });
  h += "</div>";
  if (iss.executionMode === "workflow" && iss.status === "running") {
    h += '<div class="room-composer"><form class="room-composer__row" data-action="submit-directive" data-issue-id="' + esc(iss.id) + '"><input class="input" name="directive" value="' + esc(state.directiveDraft) + '" placeholder="@成员 发送指令…" /><button type="submit" class="btn btn-primary">' + icon("send", "ico-sm") + " 发送</button></form></div>";
  }
  return h + "</div>";
}

function renderOverviewPanel(iss) {
  var run = getActiveRun(iss), proj = getProject(iss.projectId);
  var h = '<div class="scroll-body"><div class="two-col-detail"><div class="stack-md">';
  h += '<div class="card"><div class="card__head"><span>需求正文</span></div><div class="card__body">' + esc(iss.body) + "</div></div>";
  if (run) {
    h += '<div class="card"><div class="card__head"><span>进行中流水线执行步骤</span></div><div class="card__body stack-sm">';
    run.nodes.forEach(function (n) {
      var ag = n.agentId ? getAgent(n.agentId) : null;
      h += '<div class="row-between" style="border:1px solid var(--color-border);border-radius:3px;padding:8px 10px"><div><div class="row-gap"><strong>' + esc(n.name) + "</strong>" + renderStatusBadge(n.status) + (ag ? '<span class="badge">' + esc(ag.name) + " · " + esc(n.model) + "</span>" : "") + '</div><div class="subtle">' + esc(n.summary || "-") + "</div></div>";
      if (n.sessionId) h += '<button type="button" class="btn btn-xs" data-action="drill-into-session" data-issue-id="' + esc(iss.id) + '" data-session-id="' + esc(n.sessionId) + '">Session</button>';
      h += "</div>";
    });
    h += "</div></div>";
  }
  h += '</div><div class="stack-md"><div class="card"><div class="card__head"><span>执行配置</span></div><div class="card__body stack-sm">';
  h += '<div class="row-between"><span class="subtle">项目</span><span>' + esc(proj.name) + "</span></div>";
  h += '<div class="subtle">执行小队</div>' + renderDropdown("issue-team-" + iss.id, iss.teamId || state.data.teams[0].id, state.data.teams.map(function (t) { return { value: t.id, label: t.name }; }), "dd-wrap--full");
  return h + "</div></div></div></div></div>";
}

function renderWorkspaceView() {
  var iss = getIssue(state.selectedIssueId) || state.data.issues[0];
  if (state.workspaceVariant === "A") {
    var h = '<div class="detail-shell">' + renderIssueHeaderBar(iss, true);
    if (state.drillSessionId) {
      h += '<div class="detail-subtabs"><button type="button" class="btn btn-sm" data-action="exit-drill">' + icon("chevronLeft", "ico-sm") + " 返回 " + esc(iss.displayKey) + "</button></div>" + renderSessionPane(state.drillSessionId);
    } else {
      h += renderRunStepper(iss) + '<div class="detail-subtabs"><div class="subtab-list">';
      [["room", "Team 聊天室"], ["overview", "概览与步骤"]].forEach(function (t) {
        h += '<button type="button" class="subtab-btn" data-action="set-detail-tab" data-tab="' + t[0] + '" aria-selected="' + (state.issueDetailTab === t[0] ? "true" : "false") + '">' + t[1] + "</button>";
      });
      h += "</div></div>" + (state.issueDetailTab === "room" ? renderTeamRoomStream(iss) : renderOverviewPanel(iss));
    }
    return h + "</div>";
  }
  var run = getActiveRun(iss);
  var shellCls = "split3-shell" + (!state.splitRightSessionId ? " split3-shell--no-right" : (state.splitRightMax ? " split3-shell--max-right" : ""));
  var hc = '<div class="detail-shell">' + renderIssueHeaderBar(iss, true) + '<div class="' + shellCls + '"><aside class="split3-left">';
  if (run) run.nodes.forEach(function (n) {
    hc += '<button type="button" class="wf-step-card" aria-current="' + (state.splitRightSessionId === n.sessionId ? "true" : "false") + '" data-action="click-step-node" data-issue-id="' + esc(iss.id) + '" data-node-id="' + esc(n.id) + '"><div class="row-between"><strong>' + esc(n.name) + "</strong>" + renderStatusBadge(n.status) + "</div></button>";
  });
  hc += '</aside><section class="split3-mid"><div class="detail-subtabs"><div class="subtab-list"><button type="button" class="subtab-btn" data-action="set-split-mid" data-tab="room" aria-selected="' + (state.splitMidTab === "room" ? "true" : "false") + '">Team 聊天室</button><button type="button" class="subtab-btn" data-action="set-split-mid" data-tab="overview" aria-selected="' + (state.splitMidTab === "overview" ? "true" : "false") + '">概览</button></div></div>';
  hc += (state.splitMidTab === "room" ? renderTeamRoomStream(iss) : renderOverviewPanel(iss)) + "</section>";
  if (state.splitRightSessionId) {
    var ex = '<button type="button" class="btn btn-xs" data-action="toggle-split-max">' + icon("maximize", "ico-sm") + '</button><button type="button" class="btn btn-xs" data-action="close-split-right">' + icon("x", "ico-sm") + "</button>";
    hc += '<section class="split3-right">' + renderSessionPane(state.splitRightSessionId, ex) + "</section>";
  }
  return hc + "</div></div>";
}

function renderSessionsView() {
  var sopIssues = state.data.issues.filter(function (i) { return i.executionMode === "workflow"; });
  var directs = state.data.sessions.filter(function (s) { return state.workspaceVariant === "B" ? !s.runNodeId : true; });
  var h = '<div class="sessions-shell"><aside class="sw-sidebar"><div class="sw-sidebar__head"><strong>会话</strong></div><div class="sw-sidebar__list">';
  if (state.workspaceVariant === "B") {
    sopIssues.forEach(function (iss) {
      var run = getActiveRun(iss), expanded = !!state.expandedTreeIssues[iss.id];
      h += '<div class="task-group"><button type="button" class="tree-row" aria-current="' + (state.selectedSessionId === ("room:" + iss.id) ? "true" : "false") + '" data-action="select-tree-room" data-issue-id="' + esc(iss.id) + '"><span class="truncate"><strong>' + esc(iss.displayKey) + '</strong> Team</span><span class="subtle" data-action="toggle-tree-group" data-issue-id="' + esc(iss.id) + '">' + (expanded ? "▾" : "▸") + "</span></button>";
      if (expanded && run) run.nodes.forEach(function (n) {
        if (!n.sessionId) return;
        h += '<button type="button" class="tree-row tree-child" aria-current="' + (state.selectedSessionId === n.sessionId ? "true" : "false") + '" data-action="select-session" data-session-id="' + esc(n.sessionId) + '"><span class="truncate">↳ ' + esc(n.name) + "</span></button>";
      });
      h += "</div>";
    });
  }
  directs.forEach(function (s) {
    h += '<button type="button" class="tree-row" style="border:1px solid var(--color-border);border-radius:var(--radius-card);background:var(--color-surface)" aria-current="' + (state.selectedSessionId === s.id ? "true" : "false") + '" data-action="select-session" data-session-id="' + esc(s.id) + '"><span class="truncate">' + esc(s.title) + '</span><span class="subtle">' + esc(s.updated) + "</span></button>";
  });
  h += '</div></aside><div class="main-pane">';
  if (String(state.selectedSessionId || "").indexOf("room:") === 0) {
    var rIss = getIssue(state.selectedSessionId.slice(5)) || state.data.issues[0];
    h += renderIssueHeaderBar(rIss, false) + renderRunStepper(rIss) + renderTeamRoomStream(rIss);
  } else h += renderSessionPane(state.selectedSessionId);
  return h + "</div></div>";
}

function renderInboxBody() {
  var items = computeInboxItems();
  var cur = items.find(function (it) { return it.key === state.selectedInboxKey; }) || items[0] || null;
  var h = '<div class="inbox-two-col"><div class="inbox-list-col"><div style="flex:1;overflow:auto">';
  items.forEach(function (it) {
    h += '<button type="button" class="inbox-row" aria-current="' + (cur && cur.key === it.key ? "true" : "false") + '" data-action="select-inbox-item" data-key="' + esc(it.key) + '"><div class="row-between"><span class="issue-key">' + esc(it.issueKey) + '</span><span class="badge badge--danger">' + esc(it.nodeName) + '</span></div><div style="font-weight:600">' + esc(it.title) + "</div></button>";
  });
  h += '</div></div><div class="inbox-detail-col">';
  if (!cur) h += '<div class="muted">暂无待确认事项</div>';
  else {
    var iss = getIssue(cur.issueId), run = getActiveRun(iss), node = (run && cur.nodeId) ? run.nodes.find(function (n) { return n.id === cur.nodeId; }) : null;
    h += '<div class="stack-md"><div class="row-between"><div><div class="issue-key">' + esc(cur.issueKey) + '</div><div style="font-size:18px;font-weight:650">' + esc(cur.title) + '</div></div><button type="button" class="btn btn-sm" data-action="open-issue" data-issue-id="' + esc(iss.id) + '">打开详情</button></div>';
    if (node) h += '<div class="card"><div class="card__head"><span>' + esc(node.name) + "</span></div><div class='card__body'><div>" + esc(node.summary) + "</div>" + renderGateActionBar(iss, node) + "</div></div>";
    else h += '<div class="card"><div class="card__body"><button type="button" class="btn btn-sm btn-primary" data-action="fix-readonly-perm" data-issue-id="' + esc(iss.id) + '">刷新权限并补发</button></div></div>';
    h += "</div>";
  }
  return h + "</div></div>";
}
