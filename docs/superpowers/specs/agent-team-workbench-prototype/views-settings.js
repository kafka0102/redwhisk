"use strict";

/* ==================== 设置页（沉底齿轮进入：纯系统/看板阶段/项目配置） ==================== */
function renderSettingsView() {
  var h = '<div class="two-col-shell"><aside class="side-nav">';
  h += '<div class="side-nav__group-title">全局</div>';
  [["general", "sliders", "通用设置"], ["profile", "user", "个人资料"], ["board", "kanban", "Issue 看板"], ["projects", "folder", "项目管理"]].forEach(function (it) {
    h += '<button type="button" class="side-nav__item" data-action="set-settings-sec" data-sec="' + it[0] + '" aria-pressed="' + (state.settingsSection === it[0] ? "true" : "false") + '">' + icon(it[1]) + "<span>" + it[2] + "</span></button>";
  });
  h += '<div class="side-nav__divider"></div>';
  h += '<div class="side-nav__group-title">项目</div>';
  var selProj = getProject(state.settingsProjectId);
  h += '<div class="side-nav__picker">' + renderDropdown("settings-proj", selProj.id, state.data.projects.map(function (p) { return { value: p.id, label: p.name }; }), "dd-wrap--full") + "</div>";
  [["proj-general", "info", "项目常规"], ["proj-issues", "kanban", "Issue 与完成"]].forEach(function (it) {
    h += '<button type="button" class="side-nav__item" data-action="set-settings-sec" data-sec="' + it[0] + '" aria-pressed="' + (state.settingsSection === it[0] ? "true" : "false") + '">' + icon(it[1]) + "<span>" + it[2] + "</span></button>";
  });
  h += '<div class="side-nav__divider"></div>';
  h += '<div class="side-nav__group-title">其他</div>';
  h += '<button type="button" class="side-nav__item" data-action="set-settings-sec" data-sec="about" aria-pressed="' + (state.settingsSection === "about" ? "true" : "false") + '">' + icon("info") + "<span>关于</span></button>";
  h += '</aside><div class="content-pane"><div class="content-inner">';

  if (state.settingsSection === "board") {
    var planningCount = state.data.issues.filter(function (i) { return i.status === "planning"; }).length;
    var blockedCount = state.data.issues.filter(function (i) { return i.status === "blocked"; }).length;
    var cancelledCount = state.data.issues.filter(function (i) { return i.status === "cancelled"; }).length;
    h += '<div class="section-header"><h3>Issue 看板</h3></div>';
    h += '<div class="card"><div class="card__head"><span>阶段顺序与全局裁剪</span><span class="badge">' + getEnabledStages().length + " 列启用</span></div><div class='card__body stack-md'>";
    h += '<div class="row-gap">' + getEnabledStages().map(function (s, i) { return (i > 0 ? '<span class="step-arrow">→</span>' : "") + '<span class="badge"><span class="lane-dot lane-dot--' + s.key + '"></span>' + esc(s.title) + "</span>"; }).join("") + "</div>";
    h += '<div class="divider"></div>';
    h += '<div class="row-between"><div><strong>启用「待规划」阶段</strong><div class="subtle">置于「待办」之前，用于需求初筛；当前存在 ' + planningCount + ' 条「待规划」Issue（关闭时将迁入待办）</div></div><button type="button" role="switch" class="switch" aria-checked="' + (state.data.boardStages.planning ? "true" : "false") + '" data-action="toggle-board-stage" data-stage="planning"></button></div>';
    h += '<div class="row-between"><div><strong>启用「已阻塞」阶段</strong><div class="subtle">置于「已完成」之前，用于挂起待外部解阻任务；当前存在 ' + blockedCount + ' 条「已阻塞」Issue（关闭时将迁入待办）</div></div><button type="button" role="switch" class="switch" aria-checked="' + (state.data.boardStages.blocked ? "true" : "false") + '" data-action="toggle-board-stage" data-stage="blocked"></button></div>';
    h += '<div class="row-between"><div><strong>启用「已取消」阶段</strong><div class="subtle">位于末端，用于终止废弃任务；关闭仅隐藏看板列，历史记录（' + cancelledCount + ' 条）保留</div></div><button type="button" role="switch" class="switch" aria-checked="' + (state.data.boardStages.cancelled ? "true" : "false") + '" data-action="toggle-board-stage" data-stage="cancelled"></button></div>';
    h += "</div></div>";
  } else if (state.settingsSection === "profile") {
    h += '<div class="section-header"><h3>个人资料</h3></div><div class="card"><div class="card__body stack-sm">';
    h += '<div><div class="subtle" style="margin-bottom:3px">本地显示名称</div><input class="input" data-action="edit-profile-name" value="' + esc(state.data.profile.name) + '" /></div>';
    h += '<div><div class="subtle" style="margin-bottom:3px">远端 Tracker 账号（推送/同步时指派用）</div><input class="input" data-action="edit-profile-handle" value="' + esc(state.data.profile.remoteHandle) + '" /></div>';
    h += "</div></div>";
  } else if (state.settingsSection === "proj-general") {
    h += '<div class="section-header"><h3>项目常规 · ' + esc(selProj.name) + '</h3></div><div class="card"><div class="card__body stack-sm">';
    h += '<div class="row-between"><span class="muted">仓库路径</span><span class="mono">' + esc(selProj.path) + "</span></div>";
    h += '<div class="row-between"><span class="muted">Worktree 目录</span><span class="mono">' + esc(selProj.worktreeLocation) + "</span></div>";
    h += '<div class="row-between"><span class="muted">初始化命令</span><span class="mono">' + esc(selProj.setupCmd || "-") + "</span></div>";
    h += "</div></div>";
  } else if (state.settingsSection === "proj-issues") {
    h += '<div class="section-header"><h3>Issue 与完成 · ' + esc(selProj.name) + "</h3></div>";
    h += '<div class="card"><div class="card__body stack-md"><div><div class="subtle" style="margin-bottom:4px">默认「进行中」工作流</div>';
    h += renderDropdown("proj-bind-wf", selProj.workflowId, [{ value: "", label: "不绑定（默认单 Agent 会话）" }].concat(state.data.workflows.map(function (w) { return { value: w.id, label: w.name }; })), "dd-wrap--full") + "</div>";
    h += '<div><div class="subtle" style="margin-bottom:4px">远端来源</div>';
    h += selProj.sources.length ? ('<div class="stack-sm">' + selProj.sources.map(function (s) { return '<div class="row-between" style="border:1px solid var(--color-border);border-radius:3px;padding:8px 10px"><span><strong>' + esc(s.kind.toUpperCase()) + "</strong> · " + esc(s.scope) + '</span><span class="badge badge--review">已启用</span></div>'; }).join("") + "</div>") : '<div class="muted">仅本地 Issue</div>';
    h += "</div></div></div>";
  } else {
    var titleMap = { general: "通用设置", projects: "项目管理", about: "关于 RedWhisk" };
    h += '<div class="section-header"><h3>' + esc(titleMap[state.settingsSection] || state.settingsSection) + '</h3></div><div class="card"><div class="card__body muted">个人本地全局工作台配置项保持现有结构。</div></div>';
  }
  return h + "</div></div></div>";
}

