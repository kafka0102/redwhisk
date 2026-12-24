import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { loadAppStylesheets } from "../../../test/browser-stylesheets";
import {
  buildChromeReactAssets,
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  CHROME_REACT_BUILD_TIMEOUT_MS,
  runChromeReactMeasurement,
  type ChromeReactAssets,
} from "../../../test/chrome-react-harness";

const ROOT = process.cwd();
const VIEWPORT_WIDTH = 1280;
const VIEWPORT_HEIGHT = 800;
const LONG_PROJECT_NAME =
  "RedWhisk-Enterprise-Super-Long-Project-Name-For-Ellipsis-Overflow-Verification-2026";

function src(path: string): string {
  return JSON.stringify(resolve(ROOT, "src", path));
}

const HARNESS_SOURCE = `
import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import ${src("app/app.css")};
import ${src("app/single-window/single-window-workbench-styles.css")};
import { I18nProvider } from ${src("shared/i18n/i18n")};
import { IssueEditablePage } from ${src("features/issues/issue-detail/issue-editable-page")};

const out = document.getElementById("out");
const scenario = window.__SCENARIO__;
const LONG_PROJECT_NAME = ${JSON.stringify(LONG_PROJECT_NAME)};
const VIEWPORT_WIDTH = ${VIEWPORT_WIDTH};
const VIEWPORT_HEIGHT = ${VIEWPORT_HEIGHT};
const NOW = 1_700_000_000_000;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitFor(read, label) {
  for (let index = 0; index < 80; index += 1) {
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
      new Ctor(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerType: "mouse",
        isPrimary: true,
      }),
    );
  }
}

function round(value) {
  return Math.round(value * 100) / 100;
}

window.__invoke = async (command) => {
  if (command === "get_project_issue_source_settings") {
    return {
      projectId: 7,
      issueSourceMode: "mixed",
      issueDisplayMode: "board",
      issueSyncScope: "all_open",
      issueSyncLabel: null,
      issueSyncEnabled: true,
      issueSyncIntervalSeconds: 300,
      issueWritebackCloseOnComplete: true,
      issueWritebackCloseOnPrMerge: true,
      issueWritebackComment: true,
      issueCreateSource: "local",
      issueProgressMode: "card",
      localIssueCount: 3,
      remoteIssueCount: 2,
      connection: {
        provider: "github",
        hostUrl: "https://github.com",
        repoPath: "acme/redwhisk",
        login: "alice",
        cliInstalled: true,
        cliAuthenticated: true,
        authStatus: "ready",
        checkedAt: NOW,
      },
    };
  }
  if (command === "update_project_issue_source_settings") {
    return undefined;
  }
  return undefined;
};

const AVAILABLE_LABELS = [
  {
    id: 1,
    name: "bug",
    scope: "global",
    projectId: null,
    color: "#2563EB",
    workflowSkill: null,
    workflowIds: [],
    skillIds: [],
  },
  {
    id: 2,
    name: "ui",
    scope: "global",
    projectId: null,
    color: "#16A34A",
    workflowSkill: null,
    workflowIds: [],
    skillIds: [],
  },
];

const EDIT_ISSUE = {
  id: 108,
  number: 42,
  projectId: 7,
  title: "重构编辑页全宽双栏信息卡片",
  description: "验证编辑态顶栏、双栏、单卡字段与标签向下展开。",
  attachments: [],
  labels: [AVAILABLE_LABELS[0]],
  status: "running",
  source: "remote",
  provider: "github",
  externalNumber: 108,
  remoteState: "open",
  remoteLabels: [],
  syncStatus: "synced",
  remoteClosedWhileRunning: false,
  remoteReopened: false,
  pullRequestUrl: null,
  remoteAssignee: null,
  linkedSessionId: null,
  linkedSessionStatus: null,
  linkedSessionAttention: null,
  linkedSessionLogPath: null,
  linkedSessionLatestOutput: null,
  linkedSessionAgentProfileId: null,
  linkedSessionDisplayMode: null,
  linkedSessionProviderSessionId: null,
  linkedSessionAgentType: null,
  createdAt: NOW - 60_000,
  updatedAt: NOW - 30_000,
  statusChangedAt: NOW - 30_000,
};

function EditableHarness({ mode }) {
  const titleInputRef = useRef(null);
  const [form, setForm] = useState(() =>
    mode === "edit"
      ? {
          title: EDIT_ISSUE.title,
          description: EDIT_ISSUE.description,
          attachments: [],
          labelIds: [1],
          initialStatus: "backlog",
        }
      : {
          title: "",
          description: "",
          attachments: [],
          labelIds: [1],
          initialStatus: "backlog",
        },
  );
  return (
    <I18nProvider fixedLocale="zh">
      <div
        style={{
          width: "100vw",
          height: "100vh",
          display: "grid",
          gridTemplateRows: "minmax(0, 1fr)",
        }}
      >
        <main className="activity-surface activity-surface--issues">
          <IssueEditablePage
            availableLabels={AVAILABLE_LABELS}
            errorMessage={null}
            form={form}
            isLoadingLabels={false}
            isSaving={false}
            labelsErrorMessage={null}
            mode={mode}
            projectColor="#16a34a"
            projectId={7}
            projectName={LONG_PROJECT_NAME}
            selectedIssue={mode === "edit" ? EDIT_ISSUE : null}
            stageSettings={{
              enablePlanningStage: true,
              enableBlockedStage: false,
              enableCancelledStage: false,
            }}
            titleError={null}
            titleInputRef={titleInputRef}
            onCancel={() => undefined}
            onDownloadAttachment={() => undefined}
            onFormChange={setForm}
            onPreviewAttachment={() => undefined}
            onRemoveAttachment={() => undefined}
            onSelectAttachment={async () => null}
            onSubmit={(event) => event.preventDefault()}
          />
        </main>
      </div>
    </I18nProvider>
  );
}

async function runMeasurement(root) {
  const mode = scenario.mode;
  const failures = [];
  const metrics = { mode };

  root.render(<EditableHarness mode={mode} />);

  const page = await waitFor(
    () => document.querySelector(".issue-page--editable"),
    "editable page",
  );
  if (mode === "create") {
    await waitFor(
      () => page.querySelector('[role="combobox"][aria-label="来源"]'),
      "create source combobox",
    );
    await waitFor(
      () => page.querySelector('[role="combobox"][aria-label="初始阶段"]'),
      "initial stage combobox",
    );
  } else {
    await waitFor(
      () => page.querySelector(".issue-info-card__stage-badge"),
      "edit stage badge",
    );
  }
  await waitFor(() => {
    const h = page.querySelector("header.issue-surface-header--fullscreen");
    const p = page.querySelector(".issue-info-card__project-name");
    return Boolean(
      h && p && h.getBoundingClientRect().width > 0 && p.clientWidth > 0,
    );
  }, "editable layout settled");

  // 1. 顶栏铺满整窗宽，padding 左右各 10px，高 52px，不含项目名
  const header = page.querySelector("header.issue-surface-header--fullscreen");
  if (!header) {
    failures.push("missing editable header");
  } else {
    const headerRect = header.getBoundingClientRect();
    const headerStyle = window.getComputedStyle(header);
    const headerPaddingLeft = parseFloat(headerStyle.paddingLeft);
    const headerPaddingRight = parseFloat(headerStyle.paddingRight);
    metrics.header = {
      width: round(headerRect.width),
      height: round(headerRect.height),
      paddingLeft: round(headerPaddingLeft),
      paddingRight: round(headerPaddingRight),
      containsProjectName: (header.textContent || "").includes(LONG_PROJECT_NAME),
      hasInitialStageCombobox: Boolean(
        header.querySelector('[role="combobox"][aria-label="初始阶段"]'),
      ),
    };
    if (Math.abs(headerRect.width - VIEWPORT_WIDTH) > 0.5) {
      failures.push("header width expected " + VIEWPORT_WIDTH + ", got " + headerRect.width);
    }
    if (Math.abs(headerPaddingLeft - 10) > 0.5) {
      failures.push("header paddingLeft expected 10, got " + headerPaddingLeft);
    }
    if (Math.abs(headerPaddingRight - 10) > 0.5) {
      failures.push("header paddingRight expected 10, got " + headerPaddingRight);
    }
    if (Math.abs(headerRect.height - 52) > 0.5) {
      failures.push("header height expected 52, got " + headerRect.height);
    }
    if (metrics.header.containsProjectName) {
      failures.push("header should not contain project name");
    }
    if (metrics.header.hasInitialStageCombobox) {
      failures.push("header should not contain initial stage combobox");
    }
  }

  // 2. 全宽双栏：左 880 + 右 400 = 1280，左右相邻零留白居中
  const body = page.querySelector(".issue-page__body--editable-fullscreen");
  const shell = page.querySelector(".issue-page__content-shell--editable");
  const side = page.querySelector(".issue-page__side--editable");
  if (!body || !shell || !side) {
    failures.push("missing editable dual-column containers");
  } else {
    const bodyRect = body.getBoundingClientRect();
    const shellRect = shell.getBoundingClientRect();
    const sideRect = side.getBoundingClientRect();
    metrics.columns = {
      bodyWidth: round(bodyRect.width),
      leftLeft: round(shellRect.left),
      leftWidth: round(shellRect.width),
      leftRight: round(shellRect.right),
      sideLeft: round(sideRect.left),
      sideWidth: round(sideRect.width),
      sideRight: round(sideRect.right),
      totalWidth: round(shellRect.width + sideRect.width),
      gutter: round(sideRect.left - shellRect.right),
    };
    if (Math.abs(bodyRect.width - VIEWPORT_WIDTH) > 0.5) {
      failures.push("body width expected " + VIEWPORT_WIDTH + ", got " + bodyRect.width);
    }
    if (Math.abs(shellRect.left) > 0.5) {
      failures.push("left column left expected 0, got " + shellRect.left);
    }
    if (Math.abs(sideRect.width - 400) > 0.5) {
      failures.push("side column width expected 400, got " + sideRect.width);
    }
    if (Math.abs(shellRect.width - 880) > 0.5) {
      failures.push("left column width expected 880, got " + shellRect.width);
    }
    if (Math.abs(shellRect.width + sideRect.width - VIEWPORT_WIDTH) > 0.5) {
      failures.push("dual column total width expected " + VIEWPORT_WIDTH + ", got " + (shellRect.width + sideRect.width));
    }
    if (Math.abs(sideRect.left - shellRect.right) > 0.5) {
      failures.push("columns should touch with 0 gap, got " + (sideRect.left - shellRect.right));
    }
    if (Math.abs(sideRect.right - VIEWPORT_WIDTH) > 0.5) {
      failures.push("side column right expected " + VIEWPORT_WIDTH + ", got " + sideRect.right);
    }
  }

  // 3. 标题输入框占满左栏内容宽且高 38px；左侧无旧标题行或标签栏
  const titleInput = page.querySelector("#issue-title");
  if (!titleInput || !shell) {
    failures.push("missing #issue-title input");
  } else {
    const titleRect = titleInput.getBoundingClientRect();
    const shellRect = shell.getBoundingClientRect();
    const shellStyle = window.getComputedStyle(shell);
    const contentWidth =
      shellRect.width -
      parseFloat(shellStyle.paddingLeft) -
      parseFloat(shellStyle.paddingRight);
    metrics.title = {
      width: round(titleRect.width),
      leftContentWidth: round(contentWidth),
      height: round(titleRect.height),
      hasLegacyTitleRow: Boolean(shell.querySelector(".issue-create-title-row")),
      hasLeftLabelPicker: Boolean(shell.querySelector(".issue-label-picker")),
    };
    if (Math.abs(titleRect.width - contentWidth) > 1) {
      failures.push("title input width expected " + contentWidth + ", got " + titleRect.width);
    }
    if (Math.abs(titleRect.height - 38) > 0.5) {
      failures.push("title input height expected 38, got " + titleRect.height);
    }
    if (metrics.title.hasLegacyTitleRow) {
      failures.push("left shell should not contain .issue-create-title-row");
    }
    if (metrics.title.hasLeftLabelPicker) {
      failures.push("left shell should not contain .issue-label-picker");
    }
  }

  // 4. 右侧单卡「Issue 信息」，首字段「项目」，字段垂直间距 12px
  const cards = side ? [...side.querySelectorAll(".session-issue-panel__card")] : [];
  const card = cards[0] || null;
  if (cards.length !== 1 || !card) {
    failures.push("expected exactly 1 side card, got " + cards.length);
  } else {
    const cardRect = card.getBoundingClientRect();
    const fieldsContainer = card.querySelector(".issue-info-card__fields");
    const fields = fieldsContainer
      ? [...fieldsContainer.querySelectorAll(":scope > .issue-info-card__field")]
      : [];
    const labels = fields.map((field) =>
      (field.querySelector(".issue-info-card__label")?.textContent || "").trim(),
    );
    const computedGap = fieldsContainer
      ? parseFloat(window.getComputedStyle(fieldsContainer).rowGap)
      : NaN;
    const measuredGaps = [];
    for (let i = 1; i < fields.length; i += 1) {
      const prevRect = fields[i - 1].getBoundingClientRect();
      const currRect = fields[i].getBoundingClientRect();
      measuredGaps.push(round(currRect.top - prevRect.bottom));
    }
    const projectNameEl = card.querySelector(".issue-info-card__project-name");
    metrics.card = {
      count: cards.length,
      right: round(cardRect.right),
      scrollWidth: round(card.scrollWidth),
      clientWidth: round(card.clientWidth),
      labels,
      computedRowGap: round(computedGap),
      measuredGaps,
      projectNameScrollWidth: projectNameEl ? projectNameEl.scrollWidth : 0,
      projectNameClientWidth: projectNameEl ? projectNameEl.clientWidth : 0,
    };
    const expectedLabels =
      mode === "create"
        ? ["项目", "来源", "初始阶段", "标签"]
        : ["项目", "来源", "当前阶段", "标签"];
    if (labels.join("|") !== expectedLabels.join("|")) {
      failures.push("unexpected field labels: " + labels.join("|") + " expected " + expectedLabels.join("|"));
    }
    if (Math.abs(computedGap - 12) > 0.5) {
      failures.push("fields computed rowGap expected 12, got " + computedGap);
    }
    measuredGaps.forEach((gap, idx) => {
      if (Math.abs(gap - 12) > 0.5) {
        failures.push("measured gap[" + idx + "] expected 12, got " + gap);
      }
    });
    if (!projectNameEl) {
      failures.push("missing project name element");
    } else if (projectNameEl.scrollWidth <= projectNameEl.clientWidth) {
      failures.push(
        "long project name did not truncate: scrollWidth=" +
          projectNameEl.scrollWidth +
          " <= clientWidth=" +
          projectNameEl.clientWidth,
      );
    }
    if (cardRect.right > VIEWPORT_WIDTH + 0.5) {
      failures.push("card exceeds viewport right bound: " + cardRect.right);
    }
    if (card.scrollWidth > card.clientWidth + 1) {
      failures.push("card overflows horizontally: " + card.scrollWidth + " > " + card.clientWidth);
    }
  }

  // 5. 新建态：「来源」与「初始阶段」触发器高度 28px，真实打开 Base UI Portal「来源」弹层测 <SelectItem> <= 29px
  if (mode === "create" && card) {
    const sourceTrigger = card.querySelector('[role="combobox"][aria-label="来源"]');
    const stageTrigger = card.querySelector('[role="combobox"][aria-label="初始阶段"]');
    if (!sourceTrigger || !stageTrigger) {
      failures.push("missing create source or initial stage trigger");
    } else {
      const sourceHeight = sourceTrigger.getBoundingClientRect().height;
      const stageHeight = stageTrigger.getBoundingClientRect().height;
      metrics.triggers = {
        sourceHeight: round(sourceHeight),
        stageHeight: round(stageHeight),
      };
      if (sourceHeight < 27 || sourceHeight > 29) {
        failures.push("source trigger height expected 27..29, got " + sourceHeight);
      }
      if (stageHeight < 27 || stageHeight > 29) {
        failures.push("initial stage trigger height expected 27..29, got " + stageHeight);
      }

      sourceTrigger.click();
      const popup = await waitFor(() => {
        const el = document.querySelector('[data-slot="select-content"][data-open]');
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        const itemCount = el.querySelectorAll('[data-slot="select-item"]').length;
        return rect.height > 0 && rect.top > 0 && itemCount >= 2 ? el : null;
      }, "source select portal popup");
      const isPortal = document.body.contains(popup) && !card.contains(popup);
      const popupRect = popup.getBoundingClientRect();
      const items = [...popup.querySelectorAll('[data-slot="select-item"]')];
      const itemMetrics = items.map((item) => ({
        text: (item.textContent || "").trim(),
        height: round(item.getBoundingClientRect().height),
      }));
      metrics.sourcePortal = {
        isPortal,
        popupRect: {
          top: round(popupRect.top),
          bottom: round(popupRect.bottom),
          left: round(popupRect.left),
          right: round(popupRect.right),
        },
        items: itemMetrics,
      };
      if (!isPortal) {
        failures.push("source select popup is not mounted in a body portal");
      }
      if (items.length < 2) {
        failures.push("expected at least 2 source select items, got " + items.length);
      }
      itemMetrics.forEach((item) => {
        if (item.height > 29) {
          failures.push("source select item '" + item.text + "' height expected <= 29, got " + item.height);
        }
      });
      if (
        popupRect.top < -0.5 ||
        popupRect.left < -0.5 ||
        popupRect.right > VIEWPORT_WIDTH + 0.5 ||
        popupRect.bottom > VIEWPORT_HEIGHT + 0.5
      ) {
        failures.push("source select popup clipped outside viewport: " + JSON.stringify(metrics.sourcePortal.popupRect));
      }

      items[0].click();
      await waitFor(
        () =>
          sourceTrigger.getAttribute("aria-expanded") !== "true" &&
          !document.querySelector('[data-slot="select-content"][data-open]'),
        "source select popup closed",
      );
    }
  } else if (card) {
    const hasSourceCombobox = Boolean(card.querySelector('[role="combobox"][aria-label="来源"]'));
    const hasStageCombobox = Boolean(card.querySelector('[role="combobox"][aria-label="初始阶段"]'));
    const sourceReadonly = (card.querySelector(".issue-info-card__source-readonly")?.textContent || "").trim();
    const stageBadge = (card.querySelector(".issue-info-card__stage-badge")?.textContent || "").trim();
    metrics.editReadonly = {
      hasSourceCombobox,
      hasStageCombobox,
      sourceReadonly,
      stageBadge,
    };
    if (hasSourceCombobox || hasStageCombobox) {
      failures.push("edit mode should not render source or initial stage combobox");
    }
    if (sourceReadonly !== "GitHub #108") {
      failures.push("edit mode source readonly expected 'GitHub #108', got '" + sourceReadonly + "'");
    }
    if (stageBadge !== "进行中") {
      failures.push("edit mode stage badge expected '进行中', got '" + stageBadge + "'");
    }
  }

  // 6. 真实打开标签菜单，验证向下展开且不裁出视口顶部
  if (card) {
    const labelTrigger = card.querySelector('button[aria-label="添加标签"]');
    if (!labelTrigger) {
      failures.push("missing label trigger button");
    } else {
      const triggerRect = labelTrigger.getBoundingClientRect();
      press(labelTrigger);
      const labelMenu = await waitFor(() => {
        const el = card.querySelector(".issue-label-picker__menu--side");
        return el && el.getBoundingClientRect().height > 0 ? el : null;
      }, "label picker side menu");
      const menuRect = labelMenu.getBoundingClientRect();
      metrics.labelMenu = {
        triggerBottom: round(triggerRect.bottom),
        menuTop: round(menuRect.top),
        menuBottom: round(menuRect.bottom),
        menuLeft: round(menuRect.left),
        menuRight: round(menuRect.right),
      };
      if (menuRect.top < triggerRect.bottom - 0.5) {
        failures.push(
          "label menu did not open below trigger: menuTop=" +
            menuRect.top +
            " < triggerBottom=" +
            triggerRect.bottom,
        );
      }
      if (menuRect.top < 0) {
        failures.push("label menu clipped above viewport top: " + menuRect.top);
      }
      if (menuRect.bottom > VIEWPORT_HEIGHT + 0.5) {
        failures.push("label menu clipped below viewport bottom: " + menuRect.bottom);
      }
      if (menuRect.right > VIEWPORT_WIDTH + 0.5) {
        failures.push("label menu clipped past viewport right: " + menuRect.right);
      }
    }
  }

  return { failures, metrics };
}

async function main() {
  const root = createRoot(document.getElementById("root"));
  try {
    out.textContent = JSON.stringify(await runMeasurement(root));
  } catch (error) {
    out.textContent = JSON.stringify({
      failures: ["harness error: " + String(error && error.message).replace(/[<>&]/g, "_")],
      metrics: null,
    });
  } finally {
    document.body.replaceChildren(out);
  }
}

void main();
`;

