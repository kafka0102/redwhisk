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

async function waitFor(read, label) {
  for (let index = 0; index < 40; index += 1) {
    const value = read();
    if (value) return value;
    await sleep(20);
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
    name: "tdd",
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "managed",
    sourceOrigin: "git",
    sourceUrl: null,
    managedPath: "/skills/tdd",
    contentSha256: "abc",
    summary: "Red-green-refactor workflow skill",
  },
  {
    id: 102,
    name: "code-review",
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "managed",
    sourceOrigin: "git",
    sourceUrl: null,
    managedPath: "/skills/code-review",
    contentSha256: "def",
    summary: "Dual-axis standards and spec review",
  },
  {
    id: 103,
    name: "diagnosing-bugs",
    scope: "global",
    projectId: null,
    skillPaths: [],
    sourceKind: "local",
    sourceOrigin: "local_scan",
    sourceUrl: null,
    managedPath: null,
    contentSha256: null,
    summary: "Root cause investigation",
  },
];

const MOCK_TEAMS = [
  {
    id: 1,
    name: "默认研发小队",
    description: "# 小队规范\\n\\n严格遵循 TDD 与双轴代码审查流程，不跳过门禁。",
    isDefault: true,
    enableLeader: true,
    leaderMemberId: 11,
    maxDispatchRounds: 6,
    members: [
      {
        id: 11,
        teamId: 1,
        name: "需求澄清",
        abbr: "需",
        avatarColor: "#2563EB",
        summary: "负责需求边界确认与验收口径拆解",
        agentProfileId: 1,
        defaultModel: "claude-sonnet-4-5",
        toolPermission: "read_only",
        instructions: "只读分析仓库现状与需求边界。",
        requiredSkillIds: [101],
        availableSkillIds: [102],
        sortOrder: 0,
      },
      {
        id: 12,
        teamId: 1,
        name: "开发实现",
        abbr: "开",
        avatarColor: "#16A34A",
        summary: "负责编码实现与单元/集成测试",
        agentProfileId: 2,
        defaultModel: "gpt-5.4",
        toolPermission: "read_write",
        instructions: "遵循最小改动原则并补齐隔离测试。",
        requiredSkillIds: [101],
        availableSkillIds: [103],
        sortOrder: 1,
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  },
];

const MOCK_WORKFLOWS = [
  {
    id: 10,
    name: "标准研发交付",
    defaultTeamId: 1,
    templateKey: "fullstack",
    isDefault: true,
    nodes: [
      {
        id: "clarify",
        name: "需求澄清",
        nodeType: "interactive",
        enabled: true,
        optional: false,
        rejectToNodeId: null,
        maxReworks: 1,
        reportMode: "card",
        instruction: "与用户对齐验收标准。",
        teamMemberId: 11,
        modelOverride: null,
        requireConfirmAfter: false,
        command: "",
        timeoutSec: 300,
        approvalChecklist: "",
      },
      {
        id: "implement",
        name: "开发实现",
        nodeType: "agent",
        enabled: true,
        optional: false,
        rejectToNodeId: "clarify",
        maxReworks: 1,
        reportMode: "card",
        instruction: "按 Spec 实施红绿循环开发。",
        teamMemberId: 12,
        modelOverride: null,
        requireConfirmAfter: true,
        command: "",
        timeoutSec: 300,
        approvalChecklist: "",
      },
      {
        id: "gate",
        name: "质量门禁",
        nodeType: "script",
        enabled: true,
        optional: true,
        rejectToNodeId: "implement",
        maxReworks: 1,
        reportMode: "comment",
        instruction: "",
        teamMemberId: null,
        modelOverride: null,
        requireConfirmAfter: false,
        command: "bash scripts/check-frontend-gates.sh",
        timeoutSec: 300,
        approvalChecklist: "",
      },
    ],
    boundProjectNames: ["redwhisk"],
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 20,
    name: "Bug 快速修复",
    defaultTeamId: 1,
    templateKey: "bugfix",
    isDefault: false,
    nodes: [],
    boundProjectNames: [],
    createdAt: 1,
    updatedAt: 1,
  },
];

const MOCK_LABELS = [
  {
    id: 1,
    projectId: null,
    scope: "global",
    name: "Bug",
    color: "#E11D48",
    workflowSkill: "tdd",
    workflowIds: [10, 20],
    skillIds: [101, 102],
    del: 0,
  },
];

window.__invoke = async (command) => {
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
    case "list_project_labels":
      return { labels: MOCK_LABELS };
    case "list_agent_profile_models":
      return { models: [{ id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5" }], supportsModelSwitching: true };
    default:
      return undefined;
  }
};

function checkNoHorizontalOverflow(element, label, failures, boundRect) {
  const epsilon = 1;
  const rect = element.getBoundingClientRect();
  if (element.scrollWidth > element.clientWidth + epsilon) {
    const offenders = [...element.querySelectorAll("*")]
      .filter((child) => child.getBoundingClientRect().right > rect.right + epsilon)
      .slice(0, 5)
      .map((child) => child.tagName + "#" + child.id + "." + String(child.className).slice(0, 40) + "(r=" + Math.round(child.getBoundingClientRect().right) + ")");
    failures.push(label + " horizontal overflow: scrollWidth=" + element.scrollWidth + " > clientWidth=" + element.clientWidth + " offenders=" + offenders.join(","));
  }
  if (boundRect && rect.right > boundRect.right + epsilon) {
    failures.push(label + " exceeds container right: " + rect.right + " > " + boundRect.right);
  }
}

async function runTeams(root) {
  const failures = [];
  root.render(
    <I18nProvider fixedLocale="zh">
      <div id="studio-host" style={{ width: 1200, height: 740, overflow: "hidden" }}>
        <StudioActivity activeSection="teams" />
      </div>
    </I18nProvider>,
  );

  const teamCardBtn = await waitFor(
    () =>
      document.querySelector('[role="button"][aria-label="查看小队 默认研发小队"]'),
    "team card button",
  );
  press(teamCardBtn);

  const tabTriggers = await waitFor(() => {
    const tabs = [...document.querySelectorAll('[role="tab"]')];
    return tabs.length === 2 ? tabs : null;
  }, "team detail tabs");

  if (tabTriggers[0].textContent.trim() !== "小队规范与调度") {
    failures.push("Tab 1 expected 小队规范与调度, got " + tabTriggers[0].textContent.trim());
  }
  if (!tabTriggers[1].textContent.includes("成员配置")) {
    failures.push("Tab 2 expected 成员配置, got " + tabTriggers[1].textContent.trim());
  }

  await sleep(60);
  const body = document.querySelector(".studio-section__body");
  const bodyRect = body.getBoundingClientRect();
  checkNoHorizontalOverflow(body, "team overview body", failures, null);
  [...body.querySelectorAll(".studio-card")].forEach((card, idx) => {
    checkNoHorizontalOverflow(card, "team overview card " + idx, failures, bodyRect);
  });

  press(tabTriggers[1]);
  const masterDetail = await waitFor(
    () => document.querySelector(".studio-master-detail"),
    "team members master-detail",
  );
  await sleep(60);
  const masterRect = masterDetail.getBoundingClientRect();
  checkNoHorizontalOverflow(masterDetail, "team members master-detail", failures, bodyRect);
  [...masterDetail.querySelectorAll(".studio-card")].forEach((card, idx) => {
    checkNoHorizontalOverflow(card, "team member editor card " + idx, failures, masterRect);
  });

  return { failures };
}

async function runWorkflows(root) {
  const failures = [];
  root.render(
    <I18nProvider fixedLocale="zh">
      <div id="studio-host" style={{ width: 1200, height: 740, overflow: "hidden" }}>
        <StudioActivity activeSection="workflows" />
      </div>
    </I18nProvider>,
  );

  const arrangeBtn = await waitFor(
    () =>
      document.querySelector(
        '[role="button"][aria-label="查看工作流 标准研发交付"]',
      ),
    "workflow card button",
  );
  press(arrangeBtn);

  const designer = await waitFor(
    () => document.querySelector(".studio-wf-designer"),
    "workflow designer",
  );
  await sleep(60);

  const rail = designer.querySelector(".studio-wf-rail");
  const inspector = designer.querySelector('[aria-label="节点配置检查器"]');
  if (!rail || !inspector) {
    failures.push("workflow designer rail or inspector missing");
    return { failures };
  }

  const designerRect = designer.getBoundingClientRect();
  const railRect = rail.getBoundingClientRect();
  const inspectorRect = inspector.getBoundingClientRect();

  // 双栏并排：轨道在左，检查器在右，无互相重叠与横向溢出
  if (railRect.right > inspectorRect.left + 1) {
    failures.push("rail overlaps inspector: " + railRect.right + " > " + inspectorRect.left);
  }
  if (Math.abs(railRect.top - inspectorRect.top) > 4) {
    failures.push("rail and inspector not aligned horizontally: " + railRect.top + " vs " + inspectorRect.top);
  }
  if (inspectorRect.width < 320) {
    failures.push("inspector squeezed too narrow: " + inspectorRect.width);
  }

  // 轨道内部节点紧凑串联，无节点间 "+" 插入器
  const nodes = [...rail.querySelectorAll(".studio-wf-node")];
  if (nodes.length !== 3) {
    failures.push("expected 3 workflow nodes, got " + nodes.length);
  }
  const railButtons = [...rail.querySelectorAll("button")].filter(
    (btn) => btn.textContent.includes("添加节点") || btn.textContent.trim() === "+",
  );
  if (railButtons.length !== 1) {
    failures.push("expected exactly 1 append node button without inter-node + buttons, got " + railButtons.length);
  }

  checkNoHorizontalOverflow(designer, "workflow designer", failures, null);
  checkNoHorizontalOverflow(rail, "workflow rail", failures, designerRect);
  checkNoHorizontalOverflow(inspector, "workflow inspector", failures, designerRect);
  nodes.forEach((node, idx) => {
    checkNoHorizontalOverflow(node, "workflow node " + idx, failures, railRect);
  });

  return { failures };
}

function checkPopoverNotOccludedByFooter(popup, footer, label, failures) {
  const popupRect = popup.getBoundingClientRect();
  const footerRect = footer.getBoundingClientRect();
  const epsilon = 1;

  let portalHost = popup;
  while (portalHost.parentElement && portalHost.parentElement !== document.body) {
    portalHost = portalHost.parentElement;
  }
  if (portalHost.parentElement !== document.body) {
    failures.push(label + ": popover not mounted under document.body");
  }
  if (
    popupRect.left < -epsilon ||
    popupRect.top < -epsilon ||
    popupRect.right > window.innerWidth + epsilon ||
    popupRect.bottom > window.innerHeight + epsilon
  ) {
    failures.push(label + ": popover outside viewport " + JSON.stringify(popupRect));
  }

  const probes = [
    [popupRect.left + 6, popupRect.top + 6],
    [popupRect.right - 6, popupRect.top + 6],
    [popupRect.left + 6, popupRect.bottom - 6],
    [popupRect.right - 6, popupRect.bottom - 6],
    [(popupRect.left + popupRect.right) / 2, (popupRect.top + popupRect.bottom) / 2],
  ];

  // 若浮层与底栏在 2D 上存在投影交叉，额外探测交叉中心点确认浮层位于底栏之上（不被遮挡）
  const ixLeft = Math.max(popupRect.left, footerRect.left);
  const ixRight = Math.min(popupRect.right, footerRect.right);
  const ixTop = Math.max(popupRect.top, footerRect.top);
  const ixBottom = Math.min(popupRect.bottom, footerRect.bottom);
  if (ixRight > ixLeft + 2 && ixBottom > ixTop + 2) {
    probes.push([(ixLeft + ixRight) / 2, (ixTop + ixBottom) / 2]);
  }

  probes.forEach(([x, y], idx) => {
    const hit = document.elementFromPoint(x, y);
    if (!hit || !popup.contains(hit)) {
      failures.push(
        label +
          " probe " +
          idx +
          " occluded by " +
          (hit ? hit.tagName + "." + hit.className : "nothing"),
      );
    }
  });
}

async function runLabelsPopover(root) {
  const failures = [];
  root.render(
    <I18nProvider fixedLocale="zh">
      <div id="studio-host" style={{ width: 1200, height: 740, overflow: "hidden" }}>
        <StudioActivity activeSection="labels" />
      </div>
    </I18nProvider>,
  );

  const newBtn = await waitFor(
    () => document.querySelector('button[aria-label="新建标签"]'),
    "new label button",
  );
  press(newBtn);

  const dialog = await waitFor(() => document.querySelector('[role="dialog"]'), "label dialog");
  const footer = await waitFor(
    () => dialog.querySelector('[data-slot="dialog-footer"]'),
    "label dialog footer",
  );

  // 1. 测试「+ 添加工作流」Popover
  const addWfBtn = await waitFor(() => buttonByText(dialog, "添加工作流"), "add workflow button");
  press(addWfBtn);
  const wfPopup = await waitFor(
    () => document.querySelector('[data-slot="popover-content"]'),
    "workflow popover",
  );
  await waitFor(() => wfPopup.querySelectorAll('[role="option"]').length >= 2, "workflow options");
  await sleep(60);
  checkPopoverNotOccludedByFooter(wfPopup, footer, "workflow popover", failures);

  const wfOption = [...wfPopup.querySelectorAll('[role="option"]')].find((opt) =>
    opt.textContent.includes("标准研发交付"),
  );
  if (!wfOption) {
    failures.push("workflow option 标准研发交付 missing");
  } else {
    press(wfOption);
    await waitFor(
      () => [...dialog.querySelectorAll('[data-slot="badge"]')].some((b) => b.textContent.includes("标准研发交付")),
      "selected workflow chip",
    );
  }
  addWfBtn.click();
  await waitFor(
    () => addWfBtn.getAttribute("aria-expanded") === "false",
    "workflow popover aria-expanded false",
  );

  // 2. 测试「+ 添加技能」Popover
  const addSkillBtn = await waitFor(() => buttonByText(dialog, "添加技能"), "add skill button");
  press(addSkillBtn);
  const skillListbox = await waitFor(
    () => document.querySelector('[role="listbox"][aria-label="添加技能"]'),
    "skill listbox",
  );
  const skillPopup = skillListbox.closest('[data-slot="popover-content"]');
  await waitFor(() => skillPopup.querySelectorAll('[role="option"]').length >= 3, "skill options");
  await sleep(60);
  checkPopoverNotOccludedByFooter(skillPopup, footer, "skill popover", failures);

  const skillOption = [...skillPopup.querySelectorAll('[role="option"]')].find((opt) =>
    opt.textContent.includes("tdd"),
  );
  if (!skillOption) {
    failures.push("skill option tdd missing");
  } else {
    press(skillOption);
    await waitFor(
      () => [...dialog.querySelectorAll('[data-slot="badge"]')].some((b) => b.textContent.includes("tdd")),
      "selected skill chip",
    );
  }

  return { failures };
}

async function main() {
  const root = createRoot(document.getElementById("root"));
  try {
    let result;
    if (window.__SCENARIO__ === "teams") {
      result = await runTeams(root);
    } else if (window.__SCENARIO__ === "workflows") {
      result = await runWorkflows(root);
    } else {
      result = await runLabelsPopover(root);
    }
    out.textContent = JSON.stringify(result);
  } catch (error) {
    out.textContent = JSON.stringify({
      failures: ["harness error: " + String(error && error.message).replace(/[<>&]/g, "_")],
    });
  } finally {
    document.body.replaceChildren(out);
  }
}

void main();
`;

interface LayoutMeasurement {
  failures: string[];
}

function measure(
  assets: ChromeReactAssets,
  scenario: "teams" | "workflows" | "labels-popover",
): Promise<LayoutMeasurement> {
  return runChromeReactMeasurement<LayoutMeasurement>({
    assets,
    beforeScript: `window.__SCENARIO__ = ${JSON.stringify(scenario)};`,
    tempPrefix: "redwhisk-studio-t04-layout-",
    windowSize: "1280,800",
    label: `studio t04 ${scenario}`,
  });
}

describe("Studio T04 真实浏览器布局实测", () => {
  let assets: ChromeReactAssets;

  beforeAll(async () => {
    assets = await buildChromeReactAssets({
      entryPath: "src/__studio-t04-layout-harness__.jsx",
      entrySource: HARNESS_SOURCE,
      tempPrefix: "redwhisk-studio-t04-build-",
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

  it("harness CSS 包含 studio.css 与 issue-detail.css 关键布局类", () => {
    const css = loadAppStylesheets([
      "src/shared/styles/studio.css",
      "src/shared/styles/issue-detail.css",
    ]);
    expect(css).toContain(".studio-wf-designer");
    expect(css).toContain(".issue-dialog__footer");
    expect(assets.css).toContain(".studio-wf-designer");
  });

  it(
    "小队双 Tab（概览 + 成员花名册/编辑器）容器与子卡片不横向溢出",
    async () => {
      expect((await measure(assets, "teams")).failures).toEqual([]);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "工作流流水线轨道紧凑串联无节点间 + 按钮，且与右侧检查器双栏并排不溢出",
    async () => {
      expect((await measure(assets, "workflows")).failures).toEqual([]);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "标签弹窗 + 添加工作流/技能 Popover 浮层挂 body 且不被底栏遮挡并可点击选中",
    async () => {
      expect((await measure(assets, "labels-popover")).failures).toEqual([]);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
