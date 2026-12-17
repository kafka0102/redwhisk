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
import { IssueRunDialog } from ${src("features/issues/issue-run/issue-run-dialog")};

const out = document.getElementById("out");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitFor(read, label) {
  for (let index = 0; index < 60; index += 1) {
    const value = read();
    if (value) return value;
    await sleep(25);
  }
  throw new Error("timeout waiting for " + label);
}

function press(element) {
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    const Ctor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
    element.dispatchEvent(
      new Ctor(type, { bubbles: true, cancelable: true, button: 0, pointerType: "mouse", isPrimary: true }),
    );
  }
}

function checkNoOverflow(el, label, failures) {
  if (el.scrollWidth > el.clientWidth + 1) {
    failures.push(label + " horizontal overflow: scrollWidth=" + el.scrollWidth + " > clientWidth=" + el.clientWidth);
  }
}

function checkPortalPopup(popup, label, failures) {
  let topAncestor = popup;
  while (topAncestor.parentElement && topAncestor.parentElement !== document.body) {
    topAncestor = topAncestor.parentElement;
  }
  if (topAncestor.parentElement !== document.body) {
    failures.push(label + " not mounted under document.body");
  }
  const rect = popup.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    failures.push(label + " empty rect: " + JSON.stringify(rect));
    return;
  }
  if (rect.left < -1 || rect.top < -1 || rect.right > window.innerWidth + 1 || rect.bottom > window.innerHeight + 1) {
    failures.push(label + " clipped outside viewport: " + JSON.stringify(rect));
  }
  if (popup.scrollWidth > popup.clientWidth + 2) {
    failures.push(label + " popup horizontal overflow: " + popup.scrollWidth + " > " + popup.clientWidth);
  }
  const hit = document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
  if (!hit || !popup.contains(hit)) {
    failures.push(label + " occluded by " + (hit ? hit.tagName + "." + String(hit.className) : "none"));
  }
}

const LONG_WORKFLOW_NAME = "超长全流程自动化研发交付与质量门禁持续验证流水线配置名称";
const LONG_TEAM_NAME = "超长跨职能前端后端测试与架构评审协同执行小队名称配置";
const LONG_SKILL_NAME = "ultra-long-skill-name-for-single-agent-execution-dropdown-truncation-check-with-extra-segments-to-exceed-690px-dialog-width";
const LONG_SKILL_SUMMARY = "这是一段用于验证单 Agent 技能选择后下方 1 行摘要截断效果的超长描述文本，应当严格保持单行并在末尾显示省略号而不撑破弹窗容器宽度。";

const MOCK_PROFILES = [
  { id: 1, name: "Claude Architect", agentType: "claude", scope: "global", projectId: null, command: "claude", mode: "structured", dangerous: false, promptTemplate: "", del: 0, displayMode: "json", enabled: true, displayOrder: 1 },
  { id: 2, name: "Codex Runner", agentType: "codex", scope: "global", projectId: null, command: "codex", mode: "structured", dangerous: false, promptTemplate: "", del: 0, displayMode: "json", enabled: true, displayOrder: 2 },
];

const MOCK_SKILLS = [
  { id: 101, name: LONG_SKILL_NAME, scope: "global", projectId: null, skillPaths: [], sourceKind: "managed", sourceOrigin: "git", sourceUrl: null, managedPath: "/skills/long", contentSha256: "abc", summary: LONG_SKILL_SUMMARY },
  { id: 102, name: "code-review", scope: "global", projectId: null, skillPaths: [], sourceKind: "local", sourceOrigin: "local_scan", sourceUrl: null, managedPath: null, contentSha256: null, summary: "Dual-axis review" },
];

const MOCK_TEAMS = [
  {
    id: 1, name: LONG_TEAM_NAME, description: "", isDefault: true, enableLeader: true, leaderMemberId: 11, maxDispatchRounds: 6,
    members: [
      { id: 11, teamId: 1, name: "需求澄清", abbr: "需", avatarColor: "#2563EB", summary: "clarify", agentProfileId: 1, defaultModel: "claude-sonnet-4-5", toolPermission: "read_only", instructions: "", requiredSkillIds: [101], availableSkillIds: [102], sortOrder: 0 },
      { id: 12, teamId: 1, name: "开发实现", abbr: "开", avatarColor: "#16A34A", summary: "implement", agentProfileId: 2, defaultModel: "gpt-5.4", toolPermission: "read_write", instructions: "", requiredSkillIds: [101], availableSkillIds: [102], sortOrder: 1 },
    ],
    createdAt: 1, updatedAt: 1,
  },
];

