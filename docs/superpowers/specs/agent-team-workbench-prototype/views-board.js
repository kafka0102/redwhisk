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

function renderAgentLogo(agentId, sizeCls) {
  var ag = getAgent(agentId);
  var svg = AGENT_BRAND_SVGS[ag && ag.type] || "";
  if (svg) {
    return '<span class="agent-brand-ico ' + (sizeCls || "") + '" title="' + esc(ag.name) + '">' + svg + "</span>";
  }
  return '<span class="agent-mini-ico" title="' + esc(ag.name) + '">' + esc(ag.abbr || "AG") + "</span>";
}

function renderAgentMiniLogo(agentId) {
  return renderAgentLogo(agentId, "");
}

function renderUnifiedComposer(opts) {
  var key = opts.composerKey;
  var draft = (opts.mode === "team" ? state.directiveDraft : (state.composerDrafts[key] || ""));
  var attachments = state.composerAttachments[key] || [];
  var ag = getAgent(opts.agentId || "ag-claude");
  var model = opts.model || (ag.models && ag.models[0]) || "";
  var effort = opts.effort || "high";
  var effortMeta = getEffortMeta(effort);
  var streamingEv = opts.streamingEv || null;
  var isSending = !!opts.isSending || !!streamingEv;
  var usagePct = opts.usagePct != null ? opts.usagePct : 32;

  var modelDdId = "composer-model-" + key;
  var modelDdOpen = state.openDropdownId === modelDdId;
  var effortDdId = "composer-effort-" + key;
  var effortDdOpen = state.openDropdownId === effortDdId;

  var h = '<form class="rw-composer" data-action="submit-unified-composer" data-composer-key="' + esc(key) + '" data-composer-mode="' + esc(opts.mode) + '" data-issue-id="' + esc(opts.issueId || "") + '" data-session-id="' + esc(opts.sessionId || "") + '" data-exec-id="' + esc(opts.execId || "") + '">';
  if (streamingEv) {
    h += '<div class="composer-steer-bar"><span class="tf-steer-tag">' + icon("cornerDownRight", "ico-xs") + " 插话给 " + esc(streamingEv.author) + '</span><span class="subtle">发送后将在当前成员下一步思考/工具返回后自动读取</span></div>';
  }
  if (attachments.length) {
    h += '<div class="rw-composer__chips">';
    attachments.forEach(function (att, idx) {
      h += '<span class="rw-composer__chip">' + icon("fileText", "ico-xs") + '<span class="truncate">' + esc(att.name) + '</span><button type="button" class="rw-composer__chip-x" data-action="composer-remove-attachment" data-composer-key="' + esc(key) + '" data-idx="' + idx + '" title="移除附件">' + icon("x", "ico-xs") + "</button></span>";
    });
    h += "</div>";
  }
  h += '<textarea class="rw-composer__textarea" rows="2" name="composerText" data-action="composer-input" data-composer-key="' + esc(key) + '" data-composer-mode="' + esc(opts.mode) + '" placeholder="' + esc(opts.placeholder || "输入消息，或使用 @ 引用上下文…") + '">' + esc(draft) + "</textarea>";

  h += '<div class="rw-composer__controls"><div class="rw-composer__tools">';
  // + 号附件按钮（替代原回形针图标）
  h += '<button type="button" class="rw-composer__plus" data-action="composer-add-attachment" data-composer-key="' + esc(key) + '" title="添加附件（图片或文件）">' + icon("plus", "ico-sm") + "</button>";

  // Agent + 模型切换选择器（附真实 Agent 品牌 SVG 图标）
  h += '<div class="dd-wrap" data-dd-root="' + esc(modelDdId) + '">';
  h += '<button type="button" class="rw-composer__pill" data-action="toggle-dd" data-dd-id="' + esc(modelDdId) + '" aria-expanded="' + (modelDdOpen ? "true" : "false") + '" title="切换智能体与模型">';
  h += renderAgentLogo(ag.id, "agent-brand-ico--sm") + '<span class="truncate">' + esc(model || ag.name) + "</span>" + icon("chevronDown", "ico-xs");
  h += "</button>";
  if (modelDdOpen) {
    h += '<div class="dd-menu" style="min-width:250px">';
    state.data.agents.filter(function (a) { return a.enabled; }).forEach(function (aOpt) {
      h += '<div class="dd-group-title">' + renderAgentLogo(aOpt.id, "agent-brand-ico--sm") + "<span>" + esc(aOpt.name) + "</span></div>";
      (aOpt.models || []).forEach(function (mOpt) {
        var sel = (aOpt.id === ag.id && mOpt === model);
        h += '<button type="button" class="dd-item" data-action="pick-dd" data-dd-id="' + esc(modelDdId) + '" data-value="' + esc(aOpt.id + "::" + mOpt) + '" aria-selected="' + (sel ? "true" : "false") + '"><span class="mono truncate">' + esc(mOpt) + '</span>' + (sel ? icon("check", "ico-xs") : "") + "</button>";
      });
    });
    h += "</div>";
  }
  h += "</div>";

  // 推理等级（Effort）带阶梯图标选择器
  h += '<div class="dd-wrap" data-dd-root="' + esc(effortDdId) + '">';
  h += '<button type="button" class="rw-composer__pill" data-action="toggle-dd" data-dd-id="' + esc(effortDdId) + '" aria-expanded="' + (effortDdOpen ? "true" : "false") + '" title="切换推理等级">';
  h += renderEffortIcon(effort) + "<span>" + esc(effortMeta.label) + "</span>" + icon("chevronDown", "ico-xs");
  h += "</button>";
  if (effortDdOpen) {
    h += '<div class="dd-menu" style="min-width:190px">';
    EFFORT_LEVELS.forEach(function (ef) {
      var selE = ef.value === effort;
      h += '<button type="button" class="dd-item" data-action="pick-dd" data-dd-id="' + esc(effortDdId) + '" data-value="' + esc(ef.value) + '" aria-selected="' + (selE ? "true" : "false") + '">';
      h += '<span class="row-gap">' + renderEffortIcon(ef.value) + '<span>' + esc(ef.label) + '</span></span><span class="dd-item__sub">' + esc(ef.desc) + "</span></button>";
    });
    h += "</div>";
  }
  h += "</div>";
  h += "</div>";

  // 右侧：上下文用量指示 + 停止/发送按钮
  h += '<div class="rw-composer__actions">';
  h += '<span class="rw-composer__meter" title="当前上下文窗口用量"><span class="rw-composer__meter-ring" style="--meter-pct:' + usagePct + '%"></span><span>' + usagePct + "%</span></span>";
  if (isSending) {
    var stopAct = streamingEv ? ('data-action="stop-streaming-event" data-issue-id="' + esc(opts.issueId || "") + '" data-event-id="' + esc(streamingEv.id) + '"') : 'data-action="noop-stop"';
    h += '<button type="button" class="rw-composer__stop" ' + stopAct + ' title="停止当前输出">' + icon("square", "ico-xs") + "</button>";
  }
  h += '<button type="submit" class="rw-composer__send" title="' + esc(streamingEv ? "发送插话" : "发送消息") + '">' + icon("sendUp", "ico-sm") + "</button>";
  h += "</div></div></form>";
  return h;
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

function renderCommentAvatar(c) {
  var author = String((c && c.author) || "R");
  if (author === "RedWhisk" || author === "工作流引擎") {
    return '<div class="comment-avatar comment-avatar--system" title="' + esc(author) + '">' + icon(author === "工作流引擎" ? "workflow" : "kanban", "ico-xs") + "</div>";
  }
  for (var i = 0; i < state.data.teams.length; i++) {
    var mb = state.data.teams[i].members.find(function (m) { return m.name === author; });
    if (mb) {
      return '<div class="comment-avatar comment-avatar--agent" style="--ca-bg:' + esc(mb.avatarColor || "#4b5563") + '" title="' + esc(author) + '">' + esc(mb.abbr || author.slice(0, 1)) + "</div>";
    }
  }
  var agHit = state.data.agents.find(function (a) { return a.name === author; });
  if (agHit) {
    return '<div class="comment-avatar comment-avatar--agent" style="--ca-bg:#0f766e" title="' + esc(author) + '">' + esc(agHit.abbr || author.slice(0, 2)) + "</div>";
  }
  var ch = author.slice(0, 1).toUpperCase();
  return '<div class="comment-avatar comment-avatar--user" title="' + esc(author) + '">' + esc(ch) + "</div>";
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
  if (state.prViewMode === "detail") {
    var cur = prs.find(function (p) { return p.id === state.selectedPrId; }) || getPullRequest(state.selectedPrId) || prs[0] || null;
    var hDet = '<div class="detail-shell">';
    hDet += '<div class="detail-topbar"><div class="detail-topbar__left">';
    hDet += '<button type="button" class="btn btn-sm" data-action="back-to-pr-list">' + icon("chevronLeft", "ico-sm") + " 返回</button>";
    if (cur) {
      hDet += '<span class="issue-key">PR #' + cur.number + '</span><span class="detail-title truncate">' + esc(cur.title) + "</span>";
      hDet += renderStatusBadge(cur.state === "merged" ? "completed" : (cur.state === "draft" ? "backlog" : "review"), cur.state.toUpperCase());
    }
    hDet += "</div></div>";
    hDet += '<div class="scroll-body">';
    if (!cur) {
      hDet += '<div class="card"><div class="card__body muted">未找到 Pull Request 详情</div></div>';
    } else {
      var projDet = getProject(cur.projectId);
      var li = cur.linkedIssueId ? getIssue(cur.linkedIssueId) : null;
      hDet += '<div class="two-col-detail"><div class="stack-md">';
      hDet += '<div class="card"><div class="card__head"><span>变更摘要与检查状态</span><span class="badge">' + esc(cur.checks) + '</span></div><div class="card__body stack-sm">';
      hDet += '<div class="row-gap"><span class="badge mono">' + esc(cur.branch) + " → " + esc(cur.base) + '</span><span class="subtle">更新于 ' + esc(cur.updatedAt) + "</span></div>";
      hDet += '<div class="md-preview" style="padding:0;min-height:0">' + renderMd(cur.summary) + "</div></div></div>";
      hDet += '</div><aside class="stack-md">';
      hDet += '<div class="card"><div class="card__head"><span>PR 信息</span></div><div class="card__body stack-sm">';
      hDet += '<div class="row-between"><span class="subtle">所属项目</span><span class="row-gap"><span class="proj-dot" style="background:' + esc(projDet.color) + '"></span>' + esc(projDet.name) + "</span></div>";
      hDet += '<div class="row-between"><span class="subtle">来源</span><span class="mono">' + esc(cur.provider.toUpperCase()) + "</span></div>";
      hDet += '<div class="row-between"><span class="subtle">合并分支</span><span class="mono subtle">' + esc(cur.branch) + "</span></div>";
      if (li) {
        hDet += '<div class="divider"></div><div class="row-between"><span class="subtle">关联 Issue</span><span class="issue-key">' + esc(li.displayKey) + "</span></div>";
        hDet += '<button type="button" class="btn btn-primary" style="width:100%" data-action="open-issue" data-issue-id="' + esc(li.id) + '">打开 ' + esc(li.displayKey) + " →</button>";
      }
      hDet += "</div></div></aside></div>";
    }
    return hDet + "</div></div>";
  }

  var h = '<header class="surface-header"><div class="row-gap">';
  h += '<button type="button" class="btn btn-sm" data-action="back-to-issues-board">' + icon("chevronLeft", "ico-sm") + " 返回</button>";
  h += '<strong style="font-size:14px">Pull Requests</strong><span class="tab-count">' + prs.length + "</span></div>";
  h += '<div class="sync-status"><span class="status-dot status-dot--ok"></span><span>' + esc(state.data.syncStatus.lastText) + '</span><button type="button" class="icon-tool-btn" data-action="sync-issues" title="刷新 PR">' + icon("refresh", "ico-sm") + "</button></div></header>";

  h += '<div class="scroll-body"><div class="issue-list-wrap">';
  if (!prs.length) {
    h += '<div class="card"><div class="card__body muted" style="text-align:center">当前项目暂无 Pull Request</div></div>';
  } else {
    prs.forEach(function (pr) {
      var proj = getProject(pr.projectId);
      var liRow = pr.linkedIssueId ? getIssue(pr.linkedIssueId) : null;
      h += '<div class="issue-list-row" data-action="open-pr-detail" data-pr-id="' + esc(pr.id) + '" tabindex="0">';
      h += '<div class="row-between">';
      h += '<div class="row-gap" style="min-width:0;flex:1"><span class="mono" style="font-weight:650">#' + pr.number + '</span><strong class="truncate">' + esc(pr.title) + "</strong>";
      if (state.projectScope === "all") h += '<span class="row-gap subtle"><span class="proj-dot" style="background:' + esc(proj.color) + '"></span>' + esc(proj.name) + "</span>";
      h += "</div>";
      h += '<div class="row-gap" style="flex-shrink:0">';
      if (liRow) h += '<span class="badge mono">' + esc(liRow.displayKey) + "</span>";
      h += '<span class="badge mono">' + esc(pr.branch) + " → " + esc(pr.base) + "</span>";
      h += '<span class="badge">' + esc(pr.checks) + "</span>";
      h += renderStatusBadge(pr.state === "merged" ? "completed" : (pr.state === "draft" ? "backlog" : "review"), pr.state.toUpperCase());
      h += '<span class="subtle">' + esc(pr.updatedAt) + "</span></div></div>";
      if (pr.summary) h += '<div class="subtle truncate">' + esc(pr.summary) + "</div>";
      h += "</div>";
    });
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
  h += renderDropdown("move-status-" + iss.id, iss.status, stages.map(function (s) { return { value: s.key, label: s.title }; }), "", true);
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
      h += '<div class="comment-card__aside">' + renderCommentAvatar(c) + '</div>';
      h += '<div class="comment-card__main">';
      h += '<div class="row-between"><span class="row-gap"><strong>' + esc(c.author) + '</strong><span class="badge">' + esc(c.sourceLabel) + '</span></span><span class="subtle">' + esc(c.time) + "</span></div>";
      h += '<div class="comment-card__body muted">' + renderMd(c.body) + "</div></div></div>";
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
      h += '<div class="row-between"><span class="subtle">智能体</span><span>' + esc(ag.name) + "</span></div>";
      if (ex.skillId) {
        var exSk = getSkill(ex.skillId);
        if (exSk) h += '<div class="row-between"><span class="subtle">执行技能</span><span class="badge">' + esc(exSk.name) + "</span></div>";
      }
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

  h += '<div class="card"><div class="card__head"><span>项目与关联</span><button type="button" class="btn btn-xs" data-action="open-publish-modal" data-issue-id="' + esc(iss.id) + '">' + icon("plus", "ico-xs") + ' 关联远端</button></div><div class="card__body stack-sm">';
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

/* ==================== 执行页（左侧 3 行卡片 + 中间标题行与多 Tab + 右侧抽屉与固定窄图标列） ==================== */
function renderExecCard(ex, isSelected) {
  var proj = getProject(ex.projectId);
  var iss = ex.issueId ? getIssue(ex.issueId) : null;
  var run = iss ? getActiveRun(iss) : null;
  var typeIco = ex.kind === "team" ? "users" : (ex.kind === "agent" ? "bot" : "message");
  var typeLabel = ex.kind === "team" ? "小队执行" : (ex.kind === "agent" ? "单 Agent" : "自由对话");
  var typeCls = ex.kind === "team" ? "exec-kind-ico--team" : (ex.kind === "agent" ? "exec-kind-ico--agent" : "exec-kind-ico--chat");
  var dotCls = ex.execStatus === "waiting_confirm" ? "exec-dot--confirm" : (ex.execStatus === "running" ? "exec-dot--running" : "exec-dot--done");
  var cardCls = "exec-item" + (ex.needsAttention ? " exec-item--attention" : "");

  var curAgentId = ex.agentId || "ag-claude";
  if (ex.kind === "team" && run && run.nodes && run.nodes.length) {
    var activeNd = run.nodes.find(function (n) { return n.status === "waiting_approval" || n.status === "running"; });
    if (!activeNd) {
      for (var ni = run.nodes.length - 1; ni >= 0; ni--) {
        if (run.nodes[ni].agentId) { activeNd = run.nodes[ni]; break; }
      }
    }
    if (activeNd && activeNd.agentId) curAgentId = activeNd.agentId;
  }
  var hasWorktree = ex.worktree && ex.worktree !== "main";

  var h = '<button type="button" class="' + cardCls + '" aria-current="' + (isSelected ? "true" : "false") + '" data-action="select-exec" data-exec-id="' + esc(ex.id) + '">';
  // 第 1 行：去点，最左展示任务类型彩色图标 + 项目名 | 右侧仅时间
  h += '<div class="exec-item__row1">';
  h += '<span class="exec-kind-ico ' + typeCls + '" title="' + typeLabel + '">' + icon(typeIco, "ico-xs") + "</span>";
  h += '<span class="exec-item__proj truncate">' + esc(proj.name) + "</span>";
  h += '<span class="exec-item__time">' + esc(ex.updated) + "</span>";
  h += "</div>";
  // 第 2 行：状态点 + 纯实际标题
  h += '<div class="exec-item__row2"><span class="exec-dot-slot"><span class="exec-dot ' + dotCls + '"></span></span>';
  h += '<span class="exec-item__title truncate">' + esc(ex.title) + "</span></div>";
  // 第 3 行：当前 Agent 真实图标 + (小队: 阶段 · 短 worktree | 单Agent/对话: worktree) | 右侧只展示 #ID
  h += '<div class="exec-item__row3"><span class="exec-item__left-meta">';
  h += renderAgentLogo(curAgentId);
  if (ex.kind === "team") {
    h += '<span class="exec-item__stage truncate">' + esc(getExecStageLabel(ex)) + "</span>";
    if (hasWorktree) {
      h += '<span class="exec-item__sep">·</span><span class="exec-item__wt truncate" title="' + esc(ex.worktree) + '">' + icon("git", "ico-xs") + "<span>" + esc(ex.worktree) + "</span></span>";
    }
  } else if (hasWorktree) {
    h += '<span class="exec-item__wt truncate" title="' + esc(ex.worktree) + '">' + icon("git", "ico-xs") + "<span>" + esc(ex.worktree) + "</span></span>";
  }
  h += "</span>";
  if (iss) h += '<span class="exec-item__issue-id">#' + esc(iss.localNumber) + "</span>";
  h += "</div></button>";
  return h;
}

function renderRunStepper(iss) {
  var run = getActiveRun(iss);
  if (!run) return "";
  var h = '<div class="stepper-strip"><div class="stepper-strip__nodes">';
  run.nodes.forEach(function (n, idx) {
    if (idx > 0) h += '<span class="step-arrow">→</span>';
    var cls = "step-pill" + (n.status === "waiting_approval" ? " step-pill--wait" : "") + ((n.status === "skipped" || n.status === "stale") ? " step-pill--skip" : "");
    h += '<button type="button" class="' + cls + '" data-action="open-member-tab" data-issue-id="' + esc(iss.id) + '" data-node-id="' + esc(n.id) + '" title="在 Tab 中查看实时会话">';
    h += '<span class="exec-dot ' + (n.status === "waiting_approval" ? "exec-dot--confirm" : (n.status === "running" ? "exec-dot--running" : "exec-dot--done")) + '"></span>';
    h += "<span>" + esc(n.name) + "</span></button>";
  });
  h += '</div><button type="button" class="btn btn-xs" data-action="start-stream-demo" title="从头演示：流式输出 → 运行中插话已读取 → 阶段完成自动重排折叠为结论">' + icon("play", "ico-xs") + " 演示流式重排</button></div>";
  return h;
}

function renderGateActionBar(iss, n) {
  var h = '<div class="row-gap" style="margin-top:8px"><button type="button" class="btn btn-sm btn-primary" data-action="approve-gate" data-issue-id="' + esc(iss.id) + '" data-node-id="' + esc(n.id) + '">' + icon("check", "ico-sm") + " 批准继续</button>";
  h += '<button type="button" class="btn btn-sm btn-danger" data-action="open-rerun-modal" data-issue-id="' + esc(iss.id) + '" data-node-id="' + esc(n.id) + '">退回上游</button>';
  if (n.sessionId) h += '<button type="button" class="btn btn-sm btn-ghost" data-action="open-member-tab" data-issue-id="' + esc(iss.id) + '" data-node-id="' + esc(n.id) + '">在 Tab 打开会话 →</button>';
  return h + "</div>";
}

function renderMemberAvatar(iss, ev) {
  var mb = getTeamMemberById(iss.teamId, ev.memberId);
  var abbr = (mb && mb.abbr) || String(ev.author || "A").slice(0, 1);
  var bg = (mb && mb.avatarColor) || "#4b5563";
  var dotCls = ev.phase === "streaming" ? "tf-avatar__dot--live" : (ev.phase === "gate" ? "tf-avatar__dot--gate" : "tf-avatar__dot--done");
  return '<div class="tf-avatar" style="--tf-avatar-bg:' + esc(bg) + '" title="' + esc(ev.author || "") + '"><span>' + esc(abbr) + '</span><span class="tf-avatar__dot ' + dotCls + '"></span></div>';
}

function renderUserAvatar(author) {
  var ch = String(author || "你").slice(0, 1).toUpperCase();
  return '<div class="tf-avatar tf-avatar--user" title="' + esc(author || "你") + '"><span>' + esc(ch) + "</span></div>";
}

function renderTraceStepsList(steps) {
  if (!steps || !steps.length) return "";
  var h = '<div class="tf-steps">';
  steps.forEach(function (st) {
    var icoName = st.kind === "thinking" ? "info" : (st.kind === "steer" ? "cornerDownRight" : (st.kind === "output" ? "message" : "terminal"));
    h += '<div class="tf-step tf-step--' + esc(st.kind || "tool") + '">';
    h += '<span class="tf-step__ico">' + icon(icoName, "ico-xs") + "</span>";
    h += '<div class="tf-step__content"><span class="tf-step__label">' + esc(st.label) + "</span>";
    if (st.detail) h += '<div class="tf-step__detail">' + esc(st.detail) + "</div>";
    h += "</div>";
    if (st.time) h += '<span class="tf-step__time">' + esc(st.time) + "</span>";
    h += "</div>";
  });
  return h + "</div>";
}

function renderArtifactChips(execId, artifacts) {
  if (!artifacts || !artifacts.length) return "";
  var h = '<div class="tf-artifacts">';
  artifacts.forEach(function (art) {
    if (art.kind === "pr") {
      h += '<button type="button" class="tf-artifact-chip" data-action="open-prs-page" data-pr-id="' + esc(art.targetId) + '">' + icon("pr", "ico-xs") + '<span>' + esc(art.label) + '</span><span class="subtle">' + esc(art.meta || "") + "</span></button>";
    } else if (art.kind === "diff") {
      h += '<button type="button" class="tf-artifact-chip" data-action="open-diff-tab" data-exec-id="' + esc(execId || "") + '" data-path="' + esc(art.targetId) + '">' + icon("git", "ico-xs") + '<span>' + esc(art.label) + '</span><span class="subtle">' + esc(art.meta || "") + "</span></button>";
    } else {
      h += '<button type="button" class="tf-artifact-chip" data-action="open-file-tab" data-exec-id="' + esc(execId || "") + '" data-path="' + esc(art.targetId) + '">' + icon("fileCode", "ico-xs") + '<span>' + esc(art.label) + '</span><span class="subtle">' + esc(art.meta || "") + "</span></button>";
    }
  });
  return h + "</div>";
}

function renderTeamRoomStream(iss) {
  var run = getActiveRun(iss);
  var streamingEv = getStreamingRoomEvent(iss);
  var h = '<div class="room-layout"><div class="room-stream team-feed">';

  (iss.roomEvents || []).forEach(function (ev) {
    // 1) 极简 1 行确定性引擎交接分隔条
    if (ev.kind === "engine") {
      h += '<div class="tf-engine-row"><span class="tf-engine-row__line"></span><span class="tf-engine-row__text">' + esc(ev.title || ev.body || "") + (ev.time ? " · " + esc(ev.time) : "") + '</span><span class="tf-engine-row__line"></span></div>';
      return;
    }

    // 2) 用户发言 / 运行中插话（Multica 风格：↳ 插话给 <成员> + ✓ 已读取回执）
    if (ev.kind === "user") {
      h += '<article class="tf-row tf-row--user">';
      h += '<div class="tf-row__aside">' + renderUserAvatar(ev.author) + "</div>";
      h += '<div class="tf-row__main">';
      h += '<div class="tf-head"><div class="tf-head__left"><strong class="tf-author">' + esc(ev.author || "你") + '</strong><span class="tf-time">' + esc(ev.time || "刚刚") + "</span>";
      if (ev.steerTo) {
        h += '<span class="tf-steer-tag">' + icon("cornerDownRight", "ico-xs") + " 插话给 " + esc(ev.steerTo) + "</span>";
      }
      h += "</div></div>";
      h += '<div class="tf-user-body">' + renderMd(ev.body || "") + "</div>";
      if (ev.receiptText) {
        var rCls = ev.receiptStatus === "delivered" ? "tf-receipt--delivered" : "tf-receipt--delivering";
        h += '<div class="tf-receipt ' + rCls + '">' + icon(ev.receiptStatus === "delivered" ? "check" : "clock", "ico-xs") + "<span>" + esc(ev.receiptText) + "</span></div>";
      }
      h += "</div></article>";
      return;
    }

    // 3) Agent 小队成员消息槽位（running 流式输出态 / settled & gate 完成重排折叠态）
    var isStreaming = ev.phase === "streaming";
    var steps = ev.steps || [];
    var rowCls = "tf-row tf-row--agent" + (isStreaming ? " tf-row--streaming" : "") + (ev.phase === "gate" ? " tf-row--gate" : "") + (ev.justSettled ? " tf-row--just-settled" : "");
    h += '<article class="' + rowCls + '" data-room-event-id="' + esc(ev.id) + '">';
    h += '<div class="tf-row__aside">' + renderMemberAvatar(iss, ev) + "</div>";
    h += '<div class="tf-row__main">';

    // 头部：成员名称 + 阶段/状态 + 时间 + 右侧操作（完成重排 / 📄 完整会话 Tab / 停止）
    h += '<div class="tf-head"><div class="tf-head__left">';
    h += '<strong class="tf-author">' + esc(ev.author || "Agent") + "</strong>";
    if (ev.stageLabel && ev.stageLabel !== ev.author) h += '<span class="badge">' + esc(ev.stageLabel) + "</span>";
    if (isStreaming) {
      h += '<span class="tf-live-pill"><span class="tf-live-pill__dot"></span>正在输出 · ' + esc(ev.elapsed || "0m 01s") + "</span>";
    } else {
      h += '<span class="tf-time">' + esc(ev.time || "") + "</span>";
      if (ev.phase === "gate") h += '<span class="badge badge--danger">待人工确认</span>';
    }
    h += '</div><div class="tf-head__actions">';
    if (isStreaming) {
      h += '<button type="button" class="btn btn-xs" data-action="settle-streaming-now" data-issue-id="' + esc(iss.id) + '" data-event-id="' + esc(ev.id) + '" title="模拟当前阶段执行完毕，观察自动折叠过程并重排为结论">' + icon("check", "ico-xs") + " 完成并重排</button>";
    }
    if (ev.sessionId) {
      h += '<button type="button" class="tf-log-btn" data-action="open-member-tab-by-session" data-issue-id="' + esc(iss.id) + '" data-session-id="' + esc(ev.sessionId) + '" title="在 Tab 中查看完整实时/历史会话">' + icon("scrollText", "ico-sm") + "</button>";
    }
    if (isStreaming) {
      h += '<button type="button" class="tf-log-btn" data-action="stop-streaming-event" data-issue-id="' + esc(iss.id) + '" data-event-id="' + esc(ev.id) + '" title="停止输出">' + icon("square", "ico-xs") + "</button>";
    }
    h += "</div></div>";

    if (isStreaming) {
      // LoopForge 实时展开风格 + Multica 实时流摘要
      h += '<div class="tf-live-trace">';
      h += '<div class="tf-live-trace__head"><span>' + icon("terminal", "ico-xs") + ' 正在处理 ' + esc(ev.elapsed || "0m 01s") + '</span><span class="subtle truncate">' + esc(ev.liveStatus || "流式接收 JSON 事件中…") + "</span></div>";
      h += '<div class="tf-fold-line"></div>';
      h += renderTraceStepsList(steps);
      if (ev.streamDraft) {
        h += '<div class="tf-stream-draft">' + renderMd(ev.streamDraft) + '<span class="tf-cursor" aria-hidden="true"></span></div>';
      }
      h += "</div>";
    } else {
      // 阶段完成原地重排：LoopForge 1 行可展开折叠条 + 下方只留干净结论与产物快捷卡
      var isExp = !!state.expandedTraces[ev.id];
      var stepCountText = steps.length ? (" · " + steps.length + " 步") : "";
      h += '<div class="tf-settled-trace">';
      h += '<button type="button" class="tf-fold-bar" data-action="toggle-trace-fold" data-event-id="' + esc(ev.id) + '" aria-expanded="' + (isExp ? "true" : "false") + '">';
      h += '<span class="tf-fold-bar__summary"><strong>已完成</strong> · 已处理 ' + esc(ev.elapsed || "1m") + esc(stepCountText) + "</span>";
      h += icon(isExp ? "chevronDown" : "chevronRight", "ico-xs");
      h += '<span class="tf-fold-line"></span></button>';
      if (isExp) {
        h += '<div class="tf-folded-body">' + (steps.length ? renderTraceStepsList(steps) : '<div class="subtle">无详细步骤记录</div>') + "</div>";
      }
      h += "</div>";

      var bodyText = ev.conclusion || ev.body || "";
      if (bodyText) h += '<div class="tf-conclusion">' + renderMd(bodyText) + "</div>";
      h += renderArtifactChips(iss.linkedExecId, ev.artifacts);

      if (ev.nodeId && run) {
        var n = run.nodes.find(function (x) { return x.id === ev.nodeId; });
        if (n && n.status === "waiting_approval") h += renderGateActionBar(iss, n);
      }
    }
    h += "</div></article>";
  });

  h += "</div>";
  if (iss.status !== "completed" && iss.status !== "cancelled") {
    var teamEx = iss.linkedExecId ? getExecution(iss.linkedExecId) : null;
    var activeNodeAgId = (streamingEv && streamingEv.agentId) || (run && run.nodes[0] && run.nodes[0].agentId) || "ag-claude";
    var activeNodeObj = (streamingEv && run) ? run.nodes.find(function (n) { return n.id === streamingEv.nodeId; }) : null;
    h += renderUnifiedComposer({
      composerKey: "team-" + iss.id,
      mode: "team",
      issueId: iss.id,
      execId: (teamEx && teamEx.id) || state.selectedExecId,
      agentId: activeNodeAgId,
      model: (activeNodeObj && activeNodeObj.model) || (getAgent(activeNodeAgId).models && getAgent(activeNodeAgId).models[0]) || "",
      effort: (teamEx && teamEx.effort) || "high",
      usagePct: (teamEx && teamEx.contextUsagePct) || 42,
      streamingEv: streamingEv,
      placeholder: streamingEv ? ("向 " + streamingEv.author + " 插话纠偏（下一轮立即读取）…") : "回复当前结论，或 @小队成员 发送协作指令…"
    });
  }
  return h + "</div>";
}

function renderExecActionSplitMenu(ex, iss, activeTab) {
  var run = iss ? getActiveRun(iss) : null;
  var waitNode = (ex.kind === "team" && run) ? run.nodes.find(function (n) { return n.status === "waiting_approval"; }) : null;
  var mainBtn = null;
  var menuItems = [];

  if (ex.execStatus !== "completed") {
    if (ex.kind === "team") {
      if (waitNode) {
        mainBtn = { label: "批准继续", action: "approve-cur-gate" };
      } else if (iss && iss.status === "running") {
        mainBtn = { label: "移至待验收", action: "move-review" };
      } else {
        mainBtn = { label: "标记完成", action: "mark-complete" };
      }
      if (waitNode) menuItems.push({ kind: "rerun", label: "退回上游…" });
      if (iss && iss.status === "running" && waitNode) menuItems.push({ kind: "move-review", label: "直接移至待验收" });
      menuItems.push({ kind: "mark-complete", label: "标记已完成" });
      if (iss) menuItems.push({ kind: "view-issue", label: "查看 Issue 详情" });
    } else if (ex.kind === "agent") {
      if (iss && iss.status === "running") {
        mainBtn = { label: "移至待验收", action: "move-review" };
      } else {
        mainBtn = { label: "标记完成", action: "mark-complete" };
      }
      menuItems.push({ kind: "promote", label: "升级为小队工作流…" });
      menuItems.push({ kind: "toggle-tui", label: ex.displayMode === "tui" ? "切回结构化输出" : "切换至 TUI 视图" });
      if (iss) menuItems.push({ kind: "view-issue", label: "查看 Issue 详情" });
      if (iss && iss.status !== "backlog") menuItems.push({ kind: "return-backlog", label: "退回待办" });
    } else {
      mainBtn = { label: "标记完成", action: "mark-complete" };
      menuItems.push({ kind: "promote", label: "转为工作流…" });
      menuItems.push({ kind: "toggle-tui", label: ex.displayMode === "tui" ? "切回结构化输出" : "切换至 TUI 视图" });
      menuItems.push({ kind: "rename", label: "重命名" });
    }
  } else {
    if (ex.kind === "chat") menuItems.push({ kind: "promote", label: "转为工作流…" });
    if (ex.kind !== "team") menuItems.push({ kind: "toggle-tui", label: ex.displayMode === "tui" ? "切回结构化输出" : "切换至 TUI 视图" });
    if (iss) menuItems.push({ kind: "view-issue", label: "查看 Issue 详情" });
  }

  if (activeTab && (activeTab.kind === "member" || activeTab.kind === "subagent")) {
    var ts = getSession(activeTab.targetId);
    if (ts) menuItems.unshift({ kind: "toggle-tab-tui", label: "当前 Tab 切换" + (ts.displayMode === "tui" ? "结构化" : " TUI") });
  }

  var ddId = "exec-action-menu-" + ex.id;
  var isOpen = state.openDropdownId === ddId;
  var h = '<div class="dd-wrap" data-dd-root="' + esc(ddId) + '">';
  if (mainBtn) {
    h += '<div class="split-btn">';
    h += '<button type="button" class="btn btn-sm btn-primary" data-action="exec-menu-action" data-kind="' + mainBtn.action + '" data-exec-id="' + esc(ex.id) + '">' + esc(mainBtn.label) + "</button>";
    h += '<button type="button" class="btn btn-sm btn-primary" data-action="toggle-dd" data-dd-id="' + esc(ddId) + '" aria-expanded="' + (isOpen ? "true" : "false") + '" title="更多操作">' + icon("chevronDown", "ico-sm") + "</button>";
    h += "</div>";
  } else {
    h += '<button type="button" class="icon-tool-btn" data-action="toggle-dd" data-dd-id="' + esc(ddId) + '" aria-expanded="' + (isOpen ? "true" : "false") + '" title="更多操作">' + icon("moreHoriz", "ico-sm") + "</button>";
  }
  if (isOpen) {
    h += '<div class="dd-menu dd-menu--right" style="min-width:176px">';
    menuItems.forEach(function (item) {
      h += '<button type="button" class="dd-item" data-action="exec-menu-action" data-kind="' + item.kind + '" data-exec-id="' + esc(ex.id) + '"><span>' + esc(item.label) + "</span></button>";
    });
    h += "</div>";
  }
  return h + "</div>";
}

function renderSessionStreamBody(sessObj, iss, activeNode) {
  if (!sessObj) return '<div class="card__body muted">暂无会话内容</div>';
  var ag = getAgent(sessObj.agentId);
  var h = '<div class="session-pane">';
  if (activeNode && (activeNode.status === "waiting_approval" || activeNode.status === "running")) {
    h += '<div class="exec-confirm-bar"><span class="row-gap">' + renderStatusBadge(activeNode.status) + '<span>' + esc(activeNode.name) + " · " + esc(activeNode.summary || "阶段进行中") + "</span></span>";
    h += '<div class="row-gap">';
    if (activeNode.status === "waiting_approval") {
      h += '<button type="button" class="btn btn-xs btn-danger" data-action="open-rerun-modal" data-issue-id="' + esc(iss.id) + '" data-node-id="' + esc(activeNode.id) + '">退回上游</button>';
    }
    h += '<button type="button" class="btn btn-xs btn-primary" data-action="approve-gate" data-issue-id="' + esc(iss.id) + '" data-node-id="' + esc(activeNode.id) + '">' + icon("check", "ico-sm") + (activeNode.status === "waiting_approval" ? " 批准继续" : " 完成本阶段") + "</button></div></div>";
  }
  if (sessObj.displayMode === "tui") {
    h += '<div class="tui-surface">' + esc((sessObj.tuiLines || []).join("\n")) + "\n$ _</div>";
  } else {
    h += '<div class="session-stream">';
    (sessObj.messages || []).forEach(function (m) {
      h += '<div class="chat-bubble ' + (m.who === "user" ? "chat-bubble--user" : "") + '"><div class="subtle" style="font-weight:600;margin-bottom:2px">' + (m.who === "user" ? "你" : esc(ag.name)) + "</div><div>" + esc(m.text) + "</div></div>";
    });
    h += "</div>";
  }
  h += renderUnifiedComposer({
    composerKey: "sess-" + sessObj.id,
    mode: "session",
    issueId: iss ? iss.id : "",
    sessionId: sessObj.id,
    execId: state.selectedExecId,
    agentId: sessObj.agentId,
    model: sessObj.model || (ag.models && ag.models[0]) || "",
    effort: sessObj.effort || "high",
    usagePct: sessObj.contextUsagePct != null ? sessObj.contextUsagePct : 30,
    isSending: sessObj.execStatus === "running" || sessObj.status === "running",
    placeholder: "发送消息或补充上下文（支持 + 上传附件，@ 引用文件/技能）…"
  }) + "</div>";
  return h;
}

function renderWorkspaceTabContent(ex, iss, tabState) {
  var activeId = tabState.activeTabId;
  if (activeId === "main") {
    if (ex.kind === "team" && iss) {
      return renderRunStepper(iss) + renderTeamRoomStream(iss);
    }
    return renderSessionStreamBody(ex, iss, null);
  }
  var tab = tabState.tabs.find(function (t) { return t.id === activeId; });
  if (!tab) return renderSessionStreamBody(ex, iss, null);

  if (tab.kind === "member") {
    var ns = getNodeSession(tab.targetId);
    var run = iss ? getActiveRun(iss) : null;
    var node = run ? run.nodes.find(function (n) { return n.sessionId === tab.targetId || n.id === tab.nodeId; }) : null;
    return renderSessionStreamBody(ns, iss, node);
  }
  if (tab.kind === "subagent") {
    var sub = getSubagent(ex.id, tab.targetId);
    return renderSessionStreamBody(sub, iss, null);
  }
  if (tab.kind === "file") {
    var f = (ex.files || []).find(function (x) { return x.path === tab.targetId; });
    return '<div class="code-view"><div class="code-view__path mono">' + esc(tab.targetId) + '</div><pre class="code-view__pre">' + esc(f ? f.content : "// file preview") + "</pre></div>";
  }
  if (tab.kind === "diff") {
    var ch = (ex.changes || []).find(function (x) { return x.path === tab.targetId; });
    return '<div class="code-view"><div class="code-view__path row-between"><span class="mono">' + esc(tab.targetId) + '</span>' + (ch ? ('<span class="mono subtle">+' + ch.added + " / -" + ch.removed + "</span>") : "") + '</div><pre class="code-view__pre diff-pre">' + esc(ch ? ch.diff : "") + "</pre></div>";
  }
  if (tab.kind === "terminal") {
    return '<div class="tui-surface">RedWhisk Terminal (' + esc(ex.worktree) + ")\n$ git status --short\nM  src-tauri/src/features/issue/outbox.rs\n$ _</div>";
  }
  return '<div class="scroll-body"><div class="card"><div class="card__head"><span>内置预览浏览器 · ' + esc(tab.label) + '</span></div><div class="card__body muted">http://localhost:1420 · 实时页面调试上下文</div></div></div>';
}

function renderExecRightDrawer(ex, iss) {
  var tab = state.rightRailTab;
  if (!tab) return "";
  var titles = { info: iss ? "当前任务" : "执行信息", files: "代码目录", changes: "变更", agents: ex.kind === "team" ? "小队成员" : "Subagent" };
  var h = '<aside class="exec-right-drawer"><div class="exec-right-drawer__head"><strong>' + titles[tab] + '</strong><button type="button" class="btn btn-xs" data-action="close-right-drawer" title="收起面板">' + icon("x", "ico-sm") + "</button></div>";
  h += '<div class="exec-right-drawer__body">';

  if (tab === "info") {
    if (iss) {
      var proj = getProject(iss.projectId);
      var pr = iss.linkedPrId ? getPullRequest(iss.linkedPrId) : null;
      h += '<div class="stack-sm">';
      h += '<div class="row-between"><span class="row-gap">' + renderSourceIcon(iss) + '<span class="issue-key">' + esc(iss.displayKey) + "</span></span>" + renderStatusBadge(iss.status) + "</div>";
      h += '<div style="font-weight:650;font-size:13.5px">' + esc(iss.title) + "</div>";
      if (iss.labels && iss.labels.length) h += renderIssueLabels(iss.labels);
      h += '<div class="divider"></div>';
      h += '<div class="row-between"><span class="subtle">所属项目</span><span>' + esc(proj.name) + "</span></div>";
      if (ex.kind === "agent" && ex.skillId) {
        var rSk = getSkill(ex.skillId);
        if (rSk) h += '<div class="row-between"><span class="subtle">执行技能</span><span class="badge">' + esc(rSk.name) + "</span></div>";
      }
      h += '<div class="row-between"><span class="subtle">开始时间</span><span>' + esc(ex.startedAt) + "</span></div>";
      h += '<div class="row-between"><span class="subtle">运行时长</span><span>' + esc(ex.duration) + "</span></div>";
      h += '<div class="row-between"><span class="subtle">Worktree</span><span class="mono subtle">' + esc(ex.worktree) + "</span></div>";
      h += '<div class="divider"></div><div class="md-preview" style="padding:0;min-height:0">' + renderMd(iss.body) + "</div>";
      if (pr) h += '<div class="sub-card" data-action="open-prs-page" data-pr-id="' + esc(pr.id) + '"><div class="row-between"><span class="mono" style="font-weight:600">PR #' + pr.number + "</span><span class='badge'>" + esc(pr.state.toUpperCase()) + '</span></div><div class="subtle truncate">' + esc(pr.title) + "</div></div>";
      h += '<button type="button" class="btn btn-sm" style="width:100%" data-action="open-issue" data-issue-id="' + esc(iss.id) + '">在 Issues 中打开完整详情 →</button>';
      h += "</div>";
    } else {
      var proj2 = getProject(ex.projectId);
      h += '<div class="stack-sm"><div style="font-weight:650">' + esc(ex.title) + '</div>';
      h += '<div class="row-between"><span class="subtle">类型</span><span class="badge">自由对话</span></div>';
      h += '<div class="row-between"><span class="subtle">所属项目</span><span>' + esc(proj2.name) + "</span></div>";
      h += '<div class="row-between"><span class="subtle">开始时间</span><span>' + esc(ex.startedAt) + "</span></div>";
      h += '<div class="row-between"><span class="subtle">运行时长</span><span>' + esc(ex.duration) + "</span></div>";
      h += '<div class="row-between"><span class="subtle">工作目录</span><span class="mono subtle">' + esc(ex.worktree) + "</span></div>";
      h += '<button type="button" class="btn btn-sm btn-primary" style="width:100%" data-action="open-promote" data-session-id="' + esc(ex.id) + '">转为工作流并建 Issue</button></div>';
    }
  } else if (tab === "files") {
    var files = ex.files || [];
    if (!files.length) h += '<div class="subtle">当前会话无关联目录树快照</div>';
    files.forEach(function (f) {
      h += '<button type="button" class="file-tree-row" data-action="open-file-tab" data-exec-id="' + esc(ex.id) + '" data-path="' + esc(f.path) + '">';
      h += '<span class="row-gap" style="min-width:0">' + icon("fileCode", "ico-sm") + '<span class="truncate">' + esc(f.name) + '</span></span>';
      if (f.changeKind && f.changeKind !== "none") h += '<span class="badge">' + (f.changeKind === "added" ? "A" : "M") + "</span>";
      h += "</button>";
    });
  } else if (tab === "changes") {
    var changes = ex.changes || [];
    if (!changes.length) h += '<div class="subtle">当前工作区暂无未提交变更</div>';
    changes.forEach(function (c) {
      h += '<button type="button" class="sub-card" data-action="open-diff-tab" data-exec-id="' + esc(ex.id) + '" data-path="' + esc(c.path) + '">';
      h += '<div class="row-between"><span class="mono truncate" style="font-size:11.5px;font-weight:600">' + esc(c.path.split("/").pop()) + '</span><span class="badge">' + esc(c.status) + "</span></div>";
      h += '<div class="row-between subtle"><span class="truncate">' + esc(c.path) + '</span><span class="mono">+' + c.added + " -" + c.removed + "</span></div>";
      h += "</button>";
    });
  } else if (tab === "agents") {
    if (ex.kind === "team" && iss) {
      var run = getActiveRun(iss);
      var nodes = run ? run.nodes : [];
      var activeNodes = nodes.filter(function (n) { return n.status === "running" || n.status === "waiting_approval"; });
      var doneNodes = nodes.filter(function (n) { return n.status === "succeeded"; });
      var waitNodes = nodes.filter(function (n) { return n.status === "pending" || n.status === "skipped" || n.status === "stale"; });

      h += '<div class="drawer-sec-title">正在运行 (' + activeNodes.length + ")</div>";
      if (!activeNodes.length) h += '<div class="subtle">当前无运行中成员</div>';
      activeNodes.forEach(function (n) { h += renderRightMemberCard(iss, n); });

      h += '<div class="drawer-sec-title">已完成 (' + doneNodes.length + ")</div>";
      if (!doneNodes.length) h += '<div class="subtle">暂无已完成成员</div>';
      doneNodes.forEach(function (n) { h += renderRightMemberCard(iss, n); });

      if (waitNodes.length) {
        h += '<div class="drawer-sec-title">未开始 / 已跳过 (' + waitNodes.length + ")</div>";
        waitNodes.forEach(function (n) { h += renderRightMemberCard(iss, n); });
      }
    } else {
      var subs = ex.subagents || [];
      var runSubs = subs.filter(function (s) { return s.status === "running"; });
      var doneSubs = subs.filter(function (s) { return s.status !== "running"; });
      h += '<div class="drawer-sec-title">正在运行 (' + runSubs.length + ")</div>";
      if (!runSubs.length) h += '<div class="subtle">暂无运行中 Subagent</div>';
      runSubs.forEach(function (s) { h += renderRightSubagentCard(ex, s); });
      h += '<div class="drawer-sec-title">已完成 (' + doneSubs.length + ")</div>";
      if (!doneSubs.length) h += '<div class="subtle">暂无已完成 Subagent</div>';
      doneSubs.forEach(function (s) { h += renderRightSubagentCard(ex, s); });
    }
  }
  return h + "</div></aside>";
}

function renderRightMemberCard(iss, n) {
  var dotCls = n.status === "waiting_approval" ? "exec-dot--confirm" : (n.status === "running" ? "exec-dot--running" : (n.status === "succeeded" ? "exec-dot--done" : ""));
  var statusTxt = n.status === "waiting_approval" ? "待确认" : (n.status === "running" ? "运行中" : (n.status === "succeeded" ? "已完成" : (n.status === "skipped" ? "已跳过" : "等待")));
  var clickable = !!n.sessionId;
  var h = '<button type="button" class="sub-card ' + (clickable ? "" : "sub-card--dim") + '" data-action="open-member-tab" data-issue-id="' + esc(iss.id) + '" data-node-id="' + esc(n.id) + '">';
  h += '<div class="row-between"><span class="row-gap" style="min-width:0"><span class="exec-dot ' + dotCls + '"></span><strong class="truncate">' + esc(n.name) + '</strong></span><span class="subtle">' + esc(statusTxt) + "</span></div>";
  h += '<div class="row-between subtle"><span>开始 ' + esc(n.startedAt || "-") + '</span><span>' + icon("clock", "ico-xs") + " " + esc(n.duration || "-") + "</span></div>";
  if (n.summary) h += '<div class="subtle truncate">' + esc(n.summary) + "</div>";
  return h + "</button>";
}

function renderRightSubagentCard(ex, s) {
  var dotCls = s.status === "running" ? "exec-dot--running" : "exec-dot--done";
  var h = '<button type="button" class="sub-card" data-action="open-subagent-tab" data-exec-id="' + esc(ex.id) + '" data-sub-id="' + esc(s.id) + '">';
  h += '<div class="row-between"><span class="row-gap" style="min-width:0"><span class="exec-dot ' + dotCls + '"></span><strong class="truncate">' + esc(s.title) + '</strong></span><span class="subtle">' + (s.status === "running" ? "运行中" : "已完成") + "</span></div>";
  h += '<div class="row-between subtle"><span>开始 ' + esc(s.startedAt) + '</span><span>' + icon("clock", "ico-xs") + " " + esc(s.duration) + "</span></div>";
  if (s.summary) h += '<div class="subtle truncate">' + esc(s.summary) + "</div>";
  return h + "</button>";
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
  // 上半：活跃面板（无额外页标题，顶部直接 3 Tab + 新建）
  h += '<section class="exec-panel ' + (activeExpanded ? "exec-panel--expanded" : "exec-panel--collapsed") + '">';
  h += '<div class="exec-panel__head" data-action="focus-active-panel"><div class="exec-tabs">';
  [
    ["all", "全部", activeAll.length],
    ["confirm", "待确认", waitingList.length],
    ["running", "运行中", runningList.length]
  ].forEach(function (tab) {
    var sel = activeExpanded && state.execActiveTab === tab[0];
    h += '<button type="button" class="exec-tab" data-action="set-exec-tab" data-tab="' + tab[0] + '" aria-selected="' + (sel ? "true" : "false") + '">';
    h += "<span>" + tab[1] + '</span><span class="tab-count ' + (tab[0] === "confirm" && tab[2] > 0 ? "tab-count--danger" : "") + '">' + tab[2] + "</span></button>";
  });
  if (state.projectScope === "all") {
    var newChatDdOpen = state.openDropdownId === "new-chat-proj";
    h += '</div><div class="dd-wrap" data-dd-root="new-chat-proj">';
    h += '<button type="button" class="icon-tool-btn dd-trigger" style="min-width:0;width:26px;height:26px;padding:0;border:0;justify-content:center" data-action="toggle-dd" data-dd-id="new-chat-proj" aria-expanded="' + (newChatDdOpen ? "true" : "false") + '" title="选择项目新建对话">' + icon("plus", "ico-sm") + "</button>";
    if (newChatDdOpen) {
      h += '<div class="dd-menu dd-menu--right" style="min-width:168px"><div class="dd-group-title">选择项目新建对话</div>';
      state.data.projects.forEach(function (pOpt) {
        h += '<button type="button" class="dd-item" data-action="create-chat-for-proj" data-project-id="' + esc(pOpt.id) + '"><span class="row-gap"><span class="proj-dot" style="background:' + esc(pOpt.color) + '"></span><span class="truncate">' + esc(pOpt.name) + "</span></span></button>";
      });
      h += "</div>";
    }
    h += "</div></div>";
  } else {
    h += '</div><button type="button" class="icon-tool-btn" data-action="create-chat-exec" title="新建对话">' + icon("plus", "ico-sm") + "</button></div>";
  }
  if (activeExpanded) {
    h += '<div class="exec-panel__list">';
    if (!activeShown.length) h += '<div class="subtle" style="padding:20px 10px;text-align:center">暂无活跃任务</div>';
    activeShown.forEach(function (ex) { h += renderExecCard(ex, cur && cur.id === ex.id); });
    h += "</div>";
  }
  h += "</section>";

  // 下半：T3 Code 风格「已完成」可折叠面板
  h += '<section class="exec-panel exec-panel--bottom ' + (completedExpanded ? "exec-panel--expanded" : "exec-panel--collapsed") + '">';
  h += '<button type="button" class="exec-panel__head exec-panel__head--bottom" data-action="toggle-completed-panel" aria-expanded="' + (completedExpanded ? "true" : "false") + '">';
  h += '<span class="row-gap">' + icon(completedExpanded ? "chevronDown" : "chevronRight", "ico-sm") + icon("checkCircle", "ico-sm") + "<strong>已完成</strong><span class='tab-count'>" + completedList.length + "</span></span>";
  h += '<span class="subtle">' + (completedExpanded ? "收起" : "展开") + "</span></button>";
  if (completedExpanded) {
    h += '<div class="exec-panel__list">';
    if (!completedList.length) h += '<div class="subtle" style="padding:20px 10px;text-align:center">暂无已完成记录</div>';
    completedList.forEach(function (ex) { h += renderExecCard(ex, cur && cur.id === ex.id); });
    h += "</div>";
  }
  h += "</section></aside>";

  // 中间工作区（标题行 + 统一多 Tab 栏 + 内容）+ 右侧抽屉 + 最右固定 38px 窄栏
  if (!cur) {
    h += '<div class="exec-center"><div class="scroll-body"><div class="card"><div class="card__body muted">请从左侧选择一个执行任务或发起新对话</div></div></div></div>';
    return h + "</div>";
  }

  var iss = cur.issueId ? getIssue(cur.issueId) : null;
  var tabState = getExecTabState(cur.id);
  var activeTabObj = tabState.tabs.find(function (t) { return t.id === tabState.activeTabId; }) || null;
  var tm = cur.kind === "team" ? getTeam(cur.teamId) : null;

  h += '<div class="exec-center">';
  // 标题行：仅实际标题（不显示模型名，不堆砌 ID），小队模式附轻量小队标，右置统一拆分动作按钮
  h += '<div class="exec-titlebar"><div class="exec-titlebar__left">';
  h += '<span class="exec-kind-ico">' + icon(cur.kind === "team" ? "users" : (cur.kind === "agent" ? "bot" : "message"), "ico-sm") + "</span>";
  h += '<strong class="exec-titlebar__title truncate">' + esc(cur.title) + "</strong>";
  if (tm) h += '<span class="badge">' + esc(tm.name) + "</span>";
  if (iss) h += '<button type="button" class="badge mono" data-action="open-issue" data-issue-id="' + esc(iss.id) + '" title="打开 Issue 详情">#' + esc(iss.localNumber) + "</button>";
  h += '</div><div class="exec-titlebar__right">' + renderExecActionSplitMenu(cur, iss, activeTabObj) + "</div></div>";

  // 统一多 Tab 栏（小队模式首 Tab 为「小队协作」，单 Agent/对话首 Tab 为「主会话」）
  h += '<div class="ws-tabbar"><div class="ws-tabbar__list" role="tablist">';
  h += '<button type="button" role="tab" class="ws-tab" aria-selected="' + (tabState.activeTabId === "main" ? "true" : "false") + '" data-action="select-ws-tab" data-exec-id="' + esc(cur.id) + '" data-tab-id="main">';
  if (cur.kind === "team") h += icon("users", "ico-xs") + "<span>小队协作</span>";
  else h += renderAgentMiniLogo(cur.agentId) + "<span>主会话</span>";
  h += "</button>";

  tabState.tabs.forEach(function (t) {
    var sel = tabState.activeTabId === t.id;
    h += '<div class="ws-tab ' + (sel ? "is-active" : "") + '" role="tab" aria-selected="' + (sel ? "true" : "false") + '">';
    h += '<button type="button" class="ws-tab__btn" data-action="select-ws-tab" data-exec-id="' + esc(cur.id) + '" data-tab-id="' + esc(t.id) + '">';
    if (t.kind === "member" || t.kind === "subagent") {
      var dc = t.status === "waiting_approval" ? "exec-dot--confirm" : (t.status === "running" ? "exec-dot--running" : "exec-dot--done");
      h += '<span class="exec-dot ' + dc + '"></span>';
    } else if (t.kind === "file" || t.kind === "diff") {
      h += icon(t.kind === "diff" ? "git" : "fileCode", "ico-xs");
    } else {
      h += icon(t.kind === "terminal" ? "terminal" : "globe", "ico-xs");
    }
    h += '<span class="truncate">' + esc(t.label) + "</span></button>";
    h += '<button type="button" class="ws-tab__close" data-action="close-ws-tab" data-exec-id="' + esc(cur.id) + '" data-tab-id="' + esc(t.id) + '" title="关闭 Tab">' + icon("x", "ico-xs") + "</button>";
    h += "</div>";
  });

  var addDdId = "ws-add-tool-" + cur.id;
  var addOpen = state.openDropdownId === addDdId;
  h += '<div class="dd-wrap" data-dd-root="' + esc(addDdId) + '">';
  h += '<button type="button" class="ws-tab__add" data-action="toggle-dd" data-dd-id="' + esc(addDdId) + '" title="新建工具 Tab">' + icon("plus", "ico-xs") + "</button>";
  if (addOpen) {
    h += '<div class="dd-menu" style="min-width:140px">';
    h += '<button type="button" class="dd-item" data-action="add-tool-tab" data-exec-id="' + esc(cur.id) + '" data-kind="terminal">' + icon("terminal", "ico-sm") + " 终端</button>";
    h += '<button type="button" class="dd-item" data-action="add-tool-tab" data-exec-id="' + esc(cur.id) + '" data-kind="browser">' + icon("globe", "ico-sm") + " 预览浏览器</button>";
    h += "</div>";
  }
  h += "</div></div></div>";

  h += '<div class="ws-tabbody">' + renderWorkspaceTabContent(cur, iss, tabState) + "</div></div>";

  // 右侧抽屉面板（按需展开）+ 最右侧固定窄图标列
  var hasAgentsTab = cur.kind === "team" || (cur.subagents && cur.subagents.length > 0);
  var activeCount = cur.kind === "team"
    ? ((iss && getActiveRun(iss)) ? getActiveRun(iss).nodes.filter(function (n) { return n.status === "running" || n.status === "waiting_approval"; }).length : 0)
    : (cur.subagents || []).filter(function (s) { return s.status === "running"; }).length;
  var changeCount = (cur.changes || []).length;

  h += renderExecRightDrawer(cur, iss);
  h += '<nav class="exec-right-rail" aria-label="右侧辅助栏">';
  h += '<button type="button" class="right-rail__btn" title="当前执行任务" aria-pressed="' + (state.rightRailTab === "info" ? "true" : "false") + '" data-action="toggle-right-rail" data-tab="info">' + icon("fileText", "ico-md") + "</button>";
  h += '<button type="button" class="right-rail__btn" title="代码目录" aria-pressed="' + (state.rightRailTab === "files" ? "true" : "false") + '" data-action="toggle-right-rail" data-tab="files">' + icon("folder", "ico-md") + "</button>";
  h += '<button type="button" class="right-rail__btn" title="变更" aria-pressed="' + (state.rightRailTab === "changes" ? "true" : "false") + '" data-action="toggle-right-rail" data-tab="changes">' + icon("git", "ico-md") + (changeCount > 0 ? '<span class="right-rail__badge">' + changeCount + "</span>" : "") + "</button>";
  if (hasAgentsTab) {
    h += '<button type="button" class="right-rail__btn" title="' + (cur.kind === "team" ? "小队成员" : "Subagent") + '" aria-pressed="' + (state.rightRailTab === "agents" ? "true" : "false") + '" data-action="toggle-right-rail" data-tab="agents">' + icon(cur.kind === "team" ? "users" : "layers", "ico-md") + (activeCount > 0 ? '<span class="right-rail__badge">' + activeCount + "</span>" : "") + "</button>";
  }
  h += "</nav></div>";
  return h;
}
