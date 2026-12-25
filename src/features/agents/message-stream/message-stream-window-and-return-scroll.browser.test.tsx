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

function src(path: string): string {
  return JSON.stringify(resolve(ROOT, "src", path));
}

const HARNESS_SOURCE = `
import { Component, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import ${src("app/app.css")};
import ${src("app/single-window/single-window-workbench-styles.css")};
import { I18nProvider } from ${src("shared/i18n/i18n")};
import { AgentMessageStreamView } from ${src("features/agents/message-stream/agent-message-stream")};
import { HtmlPrototypeCard } from ${src("features/agents/message-stream/html-prototype-card")};
import { MessageStreamActiveContext } from ${src("features/agents/message-stream/message-stream-active-context")};
import { createInitialState } from ${src("features/agents/message-stream/message-stream-reducer")};
import { resetMessageStreamReturnStateCacheForTests } from ${src("features/agents/message-stream/message-stream-return-state")};
import {
  peekConfirmReturnScrollToken,
  requestConfirmReturnScroll,
  resetConfirmReturnScrollIntentsForTests,
  sessionConfirmReturnScrollKey,
} from ${src("features/agents/single-window/confirm-return-scroll-intent")};

const runtimeErrors = [];
window.addEventListener("error", (e) => runtimeErrors.push("error: " + (e.message || e.error)));
window.addEventListener("unhandledrejection", (e) => runtimeErrors.push("rejection: " + ((e.reason && e.reason.message) || e.reason)));

class HarnessErrorBoundary extends Component {
  state = { error: null };
  static getDerivedStateFromError(error) { return { error }; }
  render() {
    return this.state.error
      ? <pre data-testid="react-crash">{String(this.state.error?.stack || this.state.error)}</pre>
      : this.props.children;
  }
}

const out = document.getElementById("out");
const nextFrame = () => new Promise((done) => requestAnimationFrame(() => done()));
const flushFrames = async (count) => {
  for (let i = 0; i < count; i += 1) {
    await nextFrame();
  }
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitFor(read, label, maxAttempts = 80, intervalMs = 25) {
  for (let i = 0; i < maxAttempts; i += 1) {
    const crash = document.querySelector('[data-testid="react-crash"]');
    if (crash) {
      throw new Error("React crashed before " + label + ": " + crash.textContent);
    }
    const val = read();
    if (val) return val;
    await sleep(intervalMs);
  }
  throw new Error("timeout waiting for " + label + " | errors=" + runtimeErrors.join("; "));
}

function makeEntries(count) {
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    const label = "MSG-" + String(i).padStart(3, "0");
    if (i % 2 === 0) {
      entries.push({
        id: "user-" + i,
        kind: "user_message",
        item: {
          type: "user_message",
          messageId: "user-" + i,
          text: label + " 用户消息第 1 行：校验反向分页窗口与锚点偏移\\n" + label + " 用户消息第 2 行：确保每张卡片拥有稳定且真实的排版高度。",
        },
      });
    } else {
      entries.push({
        id: "asst-" + i,
        kind: "assistant_message",
        item: {
          type: "assistant_message",
          messageId: "asst-" + i,
          text: label + " 助手正文首段：真实 Chromium 渲染测量锚点位置与跨卡片选区。\\n\\n" + label + " 助手正文次段：保持零估算高度契约与精确高度差补偿。",
        },
      });
    }
  }
  return entries;
}

function makeState(count) {
  return {
    ...createInitialState(),
    entries: makeEntries(count),
    isInitialized: true,
    turnStatus: "idle",
  };
}

function getMarker(el) {
  const m = /MSG-\\d{3}/.exec(el.textContent || "");
  return m ? m[0] : null;
}

function getEntryByMarker(container, marker) {
  const list = Array.from(container.querySelectorAll(".agents-message__entry"));
  return list.find((el) => getMarker(el) === marker) || null;
}

function findFirstTextNode(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (node.textContent && node.textContent.trim().length > 0) {
      return node;
    }
    node = walker.nextNode();
  }
  return null;
}

function pointForChar(node, offset) {
  const range = document.createRange();
  const safeOffset = Math.min(Math.max(0, offset), node.textContent.length);
  range.setStart(node, safeOffset);
  range.setEnd(node, Math.min(safeOffset + 1, node.textContent.length));
  const rect = range.getBoundingClientRect();
  return {
    x: rect.left + Math.max(1, rect.width / 2),
    y: rect.top + Math.max(1, rect.height / 2),
  };
}

function StreamScenarioApp({ sessionId, count, onControls }) {
  const [isActive, setIsActive] = useState(true);
  const [state] = useState(() => makeState(count));
  const controlsRef = useRef(null);
  controlsRef.current = { setIsActive };
  useEffect(() => {
    onControls({
      setIsActive: (next) => controlsRef.current.setIsActive(next),
    });
  }, [onControls]);

  return (
    <I18nProvider initialLocale="zh">
      <div className="measure-shell">
        <div className="measure-hidden-host" hidden={!isActive}>
          <AgentMessageStreamView
            state={state}
            sessionId={sessionId}
            isActive={isActive}
            autoScrollOnActivate={false}
            sessionFileLinks={undefined}
          />
        </div>
      </div>
    </I18nProvider>
  );
}

function PrototypeScenarioApp({ onControls }) {
  const [isActive, setIsActive] = useState(true);
  const [source] = useState(() => ({
    kind: "inline",
    title: "proto.html",
    html: "<!doctype html><html><body style='margin:0;padding:0'><div style='height:360px;background:#e5e7eb'>prototype block</div></body></html>",
  }));
  useEffect(() => {
    onControls({ setIsActive });
  }, [onControls]);

  return (
    <I18nProvider initialLocale="zh">
      <div className="measure-proto-shell">
        <div className="sibling-before" data-testid="sibling-before">前置相邻卡片</div>
        <MessageStreamActiveContext.Provider value={isActive}>
          <HtmlPrototypeCard source={source} />
        </MessageStreamActiveContext.Provider>
        <div className="sibling-after" data-testid="sibling-after">后置相邻卡片</div>
      </div>
    </I18nProvider>
  );
}

async function runWindowAnchorScenario(root) {
  let controls = null;
  root.render(
    <HarnessErrorBoundary>
      <StreamScenarioApp sessionId={501} count={120} onControls={(c) => { controls = c; }} />
    </HarnessErrorBoundary>,
  );
  const scroll = await waitFor(() => document.querySelector(".agents-message-stream__scroll"), "scroll container");
  await flushFrames(4);

  const initialEntries = Array.from(scroll.querySelectorAll(".agents-message__entry"));
  const initialCount = initialEntries.length;
  const initialFirstMarker = initialEntries[0] ? getMarker(initialEntries[0]) : null;
  const initialLastMarker = initialEntries[initialEntries.length - 1]
    ? getMarker(initialEntries[initialEntries.length - 1])
    : null;
  const hasMsg000Before = (scroll.textContent || "").includes("MSG-000");
  const hasMsg071Before = (scroll.textContent || "").includes("MSG-071");

  // 先滚到中段 (> 240px) 并稳定，确认不提前扩窗。
  scroll.scrollTop = 600;
  scroll.dispatchEvent(new Event("scroll"));
  await flushFrames(4);
  const midCount = scroll.querySelectorAll(".agents-message__entry").length;

  // 在 capture 阶段同步捕获扩窗触发前一瞬的真实可视锚点与 scroll 几何值。
  let captured = null;
  const captureBeforeExpand = () => {
    if (captured !== null) return;
    const containerRect = scroll.getBoundingClientRect();
    const cards = Array.from(scroll.querySelectorAll(".agents-message__entry"));
    const anchorCard = cards.find((el) => {
      const r = el.getBoundingClientRect();
      return r.top >= containerRect.top + 8 && r.bottom <= containerRect.bottom - 8;
    });
    if (anchorCard) {
      captured = {
        marker: getMarker(anchorCard),
        beforeTop: anchorCard.getBoundingClientRect().top,
        beforeScrollHeight: scroll.scrollHeight,
        beforeScrollTop: scroll.scrollTop,
      };
    }
  };
  scroll.parentElement.addEventListener("scroll", captureBeforeExpand, { capture: true, once: true });

  scroll.scrollTop = 180;
  scroll.dispatchEvent(new Event("scroll"));

  await waitFor(
    () => scroll.querySelectorAll(".agents-message__entry").length === 88,
    "expanded to 88 blocks",
  );
  await flushFrames(4);

  const expandedEntries = Array.from(scroll.querySelectorAll(".agents-message__entry"));
  const expandedCount = expandedEntries.length;
  const expandedFirstMarker = expandedEntries[0] ? getMarker(expandedEntries[0]) : null;
  const hasMsg031After = (scroll.textContent || "").includes("MSG-031");
  const anchorAfterEl = captured ? getEntryByMarker(scroll, captured.marker) : null;
  const afterTop = anchorAfterEl ? anchorAfterEl.getBoundingClientRect().top : null;
  const anchorDeltaPx = captured && afterTop !== null ? afterTop - captured.beforeTop : null;
  const afterScrollHeight = scroll.scrollHeight;
  const afterScrollTop = scroll.scrollTop;

  void controls;
  return {
    initialCount,
    initialFirstMarker,
    initialLastMarker,
    hasMsg000Before,
    hasMsg071Before,
    midCount,
    expandedCount,
    expandedFirstMarker,
    hasMsg031After,
    anchorMarker: captured?.marker ?? null,
    beforeTop: captured?.beforeTop ?? null,
    afterTop,
    anchorDeltaPx,
    beforeScrollHeight: captured?.beforeScrollHeight ?? null,
    afterScrollHeight,
    beforeScrollTop: captured?.beforeScrollTop ?? null,
    afterScrollTop,
    runtimeErrors,
  };
}

async function runSelectionClampScenario(root) {
  root.render(
    <HarnessErrorBoundary>
      <StreamScenarioApp sessionId={502} count={120} onControls={() => {}} />
    </HarnessErrorBoundary>,
  );
  const scroll = await waitFor(() => document.querySelector(".agents-message-stream__scroll"), "scroll container");
  await flushFrames(4);

  // 停在远离头部且远离扩窗阈值 (> 240px) 的中段。
  scroll.scrollTop = 700;
  scroll.dispatchEvent(new Event("scroll"));
  await flushFrames(4);

  const mountedCount = scroll.querySelectorAll(".agents-message__entry").length;
  const scrollRect = scroll.getBoundingClientRect();
  const visibleCards = Array.from(scroll.querySelectorAll(".agents-message__entry")).filter((el) => {
    const r = el.getBoundingClientRect();
    return r.top >= scrollRect.top + 10 && r.bottom <= scrollRect.bottom - 10;
  });
  const startCard = visibleCards[0];
  const endCard = visibleCards[Math.min(1, visibleCards.length - 1)];
  const firstMountedCard = scroll.querySelector(".agents-message__entry");
  const startMarker = getMarker(startCard);
  const endMarker = getMarker(endCard);
  const firstMountedMarker = getMarker(firstMountedCard);
  const lastMountedMarker = getMarker(scroll.querySelector(".agents-message__entry:last-of-type") || endCard);

  const startText = findFirstTextNode(startCard);
  const endText = findFirstTextNode(endCard);
  const firstMountedText = findFirstTextNode(firstMountedCard);
  const startPt = pointForChar(startText, 0);
  const endPt = pointForChar(endText, Math.min(12, endText.textContent.length - 1));

  // 1) 正常跨卡片选择：起点/终点都落在文本内容上，clamp 不介入也不退化为全选。
  const sel = window.getSelection();
  sel.removeAllRanges();
  startCard.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: startPt.x, clientY: startPt.y }));
  sel.setBaseAndExtent(startText, 0, endText, Math.min(12, endText.textContent.length));
  window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, buttons: 1, clientX: endPt.x, clientY: endPt.y }));
  await flushFrames(3);
  window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0, clientX: endPt.x, clientY: endPt.y }));
  await flushFrames(3);
  const normalSelectedText = sel.toString();

  // 2) 越界失效路径：指针拖进底部 padding/容器外并模拟内核把选区退化到挂载首块 MSG-072。
  sel.removeAllRanges();
  startCard.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: startPt.x, clientY: startPt.y }));
  sel.setBaseAndExtent(firstMountedText, 0, startText, Math.min(10, startText.textContent.length));
  const outX = scrollRect.left + scrollRect.width / 2;
  const outY = scrollRect.bottom + 24;
  window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, buttons: 1, clientX: outX, clientY: outY }));
  await flushFrames(3);
  window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0, clientX: outX, clientY: outY }));
  await flushFrames(8);
  const clampedSelectedText = sel.toString();

  return {
    mountedCount,
    firstMountedMarker,
    lastMountedMarker,
    startMarker,
    endMarker,
    normalSelectedText,
    clampedSelectedText,
    clampedLength: clampedSelectedText.length,
    totalScrollTextLength: (scroll.textContent || "").length,
    runtimeErrors,
  };
}

async function runReturnScrollScenario(root) {
  resetMessageStreamReturnStateCacheForTests();
  resetConfirmReturnScrollIntentsForTests();

  // 1) 蓝点：display: none 切离并切回后经 rAF 精确恢复 scrollTop。
  let controlsBlue = null;
  root.render(
    <HarnessErrorBoundary>
      <StreamScenarioApp key="blue" sessionId={701} count={60} onControls={(c) => { controlsBlue = c; }} />
    </HarnessErrorBoundary>,
  );
  const blueScroll = await waitFor(() => document.querySelector(".agents-message-stream__scroll"), "blue scroll");
  await flushFrames(4);
  blueScroll.scrollTop = 420;
  blueScroll.dispatchEvent(new Event("scroll"));
  await flushFrames(4);
  const savedBlueScrollTop = blueScroll.scrollTop;

  controlsBlue.setIsActive(false);
  await flushFrames(3);
  const hiddenBlueClientHeight = blueScroll.clientHeight;

  controlsBlue.setIsActive(true);
  await flushFrames(4);
  const restoredBlueScrollTop = blueScroll.scrollTop;

  // 2) 橘红 confirm_bottom：display: none 切离期间下发 token，切回经 rAF 滚底并消费 token。
  let controlsConfirm = null;
  root.render(
    <HarnessErrorBoundary>
      <StreamScenarioApp key="confirm" sessionId={702} count={60} onControls={(c) => { controlsConfirm = c; }} />
    </HarnessErrorBoundary>,
  );
  const confirmScroll = await waitFor(() => {
    const el = document.querySelector(".agents-message-stream__scroll");
    return el && el !== blueScroll ? el : null;
  }, "confirm scroll");
  await flushFrames(4);
  confirmScroll.scrollTop = 300;
  confirmScroll.dispatchEvent(new Event("scroll"));
  await flushFrames(4);
  const beforeConfirmScrollTop = confirmScroll.scrollTop;

  controlsConfirm.setIsActive(false);
  await flushFrames(3);
  const hiddenConfirmClientHeight = confirmScroll.clientHeight;

  const confirmKey = sessionConfirmReturnScrollKey(702);
  requestConfirmReturnScroll(confirmKey);
  const tokenBeforeRestore = peekConfirmReturnScrollToken(confirmKey);

  controlsConfirm.setIsActive(true);
  await waitFor(() => peekConfirmReturnScrollToken(confirmKey) === null, "confirm token consumed", 60, 16);
  await flushFrames(4);

  const confirmMaxScrollTop = Math.max(0, confirmScroll.scrollHeight - confirmScroll.clientHeight);
  const restoredConfirmScrollTop = confirmScroll.scrollTop;
  const tokenAfterRestore = peekConfirmReturnScrollToken(confirmKey);

  return {
    savedBlueScrollTop,
    hiddenBlueClientHeight,
    restoredBlueScrollTop,
    blueRestoreErrorPx: restoredBlueScrollTop - savedBlueScrollTop,
    beforeConfirmScrollTop,
    hiddenConfirmClientHeight,
    tokenBeforeRestore,
    tokenAfterRestore,
    confirmMaxScrollTop,
    restoredConfirmScrollTop,
    confirmBottomErrorPx: restoredConfirmScrollTop - confirmMaxScrollTop,
    runtimeErrors,
  };
}

async function runHtmlPrototypeScenario(root) {
  let controls = null;
  root.render(
    <HarnessErrorBoundary>
      <PrototypeScenarioApp onControls={(c) => { controls = c; }} />
    </HarnessErrorBoundary>,
  );
  const iframeBefore = await waitFor(() => document.querySelector(".agents-message__html-card-iframe"), "initial iframe");
  await flushFrames(2);

  // 从生产代码生成的真实 srcdoc 提取 frameId，再以真实 iframe.contentWindow 作为 event.source
  // 派发 height 上报（避免 Chrome --headless --virtual-time-budget 下 srcdoc 跨文档布局不推进导致偶发缺帧）。
  const srcDoc = iframeBefore.getAttribute("srcdoc") || "";
  const frameIdMatch = /var frameId = ("[^"]+");/.exec(srcDoc);
  if (!frameIdMatch) {
    throw new Error("missing frameId in generated srcdoc");
  }
  const frameId = JSON.parse(frameIdMatch[1]);
  const initialDefaultHeight = iframeBefore.getBoundingClientRect().height;

  window.dispatchEvent(
    new MessageEvent("message", {
      source: iframeBefore.contentWindow,
      data: {
        type: "redwhisk-html-preview-height",
        frameId,
        height: 384,
      },
    }),
  );
  await waitFor(() => {
    const h = iframeBefore.getBoundingClientRect().height;
    return h === 384 ? h : null;
  }, "iframe height updated to 384px");
  await flushFrames(2);

  const siblingBefore = document.querySelector('[data-testid="sibling-before"]');
  const siblingAfter = document.querySelector('[data-testid="sibling-after"]');
  const activeIframeHeight = iframeBefore.getBoundingClientRect().height;
  const activeSiblingBeforeTop = siblingBefore.getBoundingClientRect().top;
  const activeSiblingAfterTop = siblingAfter.getBoundingClientRect().top;

  controls.setIsActive(false);
  const placeholder = await waitFor(
    () => document.querySelector('[data-testid="html-prototype-card-placeholder"]'),
    "placeholder mounted",
  );
  await flushFrames(2);
  const iframeCountWhileInactive = document.querySelectorAll("iframe").length;
  const placeholderHeight = placeholder.getBoundingClientRect().height;
  const inactiveSiblingBeforeTop = siblingBefore.getBoundingClientRect().top;
  const inactiveSiblingAfterTop = siblingAfter.getBoundingClientRect().top;

  controls.setIsActive(true);
  const iframeRestored = await waitFor(
    () => document.querySelector(".agents-message__html-card-iframe"),
    "restored iframe",
  );
  await flushFrames(2);
  const placeholderCountAfterRestore = document.querySelectorAll('[data-testid="html-prototype-card-placeholder"]').length;
  const restoredIframeHeight = iframeRestored.getBoundingClientRect().height;
  const restoredSiblingBeforeTop = siblingBefore.getBoundingClientRect().top;
  const restoredSiblingAfterTop = siblingAfter.getBoundingClientRect().top;

  return {
    initialDefaultHeight,
    activeIframeHeight,
    placeholderHeight,
    restoredIframeHeight,
    iframeCountWhileInactive,
    placeholderCountAfterRestore,
    inactiveHeightDiffPx: placeholderHeight - activeIframeHeight,
    inactiveSiblingBeforeDiffPx: inactiveSiblingBeforeTop - activeSiblingBeforeTop,
    inactiveSiblingAfterDiffPx: inactiveSiblingAfterTop - activeSiblingAfterTop,
    restoredHeightDiffPx: restoredIframeHeight - activeIframeHeight,
    restoredSiblingBeforeDiffPx: restoredSiblingBeforeTop - activeSiblingBeforeTop,
    restoredSiblingAfterDiffPx: restoredSiblingAfterTop - activeSiblingAfterTop,
    runtimeErrors,
  };
}

async function main() {
  const root = createRoot(document.getElementById("root"));
  const scenario = window.__SCENARIO__;
  let result;
  if (scenario === "window-anchor") {
    result = await runWindowAnchorScenario(root);
  } else if (scenario === "selection-clamp") {
    result = await runSelectionClampScenario(root);
  } else if (scenario === "return-scroll") {
    result = await runReturnScrollScenario(root);
  } else if (scenario === "html-prototype-card") {
    result = await runHtmlPrototypeScenario(root);
  } else {
    throw new Error("unknown scenario: " + String(scenario));
  }
  out.textContent = JSON.stringify(result);
}

void main().catch((error) => {
  out.textContent = JSON.stringify({
    runtimeErrors: [...runtimeErrors, "fatal: " + String(error && error.stack ? error.stack : error)],
  });
});
`;