const MOCK_WORKFLOWS = [
  {
    id: 10, name: LONG_WORKFLOW_NAME, defaultTeamId: 1, templateKey: "fullstack", isDefault: true,
    nodes: [
      { id: "clarify", name: "需求澄清", nodeType: "interactive", enabled: true, optional: false, rejectToNodeId: null, maxReworks: 1, reportMode: "card", instruction: "", teamMemberId: 11, modelOverride: null, requireConfirmAfter: false, command: "", timeoutSec: 300, approvalChecklist: "" },
      { id: "implement", name: "开发实现", nodeType: "agent", enabled: true, optional: false, rejectToNodeId: "clarify", maxReworks: 1, reportMode: "card", instruction: "", teamMemberId: 12, modelOverride: null, requireConfirmAfter: true, command: "", timeoutSec: 300, approvalChecklist: "" },
    ],
    boundProjectNames: [], createdAt: 1, updatedAt: 1,
  },
  { id: 20, name: "Bug 快速修复", defaultTeamId: 1, templateKey: "bugfix", isDefault: false, nodes: [], boundProjectNames: [], createdAt: 1, updatedAt: 1 },
];

const MOCK_ISSUE = {
  id: 101, number: 18, title: "验证智能启动弹窗跨隐藏宿主 Portal 可见性与弹层真实宽度",
  description: "", attachments: [],
  labels: [{ id: 1, name: "Feature", scope: "global", projectId: null, color: "#2563EB", workflowSkill: null, workflowIds: [10], skillIds: [101] }],
  status: "backlog", linkedSessionId: null, linkedSessionAgentProfileId: null,
  source: "local", provider: null, externalNumber: null,
};

window.__invoke = async (command, args) => {
  switch (command) {
    case "list_agent_profiles":
      return { profiles: (args?.input?.scope ?? args?.scope) === "global" ? MOCK_PROFILES : [] };
    case "list_agent_sessions":
      return { sessions: [] };
    case "get_project_git_branches":
      return { currentBranch: "main", localBranches: ["main", "feat/t05"] };
    case "list_saved_agent_skills":
      return { skills: (args?.input?.scope ?? args?.scope) === "global" ? MOCK_SKILLS : [] };
    case "get_last_used_agent_launch":
      return { agentProfileId: 1, modelId: "claude-sonnet-4-5" };
    case "list_workflow_definitions":
      return { workflows: MOCK_WORKFLOWS };
    case "list_agent_teams":
      return { teams: MOCK_TEAMS };
    case "list_agent_profile_models":
      return {
        models: [
          { modelId: "claude-sonnet-4-5", wireModel: "Claude Sonnet 4.5", isDefault: true },
          { modelId: "claude-opus-4-1", wireModel: "Claude Opus 4.1", isDefault: false },
        ],
        isReadOnly: false,
      };
    case "get_issue_detail":
      return { projection: null, linkedChangeRequests: [], writebackPending: false, writebackError: null, unavailableBanner: null, links: [], availableSources: [] };
    default:
      return undefined;
  }
};

