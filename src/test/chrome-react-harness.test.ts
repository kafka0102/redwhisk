import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  buildChromeReactAssets,
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  CHROME_REACT_BUILD_TIMEOUT_MS,
  CHROME_REACT_DIAGNOSTIC_HELPERS,
  runChromeReactMeasurement,
} from "./chrome-react-harness";

describe("chrome-react-harness", () => {
  it("buildChromeReactAssets 通过异步子进程构建、映射精确与后缀桩模块并在完成后清理临时目录", async () => {
    let capturedOutDir = "";
    const execBuild = vi.fn(
      async (
        _cmd: string,
        _args: readonly string[],
        options: { timeout: number; env: NodeJS.ProcessEnv },
      ) => {
        expect(options.timeout).toBe(CHROME_REACT_BUILD_TIMEOUT_MS);
        const files = new Map<string, string>(
          JSON.parse(options.env.HARNESS_FILES ?? "[]"),
        );
        const exactStubs = new Map<string, string>(
          JSON.parse(options.env.HARNESS_EXACT_STUBS ?? "[]"),
        );
        const suffixStubs = new Map<string, string>(
          JSON.parse(options.env.HARNESS_SUFFIX_STUBS ?? "[]"),
        );

        expect(files.get(options.env.HARNESS_ENTRY ?? "")).toBe(
          "console.log('entry');",
        );
        const dialogStubPath = exactStubs.get("@tauri-apps/plugin-dialog");
        const cmdStubPath = suffixStubs.get("/command-client");
        expect(dialogStubPath).toBeDefined();
        expect(cmdStubPath).toBeDefined();
        expect(files.get(dialogStubPath ?? "")).toContain("open");
        expect(files.get(cmdStubPath ?? "")).toContain("invokeCommand");

        capturedOutDir = options.env.HARNESS_OUT_DIR ?? "";
        writeFileSync(join(capturedOutDir, "harness.js"), "window.ok = 1;");
        writeFileSync(join(capturedOutDir, "harness.css"), ".a{color:red}");
      },
    );

    const assets = await buildChromeReactAssets({
      entrySource: "console.log('entry');",
      entryPath: "src/__unit-harness__.jsx",
      moduleStubs: {
        "@tauri-apps/plugin-dialog": "export const open = async () => null;",
        "/command-client": "export const invokeCommand = async () => null;",
      },
      execBuild,
    });

    expect(assets).toEqual({ js: "window.ok = 1;", css: ".a{color:red}" });
    expect(() => readFileSync(join(capturedOutDir, "harness.js"))).toThrow();
  });

  it("buildChromeReactAssets 产物为空时抛错且仍清理临时目录", async () => {
    let capturedOutDir = "";
    const execBuild = vi.fn(
      async (
        _cmd: string,
        _args: readonly string[],
        options: { env: NodeJS.ProcessEnv },
      ) => {
        capturedOutDir = options.env.HARNESS_OUT_DIR ?? "";
        writeFileSync(join(capturedOutDir, "harness.js"), "");
        writeFileSync(join(capturedOutDir, "harness.css"), "");
      },
    );

    await expect(
      buildChromeReactAssets({
        entrySource: "export {};",
        execBuild,
      }),
    ).rejects.toThrow(/empty assets/i);
    expect(() => readFileSync(join(capturedOutDir, "harness.js"))).toThrow();
  });

  it("runChromeReactMeasurement 支持预构建产物、即时 build、脚本转义与参数透传", async () => {
    const runMeasurement = vi.fn(() => ({ passed: true }));

    const res = await runChromeReactMeasurement<{ passed: boolean }>({
      assets: {
        js: "const tag = '</script>';",
        css: ".x { content: '</style>'; }",
      },
      beforeScript: "window.__SCENARIO__ = '</script>';",
      extraCss: ".extra { display: block; }",
      tempPrefix: "redwhisk-test-react-",
      windowSize: "1280,800",
      label: "react-case",
      runMeasurement: runMeasurement as never,
    });

    expect(res).toEqual({ passed: true });
    expect(CHROME_MEASUREMENT_TEST_TIMEOUT_MS).toBe(70_000);
    const callHtml = (
      runMeasurement.mock.calls[0] as unknown as [{ html: string }]
    )[0].html;
    expect(callHtml).toContain('<div id="root"></div>');
    expect(callHtml).toContain('<pre id="out"></pre>');
    expect(callHtml).toContain("\\/script>");
    expect(callHtml).toContain("\\/style>");
    expect(callHtml).toContain("window.__SCENARIO__");
    expect(callHtml).toContain(".extra { display: block; }");

    // 传 build 分支现场构建产物
    const execBuild = vi.fn(
      async (
        _cmd: string,
        _args: readonly string[],
        options: { env: NodeJS.ProcessEnv },
      ) => {
        const outDir = options.env.HARNESS_OUT_DIR ?? "";
        writeFileSync(join(outDir, "harness.js"), "/*built*/");
        writeFileSync(join(outDir, "harness.css"), "/*css*/");
      },
    );
    await runChromeReactMeasurement<{ passed: boolean }>({
      build: {
        entrySource: "export {};",
        execBuild,
      },
      tempPrefix: "redwhisk-test-react-inline-",
      runMeasurement: runMeasurement as never,
    });
    expect(execBuild).toHaveBeenCalledTimes(1);

    // 既未传 assets 也未传 build 时抛错
    await expect(
      runChromeReactMeasurement({
        tempPrefix: "redwhisk-test-react-missing-",
        runMeasurement: runMeasurement as never,
      }),
    ).rejects.toThrow(/requires either/i);
  });

  it("CHROME_REACT_DIAGNOSTIC_HELPERS 提供 react-crash 优先报错与超时可见按钮快照", () => {
    expect(CHROME_REACT_DIAGNOSTIC_HELPERS).toContain("waitForWithDiagnostics");
    expect(CHROME_REACT_DIAGNOSTIC_HELPERS).toContain(
      '[data-testid="react-crash"]',
    );
    expect(CHROME_REACT_DIAGNOSTIC_HELPERS).toContain("visibleButtons=");
    expect(CHROME_REACT_DIAGNOSTIC_HELPERS).toContain("runtimeErrors");
  });
});
