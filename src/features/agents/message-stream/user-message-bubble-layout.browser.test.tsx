import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { loadAppStylesheets } from "../../../test/browser-stylesheets";
import {
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  runChromeMeasurement,
} from "../../../test/chrome-measurement";
import { UserMessageBubble } from "./user-message-bubble";

interface MeasuredBubbleLayout {
  hasButton: boolean;
  hasText: boolean;
  bubbleRect: {
    top: number;
    right: number;
    bottom: number;
    left: number;
    width: number;
    height: number;
  };
  buttonRect: {
    top: number;
    right: number;
    bottom: number;
    left: number;
    width: number;
    height: number;
  } | null;
  firstLineRight: number | null;
  lineCount: number;
}

function measureUserBubbles(): {
  short: MeasuredBubbleLayout;
  long: MeasuredBubbleLayout;
} {
  const css = loadAppStylesheets([
    "src/shared/styles/tokens.css",
    "src/shared/styles/session-shell.css",
    "src/shared/styles/message-stream.css",
  ]);

  const shortHtml = renderToStaticMarkup(
    <I18nProvider initialLocale="zh">
      <article className="agents-message__entry agents-message__entry--user">
        <UserMessageBubble text="hi" />
      </article>
    </I18nProvider>,
  );

  const longLine = "A".repeat(120);
  const longHtml = renderToStaticMarkup(
    <I18nProvider initialLocale="zh">
      <article className="agents-message__entry agents-message__entry--user">
        <UserMessageBubble text={`${longLine}\n第二行内容\n第三行内容`} />
      </article>
    </I18nProvider>,
  );

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${css}
body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
.measure-root { width: 900px; padding: 16px; box-sizing: border-box; }
</style>
</head>
<body>
<div class="measure-root">
  <div id="short">${shortHtml}</div>
  <div id="long">${longHtml}</div>
</div>
<pre id="out"></pre>
<script>
function rectToPlain(rect) {
  return {
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    left: rect.left,
    width: rect.width,
    height: rect.height,
  };
}

function measureCase(rootId) {
  const container = document.getElementById(rootId);
  const bubble = container.querySelector(".agents-message__bubble--user");
  const button = container.querySelector(".agents-message__copy-btn");
  const textEl = container.querySelector(".agents-message__text");
  const bubbleRect = rectToPlain(bubble.getBoundingClientRect());
  const buttonRect = button ? rectToPlain(button.getBoundingClientRect()) : null;

  let firstLineRight = null;
  let lineCount = 0;
  if (textEl && textEl.firstChild) {
    const range = document.createRange();
    range.selectNodeContents(textEl);
    const rects = [...range.getClientRects()].filter(
      (rect) => rect.width > 0 && rect.height > 0,
    );
    lineCount = rects.length;
    if (rects.length > 0) {
      firstLineRight = rects[0].right;
    }
  }

  return {
    hasButton: Boolean(button),
    hasText: Boolean(textEl),
    bubbleRect,
    buttonRect,
    firstLineRight,
    lineCount,
  };
}

document.getElementById("out").textContent = JSON.stringify({
  short: measureCase("short"),
  long: measureCase("long"),
});
</script>
</body>
</html>`;

  return runChromeMeasurement<{
    short: MeasuredBubbleLayout;
    long: MeasuredBubbleLayout;
  }>({
    html,
    tempPrefix: "redwhisk-user-bubble-",
    fileName: "user-bubble.html",
    label: "user-bubble",
  });
}

describe("用户消息气泡复制按钮真实布局", { retry: 1 }, () => {
  it(
    "短单行与多行气泡中复制按钮位于右上角边界内且不压住首行文本",
    () => {
      const measured = measureUserBubbles();

      for (const variant of [measured.short, measured.long]) {
        expect(variant.hasButton).toBe(true);
        expect(variant.hasText).toBe(true);
        expect(variant.buttonRect).not.toBeNull();
        expect(variant.firstLineRight).not.toBeNull();

        const btn = variant.buttonRect!;
        const bubble = variant.bubbleRect;
        expect(btn.width).toBeGreaterThan(0);
        expect(btn.height).toBeGreaterThan(0);
        expect(btn.left).toBeGreaterThanOrEqual(bubble.left);
        expect(btn.right).toBeLessThanOrEqual(bubble.right);
        expect(btn.top).toBeGreaterThanOrEqual(bubble.top);
        expect(btn.bottom).toBeLessThanOrEqual(bubble.bottom);
        // 按钮须停在右上角而非气泡中部或左下角。
        expect(bubble.right - btn.right).toBeLessThanOrEqual(12);
        expect(btn.top - bubble.top).toBeLessThanOrEqual(12);
        // 首行文本右边界严禁越过复制按钮左边界（依赖右侧预留 padding）。
        expect(variant.firstLineRight!).toBeLessThanOrEqual(btn.left);
      }

      expect(measured.short.lineCount).toBe(1);
      expect(measured.long.lineCount).toBeGreaterThan(1);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