async function runLaunchDialog(root) {
  const failures = [];
  root.render(
    <I18nProvider fixedLocale="zh">
      <div className="activity-keep-alive-host" data-testid="hidden-host" hidden>
        <IssueRunDialog
          issue={MOCK_ISSUE}
          projectId={1}
          onClose={() => undefined}
          onStarted={() => undefined}
        />
      </div>
    </I18nProvider>,
  );

  // 1. 隐藏宿主保持 display: none，而弹窗通过 Portal 挂在 document.body 且真实可见
  const hiddenHost = await waitFor(() => document.querySelector('[data-testid="hidden-host"]'), "hidden host");
  if (getComputedStyle(hiddenHost).display !== "none") {
    failures.push("hidden host expected display: none, got " + getComputedStyle(hiddenHost).display);
  }
  const dialog = await waitFor(() => document.querySelector('.issue-dialog[role="dialog"]'), "launch dialog");
  await waitFor(() => document.getElementById("run-launch-workflow") && !document.getElementById("run-launch-workflow").disabled, "workflow select enabled");
  await sleep(50);

  if (hiddenHost.contains(dialog)) failures.push("launch dialog should portal outside hidden host");
  if (!document.body.contains(dialog)) failures.push("launch dialog not mounted in document.body");
  const dialogRect = dialog.getBoundingClientRect();
  if (dialogRect.width <= 0 || dialogRect.height <= 0) failures.push("launch dialog invisible");
  checkNoOverflow(dialog, "launch dialog initial", failures);

  // 2. 小队工作流模式下打开工作流 Select 与小队 Select 测量弹层宽度与长文本截断
  const wfTrigger = document.getElementById("run-launch-workflow");
  if (wfTrigger.getBoundingClientRect().width <= 0) failures.push("workflow trigger invisible");
  wfTrigger.click();
  const wfPopup = await waitFor(
    () => document.querySelector('[data-slot="select-content"][data-open]'),
    "workflow select popup",
  );
  await sleep(40);
  checkPortalPopup(wfPopup, "workflow select popup", failures);
  if (wfPopup.getBoundingClientRect().width < wfTrigger.getBoundingClientRect().width - 1) {
    failures.push("workflow popup narrower than trigger");
  }
  const firstWfItem = wfPopup.querySelector('[data-slot="select-item"]');
  if (firstWfItem) {
    const labelSpan = firstWfItem.querySelector("span.truncate");
    if (labelSpan && labelSpan.scrollWidth <= labelSpan.clientWidth) {
      failures.push("long workflow name in popup did not truncate as expected");
    }
    firstWfItem.click();
  }
  await waitFor(() => wfTrigger.getAttribute("aria-expanded") !== "true", "workflow popup closed");
  await sleep(30);

  const teamTrigger = document.getElementById("run-launch-team");
  teamTrigger.click();
  const teamPopup = await waitFor(
    () => document.querySelector('[data-slot="select-content"][data-open]'),
    "team select popup",
  );
  await sleep(40);
  checkPortalPopup(teamPopup, "team select popup", failures);
  const firstTeamItem = teamPopup.querySelector('[data-slot="select-item"]');
  if (firstTeamItem) firstTeamItem.click();
  await waitFor(() => teamTrigger.getAttribute("aria-expanded") !== "true", "team popup closed");
  await sleep(30);

  // 3. 展开高级配置验证无水平溢出
  const advToggle = dialog.querySelector(".launch-adv-toggle");
  press(advToggle);
  const advBox = await waitFor(() => dialog.querySelector(".launch-adv-box"), "advanced override box");
  await sleep(50);
  checkNoOverflow(advBox, "advanced override box", failures);
  checkNoOverflow(dialog, "launch dialog with advanced open", failures);

  // 4. 切换单 Agent Tab，校验智能体触发器无 scope 后缀、技能标签为执行技能且不渲染摘要栏
  const directTab = [...dialog.querySelectorAll(".launch-mode-tab")].find((b) => b.textContent.includes("单 Agent"));
  press(directTab);
  const agentTrigger = await waitFor(() => document.getElementById("run-agent-profile"), "direct agent select");
  if (/\\((Global|Project)\\)/.test(agentTrigger.textContent || "")) {
    failures.push("direct agent trigger unexpectedly included scope suffix: " + agentTrigger.textContent);
  }
  const skillLabel = dialog.querySelector('label[for="run-direct-skill"]');
  if (!skillLabel || (skillLabel.textContent || "").trim() !== "执行技能") {
    failures.push("direct skill label expected 执行技能, got " + (skillLabel ? skillLabel.textContent : "missing"));
  }
  const skillTrigger = await waitFor(() => document.getElementById("run-direct-skill"), "direct skill select");
  await sleep(50);

  skillTrigger.click();
  const skillPopup = await waitFor(
    () => document.querySelector('[data-slot="select-content"][data-open]'),
    "skill select popup",
  );
  await sleep(40);
  checkPortalPopup(skillPopup, "skill select popup", failures);
  const longSkillItem = [...skillPopup.querySelectorAll('[data-slot="select-item"]')].find((el) => el.textContent.includes(LONG_SKILL_NAME));
  const codeReviewItem = [...skillPopup.querySelectorAll('[data-slot="select-item"]')].find((el) => el.textContent.includes("code-review"));
  if (!longSkillItem) {
    failures.push("longSkillItem not found in skillPopup");
  } else {
    const labelSpan = longSkillItem.querySelector("span.truncate");
    if (!labelSpan || labelSpan.scrollWidth <= labelSpan.clientWidth) {
      failures.push("long skill name in popup did not truncate: sw=" + (labelSpan && labelSpan.scrollWidth) + " cw=" + (labelSpan && labelSpan.clientWidth));
    }
    if (codeReviewItem) {
      codeReviewItem.click();
    } else {
      longSkillItem.click();
    }
  }
  await waitFor(
    () => skillTrigger.getAttribute("aria-expanded") !== "true",
    "skill popup closed (expanded=" + skillTrigger.getAttribute("aria-expanded") + ", openPopups=" + document.querySelectorAll('[data-slot="select-content"][data-open]').length + ", items=" + skillPopup.querySelectorAll('[data-slot="select-item"]').length + ")",
  );
  if (codeReviewItem) {
    await sleep(30);
    skillTrigger.click();
    const skillPopup2 = await waitFor(() => document.querySelector('[data-slot="select-content"][data-open]'), "skill select popup 2");
    const longItem2 = [...skillPopup2.querySelectorAll('[data-slot="select-item"]')].find((el) => el.textContent.includes(LONG_SKILL_NAME));
    if (longItem2) longItem2.click();
    await waitFor(() => skillTrigger.getAttribute("aria-expanded") !== "true", "skill popup 2 closed");
  }

  if (dialog.querySelector('[data-testid="launch-direct-skill-summary"]') !== null) {
    failures.push("launch-direct-skill-summary should not be rendered");
  }
  checkNoOverflow(dialog, "launch dialog direct mode", failures);

  return { failures };
}

