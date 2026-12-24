import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  buildChromeReactAssets,
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  CHROME_REACT_BUILD_TIMEOUT_MS,
  CHROME_REACT_DIAGNOSTIC_HELPERS,
  DEFAULT_CHROME_REACT_BUILD_TIMEOUT_MS,
  isTransientChromeBuildTimeoutError,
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

  it("runChromeReactMeasurement 支持预构建产物、即时 build、外链资产、脚本/样式转义与参数透传", async () => {
    const runMeasurement = vi.fn(() => ({ passed: true }));

    const res = await runChromeReactMeasurement<{ passed: boolean }>({
      assets: {
        js: "const tag = '</script>';",
        css: ".x { content: '</style>'; }",
      },
      beforeScript: "window.__SCENARIO__ = '</script>';",
      extraCss: ".extra { content: '</style>'; display: block; }",
      tempPrefix: "redwhisk-test-react-",
      windowSize: "1280,800",
      label: "react-case",
      runMeasurement: runMeasurement as never,
    });

    expect(res).toEqual({ passed: true });
    expect(CHROME_MEASUREMENT_TEST_TIMEOUT_MS).toBe(70_000);
    const callArg = (
      runMeasurement.mock.calls[0] as unknown as [
        { html: string; extraFiles: Record<string, string> },
      ]
    )[0];
    expect(callArg.html).toContain('<div id="root"></div>');
    expect(callArg.html).toContain('<pre id="out"></pre>');
    expect(callArg.html).toContain(
      '<link rel="stylesheet" href="./harness.css" />',
    );
    expect(callArg.html).toContain('<script src="./harness.js"></script>');
    expect(callArg.html).not.toContain("const tag =");
    expect(callArg.html).not.toContain(".x { content:");
    expect(callArg.html).toContain("\\/script>");
    expect(callArg.html).toContain("\\/style>");
    expect(callArg.html).toContain("window.__SCENARIO__");
    expect(callArg.html).toContain("display: block;");
    expect(callArg.extraFiles).toEqual({
      "harness.css": ".x { content: '</style>'; }",
      "harness.js": "const tag = '</script>';",
    });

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

  it("DEFAULT_CHROME_REACT_BUILD_TIMEOUT_MS 与 isTransientChromeBuildTimeoutError 覆盖超时与反例", () => {
    expect(DEFAULT_CHROME_REACT_BUILD_TIMEOUT_MS).toBe(150_000);
    expect(
      isTransientChromeBuildTimeoutError(
        Object.assign(new Error("spawn failed"), { code: "ETIMEDOUT" }),
      ),
    ).toBe(true);
    expect(
      isTransientChromeBuildTimeoutError(
        Object.assign(new Error("killed"), { killed: true, signal: "SIGTERM" }),
      ),
    ).toBe(true);
    expect(
      isTransientChromeBuildTimeoutError(new Error("Command timed out")),
    ).toBe(true);
    expect(
      isTransientChromeBuildTimeoutError(new SyntaxError("unexpected token")),
    ).toBe(false);
    expect(isTransientChromeBuildTimeoutError("not-an-error")).toBe(false);
  });

  it("buildChromeReactAssets 遇瞬态超时默认重试 1 次并清理全部临时目录，耗尽、关闭重试或非超时均抛错", async () => {
    const outDirs: string[] = [];
    const execRetryOk = vi.fn(
      async (
        _cmd: string,
        _args: readonly string[],
        options: { env: NodeJS.ProcessEnv; timeout: number },
      ) => {
        const outDir = options.env.HARNESS_OUT_DIR ?? "";
        outDirs.push(outDir);
        if (execRetryOk.mock.calls.length === 1) {
          throw Object.assign(new Error("build timed out"), {
            killed: true,
            signal: "SIGTERM",
          });
        }
        writeFileSync(join(outDir, "harness.js"), "/*ok*/");
        writeFileSync(join(outDir, "harness.css"), "/*css*/");
      },
    );

    const assets = await buildChromeReactAssets({
      entrySource: "export {};",
      buildTimeoutMs: 40_000,
      execBuild: execRetryOk,
    });
    expect(assets).toEqual({ js: "/*ok*/", css: "/*css*/" });
    expect(execRetryOk).toHaveBeenCalledTimes(2);
    expect(outDirs).toHaveLength(2);
    expect(outDirs[0]).not.toBe(outDirs[1]);
    for (const dir of outDirs) {
      expect(() => readFileSync(join(dir, "harness.js"))).toThrow();
    }

    const execExhausted = vi.fn(async () => {
      throw Object.assign(new Error("timeout"), { code: "ETIMEDOUT" });
    });
    await expect(
      buildChromeReactAssets({
        entrySource: "export {};",
        execBuild: execExhausted,
      }),
    ).rejects.toThrow(/timeout/);
    expect(execExhausted).toHaveBeenCalledTimes(2);

    const execNoRetry = vi.fn(async () => {
      throw Object.assign(new Error("timeout"), { code: "ETIMEDOUT" });
    });
    await expect(
      buildChromeReactAssets({
        entrySource: "export {};",
        maxBuildTimeoutRetries: 0,
        execBuild: execNoRetry,
      }),
    ).rejects.toThrow(/timeout/);
    expect(execNoRetry).toHaveBeenCalledTimes(1);

    const execSyntaxFail = vi.fn(async () => {
      throw new SyntaxError("bad entry");
    });
    await expect(
      buildChromeReactAssets({
        entrySource: "export {};",
        execBuild: execSyntaxFail,
      }),
    ).rejects.toThrow(/bad entry/);
    expect(execSyntaxFail).toHaveBeenCalledTimes(1);
  });
});
