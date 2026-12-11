"use strict";

/* Dropdown 组件（零原生 select） */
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
    planning: ["badge", "待规划"],
    backlog: ["badge", "待办"],
    running: ["badge badge--running", "进行中"],
    review: ["badge badge--review", "待验收"],
    blocked: ["badge badge--blocked", "已阻塞"],
    completed: ["badge badge--completed", "已完成"],
    cancelled: ["badge badge--cancelled", "已取消"],
    waiting_approval: ["badge badge--danger", "待确认"],
    waiting_confirm: ["badge badge--danger", "待确认"],
    succeeded: ["badge badge--review", "已完成"],
    skipped: ["badge", "已跳过"],
    pending: ["badge", "等待"],
    stale: ["badge", "已退回"]
  };
  var pair = map[status] || ["badge", status];
  return '<span class="' + pair[0] + '">' + esc(labelOverride || pair[1]) + "</span>";
}

function renderSourceIcon(iss) {
  var link = iss.links && iss.links[0];
  var kind = link ? link.kind : "local";
  var cls = kind === "github" ? "src-mark src-mark--gh" : (kind === "gitlab" ? "src-mark src-mark--gl" : "src-mark");
  var txt = kind === "github" ? "GH" : (kind === "gitlab" ? "GL" : "本");
  return '<span class="' + cls + '" title="' + esc(kind) + '">' + txt + "</span>";
}

