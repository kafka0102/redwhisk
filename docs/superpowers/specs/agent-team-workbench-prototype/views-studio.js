"use strict";

/* ==================== 工作室（独立一级入口：智能体 / 技能 / 小队 / 工作流 / 标签） ==================== */
function renderStudioView() {
  var h = '<div class="two-col-shell"><aside class="side-nav">';
  h += '<div class="side-nav__group-title">工作室</div>';
  [
    ["agents", "bot", "智能体"],
    ["skills", "wrench", "技能"],
    ["teams", "users", "小队"],
    ["workflows", "workflow", "工作流"],
    ["labels", "tag", "标签"]
  ].forEach(function (it) {
    h += '<button type="button" class="side-nav__item" data-action="set-studio-sec" data-sec="' + it[0] + '" aria-pressed="' + (state.studioSection === it[0] ? "true" : "false") + '">' + icon(it[1]) + "<span>" + it[2] + "</span></button>";
  });
  h += '</aside><div class="content-pane"><div class="content-inner">';

  if (state.studioSection === "agents") {
    var curAg = getAgent(state.selectedAgentId);
    h += '<div class="section-header"><h3>智能体</h3><div class="row-gap"><button type="button" class="btn btn-sm" data-action="refresh-agent-probe">' + icon("refresh", "ico-sm") + ' 刷新探测</button><button type="button" class="btn btn-primary" data-action="open-agent-modal">' + icon("plus", "ico-sm") + " 新建智能体</button></div></div>";
    h += '<div class="master-detail">';
    h += '<div class="master-col"><div class="master-list">';
    state.data.agents.forEach(function (ag, idx) {
      h += '<div class="agent-row" aria-current="' + (ag.id === curAg.id ? "true" : "false") + '" data-action="select-agent" data-agent-id="' + esc(ag.id) + '">';
      h += '<div class="row-gap" style="min-width:0;flex:1"><div class="agent-avatar">' + esc(ag.abbr) + '</div><div style="min-width:0;flex:1"><div class="row-gap"><span class="status-dot ' + (ag.status === "ready" ? "status-dot--ok" : "status-dot--err") + '"></span><strong class="truncate">' + esc(ag.name) + '</strong></div><div class="subtle mono truncate">' + esc(ag.command) + (ag.version !== "-" ? (" · v" + ag.version) : "") + "</div></div></div>";
      h += '<div class="row-gap" data-stop-card="1" style="flex-shrink:0">';
      if (idx > 0) h += '<button type="button" class="btn btn-xs btn-ghost" title="上移" data-action="move-agent" data-agent-id="' + esc(ag.id) + '" data-dir="-1">' + icon("arrowUp", "ico-sm") + "</button>";
      if (idx < state.data.agents.length - 1) h += '<button type="button" class="btn btn-xs btn-ghost" title="下移" data-action="move-agent" data-agent-id="' + esc(ag.id) + '" data-dir="1">' + icon("arrowDown", "ico-sm") + "</button>";
      h += '<button type="button" role="switch" class="switch" aria-checked="' + (ag.enabled ? "true" : "false") + '" data-action="toggle-agent-enabled" data-agent-id="' + esc(ag.id) + '" aria-label="启用"></button></div></div>';
    });
    h += "</div>";
    if (state.data.discoveredClis.length) {
      h += '<div class="card"><button type="button" class="card__head" style="width:100%" data-action="toggle-discovered"><span>本机发现未添加 (' + state.data.discoveredClis.length + ')</span><span>' + (state.discoveredExpanded ? "▾" : "▸") + "</span></button>";
      if (state.discoveredExpanded) {
        h += '<div class="card__body stack-sm">';
        state.data.discoveredClis.forEach(function (d) {
          h += '<div class="row-between"><div><div style="font-weight:600">' + esc(d.name) + '</div><div class="subtle mono">' + esc(d.command) + " · v" + esc(d.version) + '</div></div><button type="button" class="btn btn-xs btn-primary" data-action="add-discovered-cli" data-cli-type="' + esc(d.type) + '">添加</button></div>';
        });
        h += "</div>";
      }
      h += "</div>";
    }
    h += "</div>";

    // 右侧智能体详情
    var hasArgs = !!(curAg.launchArgs && curAg.launchArgs.length);
    var argsPopOpen = state.agentArgsPopoverId === curAg.id;
    h += '<div class="stack-md">';
    h += '<div class="card"><div class="card__head"><div class="row-gap"><div class="agent-avatar">' + esc(curAg.abbr) + '</div><span>' + esc(curAg.name) + '</span><span class="badge">' + esc(curAg.type) + '</span><span class="badge ' + (curAg.status === "ready" ? "badge--review" : "badge--danger") + '">' + (curAg.status === "ready" ? ("已就绪 · v" + esc(curAg.version)) : "未就绪") + '</span></div>';
    h += '<div class="row-gap"><button type="button" class="btn btn-xs btn-ghost" data-action="open-delete-agent-modal" data-agent-id="' + esc(curAg.id) + '">删除</button></div></div>';
    h += '<div class="card__body stack-md">';
    h += '<div style="display:grid;grid-template-columns:180px 1fr;gap:10px">';
    h += '<div><div class="subtle" style="margin-bottom:3px">类型</div>' + renderDropdown("ag-type-" + curAg.id, curAg.type, [{ value: "claude", label: "Claude Code" }, { value: "codex", label: "Codex" }, { value: "opencode", label: "OpenCode" }, { value: "grok", label: "Grok CLI" }, { value: "antigravity", label: "Antigravity CLI" }, { value: "deepseek", label: "DeepSeek Harness" }], "dd-wrap--full") + '</div>';
    h += '<div><div class="subtle" style="margin-bottom:3px">名称</div><input class="input" data-action="edit-agent-name" data-agent-id="' + esc(curAg.id) + '" value="' + esc(curAg.name) + '" /></div></div>';
    h += '<div style="display:grid;grid-template-columns:1fr auto;gap:10px;align-items:start">';
    h += '<div><div class="row-gap" style="margin-bottom:3px"><span class="subtle">命令</span>';
    if (hasArgs) {
      h += '<div class="info-pop-wrap" data-dd-root="args-pop-' + esc(curAg.id) + '">';
      h += '<button type="button" class="info-pop-trigger" title="查看启动参数" aria-label="查看启动参数" aria-expanded="' + (argsPopOpen ? "true" : "false") + '" data-action="toggle-agent-args-pop" data-agent-id="' + esc(curAg.id) + '">' + icon("info", "ico-sm") + "</button>";
      if (argsPopOpen) {
        h += '<div class="info-popover" data-stop-backdrop="1"><div class="row-between"><span class="subtle" style="font-weight:600">默认启动参数</span><button type="button" class="btn btn-xs" data-action="copy-agent-args" data-agent-id="' + esc(curAg.id) + '">' + icon("copy", "ico-sm") + ' 复制</button></div>';
        h += '<div class="info-popover__cmd mono">' + esc(curAg.command + " " + curAg.launchArgs.join(" ")) + "</div></div>";
      }
      h += "</div>";
    }
    h += '</div><div class="cmd-input-row"><input class="input mono" data-action="edit-agent-cmd" data-agent-id="' + esc(curAg.id) + '" value="' + esc(curAg.command) + '" /><button type="button" class="btn" data-action="test-agent-cmd" data-agent-id="' + esc(curAg.id) + '">测试命令</button></div>';
    if (curAg.status === "missing") h += '<div style="margin-top:4px;font-size:11.5px;color:var(--color-danger)">' + esc(curAg.lastTestMsg) + "</div>";
    h += "</div>";
    h += '<div><div class="subtle" style="margin-bottom:3px">展示形式</div><div class="seg-ctrl"><button type="button" class="seg-ctrl__btn" data-action="set-agent-display" data-agent-id="' + esc(curAg.id) + '" data-mode="json" aria-pressed="' + (curAg.displayMode === "json" ? "true" : "false") + '">结构化</button><button type="button" class="seg-ctrl__btn" data-action="set-agent-display" data-agent-id="' + esc(curAg.id) + '" data-mode="tui" aria-pressed="' + (curAg.displayMode === "tui" ? "true" : "false") + '">TUI 终端</button></div></div></div>';
    h += "</div></div>";

    h += '<div class="card"><div class="card__head"><span>模型能力（运行时自动探测）</span><button type="button" class="btn btn-xs" data-action="reprobe-agent-models" data-agent-id="' + esc(curAg.id) + '">重新探测</button></div><div class="card__body stack-sm">';
    h += '<div class="row-between"><span class="muted">模型切换</span>' + (curAg.modelSwitchable ? '<span class="badge badge--review">支持切换 · ' + curAg.models.length + ' 个可用模型</span>' : '<span class="badge">不支持切换（由 CLI 控制）</span>') + "</div>";
    h += '<div class="row-gap">' + curAg.models.map(function (m) { return '<span class="badge mono">' + esc(m) + "</span>"; }).join("") + "</div></div></div>";

    if (curAg.hookSupported) {
      h += '<div class="card"><div class="card__head"><span>终端集成（TUI Hook）</span><button type="button" class="btn btn-xs" data-action="register-agent-hook" data-agent-id="' + esc(curAg.id) + '">' + (curAg.hookRegistered ? "重新注册" : "立即注册") + "</button></div><div class='card__body row-between'><span class='muted'>本地事件回传钩子</span>" + (curAg.hookRegistered ? '<span class="badge badge--review">已注册</span>' : '<span class="badge badge--danger">未注册</span>') + "</div></div>";
    }
    h += "</div></div>";
  } else if (state.studioSection === "skills") {
    var fSkills = state.data.skills.filter(function (s) { return state.skillScopeFilter === "all" || s.scope === state.skillScopeFilter; });
    h += '<div class="section-header"><h3>技能</h3><div class="row-gap"><div class="seg-ctrl">';
    [["all", "全部"], ["global", "全局"], ["project", "项目"]].forEach(function (p) {
      h += '<button type="button" class="seg-ctrl__btn" data-action="set-skill-scope" data-val="' + p[0] + '" aria-pressed="' + (state.skillScopeFilter === p[0] ? "true" : "false") + '">' + p[1] + "</button>";
    });
    h += '</div><button type="button" class="btn btn-primary" data-action="open-skill-modal">' + icon("plus", "ico-sm") + " 添加技能</button></div></div>";
    h += '<div class="card"><table class="tbl"><thead><tr><th>名称</th><th>作用域</th><th>支持类型</th><th>来源</th><th>操作</th></tr></thead><tbody>';
    fSkills.forEach(function (sk) {
      h += "<tr><td><strong>" + esc(sk.name) + "</strong></td><td>" + (sk.scope === "global" ? "全局" : "项目") + "</td><td><div class='row-gap'>" + sk.agents.map(function (a) { return '<span class="badge">' + esc(a) + "</span>"; }).join("") + "</div></td><td class='muted'>" + esc(sk.source) + '</td><td><button type="button" class="btn btn-xs btn-ghost" data-action="delete-skill" data-skill-id="' + esc(sk.id) + '">删除</button></td></tr>';
    });
    h += "</tbody></table></div>";
  } else if (state.studioSection === "teams") {
    var curTeam = getTeam(state.selectedTeamId);
    h += '<div class="section-header"><h3>小队</h3><button type="button" class="btn btn-primary" data-action="open-new-team-modal">' + icon("plus", "ico-sm") + " 新建小队</button></div>";
    h += '<div class="master-detail master-detail--team">';
    h += '<div class="master-list">';
    state.data.teams.forEach(function (tm) {
      h += '<button type="button" class="master-item" aria-current="' + (tm.id === curTeam.id ? "true" : "false") + '" data-action="select-team" data-team-id="' + esc(tm.id) + '">';
      h += '<div class="row-between"><span class="truncate">' + esc(tm.name) + "</span>" + (tm.isDefault ? '<span class="badge">默认</span>' : "") + "</div>";
      h += '<div class="subtle">' + tm.members.length + " 名成员</div></button>";
    });
    h += "</div>";

    h += '<div class="stack-md">';
    h += '<div class="card"><div class="card__head"><input class="input" style="max-width:260px;font-weight:650" data-action="edit-team-name" data-team-id="' + esc(curTeam.id) + '" value="' + esc(curTeam.name) + '" />';
    h += '<div class="row-gap">';
    if (!curTeam.isDefault) h += '<button type="button" class="btn btn-xs" data-action="set-default-team" data-team-id="' + esc(curTeam.id) + '">设为默认</button>';
    h += '<button type="button" class="btn btn-xs" data-action="clone-team" data-team-id="' + esc(curTeam.id) + '">' + icon("copy", "ico-sm") + ' 复制</button><button type="button" class="btn btn-xs btn-ghost" data-action="delete-team" data-team-id="' + esc(curTeam.id) + '">删除</button></div></div>';
    h += '<div class="card__body stack-md">';
    h += '<div><div class="subtle" style="margin-bottom:4px">小队简介（Markdown）</div>';
    h += renderMdEditor("team-desc-" + curTeam.id, curTeam.description, "edit-team-desc", 5, 'data-team-id="' + esc(curTeam.id) + '"', "描述小队适用场景、协作规范与交付红线…") + "</div>";
    h += '<label class="row-gap" style="cursor:pointer"><input type="checkbox" data-action="toggle-team-leader" data-team-id="' + esc(curTeam.id) + '" ' + (curTeam.useLeader ? "checked" : "") + " /><span>启用可选 Leader（仅在澄清裁剪、人工 @ 指令与异常时仲裁）</span></label>";
    h += "</div></div>";

    h += '<div class="card"><div class="card__head"><span>小队成员 (' + curTeam.members.length + ')</span><button type="button" class="btn btn-sm btn-primary" data-action="open-member-drawer" data-team-id="' + esc(curTeam.id) + '">' + icon("plus", "ico-sm") + " 添加成员</button></div>";
    h += '<div class="card__body stack-sm">';
    if (!curTeam.members.length) h += '<div class="muted">暂无成员，请点击右上角添加。</div>';
    curTeam.members.forEach(function (m) {
      var ag = getAgent(m.agentId);
      h += '<div class="member-card"><div class="row-between"><div class="row-gap"><strong>' + esc(m.name) + '</strong><span class="badge">' + esc(ag.name) + " · " + esc(m.model) + '</span><span class="badge">' + esc(m.permission) + '</span></div>';
      h += '<div class="row-gap"><button type="button" class="btn btn-xs" data-action="open-member-drawer" data-team-id="' + esc(curTeam.id) + '" data-member-id="' + esc(m.id) + '">编辑</button><button type="button" class="btn btn-xs btn-ghost" data-action="delete-team-member" data-team-id="' + esc(curTeam.id) + '" data-member-id="' + esc(m.id) + '">移除</button></div></div>';
      h += '<div class="muted">' + esc(m.summary || "-") + '</div><div class="row-gap">';
      (m.requiredSkillIds || []).forEach(function (sid) { var s = getSkill(sid); if (s) h += '<span class="badge badge--review">必选: ' + esc(s.name) + "</span>"; });
      (m.availableSkillIds || []).forEach(function (sid) { var s = getSkill(sid); if (s) h += '<span class="badge">可用: ' + esc(s.name) + "</span>"; });
      h += "</div></div>";
    });
    h += "</div></div></div></div>";
  } else if (state.studioSection === "workflows") {
    if (state.workflowViewMode === "list") {
      h += '<div class="section-header"><h3>工作流</h3><button type="button" class="btn btn-primary" data-action="open-new-workflow-modal">' + icon("plus", "ico-sm") + " 新建工作流</button></div>";
      h += '<div class="card"><table class="tbl"><thead><tr><th>名称</th><th>默认小队</th><th>「进行中」流水线节点</th><th>绑定项目</th><th>操作</th></tr></thead><tbody>';
      state.data.workflows.forEach(function (wf) {
        var tm = getTeam(wf.teamId);
        var projNames = state.data.projects.filter(function (p) { return p.workflowId === wf.id; }).map(function (p) { return p.name; });
        var chain = wf.steps.filter(function (s) { return s.enabled; }).map(function (s) { return s.name + (s.optional ? "?" : "") + (s.rejectToNodeId ? "↺" : ""); }).join(" → ");
        h += "<tr><td><button type=\"button\" style=\"font-weight:650\" data-action=\"open-workflow-detail\" data-wf-id=\"" + esc(wf.id) + "\">" + esc(wf.name) + "</button>" + (wf.isDefault ? ' <span class="badge">默认</span>' : "") + "</td>";
        h += "<td>" + esc(tm.name) + "</td><td class='subtle'>" + esc(chain) + "</td><td class='muted'>" + (projNames.length ? esc(projNames.join(", ")) : "未绑定") + "</td>";
        h += '<td><div class="row-gap"><button type="button" class="btn btn-xs" data-action="open-workflow-detail" data-wf-id="' + esc(wf.id) + '">编排</button><button type="button" class="btn btn-xs" data-action="clone-workflow" data-wf-id="' + esc(wf.id) + '">复制</button><button type="button" class="btn btn-xs btn-ghost" data-action="delete-workflow" data-wf-id="' + esc(wf.id) + '">删除</button></div></td></tr>';
      });
      h += "</tbody></table></div>";
    } else {
      var wf = getWorkflow(state.selectedWorkflowId), team = getTeam(wf.teamId), selStep = getWorkflowStep(wf, state.selectedWorkflowStepId);
      var selIdx = wf.steps.findIndex(function (s) { return s.id === selStep.id; });
      var upstreamOpts = [{ value: "", label: "不打回（失败直接挂起或重试）" }].concat(wf.steps.slice(0, Math.max(0, selIdx)).map(function (s) { return { value: s.id, label: "打回至：" + s.name }; }));
      h += '<div class="section-header"><div class="row-gap"><button type="button" class="btn btn-sm" data-action="back-workflow-list">' + icon("chevronLeft", "ico-sm") + " 工作流</button><h3>" + esc(wf.name) + "</h3></div>";
      h += '<div class="row-gap"><span class="subtle">默认小队：</span>' + renderDropdown("wf-team", wf.teamId, state.data.teams.map(function (t) { return { value: t.id, label: t.name }; })) + '<button type="button" class="btn btn-sm" data-action="clone-workflow" data-wf-id="' + esc(wf.id) + '">' + icon("copy", "ico-sm") + ' 复制</button><button type="button" class="btn btn-sm btn-primary" data-action="save-workflow" data-wf-id="' + esc(wf.id) + '">保存</button></div></div>';

      h += '<div class="wf-designer"><div class="pipeline-rail">';
      h += '<div class="pipeline-anchor"><span>● 入口：Issue 进入「进行中」</span><span class="subtle">固定锚点</span></div>';
      h += '<div class="pipeline-connector"><button type="button" class="pipeline-insert-btn" data-action="insert-wf-step" data-wf-id="' + esc(wf.id) + '" data-idx="0">+ 插入</button></div>';
      wf.steps.forEach(function (step, idx) {
        var mem = step.teamMemberId ? getTeamMember(team, step.teamMemberId) : null;
        var ag = mem ? getAgent(mem.agentId) : null;
        var rejTarget = step.rejectToNodeId ? wf.steps.find(function (x) { return x.id === step.rejectToNodeId; }) : null;
        h += '<div class="pipeline-node ' + (step.enabled ? "" : "pipeline-node--off") + '" aria-current="' + (step.id === selStep.id ? "true" : "false") + '" data-action="select-wf-step" data-step-id="' + esc(step.id) + '">';
        h += '<div class="row-between"><div class="row-gap"><span class="pipeline-idx">' + (idx + 1) + '</span><span class="badge">' + esc(NODE_TYPE_LABELS[step.nodeType] || step.nodeType) + "</span><strong>" + esc(step.name) + "</strong></div>";
        h += '<div class="row-gap" data-stop-card="1">';
        if (idx > 0) h += '<button type="button" class="btn btn-xs btn-ghost" data-action="move-wf-step" data-wf-id="' + esc(wf.id) + '" data-idx="' + idx + '" data-dir="-1">' + icon("arrowUp", "ico-sm") + "</button>";
        if (idx < wf.steps.length - 1) h += '<button type="button" class="btn btn-xs btn-ghost" data-action="move-wf-step" data-wf-id="' + esc(wf.id) + '" data-idx="' + idx + '" data-dir="1">' + icon("arrowDown", "ico-sm") + "</button>";
        if (step.optional) h += '<label class="subtle row-gap"><input type="checkbox" data-action="toggle-wf-step-enabled" data-wf-id="' + esc(wf.id) + '" data-step-id="' + esc(step.id) + '" ' + (step.enabled ? "checked" : "") + " />启用</label>";
        h += "</div></div>";
        if (step.nodeType === "script") h += '<div class="subtle mono truncate">$ ' + esc(step.command || "未配置命令") + "</div>";
        else if (step.nodeType === "approval") h += '<div class="subtle">⏸ 人工确认门禁</div>';
        else h += '<div class="subtle truncate">' + esc(mem ? (mem.name + " · " + (ag ? ag.name : "") + " · " + (step.modelOverride || mem.model)) : "未指定成员") + "</div>";
        if (step.nodeType === "interactive" || step.requireConfirmAfter || rejTarget) {
          h += '<div class="row-gap">';
          if (step.nodeType === "interactive") h += '<span class="badge">⏸ 需人工点「完成本阶段」</span>';
          else if (step.requireConfirmAfter) h += '<span class="badge">⏸ 完成后人工确认</span>';
          if (rejTarget) h += '<span class="badge badge--running">↺ 不通过 → ' + esc(rejTarget.name) + " (≤" + (step.maxReworks || 3) + ")</span>";
          h += "</div>";
        }
        h += "</div>";
        h += '<div class="pipeline-connector"><button type="button" class="pipeline-insert-btn" data-action="insert-wf-step" data-wf-id="' + esc(wf.id) + '" data-idx="' + (idx + 1) + '">+ 插入</button></div>';
      });
      h += '<div class="pipeline-anchor"><span>◉ 出口：自动流转至「待验收」</span><span class="subtle">固定锚点</span></div></div>';

      // 右侧节点检查器
      h += '<div class="card"><div class="card__head"><div class="row-gap"><span class="badge">' + esc(NODE_TYPE_LABELS[selStep.nodeType]) + "</span><strong>" + esc(selStep.name) + "</strong></div>";
      if (wf.steps.length > 1) h += '<button type="button" class="btn btn-xs btn-ghost" data-action="delete-wf-step" data-wf-id="' + esc(wf.id) + '" data-step-id="' + esc(selStep.id) + '">' + icon("trash", "ico-sm") + "</button>";
      h += '</div><div class="card__body stack-md">';
      h += '<div style="display:grid;grid-template-columns:1fr 170px;gap:10px">';
      h += '<div><div class="subtle" style="margin-bottom:3px">节点名称</div><input class="input" data-action="edit-step-name" data-wf-id="' + esc(wf.id) + '" data-step-id="' + esc(selStep.id) + '" value="' + esc(selStep.name) + '" /></div>';
      h += '<div><div class="subtle" style="margin-bottom:3px">节点类型</div>' + renderDropdown("wf-step-type", selStep.nodeType, [{ value: "interactive", label: "交互会话" }, { value: "agent", label: "AI 自动" }, { value: "script", label: "脚本门禁" }, { value: "approval", label: "人工关口" }], "dd-wrap--full") + "</div></div>";
      h += '<div class="row-gap"><label class="row-gap" style="cursor:pointer"><input type="checkbox" data-action="toggle-wf-step-optional" data-wf-id="' + esc(wf.id) + '" data-step-id="' + esc(selStep.id) + '" ' + (selStep.optional ? "checked" : "") + " /><span>允许在启动时跳过（可选节点）</span></label></div>";

      if (selStep.nodeType === "interactive" || selStep.nodeType === "agent") {
        var cm = getTeamMember(team, selStep.teamMemberId), ca = cm ? getAgent(cm.agentId) : null;
        h += '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">';
        h += '<div><div class="subtle" style="margin-bottom:3px">执行小队成员</div>' + renderDropdown("wf-step-member", selStep.teamMemberId, team.members.map(function (m) { var a = getAgent(m.agentId); return { value: m.id, label: m.name, sub: a.name + " · " + m.model }; }), "dd-wrap--full") + "</div>";
        h += '<div><div class="subtle" style="margin-bottom:3px">模型覆盖</div>' + (ca && ca.modelSwitchable ? renderDropdown("wf-step-model", selStep.modelOverride, [{ value: "", label: "跟随成员默认 (" + cm.model + ")" }].concat(ca.models.map(function (md) { return { value: md, label: md }; })), "dd-wrap--full") : '<input class="input" value="跟随成员默认" disabled />') + "</div></div>";
        if (selStep.nodeType === "agent") {
          h += '<label class="row-gap" style="cursor:pointer"><input type="checkbox" data-action="toggle-step-confirm" data-wf-id="' + esc(wf.id) + '" data-step-id="' + esc(selStep.id) + '" ' + (selStep.requireConfirmAfter ? "checked" : "") + " /><span>完成后需人工确认才流转到下一节点</span></label>";
        }
      } else if (selStep.nodeType === "script") {
        h += '<div style="display:grid;grid-template-columns:1fr 120px;gap:10px">';
        h += '<div><div class="subtle" style="margin-bottom:3px">门禁命令（退出码 0 通过）</div><input class="input mono" data-action="edit-step-cmd" data-wf-id="' + esc(wf.id) + '" data-step-id="' + esc(selStep.id) + '" value="' + esc(selStep.command) + '" /></div>';
        h += '<div><div class="subtle" style="margin-bottom:3px">超时（秒）</div><input class="input mono" data-action="edit-step-timeout" data-wf-id="' + esc(wf.id) + '" data-step-id="' + esc(selStep.id) + '" value="' + esc(selStep.timeoutSec || 300) + '" /></div></div>';
      } else {
        h += '<div><div class="subtle" style="margin-bottom:3px">人工确认检查项</div><input class="input" data-action="edit-step-checklist" data-wf-id="' + esc(wf.id) + '" data-step-id="' + esc(selStep.id) + '" value="' + esc(selStep.approvalChecklist) + '" placeholder="例如：确认迁移脚本兼容性与回滚预案" /></div>';
      }

      h += '<div style="display:grid;grid-template-columns:1fr 110px 140px;gap:10px">';
      h += '<div><div class="subtle" style="margin-bottom:3px">不通过打回（仅限严格上游）</div>' + renderDropdown("wf-step-reject", selStep.rejectToNodeId, upstreamOpts, "dd-wrap--full") + "</div>";
      h += '<div><div class="subtle" style="margin-bottom:3px">返工上限</div><input class="input mono" data-action="edit-step-reworks" data-wf-id="' + esc(wf.id) + '" data-step-id="' + esc(selStep.id) + '" value="' + esc(selStep.maxReworks || 3) + '" /></div>';
      h += '<div><div class="subtle" style="margin-bottom:3px">进展汇报</div>' + renderDropdown("wf-step-report", selStep.reportMode || "card", [{ value: "card", label: "更新进度卡" }, { value: "comment", label: "另发结论评论" }, { value: "none", label: "不汇报" }], "dd-wrap--full") + "</div></div>";

      h += '<div><div class="subtle" style="margin-bottom:4px">节点任务指令（Markdown）</div>';
      h += renderMdEditor("step-inst-" + selStep.id, selStep.instruction, "edit-step-inst", 6, 'data-wf-id="' + esc(wf.id) + '" data-step-id="' + esc(selStep.id) + '"', "描述本节点目标、门禁条件与交接要求…") + "</div>";
      h += "</div></div></div>";
    }
  } else if (state.studioSection === "labels") {
    var fLabels = state.data.labels.filter(function (l) { return state.labelScopeFilter === "all" || l.scope === state.labelScopeFilter; });
    h += '<div class="section-header"><h3>标签</h3><div class="row-gap"><div class="seg-ctrl">';
    [["all", "全部"], ["global", "全局"], ["project", "项目"]].forEach(function (p) {
      h += '<button type="button" class="seg-ctrl__btn" data-action="set-label-scope" data-val="' + p[0] + '" aria-pressed="' + (state.labelScopeFilter === p[0] ? "true" : "false") + '">' + p[1] + "</button>";
    });
    h += '</div><button type="button" class="btn btn-primary" data-action="open-label-modal">' + icon("plus", "ico-sm") + " 新建标签</button></div></div>";
    h += '<div class="card"><table class="tbl"><thead><tr><th>标签</th><th>作用域</th><th>关联工作流（可选）</th><th>操作</th></tr></thead><tbody>';
    fLabels.forEach(function (lbl) {
      h += '<tr><td><span class="row-gap"><span class="proj-dot" style="background:' + esc(lbl.color) + '"></span><strong>' + esc(lbl.name) + "</strong></span></td><td>" + (lbl.scope === "global" ? "全局" : "项目") + "</td>";
      h += "<td>" + renderDropdown("lbl-wf-" + lbl.id, lbl.workflowId, [{ value: "", label: "不关联" }].concat(state.data.workflows.map(function (w) { return { value: w.id, label: w.name }; }))) + "</td>";
      h += '<td><button type="button" class="btn btn-xs btn-ghost" data-action="delete-label" data-label-id="' + esc(lbl.id) + '">删除</button></td></tr>';
    });
    h += "</tbody></table></div>";
  }
  return h + "</div></div></div>";
}
