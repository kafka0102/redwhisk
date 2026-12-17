import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  loadAppStylesheets,
  readAppStylesheetOrder,
} from "./browser-stylesheets";

function listBrowserTestFiles(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listBrowserTestFiles(fullPath));
    } else if (entry.name.endsWith(".browser.test.tsx")) {
      files.push(fullPath);
    }
  }
  return files.sort();
}

describe("browser-stylesheets", () => {
  it("按 src/app/app.css 与 single-window-workbench-styles.css 的精确引入顺序重排样式文件", () => {
    const order = readAppStylesheetOrder();
    const changeRequestIdx = order.indexOf(
      "src/shared/styles/change-request-detail.css",
    );
    const issueDetailIdx = order.indexOf("src/shared/styles/issue-detail.css");
    expect(changeRequestIdx).toBeGreaterThanOrEqual(0);
    expect(issueDetailIdx).toBeGreaterThan(changeRequestIdx);

    const reversedInput = [
      "src/shared/styles/issue-detail.css",
      "src/shared/styles/change-request-detail.css",
    ];
    const combined = loadAppStylesheets(reversedInput);
    const changeMarker = ".change-request-detail__content";
    const issueMarker = ".issue-page__content-shell--readonly";
    expect(combined.indexOf(changeMarker)).toBeGreaterThanOrEqual(0);
    expect(combined.indexOf(issueMarker)).toBeGreaterThan(
      combined.indexOf(changeMarker),
    );
  });

  it("传入未在入口样式文件导入的样式文件时抛出错误", () => {
    expect(() =>
      loadAppStylesheets(["src/shared/styles/not-in-app-css.css"]),
    ).toThrow(
      /not imported by src\/app\/app\.css or src\/app\/single-window\/single-window-workbench-styles\.css/i,
    );
  });

  it("所有 *.browser.test.tsx 均通过 loadAppStylesheets 加载共享样式表", () => {
    const browserTests = listBrowserTestFiles(resolve(process.cwd(), "src"));
    expect(browserTests.length).toBeGreaterThanOrEqual(5);

    for (const filePath of browserTests) {
      const source = readFileSync(filePath, "utf8");
      expect(source, filePath).toContain("loadAppStylesheets");
      expect(source, filePath).not.toMatch(
        /readFileSync\([^)]*shared\/styles\/[^)]+\.css/,
      );
    }
  });

  it("includeAppCss 为 true 时注入 Tailwind preflight [hidden] 规则，默认及 false 时不注入", () => {
    const hiddenRule =
      '[hidden]:where(:not([hidden="until-found"])) { display: none !important; }';
    const withAppCss = loadAppStylesheets(["src/shared/styles/tokens.css"], {
      includeAppCss: true,
    });
    expect(withAppCss).toContain(hiddenRule);
    expect(withAppCss.indexOf(hiddenRule)).toBeLessThan(
      withAppCss.indexOf(":root {"),
    );

    const omitted = loadAppStylesheets(["src/shared/styles/tokens.css"]);
    expect(omitted).not.toContain(hiddenRule);

    const explicitFalse = loadAppStylesheets(["src/shared/styles/tokens.css"], {
      includeAppCss: false,
    });
    expect(explicitFalse).not.toContain(hiddenRule);
  });
});