function stripMdPreview(md) {
  return String(md || "").replace(/[#>*`\-]/g, " ").replace(/\s+/g, " ").trim();
}

function renderIssueLabels(labelIds) {
  if (!labelIds || !labelIds.length) return "";
  var h = '<div class="issue-card__labels">';
  labelIds.forEach(function (lid) {
    var lbl = getLabel(lid);
    if (!lbl) return;
    h += '<span class="label-pill"><span class="label-pill__dot" style="background:' + esc(lbl.color) + '"></span>' + esc(lbl.name) + "</span>";
  });
  return h + "</div>";
}

/* ==================== Issues 视图（看板 / 列表 / PR 子页 / 详情页） ==================== */
function renderIssuesSurface() {
  if (state.issuesSubPage === "detail") return renderIssueDetailView();
  if (state.issuesSubPage === "prs") return renderPullRequestsView();

  var scoped = getScopedIssues();
  var q = (state.issueSearchQuery || "").trim().toLowerCase();
  var filtered = scoped.filter(function (iss) {
    if (!q) return true;
    return iss.title.toLowerCase().indexOf(q) >= 0 || iss.displayKey.toLowerCase().indexOf(q) >= 0;
  });
  var prs = getScopedPullRequests();
  var openPrCount = prs.filter(function (p) { return p.state !== "merged"; }).length;
  var sync = state.data.syncStatus;

  var h = '<header class="surface-header">';
  h += '<div class="row-gap" style="gap:8px"><strong style="font-size:14px">Issues</strong><span class="tab-count">' + scoped.length + "</span></div>";
  h += '<div class="row-gap" style="flex-wrap:nowrap">';
  h += '<div class="sync-status"><span class="status-dot ' + (sync.syncing ? "status-dot--syncing" : "status-dot--ok") + '"></span><span>' + esc(sync.syncing ? "同步中…" : sync.lastText) + '</span>';
  h += '<button type="button" class="icon-tool-btn" data-action="sync-issues" title="刷新同步">' + icon("refresh", "ico-sm") + "</button></div>";
  h += '<div class="search-mini">' + icon("search", "ico-sm") + '<input class="search-mini__input" data-action="search-issues" value="' + esc(state.issueSearchQuery) + '" placeholder="搜索标题或编号…" /></div>';
  h += '<div class="seg-ctrl">';
  h += '<button type="button" class="seg-ctrl__btn" data-action="set-issues-view-mode" data-mode="kanban" aria-pressed="' + (state.issuesViewMode === "kanban" ? "true" : "false") + '" title="看板视图">' + icon("kanbanView", "ico-sm") + " 看板</button>";
  h += '<button type="button" class="seg-ctrl__btn" data-action="set-issues-view-mode" data-mode="list" aria-pressed="' + (state.issuesViewMode === "list" ? "true" : "false") + '" title="列表视图">' + icon("listView", "ico-sm") + " 列表</button>";
  h += "</div>";
  h += '<button type="button" class="btn btn-sm btn-primary" data-action="open-new-issue-modal">' + icon("plus", "ico-sm") + " 新建 Issue</button>";
  h += '<button type="button" class="pr-entry-btn" data-action="open-prs-page" title="查看 Pull Requests">' + icon("pr", "ico-sm") + (openPrCount ? '<span class="pr-entry-btn__count">' + openPrCount + "</span>" : "") + "</button>";
  h += "</div></header>";

  if (state.issuesViewMode === "list") return h + renderIssuesList(filtered);
  return h + renderIssuesKanban(filtered);
}

function renderIssuesKanban(list) {
  var stages = getEnabledStages();
  var h = '<div class="kanban-wrap"><div class="kanban-grid-fixed">';
  stages.forEach(function (col) {
    var cards = list.filter(function (iss) { return iss.status === col.key; });
    h += '<section class="kanban-col" data-drop-col="' + esc(col.key) + '">';
    h += '<div class="kanban-col__head"><div class="kanban-col__head-top"><span class="row-gap"><span class="lane-dot lane-dot--' + col.key + '"></span>' + esc(col.title) + '</span><span class="tab-count">' + cards.length + "</span></div></div>";
    h += '<div class="kanban-col__list">';
    if (!cards.length) h += '<div class="subtle" style="padding:18px 8px;text-align:center">暂无</div>';
    cards.forEach(function (iss) {
      var proj = getProject(iss.projectId);
      var runSum = getIssueRunSummary(iss);
      var ex = iss.linkedExecId ? getExecution(iss.linkedExecId) : null;
      var pr = iss.linkedPrId ? getPullRequest(iss.linkedPrId) : null;
      var excerpt = stripMdPreview(iss.body);

      h += '<div class="issue-card" draggable="true" data-drag-issue="' + esc(iss.id) + '" data-action="open-issue" data-issue-id="' + esc(iss.id) + '" tabindex="0">';
      h += '<div class="issue-card__top"><span class="row-gap">' + renderSourceIcon(iss) + '<span class="issue-key">' + esc(iss.displayKey) + "</span>";
      if (state.projectScope === "all") h += '<span class="row-gap subtle"><span class="proj-dot" style="background:' + esc(proj.color) + '"></span>' + esc(proj.name) + "</span>";
      h += '</span><span class="subtle">' + esc(iss.updatedAt) + "</span></div>";
      h += '<div class="issue-card__title">' + esc(iss.title) + "</div>";
      if (excerpt) h += '<div class="issue-card__excerpt">' + esc(excerpt) + "</div>";
      h += renderIssueLabels(iss.labels);

      var hasFoot = iss.status === "backlog" || runSum || pr || ex;
      if (hasFoot) {
        h += '<div class="issue-card__foot" data-stop-card="1"><span class="row-gap" style="min-width:0">';
        if (ex) h += '<span class="badge ' + (ex.execStatus === "waiting_confirm" ? "badge--danger" : (ex.execStatus === "running" ? "badge--running" : "")) + '">' + icon(ex.kind === "team" ? "users" : "bot", "ico-sm") + " " + esc(runSum || (ex.execStatus === "completed" ? "已执行" : "待确认")) + "</span>";
        if (pr) h += '<span class="badge mono">' + icon("pr", "ico-sm") + " #" + pr.number + "</span>";
        h += "</span>";
        if (iss.status === "backlog") {
          h += '<button type="button" class="btn btn-xs btn-primary" data-action="open-launch-modal" data-issue-id="' + esc(iss.id) + '">' + icon("play", "ico-sm") + " 启动</button>";
        }
        h += "</div>";
      }
      h += "</div>";
    });
    h += "</div></section>";
  });
  return h + "</div></div>";
}

function renderIssuesList(list) {
  var isClosed = function (st) { return st === "completed" || st === "cancelled"; };
  var openList = list.filter(function (i) { return !isClosed(i.status); });
  var closedList = list.filter(function (i) { return isClosed(i.status); });
  var visible = state.issuesListBucket === "open" ? openList : closedList;

  var h = '<div class="issue-list-bar"><div class="row-gap">';
  h += '<button type="button" class="chip" data-action="set-issues-list-bucket" data-bucket="open" aria-pressed="' + (state.issuesListBucket === "open" ? "true" : "false") + '">开放中 (' + openList.length + ")</button>";
  h += '<button type="button" class="chip" data-action="set-issues-list-bucket" data-bucket="closed" aria-pressed="' + (state.issuesListBucket === "closed" ? "true" : "false") + '">已关闭 (' + closedList.length + ")</button>";
  h += '</div><span class="subtle">点击任意一行进入 Issue 详情</span></div>';

  h += '<div class="scroll-body"><div class="issue-list-wrap">';
  if (!visible.length) h += '<div class="card"><div class="card__body muted" style="text-align:center">当前分类暂无 Issue</div></div>';
  visible.forEach(function (iss) {
    var proj = getProject(iss.projectId);
    var ex = iss.linkedExecId ? getExecution(iss.linkedExecId) : null;
    var pr = iss.linkedPrId ? getPullRequest(iss.linkedPrId) : null;
    var excerpt = stripMdPreview(iss.body);
    h += '<div class="issue-list-row" data-action="open-issue" data-issue-id="' + esc(iss.id) + '" tabindex="0">';
    h += '<div class="row-between">';
    h += '<div class="row-gap" style="min-width:0;flex:1"><span class="lane-dot lane-dot--' + iss.status + '"></span>' + renderSourceIcon(iss) + '<span class="issue-key">' + esc(iss.displayKey) + '</span><strong class="truncate">' + esc(iss.title) + "</strong>";
    if (state.projectScope === "all") h += '<span class="row-gap subtle"><span class="proj-dot" style="background:' + esc(proj.color) + '"></span>' + esc(proj.name) + "</span>";
    h += "</div>";
    h += '<div class="row-gap" data-stop-card="1" style="flex-shrink:0">';
    if (pr) h += '<span class="badge mono">' + icon("pr", "ico-sm") + " #" + pr.number + "</span>";
    if (ex) h += '<span class="badge">' + icon(ex.kind === "team" ? "users" : "bot", "ico-sm") + " " + esc(ex.kind === "team" ? "小队" : "单 Agent") + "</span>";
    h += renderStatusBadge(iss.status) + '<span class="subtle">' + esc(iss.updatedAt) + "</span>";
    if (iss.status === "backlog") h += '<button type="button" class="btn btn-xs btn-primary" data-action="open-launch-modal" data-issue-id="' + esc(iss.id) + '">' + icon("play", "ico-sm") + " 启动</button>";
    h += "</div></div>";
    if (excerpt) h += '<div class="subtle truncate">' + esc(excerpt) + "</div>";
    if (iss.labels && iss.labels.length) h += renderIssueLabels(iss.labels);
    h += "</div>";
  });
  return h + "</div></div>";
}

function renderPullRequestsView() {
  var prs = getScopedPullRequests();
  var cur = prs.find(function (p) { return p.id === state.selectedPrId; }) || prs[0] || null;
  var h = '<header class="surface-header"><div class="row-gap">';
  h += '<button type="button" class="btn btn-sm" data-action="back-to-issues-board">' + icon("chevronLeft", "ico-sm") + " 返回 Issues</button>";
  h += '<strong style="font-size:14px">Pull Requests</strong><span class="tab-count">' + prs.length + "</span></div>";
  h += '<div class="sync-status"><span class="status-dot status-dot--ok"></span><span>' + esc(state.data.syncStatus.lastText) + '</span><button type="button" class="icon-tool-btn" data-action="sync-issues" title="刷新 PR">' + icon("refresh", "ico-sm") + "</button></div></header>";

  h += '<div class="scroll-body"><div class="content-inner">';
  if (!prs.length) {
    h += '<div class="card"><div class="card__body muted">当前项目暂无 Pull Request</div></div>';
  } else {
    h += '<div class="master-detail"><div class="master-col"><div class="master-list">';
    prs.forEach(function (pr) {
      var proj = getProject(pr.projectId);
      h += '<button type="button" class="skill-row" aria-current="' + (cur && cur.id === pr.id ? "true" : "false") + '" data-action="select-pr" data-pr-id="' + esc(pr.id) + '">';
      h += '<div class="row-between"><span class="mono" style="font-weight:650">#' + pr.number + "</span>" + renderStatusBadge(pr.state === "merged" ? "completed" : (pr.state === "draft" ? "backlog" : "review"), pr.state.toUpperCase()) + "</div>";
      h += '<div class="truncate" style="font-weight:600">' + esc(pr.title) + "</div>";
      h += '<div class="row-between subtle"><span>' + esc(proj.name) + ' · ' + esc(pr.branch) + "</span><span>" + esc(pr.updatedAt) + "</span></div>";
      h += "</button>";
    });
    h += '</div></div><div class="stack-md">';
    if (cur) {
      var li = cur.linkedIssueId ? getIssue(cur.linkedIssueId) : null;
      h += '<div class="card"><div class="card__head"><span>PR #' + cur.number + ' · ' + esc(cur.title) + "</span>";
      if (li) h += '<button type="button" class="btn btn-sm" data-action="open-issue" data-issue-id="' + esc(li.id) + '">关联 ' + esc(li.displayKey) + " →</button>";
      h += '</div><div class="card__body stack-sm">';
      h += '<div class="row-gap"><span class="badge mono">' + esc(cur.branch) + " → " + esc(cur.base) + '</span><span class="badge">' + esc(cur.checks) + '</span><span class="subtle">更新于 ' + esc(cur.updatedAt) + "</span></div>";
      h += '<div>' + esc(cur.summary) + "</div>";
      h += "</div></div>";
    }
    h += "</div></div>";
  }
  return h + "</div></div>";
}

/* ==================== Issue 详情页（无 Team 聊天室；正文 + 评论流 + 右卡片 + 执行跳转） ==================== */
function renderIssueDetailView() {
  var iss = getIssue(state.selectedIssueId) || state.data.issues[0];
  var proj = getProject(iss.projectId);
  var stages = getEnabledStages();
  var ex = iss.linkedExecId ? getExecution(iss.linkedExecId) : null;
  var pr = iss.linkedPrId ? getPullRequest(iss.linkedPrId) : null;

  var h = '<div class="detail-shell">';
  h += '<div class="detail-topbar"><div class="detail-topbar__left">';
  h += '<button type="button" class="btn btn-sm" data-action="back-to-board">' + icon("chevronLeft", "ico-sm") + " 返回</button>";
  h += renderSourceIcon(iss) + '<span class="issue-key">' + esc(iss.displayKey) + '</span><span class="detail-title truncate">' + esc(iss.title) + "</span>";
  h += renderStatusBadge(iss.status);
  h += '</div><div class="row-gap">';
  if (iss.status !== "cancelled" && iss.status !== "completed") {
    h += renderDropdown("move-status-" + iss.id, iss.status, stages.map(function (s) { return { value: s.key, label: "移至：" + s.title }; }), "", true);
  }
  if (iss.status === "backlog") {
    h += '<button type="button" class="btn btn-sm btn-primary" data-action="open-launch-modal" data-issue-id="' + esc(iss.id) + '">' + icon("play", "ico-sm") + " 启动</button>";
  } else if (ex) {
    h += '<button type="button" class="btn btn-sm btn-primary" data-action="open-issue-exec" data-issue-id="' + esc(iss.id) + '">' + icon(ex.kind === "team" ? "users" : "bot", "ico-sm") + " 打开执行页 →</button>";
  }
  h += '<button type="button" class="btn btn-sm" data-action="open-publish-modal" data-issue-id="' + esc(iss.id) + '">' + icon("upload", "ico-sm") + " 推送/关联</button>";
  if (state.data.boardStages.cancelled && iss.status !== "cancelled" && iss.status !== "completed") {
    h += '<button type="button" class="btn btn-sm btn-danger" data-action="cancel-issue" data-issue-id="' + esc(iss.id) + '">' + icon("ban", "ico-sm") + " 取消</button>";
  }
  h += "</div></div>";

  h += '<div class="scroll-body"><div class="two-col-detail"><div class="stack-md">';
  h += '<div class="card"><div class="card__body stack-sm">';
  if (iss.labels && iss.labels.length) h += renderIssueLabels(iss.labels);
  h += '<div class="md-preview" style="padding:0;min-height:0">' + renderMd(iss.body) + "</div>";
  h += "</div></div>";

  h += '<div class="card"><div class="card__head"><span>评论与动态 (' + (iss.comments ? iss.comments.length : 0) + ')</span><span class="subtle">按时间正序追加</span></div><div class="card__body stack-md">';
  if (!iss.comments || !iss.comments.length) {
    h += '<div class="subtle">暂无评论与动态记录</div>';
  } else {
    h += '<div class="comment-list">';
    iss.comments.forEach(function (c) {
      h += '<div class="comment-card ' + (c.kind === "progress" ? "comment-card--progress" : "") + '">';
      h += '<div class="row-between"><span class="row-gap"><strong>' + esc(c.author) + '</strong><span class="badge">' + esc(c.sourceLabel) + '</span></span><span class="subtle">' + esc(c.time) + "</span></div>";
      h += '<div class="muted">' + esc(c.body) + "</div></div>";
    });
    h += "</div>";
  }
  h += '<form class="room-composer__row" data-action="submit-issue-comment" data-issue-id="' + esc(iss.id) + '">';
  h += '<input class="input" name="comment" placeholder="追加评论…" /><button type="submit" class="btn btn-primary">' + icon("send", "ico-sm") + " 评论</button></form>";
  h += "</div></div></div>";

  h += '<aside class="stack-md">';
  h += '<div class="card"><div class="card__head"><span>执行状态</span>';
  if (ex) h += '<span class="badge">' + icon(ex.kind === "team" ? "users" : "bot", "ico-sm") + " " + (ex.kind === "team" ? "小队执行" : "单 Agent") + "</span>";
  h += '</div><div class="card__body stack-sm">';
  if (ex) {
    h += '<div class="row-between"><span class="subtle">状态</span>' + renderStatusBadge(ex.execStatus) + "</div>";
    if (ex.kind === "team") {
      var tm = getTeam(ex.teamId);
      h += '<div class="row-between"><span class="subtle">执行小队</span><span>' + esc(tm.name) + "</span></div>";
      var rs = getIssueRunSummary(iss);
      if (rs) h += '<div class="row-between"><span class="subtle">当前阶段</span><span class="badge badge--running">' + esc(rs) + "</span></div>";
    } else {
      var ag = getAgent(ex.agentId);
      h += '<div class="row-between"><span class="subtle">智能体</span><span>' + esc(ag.name) + ' · <span class="mono">' + esc(ex.model) + "</span></span></div>";
    }
    h += '<div class="row-between"><span class="subtle">Worktree</span><span class="mono subtle">' + esc(ex.worktree) + "</span></div>";
    h += '<button type="button" class="btn btn-primary" style="width:100%" data-action="open-issue-exec" data-issue-id="' + esc(iss.id) + '">前往执行页处理 ' + icon("arrowRight", "ico-sm") + "</button>";
  } else {
    h += '<div class="subtle">当前尚未启动 AI 执行任务。</div>';
    if (iss.status === "backlog" || iss.status === "planning") {
      h += '<button type="button" class="btn btn-primary" style="width:100%" data-action="open-launch-modal" data-issue-id="' + esc(iss.id) + '">' + icon("play", "ico-sm") + " 启动执行</button>";
    }
  }
  h += "</div></div>";

  h += '<div class="card"><div class="card__head"><span>项目与关联</span></div><div class="card__body stack-sm">';
  h += '<div class="row-between"><span class="subtle">所属项目</span><span class="row-gap"><span class="proj-dot" style="background:' + esc(proj.color) + '"></span>' + esc(proj.name) + "</span></div>";
  if (iss.links && iss.links.length) {
    iss.links.forEach(function (l) {
      h += '<div class="row-between" style="border:1px solid var(--color-border);border-radius:3px;padding:6px 8px"><span><strong>' + esc(l.key) + '</strong> <span class="subtle">(' + esc(l.role) + ")</span></span>";
      if (l.syncStatus === "read_only") h += '<button type="button" class="btn btn-xs btn-danger" data-action="fix-readonly-perm" data-issue-id="' + esc(iss.id) + '">只读 · 刷新</button>';
      else h += '<span class="badge badge--review">已同步</span>';
      h += "</div>";
    });
  } else {
    h += '<div class="subtle">仅本地追踪（尚未关联远端）</div>';
  }
  h += "</div></div>";

  if (pr) {
    h += '<div class="card"><div class="card__head"><span>关联 PR #' + pr.number + "</span>" + renderStatusBadge(pr.state === "merged" ? "completed" : "review", pr.state.toUpperCase()) + '</div><div class="card__body stack-sm">';
    h += '<div style="font-weight:600">' + esc(pr.title) + '</div><div class="subtle mono">' + esc(pr.branch) + " · " + esc(pr.checks) + "</div>";
    h += '<button type="button" class="btn btn-sm" data-action="open-prs-page" data-pr-id="' + esc(pr.id) + '">查看 PR 详情 →</button>';
    h += "</div></div>";
  }
  return h + "</aside></div></div></div>";
}

/* ==================== 执行页（原「会话」重构：T3 Code 双折叠面板 + 3 类图标 + 3 Tab） ==================== */
function renderExecCard(ex, isSelected) {
  var proj = getProject(ex.projectId);
  var iss = ex.issueId ? getIssue(ex.issueId) : null;
  var typeIco = ex.kind === "team" ? "users" : (ex.kind === "agent" ? "bot" : "message");
  var typeLabel = ex.kind === "team" ? "小队任务" : (ex.kind === "agent" ? "单 Agent" : "自由对话");
  var dotCls = ex.execStatus === "waiting_confirm" ? "exec-dot--confirm" : (ex.execStatus === "running" ? "exec-dot--running" : "exec-dot--done");

  var h = '<button type="button" class="exec-card" aria-current="' + (isSelected ? "true" : "false") + '" data-action="select-exec" data-exec-id="' + esc(ex.id) + '">';
  h += '<div class="row-between"><span class="row-gap"><span class="exec-type-ico exec-type-ico--' + ex.kind + '" title="' + typeLabel + '">' + icon(typeIco, "ico-sm") + '</span><span class="proj-dot" style="background:' + esc(proj.color) + '"></span><span class="subtle">' + esc(proj.name) + "</span></span>";
  h += '<span class="subtle">' + esc(ex.updated) + "</span></div>";
  h += '<div class="exec-card__title-row"><span class="exec-dot ' + dotCls + '"></span><span class="exec-card__title truncate">' + esc(ex.title) + "</span></div>";
  h += '<div class="exec-card__meta">';
  if (ex.kind === "team") {
    var tm = getTeam(ex.teamId);
    var rs = iss ? getIssueRunSummary(iss) : "";
    h += '<span class="subtle truncate">' + esc(ex.confirmReason || rs || tm.name) + "</span>";
  } else {
    var ag = getAgent(ex.agentId);
    h += '<span class="subtle truncate">' + esc(ex.confirmReason || (ag.name + " · " + ex.model)) + "</span>";
  }
  if (iss) h += '<span class="mono subtle">' + esc(iss.displayKey) + "</span>";
  h += "</div></button>";
  return h;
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
  if (n.sessionId) h += '<button type="button" class="btn btn-sm btn-ghost" data-action="drill-into-session" data-issue-id="' + esc(iss.id) + '" data-session-id="' + esc(n.sessionId) + '">查看节点会话 →</button>';
  return h + "</div>";
}

function renderTeamRoomStream(iss) {
  var run = getActiveRun(iss), h = '<div class="room-layout"><div class="room-stream">';
  iss.roomEvents.forEach(function (ev) {
    h += '<div class="room-msg ' + (ev.kind === "gate" ? "room-msg--gate" : "") + '"><div class="room-msg__head"><span class="room-msg__author">' + esc(ev.author) + ' <span class="subtle">' + esc(ev.time) + "</span></span>";
    if (ev.sessionId) h += '<button type="button" class="btn btn-xs" data-action="drill-into-session" data-issue-id="' + esc(iss.id) + '" data-session-id="' + esc(ev.sessionId) + '">查看会话</button>';
    h += '</div><div style="font-weight:600">' + esc(ev.title) + '</div><div class="muted">' + esc(ev.body) + "</div>";
    if (ev.nodeId && run) {
      var n = run.nodes.find(function (x) { return x.id === ev.nodeId; });
      if (n && n.status === "waiting_approval") h += renderGateActionBar(iss, n);
    }
    h += "</div>";
  });
  h += "</div>";
  if (iss.status !== "completed" && iss.status !== "cancelled") {
    h += '<div class="room-composer"><form class="room-composer__row" data-action="submit-directive" data-issue-id="' + esc(iss.id) + '"><input class="input" name="directive" value="' + esc(state.directiveDraft) + '" placeholder="@小队成员 发送协作指令…" /><button type="submit" class="btn btn-primary">' + icon("send", "ico-sm") + " 发送</button></form></div>";
  }
  return h + "</div>";
}

function renderSessionPane(sessionOrExec, extraBtns, isNodeDrill) {
  if (!sessionOrExec) return '<div class="card__body muted">暂无执行会话</div>';
  var ag = getAgent(sessionOrExec.agentId);
  var iss = sessionOrExec.issueId ? getIssue(sessionOrExec.issueId) : null;
  var run = iss ? getActiveRun(iss) : null;
  var node = (isNodeDrill && run && sessionOrExec.runNodeId) ? run.nodes.find(function (n) { return n.id === sessionOrExec.runNodeId; }) : null;
  var typeIco = sessionOrExec.kind === "chat" ? "message" : "bot";

  var h = '<div class="session-pane"><div class="session-pane__head"><div class="row-gap" style="min-width:0">' + (extraBtns || "");
  h += '<span class="exec-type-ico exec-type-ico--' + (sessionOrExec.kind || "agent") + '">' + icon(typeIco, "ico-sm") + "</span>";
  h += '<strong class="truncate">' + esc(sessionOrExec.title) + '</strong><span class="badge">' + esc(ag.name) + '</span><span class="badge mono">' + esc(sessionOrExec.model) + '</span><span class="badge mono">' + esc(sessionOrExec.worktree) + "</span></div>";
  h += '<div class="row-gap">';
  if (iss && !isNodeDrill) h += '<button type="button" class="btn btn-sm" data-action="open-issue" data-issue-id="' + esc(iss.id) + '">查看 Issue →</button>';
  if (sessionOrExec.kind === "chat") h += '<button type="button" class="btn btn-sm btn-primary" data-action="open-promote" data-session-id="' + esc(sessionOrExec.id) + '">转为工作流</button>';
  if (!isNodeDrill && sessionOrExec.execStatus !== "completed") h += '<button type="button" class="btn btn-sm" data-action="complete-exec" data-exec-id="' + esc(sessionOrExec.id) + '">' + icon("check", "ico-sm") + " 确认完成</button>";
  if (node && (node.status === "waiting_approval" || node.status === "running")) h += '<button type="button" class="btn btn-sm btn-primary" data-action="approve-gate" data-issue-id="' + esc(iss.id) + '" data-node-id="' + esc(node.id) + '">完成本阶段</button>';
  h += '<button type="button" class="btn btn-sm" data-action="toggle-session-mode" data-session-id="' + esc(sessionOrExec.id) + '">' + (sessionOrExec.displayMode === "tui" ? "结构化" : "TUI") + "</button></div></div>";

  if (!isNodeDrill && sessionOrExec.execStatus === "waiting_confirm") {
    h += '<div class="exec-confirm-bar"><span class="row-gap">' + renderStatusBadge("waiting_confirm") + '<span>' + esc(sessionOrExec.confirmReason) + "</span></span>";
    h += '<button type="button" class="btn btn-xs btn-primary" data-action="complete-exec" data-exec-id="' + esc(sessionOrExec.id) + '">' + icon("check", "ico-sm") + " 确认完成</button></div>";
  }
  if (sessionOrExec.displayMode === "tui") h += '<div class="tui-surface">' + esc((sessionOrExec.tuiLines || []).join("\n")) + "\n$ _</div>";
  else {
    h += '<div class="session-stream">';
    (sessionOrExec.messages || []).forEach(function (m) {
      h += '<div class="chat-bubble ' + (m.who === "user" ? "chat-bubble--user" : "") + '"><div class="subtle" style="font-weight:600;margin-bottom:2px">' + (m.who === "user" ? "你" : esc(ag.name)) + "</div><div>" + esc(m.text) + "</div></div>";
    });
    h += "</div>";
  }
  h += '<form class="session-input-bar" data-action="send-session-msg" data-session-id="' + esc(sessionOrExec.id) + '"><input class="input" name="msg" placeholder="发送消息…" /><button type="submit" class="btn btn-primary">' + icon("send", "ico-sm") + " 发送</button></form></div>";
  return h;
}

function renderExecutionsView() {
  var scoped = getScopedExecutions();
  var activeAll = scoped.filter(function (ex) { return ex.execStatus !== "completed"; });
  var waitingList = activeAll.filter(function (ex) { return ex.execStatus === "waiting_confirm"; });
  var runningList = activeAll.filter(function (ex) { return ex.execStatus === "running"; });
  var completedList = scoped.filter(function (ex) { return ex.execStatus === "completed"; });
  var activeShown = state.execActiveTab === "confirm" ? waitingList : (state.execActiveTab === "running" ? runningList : activeAll);

  var activeExpanded = state.execPanelFocus === "active";
  var completedExpanded = state.execPanelFocus === "completed";
  var curPool = completedExpanded ? completedList : activeShown;
  var cur = getExecution(state.selectedExecId);
  if (!cur || scoped.indexOf(cur) < 0) cur = curPool[0] || activeAll[0] || completedList[0] || null;

  var h = '<div class="sessions-shell"><aside class="exec-sidebar">';
  // 上半：活跃任务面板（全部 / 待确认 / 运行中）
  h += '<section class="exec-panel ' + (activeExpanded ? "exec-panel--expanded" : "exec-panel--collapsed") + '">';
  h += '<div class="exec-panel__head" data-action="focus-active-panel"><div class="exec-tabs">';
  [
    ["all", "全部", activeAll.length],
    ["confirm", "待确认", waitingList.length],
    ["running", "运行中", runningList.length]
  ].forEach(function (tab) {
    var sel = activeExpanded && state.execActiveTab === tab[0];
    h += '<button type="button" class="exec-tab" data-action="set-exec-tab" data-tab="' + tab[0] + '" aria-selected="' + (sel ? "true" : "false") + '">';
    h += '<span>' + tab[1] + '</span><span class="tab-count ' + (tab[0] === "confirm" && tab[2] > 0 ? "tab-count--danger" : "") + '">' + tab[2] + "</span></button>";
  });
  h += '</div><button type="button" class="icon-tool-btn" data-action="create-chat-exec" title="新建对话">' + icon("plus", "ico-sm") + "</button></div>";
  if (activeExpanded) {
    h += '<div class="exec-panel__list">';
    if (!activeShown.length) h += '<div class="subtle" style="padding:20px 10px;text-align:center">当前筛选下暂无活跃任务</div>';
    activeShown.forEach(function (ex) { h += renderExecCard(ex, cur && cur.id === ex.id); });
    h += "</div>";
  }
  h += "</section>";

  // 下半：已完成面板（T3 Code 风格底部停靠可切换面板）
  h += '<section class="exec-panel exec-panel--bottom ' + (completedExpanded ? "exec-panel--expanded" : "exec-panel--collapsed") + '">';
  h += '<button type="button" class="exec-panel__head exec-panel__head--bottom" data-action="toggle-completed-panel" aria-expanded="' + (completedExpanded ? "true" : "false") + '">';
  h += '<span class="row-gap">' + icon(completedExpanded ? "chevronDown" : "chevronRight", "ico-sm") + icon("checkCircle", "ico-sm") + '<strong>已完成</strong><span class="tab-count">' + completedList.length + '</span></span>';
  h += '<span class="subtle">' + (completedExpanded ? "收起" : "展开") + "</span></button>";
  if (completedExpanded) {
    h += '<div class="exec-panel__list">';
    if (!completedList.length) h += '<div class="subtle" style="padding:20px 10px;text-align:center">暂无已完成记录</div>';
    completedList.forEach(function (ex) { h += renderExecCard(ex, cur && cur.id === ex.id); });
    h += "</div>";
  }
  h += "</section></aside>";

  // 右侧主区域
  h += '<div class="main-pane">';
  if (!cur) {
    h += '<div class="scroll-body"><div class="card"><div class="card__body muted">请从左侧选择一个执行任务或发起新对话</div></div></div>';
  } else if (cur.kind === "team") {
    var rIss = getIssue(cur.issueId);
    if (state.drillSessionId) {
      var backBtn = '<button type="button" class="btn btn-sm" data-action="exit-drill">' + icon("chevronLeft", "ico-sm") + " 返回小队协作</button>";
      h += renderSessionPane(getNodeSession(state.drillSessionId), backBtn, true);
    } else if (rIss) {
      var tm2 = getTeam(cur.teamId);
      h += '<div class="detail-topbar"><div class="detail-topbar__left">';
      h += '<span class="exec-type-ico exec-type-ico--team">' + icon("users", "ico-sm") + '</span><span class="issue-key">' + esc(rIss.displayKey) + '</span><span class="detail-title truncate">' + esc(rIss.title) + "</span>";
      h += renderStatusBadge(cur.execStatus === "waiting_confirm" ? "waiting_confirm" : rIss.status) + '<span class="badge">' + esc(tm2.name) + "</span>";
      h += '</div><div class="row-gap">';
      h += '<button type="button" class="btn btn-sm" data-action="open-issue" data-issue-id="' + esc(rIss.id) + '">查看 Issue 详情 →</button>';
      h += "</div></div>" + renderRunStepper(rIss) + renderTeamRoomStream(rIss);
    }
  } else {
    h += renderSessionPane(cur, "", false);
  }
  return h + "</div></div>";
}
