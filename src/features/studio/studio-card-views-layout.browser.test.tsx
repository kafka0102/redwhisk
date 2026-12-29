import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { loadAppStylesheets } from "../../test/browser-stylesheets";
import {
  buildChromeReactAssets,
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  CHROME_REACT_BUILD_TIMEOUT_MS,
  runChromeReactMeasurement,
  type ChromeReactAssets,
} from "../../test/chrome-react-harness";

const ROOT = process.cwd();

function src(path: string): string {
  return JSON.stringify(resolve(ROOT, "src", path));
}

const HARNESS_SOURCE = `
import { createRoot } from "react-dom/client";
import ${src("app/app.css")};
import ${src("app/single-window/single-window-workbench-styles.css")};
import { I18nProvider } from ${src("shared/i18n/i18n")};
import { StudioActivity } from ${src("features/studio/studio-activity")};

const out = document.getElementById("out");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitForStableLayout(selector, label) {
  let lastKey = "";
  let stableCount = 0;
  return waitFor(() => {
    const el = document.querySelector(selector);
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const key = [rect.width, rect.height, el.scrollWidth, el.clientWidth]
      .map((v) => Math.round(v))
      .join(",");
    if (rect.width > 0 && key === lastKey) {
      stableCount += 1;
      if (stableCount >= 2) return el;
    } else {
      lastKey = key;
      stableCount = 0;
    }
    return false;
  }, label);
}

async function waitFor(read, label) {
  for (let index = 0; index < 60; index += 1) {
    const value = read();
    if (value) return value;
    await sleep(25);
  }
  throw new Error("timeout waiting for " + label);
}

function buttonByText(scope, text) {
  return [...scope.querySelectorAll("button")].find(
    (button) => button.textContent.trim() === text,
  );
}

function press(element) {
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    const Ctor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
    element.dispatchEvent(
      new Ctor(type, { bubbles: true, cancelable: true, button: 0, pointerType: "mouse", isPrimary: true }),
    );
  }
}

const LONG_CODE = "const payload = " + JSON.stringify("segment-".repeat(60)) + ";";
const LONG_PRE_MARKDOWN = "# 本地技能超长代码块说明\\n\\n用于验证二级详情页局部横向滚动不撑破布局。\\n\\n\`\`\`ts\\n" + LONG_CODE + "\\n\`\`\`\\n";

const MOCK_PROFILES = [
  {
    id: 1,
    name: "Claude Architect",
    agentType: "claude",
    scope: "global",
    projectId: null,
    command: "claude",
    mode: "structured",
    dangerous: false,
    promptTemplate: "",
    del: 0,
    displayMode: "json",
    enabled: true,
    displayOrder: 1,
  },
  {
    id: 2,
    name: "Codex Runner",
    agentType: "codex",
    scope: "global",
    projectId: null,
    command: "codex",
    mode: "structured",
    dangerous: false,
    promptTemplate: "",
    del: 0,
    displayMode: "json",
    enabled: true,
    displayOrder: 2,
  },
];

const MOCK_SKILLS = [
  {
    id: 101,
    name: "local-long-code-review",
    scope: "global",
    projectId: null,
    skillPaths: [
      { agentType: "codex", path: "/Users/me/.codex/skills/local-long-code-review" },
      { agentType: "claude", path: "/Users/me/.claude/skills/local-long-code-review" },
      { agentType: "opencode", path: "/Users/me/.config/opencode/skills/local-long-code-review" },
      { agentType: "grok", path: "/Users/me/.grok/skills/local-long-code-review" },
    ],
    sourceKind: "local",
    sourceOrigin: "local_scan",
    sourceUrl: null,
    managedPath: null,
    contentSha256: null,
    summary: "涵盖双轴审查与超长代码块示例，用于验证卡片摘要两行截断及二级详情页 <pre> 局部横向滚动。",
    refCount: 3,
  },
  {
    id: 102,
    name: "tdd-red-green-refactor",
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "managed",
    sourceOrigin: "git",
    sourceUrl: "https://example.com/skills/tdd",
    managedPath: "/data/skills/tdd-red-green-refactor",
    contentSha256: "sha-tdd",
    summary: "Red-green-refactor 开发闭环规范，先落失败测试再做最小实现。",
    refCount: 2,
  },
  {
    id: 103,
    name: "release-checklist",
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "managed",
    sourceOrigin: "zip",
    sourceUrl: null,
    managedPath: "/data/skills/release-checklist",
    contentSha256: "sha-release",
    summary: "桌面应用版本发布检查清单与产物签名校验步骤。",
    refCount: 0,
  },
  {
    id: 104,
    name: "diagnosing-runtime-issues",
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "local",
    sourceOrigin: "local_manual",
    sourceUrl: null,
    managedPath: null,
    contentSha256: null,
    summary: "",
    refCount: 0,
  },
];

const MOCK_TEAMS = [
  {
    id: 1,
    name: "核心研发协作小队",
    description: "# 小队规范\\n\\n严格遵循 **TDD** 与双轴代码审查流程，不跳过门禁。",
    isDefault: true,
    enableLeader: true,
    leaderMemberId: 11,
    maxDispatchRounds: 6,
    runCount: 12,
    members: [
      {
        id: 11,
        teamId: 1,
        name: "全栈架构与质量审查负责人",
        abbr: "架",
        avatarColor: "#2563EB",
        summary: "负责需求边界确认、架构评审与验收口径拆解",
        agentProfileId: 1,
        defaultModel: "claude-sonnet-4-5",
        toolPermission: "read_only",
        instructions: "只读分析仓库现状与需求边界。",
        requiredSkillIds: [101, 102],
        availableSkillIds: [103],
        sortOrder: 0,
      },
      {
        id: 12,
        teamId: 1,
        name: "前端实现",
        abbr: "前",
        avatarColor: "#16A34A",
        summary: "负责 React 组件实现与浏览器布局验证",
        agentProfileId: 2,
        defaultModel: "gpt-5.4",
        toolPermission: "read_write",
        instructions: "遵循最小改动原则。",
        requiredSkillIds: [102],
        availableSkillIds: [],
        sortOrder: 1,
      },
      {
        id: 13,
        teamId: 1,
        name: "后端与数据库",
        abbr: "后",
        avatarColor: "#9333EA",
        summary: "负责 Rust 与 SQLite 聚合查询",
        agentProfileId: null,
        defaultModel: null,
        toolPermission: "read_write",
        instructions: "严禁无迁移变更。",
        requiredSkillIds: [],
        availableSkillIds: [104],
        sortOrder: 2,
      },
      {
        id: 14,
        teamId: 1,
        name: "测试验证",
        abbr: "测",
        avatarColor: "#D97706",
        summary: "负责回归验证与门禁排查",
        agentProfileId: 2,
        defaultModel: null,
        toolPermission: "read_write",
        instructions: "",
        requiredSkillIds: [],
        availableSkillIds: [],
        sortOrder: 3,
      },
      {
        id: 15,
        teamId: 1,
        name: "发布协调",
        abbr: "发",
        avatarColor: "#DC2626",
        summary: "负责发版核验",
        agentProfileId: 1,
        defaultModel: null,
        toolPermission: "read_only",
        instructions: "",
        requiredSkillIds: [],
        availableSkillIds: [],
        sortOrder: 4,
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 2,
    name: "缺陷快速修复小队",
    description: "专注线上与回归问题定位、最小红绿修复与验证。",
    isDefault: false,
    enableLeader: true,
    leaderMemberId: null,
    maxDispatchRounds: 4,
    runCount: 3,
    members: [
      {
        id: 21,
        teamId: 2,
        name: "问题排查",
        abbr: "排",
        avatarColor: "#0F766E",
        summary: "复现根因",
        agentProfileId: 1,
        defaultModel: null,
        toolPermission: "read_only",
        instructions: "",
        requiredSkillIds: [104],
        availableSkillIds: [],
        sortOrder: 0,
      },
      {
        id: 22,
        teamId: 2,
        name: "修复工程师",
        abbr: "修",
        avatarColor: "#0284C7",
        summary: "实施最小修复",
        agentProfileId: 2,
        defaultModel: null,
        toolPermission: "read_write",
        instructions: "",
        requiredSkillIds: [102],
        availableSkillIds: [],
        sortOrder: 1,
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 3,
    name: "探索性原型小队",
    description: "",
    isDefault: false,
    enableLeader: false,
    leaderMemberId: null,
    maxDispatchRounds: 6,
    runCount: 0,
    members: [],
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 4,
    name: "发布与文档核验小队",
    description: "核对文档链接、DTO 快照与发布产物一致性。",
    isDefault: false,
    enableLeader: false,
    leaderMemberId: null,
    maxDispatchRounds: 6,
    runCount: 5,
    members: [
      {
        id: 41,
        teamId: 4,
        name: "文档校对",
        abbr: "文",
        avatarColor: "#4F46E5",
        summary: "核对文档与契约",
        agentProfileId: 1,
        defaultModel: null,
        toolPermission: "read_only",
        instructions: "",
        requiredSkillIds: [103],
        availableSkillIds: [],
        sortOrder: 0,
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  },
];

function wfNode(id, name, nodeType, extras) {
  return {
    id,
    name,
    nodeType,
    enabled: true,
    optional: false,
    rejectToNodeId: null,
    maxReworks: 1,
    reportMode: "card",
    instruction: "",
    teamMemberId: 11,
    modelOverride: null,
    requireConfirmAfter: false,
    command: "",
    timeoutSec: 300,
    approvalChecklist: "",
    subWorkflowId: null,
    ...extras,
  };
}

const MOCK_WORKFLOWS = [
  {
    id: 10,
    name: "标准全栈研发交付流水线",
    defaultTeamId: 1,
    templateKey: "fullstack",
    isDefault: true,
    nodes: [
      wfNode("clarify", "需求澄清", "interactive", {}),
      wfNode("impl", "开发实现", "agent", { rejectToNodeId: "clarify" }),
      wfNode("gate", "质量门禁", "script", { optional: true, rejectToNodeId: "impl" }),
      wfNode("approve", "人工验收", "approval", { rejectToNodeId: "impl" }),
      wfNode("sub", "子流核验", "sub_workflow", { subWorkflowId: 20 }),
      wfNode("barrier", "子任务屏障", "child_issues", { enabled: false }),
    ],
    boundProjectNames: ["redwhisk", "desktop-shell", "cli-tools"],
    runStats: { runTotal: 18, runActive: 2, successRate: 83, avgScore: 91 },
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 20,
    name: "缺陷快速修复与回归",
    defaultTeamId: 2,
    templateKey: "bugfix",
    isDefault: false,
    nodes: [
      wfNode("repro", "复现定位", "interactive", {}),
      wfNode("patch", "最小修复", "agent", { rejectToNodeId: "repro" }),
      wfNode("check", "门禁复验", "script", {}),
    ],
    boundProjectNames: ["redwhisk"],
    runStats: { runTotal: 7, runActive: 0, successRate: 100, avgScore: 95 },
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 30,
    name: "架构评审与文档更新",
    defaultTeamId: 999,
    templateKey: null,
    isDefault: false,
    nodes: [],
    boundProjectNames: [],
    runStats: { runTotal: 0, runActive: 0, successRate: null, avgScore: null },
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 40,
    name: "夜间自动巡检任务",
    defaultTeamId: 4,
    templateKey: null,
    isDefault: false,
    nodes: [
      wfNode("scan", "静态扫描", "script", {}),
      wfNode("report", "报告汇总", "agent", { optional: true }),
      wfNode("fanout", "子任务汇总", "child_issues", {}),
      wfNode("signoff", "结果签收", "approval", {}),
    ],
    boundProjectNames: ["redwhisk", "ops-panel"],
    runStats: { runTotal: 4, runActive: 1, successRate: 67, avgScore: 88 },
    createdAt: 1,
    updatedAt: 1,
  },
];

const MOCK_LABELS = [
  {
    id: 1,
    name: "跨模块架构治理与全链路质量门禁专项",
    scope: "global",
    projectId: null,
    color: "#2563EB",
    workflowSkill: null,
    workflowIds: [10, 20, 30, 40],
    skillIds: [101, 102, 103, 104],
    del: 0,
    issueStats: { total: 14, open: 6, running: 2 },
  },
  {
    id: 2,
    name: "缺陷修复",
    scope: "global",
    projectId: null,
    color: "#DC2626",
    workflowSkill: null,
    workflowIds: [20, 10],
    skillIds: [104, 102, 101],
    del: 0,
    issueStats: { total: 8, open: 3, running: 0 },
  },
  {
    id: 3,
    name: "版本发布与核验",
    scope: "global",
    projectId: null,
    color: "#16A34A",
    workflowSkill: null,
    workflowIds: [40],
    skillIds: [103],
    del: 0,
    issueStats: { total: 5, open: 0, running: 0 },
  },
  {
    id: 4,
    name: "待分类观察项",
    scope: "global",
    projectId: null,
    color: "#64748B",
    workflowSkill: null,
    workflowIds: [],
    skillIds: [],
    del: 0,
    issueStats: { total: 0, open: 0, running: 0 },
  },
];

window.__invoke = async (command, args) => {
  switch (command) {
    case "list_agent_teams":
      return { teams: MOCK_TEAMS };
    case "list_workflow_definitions":
      return { workflows: MOCK_WORKFLOWS };
    case "list_workflow_templates":
      return { templates: [] };
    case "list_agent_profiles":
      return { profiles: MOCK_PROFILES };
    case "list_saved_agent_skills":
      return { skills: MOCK_SKILLS };
    case "reconcile_saved_agent_skills":
      return { changedCount: 0 };
    case "read_saved_agent_skill_content":
      return {
        skillId: args && args.input ? args.input.id : 101,
        content: LONG_PRE_MARKDOWN,
        editable: false,
        resolvedPath: "/Users/me/.codex/skills/local-long-code-review/SKILL.md",
        contentSha256: null,
      };
    case "get_saved_agent_skill_delete_impact":
      return {
        skillId: args && args.input ? args.input.id : 101,
        sourceKind: "local",
        location: "/Users/me/.codex/skills/local-long-code-review",
        labelRefs: ["Bug"],
        teamMemberRefs: [
          { teamId: 1, teamName: "核心研发协作小队", memberId: 11, memberName: "全栈架构与质量审查负责人" },
        ],
      };
    case "list_project_labels":
      return { labels: MOCK_LABELS };
    case "list_agent_profile_models":
      return { models: [], supportsModelSwitching: false };
    default:
      return undefined;
  }
};

function describeOffenders(element, boundRect) {
  const epsilon = 1;
  return [...element.querySelectorAll("*")]
    .filter((child) => child.getBoundingClientRect().right > boundRect.right + epsilon)
    .slice(0, 5)
    .map((child) => {
      const rect = child.getBoundingClientRect();
      return (
        child.tagName +
        "." +
        String(child.className).slice(0, 48) +
        "(r=" +
        Math.round(rect.right) +
        ">b=" +
        Math.round(boundRect.right) +
        ",txt=" +
        String(child.textContent || "").trim().slice(0, 18) +
        ")"
      );
    })
    .join(",");
}

function checkNoHorizontalOverflow(element, label, failures, boundRect) {
  const epsilon = 1;
  const rect = element.getBoundingClientRect();
  if (element.scrollWidth > element.clientWidth + epsilon) {
    failures.push(
      label +
        " horizontal overflow: scrollWidth=" +
        element.scrollWidth +
        " > clientWidth=" +
        element.clientWidth +
        " offenders=" +
        describeOffenders(element, rect),
    );
  }
  if (boundRect && rect.right > boundRect.right + epsilon) {
    failures.push(label + " exceeds right bound: " + rect.right.toFixed(1) + " > " + boundRect.right.toFixed(1));
  }
}

function measureGridColumns(label, expectedCols, widthCheck, failures, metrics) {
  const menu = document.querySelector(".studio-menu");
  const body = document.querySelector(".studio-section__body");
  const container = document.querySelector(".studio-card-grid-container");
  const grid = document.querySelector(".studio-card-grid");
  if (!menu || !body || !container || !grid) {
    failures.push(label + ": missing studio layout nodes");
    return;
  }
  const menuWidth = menu.getBoundingClientRect().width;
  if (Math.abs(menuWidth - 230) > 2) {
    failures.push(label + ": default menu width expected ~230px, got " + menuWidth.toFixed(1));
  }
  const containerRect = container.getBoundingClientRect();
  const containerWidth = containerRect.width;
  if (!widthCheck(containerWidth)) {
    failures.push(label + ": unexpected .studio-card-grid-container width=" + containerWidth.toFixed(1));
  }
  const cards = [...grid.querySelectorAll(".studio-entity-card")];
  if (cards.length < 4) {
    failures.push(label + ": expected >=4 cards, got " + cards.length);
    return;
  }

  checkNoHorizontalOverflow(body, label + " .studio-section__body", failures, null);
  checkNoHorizontalOverflow(container, label + " .studio-card-grid-container", failures, body.getBoundingClientRect());
  cards.forEach((card, index) => {
    const cardRect = card.getBoundingClientRect();
    checkNoHorizontalOverflow(card, label + " card[" + index + "]", failures, containerRect);
    card
      .querySelectorAll(".studio-entity-card__tags > *, .studio-node-pill, .studio-stat-cell")
      .forEach((child, childIdx) => {
        const childRect = child.getBoundingClientRect();
        if (childRect.right > cardRect.right + 1) {
          failures.push(
            label +
              " card[" +
              index +
              "] child[" +
              childIdx +
              "] (" +
              child.tagName +
              "." +
              String(child.className).slice(0, 40) +
              " txt=" +
              String(child.textContent || "").trim().slice(0, 18) +
              ") exceeds card right: " +
              childRect.right.toFixed(1) +
              " > " +
              cardRect.right.toFixed(1),
          );
        }
      });
  });

  const rects = cards.map((card) => card.getBoundingClientRect());
  if (expectedCols === 3) {
    if (Math.abs(rects[0].top - rects[1].top) > 2 || Math.abs(rects[1].top - rects[2].top) > 2) {
      failures.push(label + ": row1 tops misaligned " + [rects[0].top, rects[1].top, rects[2].top].map((v) => v.toFixed(1)).join(","));
    }
    if (rects[0].right > rects[1].left + 1 || rects[1].right > rects[2].left + 1) {
      failures.push(label + ": row1 cards overlap horizontally");
    }
    if (rects[3].top <= rects[0].bottom - 1) {
      failures.push(label + ": card4 did not wrap to row2 (" + rects[3].top.toFixed(1) + " <= " + rects[0].bottom.toFixed(1) + ")");
    }
  } else if (expectedCols === 2) {
    if (Math.abs(rects[0].top - rects[1].top) > 2) {
      failures.push(label + ": row1 tops misaligned " + rects[0].top.toFixed(1) + "," + rects[1].top.toFixed(1));
    }
    if (rects[0].right > rects[1].left + 1) {
      failures.push(label + ": row1 cards overlap horizontally");
    }
    if (rects[2].top <= rects[0].bottom - 1) {
      failures.push(label + ": card3 did not wrap to row2 (" + rects[2].top.toFixed(1) + " <= " + rects[0].bottom.toFixed(1) + ")");
    }
  } else {
    for (let i = 1; i < rects.length; i += 1) {
      if (rects[i].top <= rects[i - 1].bottom - 1) {
        failures.push(label + ": card[" + i + "] did not stack below card[" + (i - 1) + "]");
      }
    }
  }

  metrics.push({
    label,
    expectedCols,
    menuWidth: Math.round(menuWidth * 10) / 10,
    containerWidth: Math.round(containerWidth * 10) / 10,
    cardCount: cards.length,
    cardWidths: rects.map((r) => Math.round(r.width * 10) / 10),
    cardTops: rects.map((r) => Math.round(r.top * 10) / 10),
  });
}

async function mountSection(hostWidth, section) {
  const host = document.getElementById("root");
  const root = createRoot(host);
  root.render(
    <I18nProvider fixedLocale="zh">
      <div id="studio-host" style={{ width: hostWidth, height: 860, overflow: "hidden" }}>
        <StudioActivity activeSection={section} />
      </div>
    </I18nProvider>,
  );
  await waitFor(
    () => document.querySelectorAll(".studio-entity-card").length >= 4,
    section + " cards",
  );
  await waitForStableLayout(".studio-card-grid", section + " grid layout");
  return root;
}

async function runBreakpoint(hostWidth, expectedCols, widthCheck) {
  const failures = [];
  const metrics = [];
  for (const section of ["skills", "teams", "workflows", "labels"]) {
    const root = await mountSection(hostWidth, section);
    measureGridColumns(section + "@" + hostWidth, expectedCols, widthCheck, failures, metrics);
    root.unmount();
    await waitFor(
      () => document.querySelectorAll(".studio-entity-card").length === 0,
      section + " unmount",
    );
  }
  return { failures, metrics };
}

async function runSkillDetailRoundtrip() {
  const failures = [];
  const metrics = [];
  const root = await mountSection(1440, "skills");
  measureGridColumns("skills-before-detail@1440", 3, (w) => w >= 820, failures, metrics);

  const openTrigger = await waitFor(
    () => document.querySelector('[role="button"][aria-label="查看技能 local-long-code-review"]'),
    "skill card trigger",
  );
  press(openTrigger);

  const pre = await waitFor(
    () => document.querySelector(".studio-md-preview pre"),
    "skill detail preview pre",
  );
  await waitForStableLayout(".studio-md-preview pre", "skill detail pre layout");

  const body = document.querySelector(".studio-section__body");
  const bodyRect = body.getBoundingClientRect();
  checkNoHorizontalOverflow(body, "skill detail .studio-section__body", failures, null);
  [...body.querySelectorAll(".studio-card")].forEach((card, index) => {
    checkNoHorizontalOverflow(card, "skill detail card[" + index + "]", failures, bodyRect);
  });

  const overflowX = getComputedStyle(pre).overflowX;
  if (overflowX !== "auto" && overflowX !== "scroll") {
    failures.push("skill detail pre overflow-x expected auto/scroll, got " + overflowX);
  }
  if (pre.scrollWidth <= pre.clientWidth + 1) {
    failures.push("skill detail pre not locally scrollable: " + pre.scrollWidth + " <= " + pre.clientWidth);
  }
  metrics.push({
    label: "skill-detail@1440",
    preScrollWidth: pre.scrollWidth,
    preClientWidth: pre.clientWidth,
    preOverflowX: overflowX,
    bodyScrollWidth: body.scrollWidth,
    bodyClientWidth: body.clientWidth,
  });

  const backBtn = await waitFor(() => buttonByText(document, "返回"), "back button");
  press(backBtn);
  await waitFor(
    () => document.querySelectorAll(".studio-entity-card").length >= 4,
    "skills grid after back",
  );
  await waitForStableLayout(".studio-card-grid", "skills grid layout after back");
  measureGridColumns("skills-after-back@1440", 3, (w) => w >= 820, failures, metrics);

  root.unmount();
  return { failures, metrics };
}

async function main() {
  try {
    const scenario = window.__SCENARIO__;
    let result;
    if (scenario === "cols-3") {
      result = await runBreakpoint(1440, 3, (w) => w >= 820);
    } else if (scenario === "cols-2") {
      result = await runBreakpoint(860, 2, (w) => w >= 540 && w <= 819);
    } else if (scenario === "cols-1") {
      result = await runBreakpoint(700, 1, (w) => w < 540);
    } else {
      result = await runSkillDetailRoundtrip();
    }
    out.textContent = JSON.stringify(result);
  } catch (error) {
    out.textContent = JSON.stringify({
      failures: ["harness error: " + String(error && error.message).replace(/[<>&]/g, "_")],
      metrics: [],
    });
  } finally {
    document.body.replaceChildren(out);
  }
}

void main();
`;

