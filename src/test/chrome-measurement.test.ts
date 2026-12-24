import {
  readdirSync,
  readFileSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { SpawnSyncReturns } from "node:child_process";
import { describe, expect, it, vi } from "vitest";

import {
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  chromeBinary,
  DEFAULT_CHROME_MEASUREMENT_MAX_BUFFER_BYTES,
  DEFAULT_CHROME_MEASUREMENT_TIMEOUT_MS,
  isTransientChromeCodeSignCloneError,
  isTransientChromeEmptyMeasurement,
  isTransientChromeTeardownWatchdogError,
  isTransientChromeTimeoutError,
  resolveEffectiveChromeTimeoutMs,
  runChromeMeasurement,
} from "./chrome-measurement";

function makeSpawnResult(
  overrides: Partial<SpawnSyncReturns<string>> = {},
): SpawnSyncReturns<string> {
  return {
    pid: 1,
    output: ["", "", ""],
    stdout: "",
    stderr: "",
    status: 0,
    signal: null,
    ...overrides,
  };
}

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

describe("chrome-measurement", () => {
  it("识别 macOS Chrome code_sign_clone 瞬态错误并拒绝无关报错", () => {
    expect(
      isTransientChromeCodeSignCloneError(
        "dyld[5243]: Library not loaded: @executable_path/../Frameworks/Google Chrome Framework.framework/Versions/158.0.8127.108/Google Chrome Framework\n  Referenced from: /private/var/folders/X/com.google.Chrome.code_sign_clone/code_sign_clone.yizRlV/Google Chrome.app",
      ),
    ).toBe(true);
    expect(
      isTransientChromeCodeSignCloneError(
        "Google Chrome Framework (no such file)",
      ),
    ).toBe(true);
    expect(
      isTransientChromeCodeSignCloneError("Uncaught SyntaxError: bad html"),
    ).toBe(false);
  });

  it("识别 macOS 无头 Chrome Teardown watchdog expired 瞬态退出并拒绝无关报错", () => {
    expect(
      isTransientChromeTeardownWatchdogError(
        "Trying to load the allocator multiple times. This is *not* supported.\nTeardown watchdog expired; recording dump and terminating.",
      ),
    ).toBe(true);
    expect(isTransientChromeTeardownWatchdogError("fatal render crash")).toBe(
      false,
    );
  });

  it("遇到 Teardown watchdog expired（status 2）时切换隔离 profile 重试 1 次，耗尽或无关错误不重试", () => {
    const retryProfiles: (string | undefined)[] = [];
    const watchdogRetrySpawn = vi
      .fn()
      .mockImplementationOnce((_cmd: string, args: readonly string[]) => {
        retryProfiles.push(
          args.find((arg) => arg.startsWith("--user-data-dir=")),
        );
        return makeSpawnResult({
          status: 2,
          stderr: "Teardown watchdog expired; recording dump and terminating.",
        });
      })
      .mockImplementationOnce((_cmd: string, args: readonly string[]) => {
        retryProfiles.push(
          args.find((arg) => arg.startsWith("--user-data-dir=")),
        );
        return makeSpawnResult({
          stdout: '<pre id="out">{"recovered":"watchdog"}</pre>',
        });
      });

    expect(
      runChromeMeasurement<{ recovered: string }>({
        html: "<p>watchdog</p>",
        tempPrefix: "redwhisk-test-chrome-",
        spawn: watchdogRetrySpawn as never,
        resolveBinary: () => "/mock/chrome",
      }),
    ).toEqual({ recovered: "watchdog" });
    expect(watchdogRetrySpawn).toHaveBeenCalledTimes(2);
    expect(retryProfiles[0]).toMatch(/chrome-profile-0$/);
    expect(retryProfiles[1]).toMatch(/chrome-profile-1$/);

    const exhaustedWatchdogSpawn = vi.fn(() =>
      makeSpawnResult({
        status: 2,
        stderr: "Teardown watchdog expired; recording dump and terminating.",
      }),
    );
    expect(() =>
      runChromeMeasurement({
        html: "<p>watchdog-exhausted</p>",
        tempPrefix: "redwhisk-test-chrome-",
        spawn: exhaustedWatchdogSpawn as never,
        resolveBinary: () => "/mock/chrome",
      }),
    ).toThrow(/Chrome exited 2[\s\S]*Teardown watchdog expired/);
    expect(exhaustedWatchdogSpawn).toHaveBeenCalledTimes(2);

    const unrelatedStatusTwoSpawn = vi.fn(() =>
      makeSpawnResult({
        status: 2,
        stderr: "fatal non-transient crash",
      }),
    );
    expect(() =>
      runChromeMeasurement({
        html: "<p>status-2-fatal</p>",
        tempPrefix: "redwhisk-test-chrome-",
        spawn: unrelatedStatusTwoSpawn as never,
        resolveBinary: () => "/mock/chrome",
      }),
    ).toThrow(/Chrome exited 2[\s\S]*fatal non-transient crash/);
    expect(unrelatedStatusTwoSpawn).toHaveBeenCalledTimes(1);
  });

  it("逐条件识别无头 Chrome 瞬态空测量输出并放行确定性缺少 #out 的页面", () => {
    // 仅 stdout 为空白（stderr 为无关文案）→ true
    expect(isTransientChromeEmptyMeasurement("  \n ", "normal stderr")).toBe(
      true,
    );
    // 仅 stderr 含 CVDisplayLinkCreateWithCGDisplay failed（stdout 非空但缺 #out）→ true
    expect(
      isTransientChromeEmptyMeasurement(
        "<html><body></body></html>",
        "[ERROR:ui/display/mac/cv_display_link_mac.mm:191] CVDisplayLinkCreateWithCGDisplay failed. CVReturn: -6670",
      ),
    ).toBe(true);
    // 非空 HTML 且无 CVDisplayLink 报错 → false
    expect(
      isTransientChromeEmptyMeasurement(
        "<html><body></body></html>",
        "no output",
      ),
    ).toBe(false);
    // 存在空 <pre id="out"></pre> 且无致命 JS 报错 → true（渲染未刷出瞬态）
    expect(
      isTransientChromeEmptyMeasurement(
        '<html><body><pre id="out"></pre></body></html>',
        "",
      ),
    ).toBe(true);
    // 存在空 <pre id="out"></pre> 但伴随致命 JS 报错 → false（直接暴露真实脚本错误）
    expect(
      isTransientChromeEmptyMeasurement(
        '<html><body><pre id="out"></pre></body></html>',
        "Uncaught TypeError: boom",
      ),
    ).toBe(false);
  });

  it("遇到瞬态空测量输出（CVDisplayLink 或空白 stdout）时重试 1 次，耗尽后抛错", () => {
    const cvRetrySpawn = vi
      .fn()
      .mockReturnValueOnce(
        makeSpawnResult({
          stdout: "<html><body></body></html>",
          stderr: "CVDisplayLinkCreateWithCGDisplay failed. CVReturn: -6670",
        }),
      )
      .mockReturnValueOnce(
        makeSpawnResult({
          stdout: '<pre id="out">{"retried":"cv"}</pre>',
        }),
      );
    expect(
      runChromeMeasurement<{ retried: string }>({
        html: "<p>cv</p>",
        tempPrefix: "redwhisk-test-chrome-",
        spawn: cvRetrySpawn as never,
        resolveBinary: () => "/mock/chrome",
      }),
    ).toEqual({ retried: "cv" });
    expect(cvRetrySpawn).toHaveBeenCalledTimes(2);

    const blankStdoutRetrySpawn = vi
      .fn()
      .mockReturnValueOnce(
        makeSpawnResult({
          stdout: "",
          stderr: "",
        }),
      )
      .mockReturnValueOnce(
        makeSpawnResult({
          stdout: '<pre id="out">{"retried":"blank"}</pre>',
        }),
      );
    expect(
      runChromeMeasurement<{ retried: string }>({
        html: "<p>blank</p>",
        tempPrefix: "redwhisk-test-chrome-",
        spawn: blankStdoutRetrySpawn as never,
        resolveBinary: () => "/mock/chrome",
      }),
    ).toEqual({ retried: "blank" });
    expect(blankStdoutRetrySpawn).toHaveBeenCalledTimes(2);

    const exhaustedEmptySpawn = vi.fn(() =>
      makeSpawnResult({
        stdout: "",
        stderr: "CVDisplayLinkCreateWithCGDisplay failed. CVReturn: -6670",
      }),
    );
    expect(() =>
      runChromeMeasurement({
        html: "<p>empty-exhausted</p>",
        tempPrefix: "redwhisk-test-chrome-",
        maxCodeSignRetries: 1,
        spawn: exhaustedEmptySpawn as never,
        resolveBinary: () => "/mock/chrome",
      }),
    ).toThrow(/did not return measurements/);
    expect(exhaustedEmptySpawn).toHaveBeenCalledTimes(2);
  });

  it("正常返回 JSON 结果、透传 windowSize/extraArgs 与可选省略分支，并在结束后清理临时目录", () => {
    let capturedHtmlPath = "";
    let capturedExtraCssPath = "";
    let capturedExtraJsPath = "";
    const spawnWithArgs = vi.fn(
      (
        _cmd: string,
        args: readonly string[],
        options: { timeout?: number; maxBuffer?: number },
      ) => {
        capturedHtmlPath = args[args.length - 1] ?? "";
        const dir = capturedHtmlPath.slice(
          0,
          capturedHtmlPath.lastIndexOf("/"),
        );
        capturedExtraCssPath = join(dir, "harness.css");
        capturedExtraJsPath = join(dir, "harness.js");
        expect(args).toContain("--headless");
        expect(args).toContain("--disable-gpu");
        expect(args).toContain("--no-first-run");
        expect(args).toContain("--no-default-browser-check");
        expect(args).toContain("--disable-extensions");
        expect(args).toContain("--disable-background-networking");
        const profileArg = args.find((arg) =>
          arg.startsWith("--user-data-dir="),
        );
        expect(profileArg).toBeDefined();
        expect(profileArg).toMatch(/chrome-profile-0$/);
        expect(args).toContain("--force-device-scale-factor=1");
        expect(args).toContain("--window-size=800,900");
        expect(options.timeout).toBe(45_000);
        expect(options.maxBuffer).toBe(
          DEFAULT_CHROME_MEASUREMENT_MAX_BUFFER_BYTES,
        );
        expect(DEFAULT_CHROME_MEASUREMENT_MAX_BUFFER_BYTES).toBe(
          16 * 1024 * 1024,
        );
        expect(readFileSync(capturedHtmlPath, "utf8")).toBe("<p>ok</p>");
        expect(readFileSync(capturedExtraCssPath, "utf8")).toBe(
          ".a{color:red}",
        );
        expect(readFileSync(capturedExtraJsPath, "utf8")).toBe("window.ok=1;");
        return makeSpawnResult({
          stdout: '<html><body><pre id="out">{"width":42}</pre></body></html>',
        });
      },
    );

    const data = runChromeMeasurement<{ width: number }>({
      html: "<p>ok</p>",
      tempPrefix: "redwhisk-test-chrome-",
      fileName: "probe.html",
      extraFiles: {
        "harness.css": ".a{color:red}",
        "harness.js": "window.ok=1;",
      },
      windowSize: "800,900",
      extraArgs: ["--force-device-scale-factor=1"],
      timeoutMs: 45_000,
      label: "sample",
      spawn: spawnWithArgs as never,
      resolveBinary: () => "/mock/chrome",
    });
    expect(data).toEqual({ width: 42 });
    expect(spawnWithArgs).toHaveBeenCalledTimes(1);
    expect(() => readFileSync(capturedHtmlPath, "utf8")).toThrow();
    expect(() => readFileSync(capturedExtraCssPath, "utf8")).toThrow();
    expect(() => readFileSync(capturedExtraJsPath, "utf8")).toThrow();

    // 省略可选 windowSize / extraArgs / timeoutMs / label / fileName 分支
    const spawnMinimal = vi.fn(
      (
        _cmd: string,
        args: readonly string[],
        options: { timeout?: number },
      ) => {
        expect(args.some((arg) => arg.startsWith("--window-size="))).toBe(
          false,
        );
        expect(options.timeout).toBe(DEFAULT_CHROME_MEASUREMENT_TIMEOUT_MS);
        expect(DEFAULT_CHROME_MEASUREMENT_TIMEOUT_MS).toBe(30_000);
        expect(args[args.length - 1]?.endsWith("measure.html")).toBe(true);
        return makeSpawnResult({
          stdout: '<pre id="out">{"ok":true}</pre>',
        });
      },
    );
    expect(
      runChromeMeasurement<{ ok: boolean }>({
        html: "<p>minimal</p>",
        tempPrefix: "redwhisk-test-chrome-",
        spawn: spawnMinimal as never,
        resolveBinary: () => "/mock/chrome",
      }),
    ).toEqual({ ok: true });
  });

  it("识别 ETIMEDOUT 瞬态超时错误，覆盖 code 与 message 隔离反例", () => {
    expect(
      isTransientChromeTimeoutError(
        Object.assign(new Error("spawn timed out"), { code: "ETIMEDOUT" }),
      ),
    ).toBe(true);
    expect(
      isTransientChromeTimeoutError(new Error("spawnSync Chrome ETIMEDOUT")),
    ).toBe(true);
    expect(
      isTransientChromeTimeoutError(
        Object.assign(new Error("binary missing"), { code: "ENOENT" }),
      ),
    ).toBe(false);
  });

  it("遇到 ETIMEDOUT 时默认重试 1 次并切换隔离 profile 目录，耗尽或非超时错误直接失败", () => {
    const timeoutErr = Object.assign(new Error("spawnSync Chrome ETIMEDOUT"), {
      code: "ETIMEDOUT",
    });
    const retryProfiles: (string | undefined)[] = [];
    const retryThenSuccess = vi
      .fn()
      .mockImplementationOnce((_cmd: string, args: readonly string[]) => {
        retryProfiles.push(
          args.find((arg) => arg.startsWith("--user-data-dir=")),
        );
        return makeSpawnResult({ error: timeoutErr });
      })
      .mockImplementationOnce((_cmd: string, args: readonly string[]) => {
        retryProfiles.push(
          args.find((arg) => arg.startsWith("--user-data-dir=")),
        );
        return makeSpawnResult({
          stdout: '<pre id="out">{"retried":true}</pre>',
        });
      });

    expect(
      runChromeMeasurement<{ retried: boolean }>({
        html: "<p>timeout-retry</p>",
        tempPrefix: "redwhisk-test-chrome-",
        spawn: retryThenSuccess as never,
        resolveBinary: () => "/mock/chrome",
      }),
    ).toEqual({ retried: true });
    expect(retryThenSuccess).toHaveBeenCalledTimes(2);
    expect(retryProfiles[0]).toMatch(/chrome-profile-0$/);
    expect(retryProfiles[1]).toMatch(/chrome-profile-1$/);

    // 显式 maxTimeoutRetries=0 不重试
    const noRetrySpawn = vi.fn(() => makeSpawnResult({ error: timeoutErr }));
    expect(() =>
      runChromeMeasurement({
        html: "<p>no-retry</p>",
        tempPrefix: "redwhisk-test-chrome-",
        maxTimeoutRetries: 0,
        spawn: noRetrySpawn as never,
        resolveBinary: () => "/mock/chrome",
      }),
    ).toThrow(/measurement failed:[\s\S]*ETIMEDOUT/);
    expect(noRetrySpawn).toHaveBeenCalledTimes(1);

    // 默认重试次数耗尽仍报错
    const exhaustedTimeoutSpawn = vi.fn(() =>
      makeSpawnResult({ error: timeoutErr }),
    );
    expect(() =>
      runChromeMeasurement({
        html: "<p>timeout-exhausted</p>",
        tempPrefix: "redwhisk-test-chrome-",
        spawn: exhaustedTimeoutSpawn as never,
        resolveBinary: () => "/mock/chrome",
      }),
    ).toThrow(/measurement failed:[\s\S]*ETIMEDOUT/);
    expect(exhaustedTimeoutSpawn).toHaveBeenCalledTimes(2);

    // 非超时 spawn error（ENOENT）不重试直接失败
    const enoentSpawn = vi.fn(() =>
      makeSpawnResult({
        error: Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }),
      }),
    );
    expect(() =>
      runChromeMeasurement({
        html: "<p>enoent</p>",
        tempPrefix: "redwhisk-test-chrome-",
        spawn: enoentSpawn as never,
        resolveBinary: () => "/mock/chrome",
      }),
    ).toThrow(/measurement failed: spawn ENOENT/);
    expect(enoentSpawn).toHaveBeenCalledTimes(1);
  });

  it("遇到 code_sign_clone 瞬态退出时自动重试 1 次并在成功后返回", () => {
    const spawn = vi
      .fn()
      .mockReturnValueOnce(
        makeSpawnResult({
          status: null,
          stderr:
            "dyld: Library not loaded ... /com.google.Chrome.code_sign_clone/Google Chrome",
        }),
      )
      .mockReturnValueOnce(
        makeSpawnResult({
          stdout: '<pre id="out">{"recovered":true}</pre>',
        }),
      );

    const res = runChromeMeasurement<{ recovered: boolean }>({
      html: "<p>retry</p>",
      tempPrefix: "redwhisk-test-chrome-",
      label: "retry-case",
      spawn: spawn as never,
      resolveBinary: () => "/mock/chrome",
    });

    expect(res).toEqual({ recovered: true });
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it("瞬态错误重试次数耗尽后抛出带 stderr 的错误", () => {
    const spawn = vi.fn(() =>
      makeSpawnResult({
        status: null,
        stderr: "com.google.Chrome.code_sign_clone missing framework",
      }),
    );

    expect(() =>
      runChromeMeasurement({
        html: "<p>exhausted</p>",
        tempPrefix: "redwhisk-test-chrome-",
        maxCodeSignRetries: 1,
        spawn: spawn as never,
        resolveBinary: () => "/mock/chrome",
      }),
    ).toThrow(/Chrome exited null[\s\S]*code_sign_clone/);
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it("非瞬态退出或缺少 #out 节点时不重试并直接抛错", () => {
    const nonTransientSpawn = vi.fn(() =>
      makeSpawnResult({
        status: 1,
        stderr: "fatal render crash",
      }),
    );
    expect(() =>
      runChromeMeasurement({
        html: "<p>crash</p>",
        tempPrefix: "redwhisk-test-chrome-",
        spawn: nonTransientSpawn as never,
        resolveBinary: () => "/mock/chrome",
      }),
    ).toThrow(/Chrome exited 1[\s\S]*fatal render crash/);
    expect(nonTransientSpawn).toHaveBeenCalledTimes(1);

    const missingOutSpawn = vi.fn(() =>
      makeSpawnResult({
        stdout: "<html><body></body></html>",
        stderr: "no output",
      }),
    );
    expect(() =>
      runChromeMeasurement({
        html: "<p>empty</p>",
        tempPrefix: "redwhisk-test-chrome-",
        spawn: missingOutSpawn as never,
        resolveBinary: () => "/mock/chrome",
      }),
    ).toThrow(/did not return measurements/);
    expect(missingOutSpawn).toHaveBeenCalledTimes(1);

    // 空 <pre id="out"></pre> 且无致命 JS 错误时允许自动重试 1 次恢复
    const emptyOutRetrySpawn = vi
      .fn()
      .mockReturnValueOnce(
        makeSpawnResult({
          stdout: '<html><body><pre id="out"></pre></body></html>',
          stderr: "",
        }),
      )
      .mockReturnValueOnce(
        makeSpawnResult({
          stdout: '<pre id="out">{"retried":"empty-out"}</pre>',
        }),
      );
    expect(
      runChromeMeasurement<{ retried: string }>({
        html: "<p>empty-out</p>",
        tempPrefix: "redwhisk-test-chrome-",
        spawn: emptyOutRetrySpawn as never,
        resolveBinary: () => "/mock/chrome",
      }),
    ).toEqual({ retried: "empty-out" });
    expect(emptyOutRetrySpawn).toHaveBeenCalledTimes(2);

    // 空 <pre id="out"></pre> 伴随 Uncaught TypeError 时不重试，直接抛错
    const fatalJsSpawn = vi.fn(() =>
      makeSpawnResult({
        stdout: '<html><body><pre id="out"></pre></body></html>',
        stderr: "Uncaught TypeError: cannot read properties of null",
      }),
    );
    expect(() =>
      runChromeMeasurement({
        html: "<p>fatal-js</p>",
        tempPrefix: "redwhisk-test-chrome-",
        spawn: fatalJsSpawn as never,
        resolveBinary: () => "/mock/chrome",
      }),
    ).toThrow(/did not return measurements[\s\S]*Uncaught TypeError/);
    expect(fatalJsSpawn).toHaveBeenCalledTimes(1);
  });

  it("chromeBinary 优先采用存在的 CHROME_PATH，无效路径时回退候选路径", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "redwhisk-chrome-bin-"));
    const fakeBin = join(tempDir, "fake-chrome");
    writeFileSync(fakeBin, "");
    try {
      expect(chromeBinary({ CHROME_PATH: fakeBin })).toBe(fakeBin);
      const fallback = chromeBinary({
        CHROME_PATH: join(tempDir, "does-not-exist"),
      });
      expect(fallback).not.toBe(join(tempDir, "does-not-exist"));
      expect(fallback.length).toBeGreaterThan(0);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("resolveEffectiveChromeTimeoutMs 支持倍率缩放、上限夹逼与非法值回落，并在 runChromeMeasurement 中生效", () => {
    expect(resolveEffectiveChromeTimeoutMs(30_000, {})).toBe(30_000);
    expect(
      resolveEffectiveChromeTimeoutMs(30_000, {
        CHROME_MEASUREMENT_TIMEOUT_SCALE: "1.5",
      }),
    ).toBe(45_000);
    expect(
      resolveEffectiveChromeTimeoutMs(30_000, {
        CHROME_MEASUREMENT_TIMEOUT_SCALE: "2",
      }),
    ).toBe(60_000);
    expect(
      resolveEffectiveChromeTimeoutMs(30_000, {
        CHROME_MEASUREMENT_TIMEOUT_SCALE: "9",
      }),
    ).toBe(120_000);
    expect(
      resolveEffectiveChromeTimeoutMs(30_000, {
        CHROME_MEASUREMENT_TIMEOUT_SCALE: "0.5",
      }),
    ).toBe(30_000);
    expect(
      resolveEffectiveChromeTimeoutMs(30_000, {
        CHROME_MEASUREMENT_TIMEOUT_SCALE: "invalid",
      }),
    ).toBe(30_000);

    const prevScale = process.env.CHROME_MEASUREMENT_TIMEOUT_SCALE;
    process.env.CHROME_MEASUREMENT_TIMEOUT_SCALE = "2";
    try {
      const spawnScaled = vi.fn(
        (
          _cmd: string,
          _args: readonly string[],
          options: { timeout?: number },
        ) => {
          expect(options.timeout).toBe(60_000);
          return makeSpawnResult({
            stdout: '<pre id="out">{"scaled":true}</pre>',
          });
        },
      );
      expect(
        runChromeMeasurement<{ scaled: boolean }>({
          html: "<p>scaled</p>",
          tempPrefix: "redwhisk-test-chrome-",
          timeoutMs: 30_000,
          spawn: spawnScaled as never,
          resolveBinary: () => "/mock/chrome",
        }),
      ).toEqual({ scaled: true });
    } finally {
      if (prevScale === undefined) {
        delete process.env.CHROME_MEASUREMENT_TIMEOUT_SCALE;
      } else {
        process.env.CHROME_MEASUREMENT_TIMEOUT_SCALE = prevScale;
      }
    }
  });

  it("浏览器测试配置文件启用串行执行，且所有 *.browser.test.tsx 统一复用 runChromeMeasurement 或 runChromeReactMeasurement", () => {
    const unitConfig = readFileSync(
      resolve(process.cwd(), "vitest.config.ts"),
      "utf8",
    );
    expect(unitConfig).toMatch(
      /exclude:\s*\[\s*\.\.\.configDefaults\.exclude,\s*["']\*\*\/\*\.browser\.test\.tsx["']/,
    );
    const browserConfig = readFileSync(
      resolve(process.cwd(), "vitest.browser.config.ts"),
      "utf8",
    );
    expect(browserConfig).toMatch(/delete\s+baseTestWithoutExclude\.exclude/);
    expect(browserConfig).toMatch(
      /exclude:\s*\[\s*\.\.\.configDefaults\.exclude\s*\]/,
    );
    expect(browserConfig).toMatch(/fileParallelism:\s*false/);
    const timeoutMatch = browserConfig.match(/testTimeout:\s*([\d_]+)/);
    expect(timeoutMatch).not.toBeNull();
    expect(Number(timeoutMatch?.[1]?.replace(/_/g, ""))).toBe(
      CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
    );

    const files = listBrowserTestFiles(resolve(process.cwd(), "src"));
    expect(files.length).toBeGreaterThanOrEqual(8);
    for (const filePath of files) {
      const source = readFileSync(filePath, "utf8");
      expect(source, filePath).toMatch(/\brunChrome(?:React)?Measurement\b/);
      expect(source, filePath).toContain("CHROME_MEASUREMENT_TEST_TIMEOUT_MS");
      expect(source, filePath).not.toMatch(/20_000/);
      expect(source, filePath).not.toMatch(/\bspawnSync\b/);
      expect(source, filePath).not.toMatch(/function\s+chromeBinary\b/);
    }
  });
});