/* 弹窗集合（所有下拉带 fixed 防遮挡 + 删除均带确认） */
function renderModalsAndDrawers() {
  var h = "";

  if (state.renameExecModal) {
    var rem = state.renameExecModal;
    h += '<div class="modal-backdrop" data-action="close-modals"><div class="modal-panel" data-stop-backdrop="1"><div class="modal-panel__head"><span>重命名</span><button type="button" class="btn btn-xs" data-action="close-modals">' + icon("x", "ico-sm") + '</button></div><div class="modal-panel__body"><div><div class="subtle" style="margin-bottom:3px">名称</div><input class="input" data-action="edit-rem-title" value="' + esc(rem.title) + '" /></div></div><div class="modal-panel__foot"><button type="button" class="btn" data-action="close-modals">取消</button><button type="button" class="btn btn-primary" data-action="save-rename-exec-modal">保存</button></div></div></div>';
  }

  if (state.newIssueModal) {
    var nim = state.newIssueModal;
    var stageOpts = [];
    if (state.data.boardStages.planning) stageOpts.push({ value: "planning", label: "待规划" });
    stageOpts.push({ value: "backlog", label: "待办" });
    h += '<div class="modal-backdrop" data-action="close-modals"><div class="modal-panel" data-stop-backdrop="1"><div class="modal-panel__head"><span>新建 Issue</span><button type="button" class="btn btn-xs" data-action="close-modals">' + icon("x", "ico-sm") + "</button></div>";
    h += '<div class="modal-panel__body">';
    h += '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">';
    h += '<div><div class="subtle" style="margin-bottom:3px">所属项目</div>' + renderDropdown("ni-proj", nim.projectId, state.data.projects.map(function (p) { return { value: p.id, label: p.name }; }), "dd-wrap--full") + "</div>";
    h += '<div><div class="subtle" style="margin-bottom:3px">初始阶段</div>' + renderDropdown("ni-status", nim.status, stageOpts, "dd-wrap--full") + "</div></div>";
    h += '<div><div class="subtle" style="margin-bottom:3px">标题</div><input class="input" data-action="edit-ni-title" value="' + esc(nim.title) + '" placeholder="一句话概括需要解决的问题或需求…" /></div>';
    h += '<div><div class="subtle" style="margin-bottom:4px">标签</div><div class="row-gap">';
    state.data.labels.forEach(function (lbl) {
      var active = nim.labels.indexOf(lbl.id) >= 0;
      h += '<button type="button" class="chip" data-action="toggle-ni-label" data-label-id="' + esc(lbl.id) + '" aria-pressed="' + (active ? "true" : "false") + '"><span class="proj-dot" style="background:' + esc(lbl.color) + '"></span>' + esc(lbl.name) + "</button>";
    });
    h += "</div></div>";
    h += '<div><div class="subtle" style="margin-bottom:3px">描述（Markdown）</div><textarea class="textarea" data-action="edit-ni-body" placeholder="补充背景、验收标准或相关路径…">' + esc(nim.body) + "</textarea></div>";
    h += '</div><div class="modal-panel__foot"><button type="button" class="btn" data-action="close-modals">取消</button><button type="button" class="btn btn-primary" data-action="save-new-issue-modal">创建 Issue</button></div></div></div>';
  }

  if (state.stageDisableModal) {
    var sdm = state.stageDisableModal;
    var sTitle = getStageMeta(sdm.stage).title;
    h += '<div class="modal-backdrop" data-action="close-modals"><div class="modal-panel" data-stop-backdrop="1"><div class="modal-panel__head"><span>关闭「' + esc(sTitle) + '」阶段</span><button type="button" class="btn btn-xs" data-action="close-modals">' + icon("x", "ico-sm") + "</button></div>";
    h += '<div class="modal-panel__body"><div>当前有 <strong>' + sdm.count + '</strong> 条处于「' + esc(sTitle) + '」的 Issue。关闭该阶段后，这些 Issue 将批量移入「待办」。</div></div>';
    h += '<div class="modal-panel__foot"><button type="button" class="btn" data-action="close-modals">取消</button><button type="button" class="btn btn-primary" data-action="confirm-disable-stage">迁移至待办并关闭</button></div></div></div>';
  }

  if (state.deleteTeamModal) {
    var dtm = state.deleteTeamModal, dTm = getTeam(dtm.teamId);
    h += '<div class="modal-backdrop" data-action="close-modals"><div class="modal-panel" data-stop-backdrop="1"><div class="modal-panel__head"><span>删除小队</span><button type="button" class="btn btn-xs" data-action="close-modals">' + icon("x", "ico-sm") + "</button></div>";
    h += '<div class="modal-panel__body">';
    if (dtm.isLast) {
      h += '<div>「<strong>' + esc(dTm.name) + '</strong>」是当前唯一的小队，至少需保留一个小队，无法删除。</div>';
    } else {
      h += '<div>确定要删除小队「<strong>' + esc(dTm.name) + '</strong>」及其 ' + dTm.members.length + ' 名角色配置吗？</div>';
      if (dtm.workflows.length) {
        h += '<div style="border:1px solid var(--color-border);border-radius:var(--radius-card);padding:9px 11px;background:var(--color-surface-subtle)"><div style="font-weight:600;margin-bottom:5px">以下工作流正绑定此小队，删除后将自动切回默认小队：</div><div class="row-gap">';
        dtm.workflows.forEach(function (w) { h += '<span class="badge">' + esc(w.name) + "</span>"; });
        h += "</div></div>";
      }
    }
    h += '</div><div class="modal-panel__foot">';
    if (dtm.isLast) h += '<button type="button" class="btn btn-primary" data-action="close-modals">关闭</button>';
    else h += '<button type="button" class="btn" data-action="close-modals">取消</button><button type="button" class="btn btn-danger" data-action="confirm-delete-team">确认删除</button>';
    h += "</div></div></div>";
  }

  if (state.deleteMemberModal) {
    var dmm = state.deleteMemberModal, dTm2 = getTeam(dmm.teamId), dMb = getTeamMember(dTm2, dmm.memberId);
    if (dMb) {
      h += '<div class="modal-backdrop" data-action="close-modals"><div class="modal-panel" data-stop-backdrop="1"><div class="modal-panel__head"><span>移除小队成员</span><button type="button" class="btn btn-xs" data-action="close-modals">' + icon("x", "ico-sm") + "</button></div>";
      h += '<div class="modal-panel__body"><div>确定要从「' + esc(dTm2.name) + '」移除成员「<strong>' + esc(dMb.name) + '</strong>」吗？</div>';
      if (dmm.nodeRefs.length) {
        h += '<div style="border:1px solid var(--color-border);border-radius:var(--radius-card);padding:9px 11px;background:var(--color-surface-subtle)"><div style="font-weight:600;margin-bottom:5px">以下工作流节点正指派该成员，移除后需重新指定：</div><div class="row-gap">';
        dmm.nodeRefs.forEach(function (nr) { h += '<span class="badge">' + esc(nr.wfName + " · " + nr.stepName) + "</span>"; });
        h += "</div></div>";
      }
      h += '</div><div class="modal-panel__foot"><button type="button" class="btn" data-action="close-modals">取消</button><button type="button" class="btn btn-danger" data-action="confirm-delete-member">确认移除</button></div></div></div>';
    }
  }

  if (state.agentModal) {
    var am = state.agentModal;
    h += '<div class="modal-backdrop" data-action="close-modals"><div class="modal-panel" data-stop-backdrop="1"><div class="modal-panel__head"><span>新建智能体</span><button type="button" class="btn btn-xs" data-action="close-modals">' + icon("x", "ico-sm") + "</button></div>";
    h += '<div class="modal-panel__body">';
    h += '<div><div class="subtle" style="margin-bottom:3px">类型</div>' + renderDropdown("am-type", am.type, [{ value: "claude", label: "Claude Code" }, { value: "codex", label: "Codex" }, { value: "opencode", label: "OpenCode" }, { value: "grok", label: "Grok CLI" }], "dd-wrap--full") + "</div>";
    h += '<div><div class="subtle" style="margin-bottom:3px">名称</div><input class="input" data-action="edit-am-name" value="' + esc(am.name) + '" placeholder="例如：Claude Architect" /></div>';
    h += '<div><div class="subtle" style="margin-bottom:3px">命令</div><input class="input mono" data-action="edit-am-cmd" value="' + esc(am.command) + '" /></div>';
    h += '<div><div class="subtle" style="margin-bottom:3px">展示形式</div>' + renderDropdown("am-display", am.displayMode, [{ value: "json", label: "结构化" }, { value: "tui", label: "TUI 终端" }], "dd-wrap--full") + "</div>";
    h += '</div><div class="modal-panel__foot"><button type="button" class="btn" data-action="close-modals">取消</button><button type="button" class="btn btn-primary" data-action="save-agent-modal">创建</button></div></div></div>';
  }

  if (state.deleteAgentModal) {
    var dm = state.deleteAgentModal, dAg = getAgent(dm.agentId);
    h += '<div class="modal-backdrop" data-action="close-modals"><div class="modal-panel" data-stop-backdrop="1"><div class="modal-panel__head"><span>删除智能体</span><button type="button" class="btn btn-xs" data-action="close-modals">' + icon("x", "ico-sm") + "</button></div>";
    h += '<div class="modal-panel__body">';
    if (dm.isLast) {
      h += '<div>「<strong>' + esc(dAg.name) + '</strong>」是当前唯一可用的智能体，至少需保留一个智能体，无法删除。</div>';
    } else {
      h += '<div>确定要删除智能体「<strong>' + esc(dAg.name) + '</strong>」（<span class="mono">' + esc(dAg.command) + '</span>）吗？此操作不可撤销。</div>';
      if (dm.refs.length) {
        h += '<div style="border:1px solid var(--color-border);border-radius:var(--radius-card);padding:9px 11px;background:var(--color-surface-subtle)"><div style="font-weight:600;margin-bottom:5px">以下小队成员正绑定此智能体，删除后需重新指定：</div><div class="row-gap">';
        dm.refs.forEach(function (r) { h += '<span class="badge">' + esc(r.teamName + " · " + r.memberName) + "</span>"; });
        h += "</div></div>";
      }
      if (dm.runningSessions > 0) {
        h += '<div class="subtle" style="color:var(--color-danger)">当前有 ' + dm.runningSessions + ' 个关联会话正在运行，已启动会话不受影响。</div>';
      }
    }
    h += '</div><div class="modal-panel__foot">';
    if (dm.isLast) {
      h += '<button type="button" class="btn btn-primary" data-action="close-modals">关闭</button>';
    } else {
      h += '<button type="button" class="btn" data-action="close-modals">取消</button><button type="button" class="btn btn-danger" data-action="confirm-delete-agent" data-agent-id="' + esc(dAg.id) + '">确认删除</button>';
    }
    h += "</div></div></div>";
  }

  if (state.newTeamModal) {
    h += '<div class="modal-backdrop" data-action="close-modals"><div class="modal-panel" data-stop-backdrop="1"><div class="modal-panel__head"><span>新建小队</span><button type="button" class="btn btn-xs" data-action="close-modals">' + icon("x", "ico-sm") + '</button></div><div class="modal-panel__body"><div><div class="subtle" style="margin-bottom:3px">小队名称</div><input class="input" data-action="edit-nt-name" value="' + esc(state.newTeamModal.name) + '" /></div><div><div class="subtle" style="margin-bottom:3px">简介（Markdown）</div><textarea class="textarea" data-action="edit-nt-desc">' + esc(state.newTeamModal.description) + '</textarea></div></div><div class="modal-panel__foot"><button type="button" class="btn" data-action="close-modals">取消</button><button type="button" class="btn btn-primary" data-action="save-new-team-modal">创建</button></div></div></div>';
  }

  if (state.newWorkflowModal) {
    var nwm = state.newWorkflowModal;
    h += '<div class="modal-backdrop" data-action="close-modals"><div class="modal-panel" data-stop-backdrop="1"><div class="modal-panel__head"><span>新建工作流</span><button type="button" class="btn btn-xs" data-action="close-modals">' + icon("x", "ico-sm") + "</button></div>";
    h += '<div class="modal-panel__body"><div><div class="subtle" style="margin-bottom:3px">选择「进行中」模板</div>' + renderDropdown("nwm-tpl", nwm.templateId, state.data.workflowTemplates.map(function (t) { return { value: t.id, label: t.name }; }), "dd-wrap--full") + "</div>";
    h += '<div><div class="subtle" style="margin-bottom:3px">工作流名称</div><input class="input" data-action="edit-nwm-name" value="' + esc(nwm.name) + '" /></div>';
    h += '<div><div class="subtle" style="margin-bottom:3px">默认小队</div>' + renderDropdown("nwm-team", nwm.teamId, state.data.teams.map(function (t) { return { value: t.id, label: t.name }; }), "dd-wrap--full") + "</div>";
    h += '</div><div class="modal-panel__foot"><button type="button" class="btn" data-action="close-modals">取消</button><button type="button" class="btn btn-primary" data-action="save-new-workflow-modal">创建并编排</button></div></div></div>';
  }

  if (state.labelModal) {
    var lmLbl = state.labelModal;
    var wSelIds = lmLbl.workflowIds || [];
    var sSelIds = lmLbl.skillIds || [];
    var wfPickerOpen = state.openDropdownId === "nlm-wf-picker";
    var skPickerOpen = state.openDropdownId === "nlm-skill-picker";
    var wfQ = ((state.labelPickerSearch && state.labelPickerSearch.wf) || "").trim().toLowerCase();
    var skQ = ((state.labelPickerSearch && state.labelPickerSearch.skill) || "").trim().toLowerCase();

    h += '<div class="modal-backdrop" data-action="close-modals"><div class="modal-panel" data-stop-backdrop="1"><div class="modal-panel__head"><span>' + (lmLbl.id ? "编辑标签" : "新建标签") + '</span><button type="button" class="btn btn-xs" data-action="close-modals">' + icon("x", "ico-sm") + '</button></div><div class="modal-panel__body">';
    h += '<div><div class="subtle" style="margin-bottom:3px">标签名称</div><input class="input" data-action="edit-lbl-name" value="' + esc(lmLbl.name) + '" placeholder="例如：feature / bug / refactor" /></div>';
    h += '<div><div class="subtle" style="margin-bottom:4px">标识颜色</div><div class="row-gap">';
    ["#2563eb", "#16a34a", "#7c3aed", "#b42318", "#c89000", "#757b86"].forEach(function (clr) {
      h += '<button type="button" class="color-swatch" style="background:' + clr + '" data-action="pick-lbl-color" data-color="' + clr + '" aria-pressed="' + (lmLbl.color === clr ? "true" : "false") + '" aria-label="选择颜色"></button>';
    });
    h += '</div></div>';

    // 关联工作流：左侧已选有序标签 + 末尾 + 号多选搜索下拉
    h += '<div><div class="row-between" style="margin-bottom:4px"><span class="subtle">关联工作流（按添加顺序排前并默认选中首项）</span><span class="subtle">已选 ' + wSelIds.length + ' 项</span></div>';
    h += '<div class="tag-picker-box">';
    wSelIds.forEach(function (wid, idx) {
      var wObj = state.data.workflows.find(function (w) { return w.id === wid; });
      if (!wObj) return;
      h += '<span class="tag-pill"><span>' + (idx + 1) + ". " + esc(wObj.name) + '</span><button type="button" class="tag-pill__x" data-action="toggle-lbl-wf" data-wf-id="' + esc(wid) + '" title="移除">' + icon("x", "ico-xs") + "</button></span>";
    });
    h += '<div class="dd-wrap" data-dd-root="nlm-wf-picker"><button type="button" class="tag-picker-add dd-trigger" data-action="toggle-dd" data-dd-id="nlm-wf-picker" aria-expanded="' + (wfPickerOpen ? "true" : "false") + '">' + icon("plus", "ico-xs") + " 添加工作流</button>";
    if (wfPickerOpen) {
      h += '<div class="dd-menu" data-stop-backdrop="1" style="min-width:250px">';
      h += '<div class="dd-search-box"><input class="input dd-search-input" data-action="search-lbl-wf-picker" value="' + esc((state.labelPickerSearch && state.labelPickerSearch.wf) || "") + '" placeholder="搜索工作流名称…" /></div>';
      state.data.workflows.forEach(function (w) {
        var picked = wSelIds.indexOf(w.id) >= 0;
        var vis = !wfQ || w.name.toLowerCase().indexOf(wfQ) >= 0;
        h += '<button type="button" class="dd-item" data-lbl-wf-opt="1" data-label="' + esc(w.name) + '" style="' + (vis ? "" : "display:none") + '" data-action="toggle-lbl-wf" data-wf-id="' + esc(w.id) + '" aria-selected="' + (picked ? "true" : "false") + '">';
        h += '<span class="truncate">' + esc(w.name) + '</span>' + (picked ? icon("check", "ico-xs") : "") + "</button>";
      });
      h += "</div>";
    }
    h += "</div></div></div>";

    // 关联技能：左侧已选有序标签 + 末尾 + 号多选搜索下拉
    h += '<div><div class="row-between" style="margin-bottom:4px"><span class="subtle">关联技能（按添加顺序排前并默认选中首项）</span><span class="subtle">已选 ' + sSelIds.length + ' 项</span></div>';
    h += '<div class="tag-picker-box">';
    sSelIds.forEach(function (sid, idx) {
      var skObj = getSkill(sid);
      if (!skObj) return;
      h += '<span class="tag-pill"><span>' + (idx + 1) + ". " + esc(skObj.name) + '</span><button type="button" class="tag-pill__x" data-action="toggle-lbl-skill" data-skill-id="' + esc(sid) + '" title="移除">' + icon("x", "ico-xs") + "</button></span>";
    });
    h += '<div class="dd-wrap" data-dd-root="nlm-skill-picker"><button type="button" class="tag-picker-add dd-trigger" data-action="toggle-dd" data-dd-id="nlm-skill-picker" aria-expanded="' + (skPickerOpen ? "true" : "false") + '">' + icon("plus", "ico-xs") + " 添加技能</button>";
    if (skPickerOpen) {
      h += '<div class="dd-menu" data-stop-backdrop="1" style="min-width:260px">';
      h += '<div class="dd-search-box"><input class="input dd-search-input" data-action="search-lbl-skill-picker" value="' + esc((state.labelPickerSearch && state.labelPickerSearch.skill) || "") + '" placeholder="搜索技能名称或说明…" /></div>';
      state.data.skills.forEach(function (sk) {
        var pickedS = sSelIds.indexOf(sk.id) >= 0;
        var visS = !skQ || sk.name.toLowerCase().indexOf(skQ) >= 0 || (sk.summary || "").toLowerCase().indexOf(skQ) >= 0;
        h += '<button type="button" class="dd-item" data-lbl-skill-opt="1" data-label="' + esc(sk.name + " " + (sk.summary || "")) + '" style="' + (visS ? "" : "display:none") + '" data-action="toggle-lbl-skill" data-skill-id="' + esc(sk.id) + '" aria-selected="' + (pickedS ? "true" : "false") + '">';
        h += '<span class="truncate">' + esc(sk.name) + '</span>' + (pickedS ? icon("check", "ico-xs") : "") + "</button>";
      });
      h += "</div>";
    }
    h += "</div></div></div>";

    h += '</div><div class="modal-panel__foot"><button type="button" class="btn" data-action="close-modals">取消</button><button type="button" class="btn btn-primary" data-action="save-label-modal">' + (lmLbl.id ? "保存" : "创建") + '</button></div></div></div>';
  }

  if (state.deleteLabelModal) {
    var dlm = state.deleteLabelModal, dLbl = state.data.labels.find(function (l) { return l.id === dlm.labelId; });
    if (dLbl) {
      var relWfs = (Array.isArray(dLbl.workflowIds) ? dLbl.workflowIds : (dLbl.workflowId ? [dLbl.workflowId] : [])).map(function (wid) { return state.data.workflows.find(function (w) { return w.id === wid; }); }).filter(Boolean);
      var relSks = (Array.isArray(dLbl.skillIds) ? dLbl.skillIds : []).map(function (sid) { return getSkill(sid); }).filter(Boolean);
      h += '<div class="modal-backdrop" data-action="close-modals"><div class="modal-panel" data-stop-backdrop="1"><div class="modal-panel__head"><span>删除标签</span><button type="button" class="btn btn-xs" data-action="close-modals">' + icon("x", "ico-sm") + "</button></div>";
      h += '<div class="modal-panel__body"><div>确定要删除标签 <span class="row-gap" style="display:inline-flex;vertical-align:middle"><span class="proj-dot" style="background:' + esc(dLbl.color) + '"></span><strong>' + esc(dLbl.name) + '</strong></span> 吗？</div>';
      if (relWfs.length) h += '<div class="subtle">已关联工作流：' + esc(relWfs.map(function (w) { return w.name; }).join("、")) + "（删除后自动解除）。</div>";
      if (relSks.length) h += '<div class="subtle">已关联技能：' + esc(relSks.map(function (s) { return s.name; }).join("、")) + "（删除后自动解除）。</div>";
      h += '</div><div class="modal-panel__foot"><button type="button" class="btn" data-action="close-modals">取消</button><button type="button" class="btn btn-danger" data-action="confirm-delete-label">确认删除</button></div></div></div>';
    }
  }

  if (state.deleteWorkflowModal) {
    var dwm = state.deleteWorkflowModal, dWf = getWorkflow(dwm.wfId);
    h += '<div class="modal-backdrop" data-action="close-modals"><div class="modal-panel" data-stop-backdrop="1"><div class="modal-panel__head"><span>删除工作流</span><button type="button" class="btn btn-xs" data-action="close-modals">' + icon("x", "ico-sm") + "</button></div>";
    h += '<div class="modal-panel__body">';
    if (dwm.isLast) {
      h += '<div>「<strong>' + esc(dWf.name) + '</strong>」是当前唯一的工作流，至少需保留一条工作流，无法删除。</div>';
    } else {
      h += '<div>确定要删除工作流「<strong>' + esc(dWf.name) + '</strong>」吗？已启动的在途 Run 快照不受影响。</div>';
      if (dwm.projects.length || dwm.labels.length) {
        h += '<div style="border:1px solid var(--color-border);border-radius:var(--radius-card);padding:9px 11px;background:var(--color-surface-subtle)"><div style="font-weight:600;margin-bottom:5px">以下项目或标签正引用此工作流，删除后将自动解除绑定：</div><div class="row-gap">';
        dwm.projects.forEach(function (p) { h += '<span class="badge">项目 · ' + esc(p.name) + "</span>"; });
        dwm.labels.forEach(function (l) { h += '<span class="badge">标签 · ' + esc(l.name) + "</span>"; });
        h += "</div></div>";
      }
    }
    h += '</div><div class="modal-panel__foot">';
    if (dwm.isLast) h += '<button type="button" class="btn btn-primary" data-action="close-modals">关闭</button>';
    else h += '<button type="button" class="btn" data-action="close-modals">取消</button><button type="button" class="btn btn-danger" data-action="confirm-delete-workflow">确认删除</button>';
    h += "</div></div></div>";
  }

  if (state.deleteWfStepModal) {
    var dwsm = state.deleteWfStepModal, dWf2 = getWorkflow(dwsm.wfId), dStep = getWorkflowStep(dWf2, dwsm.stepId);
    h += '<div class="modal-backdrop" data-action="close-modals"><div class="modal-panel" data-stop-backdrop="1"><div class="modal-panel__head"><span>删除流水线节点</span><button type="button" class="btn btn-xs" data-action="close-modals">' + icon("x", "ico-sm") + "</button></div>";
    h += '<div class="modal-panel__body"><div>确定要从「' + esc(dWf2.name) + '」移除节点「<strong>' + esc(dStep.name) + '</strong>」吗？</div>';
    if (dwsm.rejectRefs.length) {
      h += '<div style="border:1px solid var(--color-border);border-radius:var(--radius-card);padding:9px 11px;background:var(--color-surface-subtle)"><div style="font-weight:600;margin-bottom:5px">以下下游节点的不通过打回目标指向该节点，删除后将清空其打回设置：</div><div class="row-gap">';
      dwsm.rejectRefs.forEach(function (s) { h += '<span class="badge">' + esc(s.name) + "</span>"; });
      h += "</div></div>";
    }
    h += '</div><div class="modal-panel__foot"><button type="button" class="btn" data-action="close-modals">取消</button><button type="button" class="btn btn-danger" data-action="confirm-delete-wf-step">确认删除</button></div></div></div>';
  }

  if (state.newSkillModal) {
    var sm = state.newSkillModal;
    h += '<div class="modal-backdrop" data-action="close-modals"><div class="modal-panel" data-stop-backdrop="1"><div class="modal-panel__head"><span>添加技能</span><button type="button" class="btn btn-xs" data-action="close-modals">' + icon("x", "ico-sm") + "</button></div>";
    h += '<div class="modal-panel__body">';
    h += '<div class="seg-ctrl" style="align-self:flex-start">';
    [["git", "仓库地址"], ["zip", "上传 ZIP"], ["local", "本地目录"]].forEach(function (tab) {
      h += '<button type="button" class="seg-ctrl__btn" data-action="set-skill-modal-mode" data-mode="' + tab[0] + '" aria-pressed="' + (sm.mode === tab[0] ? "true" : "false") + '">' + tab[1] + "</button>";
    });
    h += "</div>";
    if (sm.mode === "git") {
      h += '<div><div class="subtle" style="margin-bottom:3px">仓库或技能目录地址</div><input class="input mono" data-action="edit-nsm-url" value="' + esc(sm.url) + '" placeholder="https://github.com/owner/repo/tree/main/skills/my-skill" /></div>';
      h += '<div><div class="subtle" style="margin-bottom:3px">同名冲突策略</div>' + renderDropdown("nsm-conflict", sm.conflict, [{ value: "overwrite", label: "覆盖已有副本" }, { value: "rename", label: "自动重命名保留两份" }, { value: "skip", label: "若已存在则跳过" }], "dd-wrap--full") + "</div>";
      h += '<div class="subtle">拉取后由 RedWhisk 托管保存至 <span class="mono">~/.redwhisk/skills/</span>，支持全部智能体类型。</div>';
    } else if (sm.mode === "zip") {
      h += '<div class="row-between" style="border:1px dashed var(--color-border-strong);border-radius:var(--radius-card);padding:10px 12px;background:var(--color-surface-subtle)">';
      h += '<div><div style="font-weight:600">' + (sm.zipFileName ? esc(sm.zipFileName) : "选择 .zip 或 .skill 压缩包") + '</div><div class="subtle">' + (sm.zipFileName ? "已校验 SKILL.md 根目录与路径安全" : "压缩包根目录需包含 SKILL.md") + '</div></div>';
      h += '<button type="button" class="btn btn-sm" data-action="pick-mock-zip">' + (sm.zipFileName ? "重新选择" : "选择文件") + "</button></div>";
      h += '<div><div class="subtle" style="margin-bottom:3px">同名冲突策略</div>' + renderDropdown("nsm-conflict", sm.conflict, [{ value: "overwrite", label: "覆盖已有副本" }, { value: "rename", label: "自动重命名保留两份" }, { value: "skip", label: "若已存在则跳过" }], "dd-wrap--full") + "</div>";
      h += '<div class="subtle">解压后由 RedWhisk 托管保存至 <span class="mono">~/.redwhisk/skills/</span>，支持全部智能体类型。</div>';
    } else {
      var existingNames = {};
      state.data.skills.forEach(function (s) { existingNames[s.name] = true; });
      var candList = (state.data.localSkillCatalog || []).filter(function (c) { return !existingNames[c.name]; });
      var pickedCand = candList.find(function (c) { return c.name === sm.localSelectedName; }) || null;
      var qLoc = (sm.localSearch || "").trim().toLowerCase();
      var filteredCand = candList.filter(function (c) {
        return !qLoc || c.name.toLowerCase().indexOf(qLoc) >= 0 || c.summary.toLowerCase().indexOf(qLoc) >= 0;
      });
      var popOpen = state.openDropdownId === "nsm-local-skill";
      h += '<div><div class="row-between" style="margin-bottom:4px"><span class="subtle">技能名称（扫描本机全局目录）</span>';
      h += '<button type="button" class="btn btn-xs" data-action="scan-local-skills">' + icon("refresh", "ico-sm") + ' 刷新扫描</button></div>';
      h += '<div class="dd-wrap dd-wrap--full" data-dd-root="nsm-local-skill">';
      h += '<button type="button" class="dd-trigger" data-action="toggle-dd" data-dd-id="nsm-local-skill" aria-expanded="' + (popOpen ? "true" : "false") + '">';
      h += '<span class="truncate">' + esc(pickedCand ? pickedCand.name : "选择或搜索本机已安装技能…") + "</span>" + icon("chevronDown", "ico-sm") + "</button>";
      if (popOpen) {
        h += '<div class="dd-menu" data-stop-backdrop="1">';
        h += '<div class="dd-search-box"><input class="input dd-search-input" data-action="search-local-skill-picker" value="' + esc(sm.localSearch || "") + '" placeholder="搜索技能名称或描述…" /></div>';
        if (!filteredCand.length) h += '<div class="subtle" style="padding:8px 10px">未匹配到未添加的本机技能</div>';
        filteredCand.forEach(function (c) {
          h += '<button type="button" class="dd-item" data-local-skill-opt="1" data-action="pick-dd" data-dd-id="nsm-local-skill" data-value="' + esc(c.name) + '" aria-selected="' + (sm.localSelectedName === c.name ? "true" : "false") + '">';
          h += '<span class="truncate">' + esc(c.name) + '</span><span class="dd-item__sub">' + esc(c.agents.join(" / ")) + "</span></button>";
        });
        h += "</div>";
      }
      h += "</div></div>";
      if (pickedCand) {
        h += '<div style="border:1px solid var(--color-border);border-radius:var(--radius-card);padding:8px 10px;background:var(--color-surface-subtle)" class="stack-sm">';
        h += '<div class="row-between"><span class="subtle">扫描路径</span><span class="mono subtle">' + esc(pickedCand.location) + "</span></div>";
        h += '<div class="row-between"><span class="subtle">归属类型</span><div class="row-gap">' + pickedCand.agents.map(function (a) { return '<span class="badge">' + esc(a) + "</span>"; }).join("") + "</div></div>";
        h += '<div class="subtle">' + esc(pickedCand.summary) + "</div></div>";
      }
      h += '<div class="subtle">仅引用本机全局目录（~/.agents/skills、~/.claude/skills、~/.codex/skills），不复制到托管库。</div>';
    }
    h += '</div><div class="modal-panel__foot"><button type="button" class="btn" data-action="close-modals">取消</button><button type="button" class="btn btn-primary" data-action="save-skill-modal">' + (sm.mode === "local" ? "添加引用" : "安装并保存") + "</button></div></div></div>";
  }

  if (state.deleteSkillModal) {
    var dsm = state.deleteSkillModal, dSk = state.data.skills.find(function (s) { return s.id === dsm.skillId; });
    if (dSk) {
      h += '<div class="modal-backdrop" data-action="close-modals"><div class="modal-panel" data-stop-backdrop="1"><div class="modal-panel__head"><span>删除技能</span><button type="button" class="btn btn-xs" data-action="close-modals">' + icon("x", "ico-sm") + "</button></div>";
      h += '<div class="modal-panel__body">';
      h += '<div>确定要移除技能「<strong>' + esc(dSk.name) + '</strong>」吗？</div>';
      h += '<div class="subtle">' + (dSk.origin === "managed" ? ('将同时删除托管目录 <span class="mono">' + esc(dSk.location) + "</span> 中的副本。") : ('仅移除列表引用，不会删除本机磁盘 <span class="mono">' + esc(dSk.location) + "</span> 中的原文件。")) + "</div>";
      if (dsm.refs.length || (dsm.labelRefs && dsm.labelRefs.length)) {
        h += '<div style="border:1px solid var(--color-border);border-radius:var(--radius-card);padding:9px 11px;background:var(--color-surface-subtle)"><div style="font-weight:600;margin-bottom:5px">以下小队成员或标签正引用此技能，确认后将自动解除引用：</div><div class="row-gap">';
        dsm.refs.forEach(function (r) { h += '<span class="badge">' + esc(r.teamName + " · " + r.memberName + "（" + r.kind + "）") + "</span>"; });
        (dsm.labelRefs || []).forEach(function (l) { h += '<span class="badge">标签 · ' + esc(l.name) + "</span>"; });
        h += "</div></div>";
      }
      h += '</div><div class="modal-panel__foot"><button type="button" class="btn" data-action="close-modals">取消</button><button type="button" class="btn btn-danger" data-action="confirm-delete-skill" data-skill-id="' + esc(dSk.id) + '">确认删除</button></div></div></div>';
    }
  }

  if (state.launchModal) {
    var lm = state.launchModal, iss = getIssue(lm.issueId), wf = getWorkflow(lm.workflowId), team = getTeam(lm.teamId);
    var wfOrd = getOrderedWorkflowsForIssue(iss), wfMatchedMap = {};
    wfOrd.matchedIds.forEach(function (id) { wfMatchedMap[id] = true; });
    var skOrd = getOrderedSkillsForIssue(iss), skMatchedMap = {};
    skOrd.matchedIds.forEach(function (id) { skMatchedMap[id] = true; });
    var enabledSteps = wf.steps.filter(function (s) { return s.enabled; });
    var aiSteps = enabledSteps.filter(function (s) { return s.nodeType === "interactive" || s.nodeType === "agent"; });
    var overrideCount = Object.keys(lm.overrides || {}).length;
    h += '<div class="modal-backdrop" data-action="close-modals"><div class="modal-panel" data-stop-backdrop="1">';
    h += '<div class="modal-panel__head"><span class="row-gap"><span>启动执行</span><span class="badge mono">' + esc(iss.displayKey) + '</span></span><button type="button" class="btn btn-xs" data-action="close-modals">' + icon("x", "ico-sm") + "</button></div>";
    h += '<div class="modal-panel__body">';
    h += '<div class="launch-issue-strip">' + renderSourceIcon(iss) + '<span class="truncate" style="font-weight:600">' + esc(iss.title) + "</span></div>";
    h += '<div class="launch-mode-tabs">';
    h += '<button type="button" class="launch-mode-tab" data-action="set-launch-mode" data-mode="workflow" aria-pressed="' + (lm.mode === "workflow" ? "true" : "false") + '">' + icon("users", "ico-sm") + " 小队工作流</button>";
    h += '<button type="button" class="launch-mode-tab" data-action="set-launch-mode" data-mode="direct" aria-pressed="' + (lm.mode === "direct" ? "true" : "false") + '">' + icon("bot", "ico-sm") + " 单 Agent</button>";
    h += "</div>";
    if (lm.mode === "workflow") {
      var wfOpts = wfOrd.list.map(function (w) { return { value: w.id, label: w.name, sub: wfMatchedMap[w.id] ? "标签推荐" : "" }; });
      h += '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">';
      h += '<div><div class="subtle" style="margin-bottom:4px">工作流' + (wfOrd.matchedIds.length ? ' <span class="subtle">（已按标签优先排序）</span>' : "") + '</div>' + renderDropdown("launch-wf", lm.workflowId, wfOpts, "dd-wrap--full") + "</div>";
      h += '<div><div class="subtle" style="margin-bottom:4px">执行小队</div>' + renderDropdown("launch-team", lm.teamId, state.data.teams.map(function (t) { return { value: t.id, label: t.name }; }), "dd-wrap--full") + "</div>";
      h += "</div>";
      h += '<div class="launch-flow-preview"><span class="subtle" style="flex-shrink:0">流程</span><span class="truncate">' + esc(enabledSteps.map(function (s) { return s.name; }).join(" → ")) + "</span></div>";
      if (aiSteps.length) {
        h += '<div class="launch-adv-wrap">';
        h += '<button type="button" class="launch-adv-toggle" data-action="toggle-launch-advanced" aria-expanded="' + (lm.showAdvanced ? "true" : "false") + '">';
        h += '<span class="row-gap">' + icon(lm.showAdvanced ? "chevronDown" : "chevronRight", "ico-sm") + "<span>高级配置 · 分阶段智能体与模型</span></span>";
        h += '<span class="subtle">' + (overrideCount > 0 ? ("已自定义 " + overrideCount + " 项") : "默认继承小队") + "</span></button>";
        if (lm.showAdvanced) {
          h += '<div class="launch-adv-box">';
          if (overrideCount > 0) {
            h += '<div class="row-between"><span class="subtle">按本次执行临时覆盖阶段配置</span><button type="button" class="btn btn-xs" data-action="reset-launch-overrides">恢复默认</button></div>';
          }
          aiSteps.forEach(function (stStep) {
            var mem = getTeamMember(team, stStep.teamMemberId), ov = lm.overrides[stStep.id] || {};
            var agId = ov.agentId || (mem ? mem.agentId : "ag-claude"), ag = getAgent(agId), md = ov.model || stStep.modelOverride || (mem ? mem.model : ag.models[0]);
            h += '<div class="launch-adv-row"><strong class="truncate">' + esc(stStep.name) + '</strong><div class="row-gap" style="flex-shrink:0">';
            h += renderDropdown("lov-ag-" + stStep.id, agId, state.data.agents.map(function (a) { return { value: a.id, label: a.name }; }), "", true);
            if (ag.modelSwitchable) h += renderDropdown("lov-md-" + stStep.id, md, ag.models.map(function (m) { return { value: m, label: m }; }), "", true);
            h += "</div></div>";
          });
          h += "</div>";
        }
        h += "</div>";
      }
    } else {
      var enabledAgs = state.data.agents.filter(function (a) { return a.enabled; });
      var dAg = getAgent(lm.directAgentId || (enabledAgs[0] && enabledAgs[0].id));
      var dMd = lm.directModel || (dAg.models && dAg.models[0]) || "";
      var skOpts = skOrd.list.map(function (s) { return { value: s.id, label: s.name, sub: skMatchedMap[s.id] ? "标签推荐" : (s.origin === "local" ? "本机" : "托管") }; });
      skOpts.push({ value: "", label: "不使用技能" });
      var pickedSkill = lm.directSkillId ? getSkill(lm.directSkillId) : null;
      h += '<div style="display:grid;grid-template-columns:' + (dAg.modelSwitchable ? "1fr 1fr" : "1fr") + ';gap:10px">';
      h += '<div><div class="subtle" style="margin-bottom:4px">智能体</div>' + renderDropdown("launch-direct-ag", dAg.id, enabledAgs.map(function (a) { return { value: a.id, label: a.name }; }), "dd-wrap--full") + "</div>";
      if (dAg.modelSwitchable) {
        h += '<div><div class="subtle" style="margin-bottom:4px">模型</div>' + renderDropdown("launch-direct-md", dMd, dAg.models.map(function (m) { return { value: m, label: m }; }), "dd-wrap--full", true) + "</div>";
      }
      h += "</div>";
      h += '<div><div class="subtle" style="margin-bottom:4px">执行技能（可选' + (skOrd.matchedIds.length ? " · 已按标签优先排序并默认首项" : "") + '）</div>';
      h += renderDropdown("launch-direct-skill", lm.directSkillId || "", skOpts, "dd-wrap--full") + "</div>";
      if (pickedSkill) {
        h += '<div class="launch-flow-preview"><span class="badge">' + esc(pickedSkill.name) + '</span><span class="truncate">' + esc(pickedSkill.summary) + "</span></div>";
      }
    }
    h += '</div><div class="modal-panel__foot"><button type="button" class="btn" data-action="close-modals">取消</button><button type="button" class="btn btn-primary" data-action="confirm-launch-modal">开始执行</button></div></div></div>';
  }

  if (state.promoteModal) {
    var prm = state.promoteModal;
    h += '<div class="modal-backdrop" data-action="close-modals"><div class="modal-panel" data-stop-backdrop="1"><div class="modal-panel__head"><span>转为工作流</span><button type="button" class="btn btn-xs" data-action="close-modals">' + icon("x", "ico-sm") + '</button></div><div class="modal-panel__body"><input class="input" data-action="edit-promote-title" value="' + esc(prm.title) + '" />' + renderDropdown("promote-wf", prm.workflowId, state.data.workflows.map(function (w) { return { value: w.id, label: w.name }; }), "dd-wrap--full") + renderDropdown("promote-team", prm.teamId, state.data.teams.map(function (t) { return { value: t.id, label: t.name }; }), "dd-wrap--full") + '</div><div class="modal-panel__foot"><button type="button" class="btn" data-action="close-modals">取消</button><button type="button" class="btn btn-primary" data-action="confirm-promote-modal">确认</button></div></div></div>';
  }

  if (state.publishModal) {
    var pm = state.publishModal, pi = getIssue(pm.issueId);
    h += '<div class="modal-backdrop" data-action="close-modals"><div class="modal-panel" data-stop-backdrop="1"><div class="modal-panel__head"><span>推送 / 关联 · ' + esc(pi.displayKey) + '</span><button type="button" class="btn btn-xs" data-action="close-modals">' + icon("x", "ico-sm") + '</button></div><div class="modal-panel__body">' + renderDropdown("pub-tracker", pm.trackerKind, [{ value: "github", label: "GitHub" }, { value: "gitlab", label: "GitLab" }, { value: "multica", label: "Multica" }], "dd-wrap--full") + '<div class="muted">远端 Assignee：' + esc(state.data.profile.remoteHandle) + '（取自个人资料）</div></div><div class="modal-panel__foot"><button type="button" class="btn" data-action="close-modals">取消</button><button type="button" class="btn btn-primary" data-action="confirm-publish-modal">确认</button></div></div></div>';
  }

  if (state.rerunModal) {
    var rm = state.rerunModal, rrun = getActiveRun(getIssue(rm.issueId));
    var fi = rrun.nodes.findIndex(function (n) { return n.id === rm.nodeId; });
    h += '<div class="modal-backdrop" data-action="close-modals"><div class="modal-panel" data-stop-backdrop="1"><div class="modal-panel__head"><span>退回上游</span><button type="button" class="btn btn-xs" data-action="close-modals">' + icon("x", "ico-sm") + '</button></div><div class="modal-panel__body">' + renderDropdown("rerun-target", rm.targetNodeId, rrun.nodes.slice(0, Math.max(1, fi)).map(function (a) { return { value: a.id, label: a.name }; }), "dd-wrap--full") + '<textarea id="rerunContextInput" class="textarea" placeholder="退回原因…"></textarea></div><div class="modal-panel__foot"><button type="button" class="btn" data-action="close-modals">取消</button><button type="button" class="btn btn-primary" data-action="confirm-rerun-modal">确认退回</button></div></div></div>';
  }
  return h;
}