const EXTRA_CSS = `
html, body, #root { margin: 0; padding: 0; width: 100%; height: 100%; }
.measure-shell { width: 960px; height: 600px; display: flex; flex-direction: column; overflow: hidden; }
.measure-hidden-host { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
.measure-hidden-host[hidden] { display: none !important; }
.measure-proto-shell { width: 900px; padding: 16px; box-sizing: border-box; display: flex; flex-direction: column; gap: 12px; }
.sibling-before, .sibling-after { padding: 12px; border: 1px solid #d1d5db; background: #ffffff; font-size: 13px; }
`;

interface WindowAnchorResult {
  initialCount: number;
  initialFirstMarker: string | null;
  initialLastMarker: string | null;
  hasMsg000Before: boolean;
  hasMsg071Before: boolean;
  midCount: number;
  expandedCount: number;
  expandedFirstMarker: string | null;
  hasMsg031After: boolean;
  anchorMarker: string | null;
  beforeTop: number | null;
  afterTop: number | null;
  anchorDeltaPx: number | null;
  beforeScrollHeight: number | null;
  afterScrollHeight: number;
  beforeScrollTop: number | null;
  afterScrollTop: number;
  runtimeErrors: string[];
}

interface SelectionClampResult {
  mountedCount: number;
  firstMountedMarker: string | null;
  lastMountedMarker: string | null;
  startMarker: string | null;
  endMarker: string | null;
  normalSelectedText: string;
  clampedSelectedText: string;
  clampedLength: number;
  totalScrollTextLength: number;
  runtimeErrors: string[];
}