async function main() {
  const root = createRoot(document.getElementById("root"));
  try {
    const result = await runLaunchDialog(root);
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

interface LaunchDialogMeasurement {
  failures: string[];
}

describe("Issues T05 智能启动弹窗 Portal 与下拉宽度真实浏览器验证", () => {
  let assets: ChromeReactAssets;

  beforeAll(async () => {
    assets = await buildChromeReactAssets({
      entryPath: "src/__issues-t05-launch-dialog-harness__.jsx",
      entrySource: HARNESS_SOURCE,
      tempPrefix: "redwhisk-issues-t05-launch-build-",
      moduleStubs: {
        "/command-client":
          "export async function invokeCommand(command, args) { return window.__invoke(command, args); }",
        "@tauri-apps/api/core":
          "export async function invoke(command, args) { return window.__invoke(command, args); } export function convertFileSrc(p) { return p; }",
        "@tauri-apps/api/event":
          "export async function listen() { return () => undefined; }",
        "@tauri-apps/plugin-dialog":
          "export async function open() { return null; } export async function save() { return null; }",
        "@tauri-apps/plugin-opener":
          "export async function openUrl() { return undefined; } export async function openPath() { return undefined; }",
      },
    });
  }, CHROME_REACT_BUILD_TIMEOUT_MS + 10_000);

  it("harness CSS 包含 workbench-shell.css 与 issue-detail.css 关键宿主与启动弹窗类", () => {
    const css = loadAppStylesheets([
      "src/shared/styles/workbench-shell.css",
      "src/shared/styles/issue-detail.css",
    ]);
    expect(css).toContain(".activity-keep-alive-host[hidden]");
    expect(css).toContain(".launch-flow-preview");
    expect(assets.css).toContain(".launch-flow-preview");
  });

  it(
    "在 .activity-keep-alive-host[hidden] 下 Portal 挂载可见，双模式 Select 弹层不超宽，高级配置不溢出且单 Agent 无 scope 后缀与技能摘要栏",
    async () => {
      const measured = await runChromeReactMeasurement<LaunchDialogMeasurement>(
        {
          assets,
          tempPrefix: "redwhisk-issues-t05-launch-",
          windowSize: "1280,800",
          label: "issues t05 launch dialog",
        },
      );
      expect(measured.failures).toEqual([]);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
