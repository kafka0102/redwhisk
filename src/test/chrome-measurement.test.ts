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
  chromeBinary,
  isTransientChromeCodeSignCloneError,
  isTransientChromeEmptyMeasurement,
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
    const spawnWithArgs = vi.fn((_cmd: string, args: readonly string[]) => {
      capturedHtmlPath = args[args.length - 1] ?? "";
      expect(args).toContain("--headless");
      expect(args).toContain("--disable-gpu");
      expect(args).toContain("--force-device-scale-factor=1");
      expect(args).toContain("--window-size=800,900");
      expect(readFileSync(capturedHtmlPath, "utf8")).toBe("<p>ok</p>");
      return makeSpawnResult({
        stdout: '<html><body><pre id="out">{"width":42}</pre></body></html>',
      });
    });

    const data = runChromeMeasurement<{ width: number }>({
      html: "<p>ok</p>",
      tempPrefix: "redwhisk-test-chrome-",
      fileName: "probe.html",
      windowSize: "800,900",
      extraArgs: ["--force-device-scale-factor=1"],
      label: "sample",
      spawn: spawnWithArgs as never,
      resolveBinary: () => "/mock/chrome",
    });
    expect(data).toEqual({ width: 42 });
    expect(spawnWithArgs).toHaveBeenCalledTimes(1);
    expect(() => readFileSync(capturedHtmlPath, "utf8")).toThrow();

    // 省略可选 windowSize / extraArgs / label / fileName 分支
    const spawnMinimal = vi.fn((_cmd: string, args: readonly string[]) => {
      expect(args.some((arg) => arg.startsWith("--window-size="))).toBe(false);
      expect(args[args.length - 1]?.endsWith("measure.html")).toBe(true);
      return makeSpawnResult({
        stdout: '<pre id="out">{"ok":true}</pre>',
      });
    });
    expect(
      runChromeMeasurement<{ ok: boolean }>({
        html: "<p>minimal</p>",
        tempPrefix: "redwhisk-test-chrome-",
        spawn: spawnMinimal as never,
        resolveBinary: () => "/mock/chrome",
      }),
    ).toEqual({ ok: true });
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

  it("浏览器测试配置文件启用串行执行，且所有 *.browser.test.tsx 统一复用 runChromeMeasurement", () => {
    const browserConfig = readFileSync(
      resolve(process.cwd(), "vitest.browser.config.ts"),
      "utf8",
    );
    expect(browserConfig).toMatch(/fileParallelism:\s*false/);

    const files = listBrowserTestFiles(resolve(process.cwd(), "src"));
    expect(files.length).toBeGreaterThanOrEqual(8);
    for (const filePath of files) {
      const source = readFileSync(filePath, "utf8");
      expect(source, filePath).toContain("runChromeMeasurement");
      expect(source, filePath).not.toMatch(/\bspawnSync\b/);
      expect(source, filePath).not.toMatch(/function\s+chromeBinary\b/);
    }
  });
});