interface ReturnScrollResult {
  savedBlueScrollTop: number;
  hiddenBlueClientHeight: number;
  restoredBlueScrollTop: number;
  blueRestoreErrorPx: number;
  beforeConfirmScrollTop: number;
  hiddenConfirmClientHeight: number;
  tokenBeforeRestore: number | null;
  tokenAfterRestore: number | null;
  confirmMaxScrollTop: number;
  restoredConfirmScrollTop: number;
  confirmBottomErrorPx: number;
  runtimeErrors: string[];
}

interface HtmlPrototypeResult {
  initialDefaultHeight: number;
  activeIframeHeight: number;
  placeholderHeight: number;
  restoredIframeHeight: number;
  iframeCountWhileInactive: number;
  placeholderCountAfterRestore: number;
  inactiveHeightDiffPx: number;
  inactiveSiblingBeforeDiffPx: number;
  inactiveSiblingAfterDiffPx: number;
  restoredHeightDiffPx: number;
  restoredSiblingBeforeDiffPx: number;
  restoredSiblingAfterDiffPx: number;
  runtimeErrors: string[];
}

describe("消息流反向分页窗口、选区夹取、rAF 返回滚动与原型卡卸载真实浏览器回归", () => {
  let assets: ChromeReactAssets;

  beforeAll(async () => {
    assets = await buildChromeReactAssets({
      entryPath: "src/__message-stream-window-return-scroll-harness__.jsx",
      entrySource: HARNESS_SOURCE,
      tempPrefix: "redwhisk-msg-window-build-",
      moduleStubs: {
        "@tauri-apps/api/core":
          "export async function invoke() { return null; } export function convertFileSrc(p) { return p; }",
        "@tauri-apps/api/event":
          "export async function listen() { return () => undefined; }",
        "@tauri-apps/plugin-opener":
          "export async function openUrl() { return undefined; } export async function openPath() { return undefined; } export async function revealItemInDir() { return undefined; }",
        "@tauri-apps/plugin-clipboard-manager":
          "export async function writeText() { return undefined; }",
        "@tauri-apps/api/path":
          'export async function homeDir() { return "/Users/tester"; }',
        "@tauri-apps/api/window":
          "export function getCurrentWindow() { return { isFocused: async () => true, onFocusChanged: async () => () => undefined, isFullscreen: async () => false, onResized: async () => () => undefined, requestUserAttention: async () => undefined }; } export const UserAttentionType = { Critical: 'critical', Informational: 'informational' };",
      },
    });
  }, CHROME_REACT_BUILD_TIMEOUT_MS + 10_000);

  const runScenario = <T,>(scenario: string, tempPrefix: string) =>
    runChromeReactMeasurement<T>({
      assets,
      // Chrome --headless --dump-dom --virtual-time-budget 冻结 vsync，原生 rAF 仅派发首帧；
      // 此处以异步 setTimeout(16) 驱动帧队列（保留 cancelAnimationFrame 与跨帧隔离，不触碰布局测量）。
      beforeScript: `
(() => {
  let nextId = 1;
  const timers = new Map();
  window.requestAnimationFrame = (cb) => {
    const id = nextId++;
    const timer = window.setTimeout(() => {
      timers.delete(id);
      cb(performance.now());
    }, 16);
    timers.set(id, timer);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    const timer = timers.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timers.delete(id);
    }
  };
})();
window.__SCENARIO__ = ${JSON.stringify(scenario)};`,
      extraCss: EXTRA_CSS,
      tempPrefix,
      windowSize: "1100,760",
      label: `message-stream:${scenario}`,
    });

  it("打包 CSS 包含消息流滚动容器与 HTML 原型卡关键样式", () => {
    const sharedCss = loadAppStylesheets([
      "src/shared/styles/tokens.css",
      "src/shared/styles/message-stream.css",
    ]);
    expect(sharedCss).toContain(".agents-message-stream__scroll");
    expect(sharedCss).toContain(".agents-message__html-card-iframe");
    expect(assets.css).toContain(".agents-message-stream__scroll");
    expect(assets.css).toContain("overflow-y: auto");
    expect(assets.css).toContain(".agents-message__html-card-iframe");
  });

  it(
    "120 块长消息流首屏仅挂载尾部 48 块且上滚扩窗至 88 块后锚点误差 <= 2px",
    async () => {
      const result = await runScenario<WindowAnchorResult>(
        "window-anchor",
        "redwhisk-msg-window-anchor-",
      );
      expect(result.runtimeErrors).toEqual([]);
      expect(result.initialCount).toBe(48);
      expect(result.initialFirstMarker).toBe("MSG-072");
      expect(result.initialLastMarker).toBe("MSG-119");
      expect(result.hasMsg000Before).toBe(false);
      expect(result.hasMsg071Before).toBe(false);
      expect(result.midCount).toBe(48);
      expect(result.expandedCount).toBe(88);
      expect(result.expandedFirstMarker).toBe("MSG-032");
      expect(result.hasMsg031After).toBe(false);
      expect(result.anchorMarker).not.toBeNull();
      expect(result.anchorDeltaPx).not.toBeNull();
      expect(Math.abs(result.anchorDeltaPx!)).toBeLessThanOrEqual(2);
      expect(result.afterScrollHeight).toBeGreaterThan(
        result.beforeScrollHeight!,
      );
      expect(result.afterScrollTop).toBeGreaterThan(result.beforeScrollTop!);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "长消息流跨卡片拖拽选区与 installSelectionDragClamp 不退化为全选或首块起点",
    async () => {
      const result = await runScenario<SelectionClampResult>(
        "selection-clamp",
        "redwhisk-msg-selection-clamp-",
      );
      expect(result.runtimeErrors).toEqual([]);
      expect(result.mountedCount).toBe(48);
      expect(result.firstMountedMarker).toBe("MSG-072");
      expect(result.startMarker).not.toBe("MSG-072");
      expect(result.normalSelectedText).toContain(result.startMarker!);
      expect(result.normalSelectedText).toContain(result.endMarker!);
      expect(result.normalSelectedText).not.toContain("MSG-072");
      expect(result.normalSelectedText).not.toContain("MSG-119");

      expect(result.clampedSelectedText).toContain(result.startMarker!);
      expect(result.clampedSelectedText).not.toContain("MSG-072");
      expect(result.clampedLength).toBeGreaterThan(0);
      expect(result.clampedLength).toBeLessThan(result.totalScrollTextLength);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "display: none 切离并切回后经 rAF 精确恢复蓝点 scrollTop 与橘红 confirm_bottom 滚底",
    async () => {
      const result = await runScenario<ReturnScrollResult>(
        "return-scroll",
        "redwhisk-msg-return-scroll-",
      );
      expect(result.runtimeErrors).toEqual([]);
      expect(result.savedBlueScrollTop).toBeGreaterThan(0);
      expect(result.hiddenBlueClientHeight).toBe(0);
      expect(Math.abs(result.blueRestoreErrorPx)).toBeLessThanOrEqual(1);

      expect(result.beforeConfirmScrollTop).toBeGreaterThan(0);
      expect(result.hiddenConfirmClientHeight).toBe(0);
      expect(result.tokenBeforeRestore).not.toBeNull();
      expect(result.tokenAfterRestore).toBeNull();
      expect(result.confirmMaxScrollTop).toBeGreaterThan(0);
      expect(Math.abs(result.confirmBottomErrorPx)).toBeLessThanOrEqual(1);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "HtmlPrototypeCard 失活时卸载 iframe 并保留真实高度占位，切回恢复且相邻卡片零漂移",
    async () => {
      const result = await runScenario<HtmlPrototypeResult>(
        "html-prototype-card",
        "redwhisk-msg-proto-card-",
      );
      expect(result.runtimeErrors).toEqual([]);
      expect(result.initialDefaultHeight).toBe(280);
      expect(result.activeIframeHeight).toBe(384);
      expect(result.iframeCountWhileInactive).toBe(0);
      expect(result.placeholderCountAfterRestore).toBe(0);
      expect(Math.abs(result.inactiveHeightDiffPx)).toBeLessThanOrEqual(1);
      expect(Math.abs(result.inactiveSiblingBeforeDiffPx)).toBeLessThanOrEqual(
        1,
      );
      expect(Math.abs(result.inactiveSiblingAfterDiffPx)).toBeLessThanOrEqual(
        1,
      );
      expect(Math.abs(result.restoredHeightDiffPx)).toBeLessThanOrEqual(1);
      expect(Math.abs(result.restoredSiblingBeforeDiffPx)).toBeLessThanOrEqual(
        1,
      );
      expect(Math.abs(result.restoredSiblingAfterDiffPx)).toBeLessThanOrEqual(
        1,
      );
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
