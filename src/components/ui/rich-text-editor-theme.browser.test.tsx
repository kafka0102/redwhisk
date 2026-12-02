import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { loadAppStylesheets } from "../../test/browser-stylesheets";

const CHROME_MEASUREMENT_TIMEOUT_MS = 20_000;

interface ElementStyleMeasurement {
  backgroundColor: string;
  color: string;
  borderTopColor: string;
  fontSize: string;
  paddingTop: string;
  paddingBottom: string;
}

interface EditorThemeProbe {
  code: ElementStyleMeasurement;
  codeBlockContainer: ElementStyleMeasurement;
  h1: ElementStyleMeasurement;
  h2: ElementStyleMeasurement;
}

type ThemeMode = "light" | "dark";
type StylesheetOrder = "quillBeforeApp" | "quillAfterApp";

function chromeBinary(): string {
  const fromEnv = process.env.CHROME_PATH;
  if (fromEnv !== undefined && fromEnv !== "" && existsSync(fromEnv)) {
    return fromEnv;
  }
  const candidates = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (found === undefined) {
    throw new Error(
      "Chrome not found. Set CHROME_PATH so rich text editor styles can be measured.",
    );
  }
  return found;
}

function appStylesheet(): string {
  return loadAppStylesheets(
    [
      "src/shared/styles/tokens.css",
      "src/shared/styles/third-party-overrides.css",
      "src/shared/styles/issues-board.css",
    ],
    { includeAppCss: true },
  );
}

function quillSnowStylesheet(): string {
  return readFileSync(
    resolve(process.cwd(), "node_modules/quill/dist/quill.snow.css"),
    "utf8",
  );
}

function measureEditorTheme(
  theme: ThemeMode,
  order: StylesheetOrder,
): EditorThemeProbe {
  const appCss = appStylesheet();
  const quillCss = quillSnowStylesheet();
  const styles =
    order === "quillAfterApp"
      ? `<style>${appCss}</style>\n<style>${quillCss}</style>`
      : `<style>${quillCss}</style>\n<style>${appCss}</style>`;

  const html = `<!doctype html>
<html data-theme="${theme}">
<head>
<meta charset="utf-8" />
${styles}
</head>
<body>
<div class="rich-text-editor">
  <div class="rich-text-editor__toolbar ql-toolbar ql-snow"></div>
  <div class="rich-text-editor__surface ql-container ql-snow">
    <div class="ql-editor">
      <h1>Heading 1</h1>
      <h2>Heading 2</h2>
      <p>Normal text <code>inline_code</code> end</p>
      <div class="ql-code-block-container">
        <div class="ql-code-block">const x = 1;</div>
      </div>
    </div>
  </div>
</div>
<pre id="out"></pre>
<script>
function pickStyle(selector) {
  const style = getComputedStyle(document.querySelector(selector));
  return {
    backgroundColor: style.backgroundColor,
    color: style.color,
    borderTopColor: style.borderTopColor,
    fontSize: style.fontSize,
    paddingTop: style.paddingTop,
    paddingBottom: style.paddingBottom,
  };
}
document.getElementById("out").textContent = JSON.stringify({
  code: pickStyle(".ql-editor code"),
  codeBlockContainer: pickStyle(".ql-editor .ql-code-block-container"),
  h1: pickStyle(".ql-editor h1"),
  h2: pickStyle(".ql-editor h2"),
});
</script>
</body>
</html>`;

  const directory = mkdtempSync(join(tmpdir(), "redwhisk-rte-theme-"));
  const filePath = join(directory, "probe.html");
  try {
    writeFileSync(filePath, html);
    const result = spawnSync(
      chromeBinary(),
      [
        "--headless",
        "--disable-gpu",
        "--window-size=1200,800",
        "--virtual-time-budget=3000",
        "--dump-dom",
        filePath,
      ],
      {
        encoding: "utf8",
        timeout: CHROME_MEASUREMENT_TIMEOUT_MS,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const stderr = result.stderr ?? "";
    if (result.error) {
      throw chromeMeasurementError(
        `Chrome measurement failed: ${result.error.message}`,
        stderr,
      );
    }
    if (result.status !== 0) {
      throw chromeMeasurementError(`Chrome exited ${result.status}`, stderr);
    }
    const match = (result.stdout ?? "").match(
      /<pre id="out">([\s\S]*?)<\/pre>/,
    );
    if (match?.[1] === undefined || match[1] === "") {
      throw chromeMeasurementError(
        "Chrome did not return rich text editor theme measurements",
        stderr,
      );
    }
    return JSON.parse(match[1]) as EditorThemeProbe;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function chromeMeasurementError(message: string, stderr: string): Error {
  const detail = stderr.trim();
  return new Error(detail === "" ? message : `${message}\n${detail}`);
}

describe("RichTextEditor 在两种样式加载顺序下的主题覆盖", () => {
  for (const order of ["quillAfterApp", "quillBeforeApp"] as const) {
    it(
      `dark 模式下保持灰底白字行内代码标签与一致排版（${order}）`,
      () => {
        const probe = measureEditorTheme("dark", order);

        expect(probe.code.backgroundColor).toBe("rgb(51, 51, 53)");
        expect(probe.code.color).toBe("rgb(245, 245, 245)");
        expect(probe.code.borderTopColor).toBe("rgb(70, 73, 79)");
        expect(probe.code.fontSize).toBe("14px");
        expect(probe.code.paddingTop).toBe("1px");
        expect(probe.code.paddingBottom).toBe("1px");

        expect(probe.codeBlockContainer.backgroundColor).toBe(
          "rgb(51, 51, 53)",
        );
        expect(probe.codeBlockContainer.color).toBe("rgb(245, 245, 245)");
        expect(probe.codeBlockContainer.paddingTop).toBe("8px");

        expect(probe.h1.fontSize).toBe("18px");
        expect(probe.h2.fontSize).toBe("15px");
      },
      CHROME_MEASUREMENT_TIMEOUT_MS,
    );

    it(
      `light 模式下保持浅灰底深字行内代码与一致排版（${order}）`,
      () => {
        const probe = measureEditorTheme("light", order);

        expect(probe.code.backgroundColor).toBe("rgb(241, 242, 244)");
        expect(probe.code.color).toBe("rgb(23, 24, 26)");
        expect(probe.code.fontSize).toBe("14px");

        expect(probe.codeBlockContainer.backgroundColor).toBe(
          "rgb(241, 242, 244)",
        );
        expect(probe.codeBlockContainer.color).toBe("rgb(23, 24, 26)");

        expect(probe.h1.fontSize).toBe("18px");
        expect(probe.h2.fontSize).toBe("15px");
      },
      CHROME_MEASUREMENT_TIMEOUT_MS,
    );
  }
});