interface EditableLayoutMeasurement {
  failures: string[];
  metrics: {
    mode: "create" | "edit";
    header?: {
      width: number;
      height: number;
      paddingLeft: number;
      paddingRight: number;
      containsProjectName: boolean;
      hasInitialStageCombobox: boolean;
    };
    columns?: {
      bodyWidth: number;
      leftLeft: number;
      leftWidth: number;
      leftRight: number;
      sideLeft: number;
      sideWidth: number;
      sideRight: number;
      totalWidth: number;
      gutter: number;
    };
    title?: {
      width: number;
      leftContentWidth: number;
      height: number;
      hasLegacyTitleRow: boolean;
      hasLeftLabelPicker: boolean;
    };
    card?: {
      count: number;
      right: number;
      scrollWidth: number;
      clientWidth: number;
      labels: string[];
      computedRowGap: number;
      measuredGaps: number[];
      projectNameScrollWidth: number;
      projectNameClientWidth: number;
    };
    triggers?: {
      sourceHeight: number;
      stageHeight: number;
    };
    sourcePortal?: {
      isPortal: boolean;
      popupRect: { top: number; bottom: number; left: number; right: number };
      items: Array<{ text: string; height: number }>;
    };
    editReadonly?: {
      hasSourceCombobox: boolean;
      hasStageCombobox: boolean;
      sourceReadonly: string;
      stageBadge: string;
    };
    labelMenu?: {
      triggerBottom: number;
      menuTop: number;
      menuBottom: number;
      menuLeft: number;
      menuRight: number;
    };
  } | null;
}