interface GridMetric {
  label: string;
  expectedCols?: number;
  menuWidth?: number;
  containerWidth?: number;
  cardCount?: number;
  cardWidths?: number[];
  cardTops?: number[];
  preScrollWidth?: number;
  preClientWidth?: number;
  preOverflowX?: string;
  bodyScrollWidth?: number;
  bodyClientWidth?: number;
}

interface LayoutMeasurement {
  failures: string[];
  metrics: GridMetric[];
}

function measure(
  assets: ChromeReactAssets,
  scenario: "cols-3" | "cols-2" | "cols-1" | "skill-detail-roundtrip",
  windowSize: string,
): Promise<LayoutMeasurement> {
  return runChromeReactMeasurement<LayoutMeasurement>({
    assets,
    beforeScript: `window.__SCENARIO__ = ${JSON.stringify(scenario)};`,
    extraCss: "html, body { margin: 0; padding: 0; }",
    tempPrefix: "redwhisk-studio-card-views-layout-",
    windowSize,
    label: `studio card views ${scenario}`,
  });
}

describe("Studio 卡片视图真实浏览器多断点布局实测", () => {
  let assets: ChromeReactAssets;

  beforeAll(async () => {
    assets = await buildChromeReactAssets({
      entryPath: "src/__studio-card-views-layout-harness__.jsx",
      entrySource: HARNESS_SOURCE,
      tempPrefix: "redwhisk-studio-card-views-build-",
      moduleStubs: {
        "/command-client":
          "export async function invokeCommand(command, args) { return window.__invoke(command, args); }",
        "@tauri-apps/plugin-dialog":
          "export async function open() { return null; }",
        "@tauri-apps/api/event":
          "export async function listen() { return () => undefined; }",
      },
    });
  }, CHROME_REACT_BUILD_TIMEOUT_MS + 10_000);

  it("harness CSS 包含共享卡片网格与流水线预览关键类", () => {
    const css = loadAppStylesheets(["src/shared/styles/studio.css"]);
    expect(css).toContain(".studio-card-grid-container");
    expect(css).toContain(".studio-card-grid");
    expect(assets.css).toContain(".studio-card-grid-container");
    expect(assets.css).toContain(".studio-pipeline-preview");
  });

  it(
    "1440px 宽屏下技能/小队/工作流/标签四页均为 3 列且零重叠零横向溢出",
    async () => {
      const result = await measure(assets, "cols-3", "1480,920");
      expect(result.failures).toEqual([]);
      expect(result.metrics).toHaveLength(4);
      for (const metric of result.metrics) {
        expect(metric.containerWidth).toBeGreaterThanOrEqual(820);
        expect(metric.cardCount).toBeGreaterThanOrEqual(4);
      }
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "860px 窄宽（容器 540–819px）下四页自动折为 2 列且零横向溢出",
    async () => {
      const result = await measure(assets, "cols-2", "920,920");
      expect(result.failures).toEqual([]);
      expect(result.metrics).toHaveLength(4);
      for (const metric of result.metrics) {
        expect(metric.containerWidth).toBeGreaterThanOrEqual(540);
        expect(metric.containerWidth).toBeLessThanOrEqual(819);
      }
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "700px 极窄（容器 < 540px）下四页自动折为 1 列且零横向溢出",
    async () => {
      const result = await measure(assets, "cols-1", "760,920");
      expect(result.failures).toEqual([]);
      expect(result.metrics).toHaveLength(4);
      for (const metric of result.metrics) {
        expect(metric.containerWidth).toBeLessThan(540);
      }
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "技能卡片进入二级详情页后超长 <pre> 局部横向滚动且返回后保持 3 列网格",
    async () => {
      const result = await measure(
        assets,
        "skill-detail-roundtrip",
        "1480,920",
      );
      expect(result.failures).toEqual([]);
      expect(result.metrics).toHaveLength(3);
      const detail = result.metrics[1];
      expect(detail.preScrollWidth).toBeGreaterThan(detail.preClientWidth ?? 0);
      expect(result.metrics[2].containerWidth).toBeGreaterThanOrEqual(820);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