describe("Issue 新建/编辑页全宽双栏布局与浮层 Chrome 几何验证", () => {
  let assets: ChromeReactAssets;

  beforeAll(async () => {
    assets = await buildChromeReactAssets({
      entryPath: "src/__issue-editable-layout-harness__.jsx",
      entrySource: HARNESS_SOURCE,
      tempPrefix: "redwhisk-issue-editable-layout-build-",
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

  it("样式表与打包产物包含全宽编辑页、紧凑下拉及侧栏菜单关键规则", () => {
    const css = loadAppStylesheets([
      "src/shared/styles/tokens.css",
      "src/shared/styles/issues-board.css",
      "src/shared/styles/issue-detail.css",
    ]);
    for (const selector of [
      ".issue-page--editable .issue-surface-header--fullscreen",
      ".issue-page__body--editable-fullscreen",
      ".issue-info-select__trigger",
      ".issue-info-select__item",
      ".issue-label-picker__menu--side",
    ]) {
      expect(css).toContain(selector);
      expect(assets.css).toContain(selector);
    }
  });

  it(
    "新建态（mixed + 规划阶段 + 超长项目名）几何布局、Portal 来源选项高度与标签向下展开符合契约",
    async () => {
      const measured =
        await runChromeReactMeasurement<EditableLayoutMeasurement>({
          assets,
          beforeScript: `window.__SCENARIO__ = ${JSON.stringify({ mode: "create" })};`,
          tempPrefix: "redwhisk-issue-editable-create-",
          windowSize: `${VIEWPORT_WIDTH},${VIEWPORT_HEIGHT}`,
          label: "issue editable create layout",
        });
      expect(measured.failures).toEqual([]);
      expect(measured.metrics?.sourcePortal?.isPortal).toBe(true);
      expect(
        measured.metrics?.sourcePortal?.items.every((i) => i.height <= 29),
      ).toBe(true);
      expect(measured.metrics?.card?.labels).toEqual([
        "项目",
        "来源",
        "初始阶段",
        "标签",
      ]);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "编辑态（远端 Issue + 超长项目名）几何布局、单卡只读字段与标签向下展开符合契约",
    async () => {
      const measured =
        await runChromeReactMeasurement<EditableLayoutMeasurement>({
          assets,
          beforeScript: `window.__SCENARIO__ = ${JSON.stringify({ mode: "edit" })};`,
          tempPrefix: "redwhisk-issue-editable-edit-",
          windowSize: `${VIEWPORT_WIDTH},${VIEWPORT_HEIGHT}`,
          label: "issue editable edit layout",
        });
      expect(measured.failures).toEqual([]);
      expect(measured.metrics?.card?.labels).toEqual([
        "项目",
        "来源",
        "当前阶段",
        "标签",
      ]);
      expect(measured.metrics?.editReadonly?.sourceReadonly).toBe(
        "GitHub #108",
      );
      expect(measured.metrics?.editReadonly?.stageBadge).toBe("进行中");
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
