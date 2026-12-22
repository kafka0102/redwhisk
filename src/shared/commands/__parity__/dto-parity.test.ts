import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import rustRaw from "./rust-dto-signatures.json";
import { extractAllTsSignatures } from "./extract-ts-signatures";
import { rustToTsName, rustOnlyAllowlist } from "./name-mapping";

interface RustSig {
  structs: Record<string, { fields: Record<string, "required" | "optional"> }>;
  enums: Record<string, { rename: string; variants: string[] }>;
}

const rust = rustRaw as RustSig;
// 用 import.meta.url 解析 ESM 下的当前文件目录；tsconfig 已加入 "node" 类型。
// here = src/shared/commands/__parity__/；向上三级到 src/，再自动发现 *-commands.ts。
const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(here, "../../..");
const EXPLICIT_NON_COMMAND_DTO_FILES: readonly string[] = [
  "shared/agents/agent-type.ts",
  "shared/issues/issue-delete-command.ts",
  "shared/issues/remote-close-types.ts",
  "features/issues/issue-delete-input.ts",
  "features/issues/issue-completion/closeout-action.ts",
  // agent-session DTOs 一部分定义在 agent-stream-types.ts（事件流 / timeline / 权限 /
  // 模型 / 模式等），agent-session-commands.ts 通过 `import type` 复用。该文件是
  // agent session surface 的事实镜像，必须纳入 parity 范围。
  "features/agents/agent-stream-types.ts",
];

function collectCommandFilesRecursive(
  dir: string,
  discovered: Set<string>,
): void {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectCommandFilesRecursive(fullPath, discovered);
    } else if (
      entry.isFile() &&
      entry.name.endsWith("-commands.ts") &&
      !/\.(test|spec|d)\.ts$/.test(entry.name)
    ) {
      discovered.add(fullPath);
    }
  }
}

function discoverTsCommandFiles(
  rootDir: string,
  extraRelativeFiles: readonly string[],
): string[] {
  const discovered = new Set<string>();
  collectCommandFilesRecursive(rootDir, discovered);
  for (const rel of extraRelativeFiles) {
    const fullPath = path.join(rootDir, rel);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`显式 DTO 补充文件不存在: ${rel}`);
    }
    discovered.add(fullPath);
  }
  return Array.from(discovered).sort((a, b) => a.localeCompare(b));
}

const tsFiles = discoverTsCommandFiles(srcDir, EXPLICIT_NON_COMMAND_DTO_FILES);

const ts = extractAllTsSignatures(tsFiles);

function tsNameFor(rustName: string): string {
  return rustToTsName[rustName] ?? rustName;
}

describe("DTO parity（Rust 跨边界 → TS mirror）", () => {
  // parity 仅校验 Rust→TS 方向：Rust 跨边界 struct/enum 的每个字段/变体必须在 TS 侧
  // 有对应（同名 interface / 同 tag 字面量），且字段可选性一致。TS 侧多出的字段 /
  // 变体（前端 UI 别名、辅助派生类型）不破坏 Rust→TS 契约，不报错。
  it("Rust 每个跨边界 struct 在 TS 侧有对应 interface 且字段一致", () => {
    const mismatches: string[] = [];
    for (const [rustName, rustSig] of Object.entries(rust.structs)) {
      if (rustOnlyAllowlist.has(rustName)) continue;
      const tsName = tsNameFor(rustName);
      const tsSig = ts.structs[tsName];
      if (!tsSig) {
        mismatches.push(`${rustName}: TS 侧缺少 interface ${tsName}`);
        continue;
      }
      for (const [field, opt] of Object.entries(rustSig.fields)) {
        const tsOpt = tsSig.fields[field];
        if (tsOpt === undefined) {
          mismatches.push(`${rustName}.${field}: TS 缺少字段`);
        } else if (tsOpt !== opt) {
          mismatches.push(
            `${rustName}.${field}: 可选性 Rust=${opt} TS=${tsOpt}`,
          );
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("Rust 跨边界 enum 变体与 TS 一致", () => {
    const mismatches: string[] = [];
    for (const [rustName, rustSig] of Object.entries(rust.enums)) {
      if (rustOnlyAllowlist.has(rustName)) continue;
      const tsName = tsNameFor(rustName);
      const tsSig = ts.enums[tsName];
      if (!tsSig) {
        mismatches.push(`${rustName}: TS 缺少 union ${tsName}`);
        continue;
      }
      const rustSet = new Set(rustSig.variants);
      const tsSet = new Set(tsSig.variants);
      for (const v of rustSet)
        if (!tsSet.has(v)) mismatches.push(`${rustName}: TS 缺少变体 ${v}`);
    }
    expect(mismatches).toEqual([]);
  });
});

describe("discoverTsCommandFiles（自动发现 *-commands.ts）", () => {
  it("递归收集 *-commands.ts、合并显式补充并排除测试与普通模块", () => {
    const tmpRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "redwhisk-dto-parity-"),
    );
    try {
      const deepDir = path.join(tmpRoot, "features/deep/sub");
      const extraDir = path.join(tmpRoot, "shared/types");
      fs.mkdirSync(deepDir, { recursive: true });
      fs.mkdirSync(extraDir, { recursive: true });

      const discoveredCmd = path.join(deepDir, "alpha-commands.ts");
      const testCmd = path.join(deepDir, "alpha-commands.test.ts");
      const specCmd = path.join(deepDir, "alpha-commands.spec.ts");
      const dtsCmd = path.join(deepDir, "alpha-commands.d.ts");
      const plainModule = path.join(deepDir, "helpers.ts");
      const explicitFile = path.join(extraDir, "custom-dto.ts");

      for (const f of [
        discoveredCmd,
        testCmd,
        specCmd,
        dtsCmd,
        plainModule,
        explicitFile,
      ]) {
        fs.writeFileSync(f, "export {};\n", "utf8");
      }

      const result = discoverTsCommandFiles(tmpRoot, [
        "shared/types/custom-dto.ts",
      ]);

      expect(result).toEqual([discoveredCmd, explicitFile].sort());
      expect(() =>
        discoverTsCommandFiles(tmpRoot, ["shared/types/missing-dto.ts"]),
      ).toThrow(/missing-dto\.ts/);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("真实 src 目录扫描包含核心 commands 文件", () => {
    expect(tsFiles).toContain(
      path.join(srcDir, "shared/commands/user-profile-commands.ts"),
    );
    expect(tsFiles).toContain(
      path.join(srcDir, "shared/commands/standalone-agent-session-commands.ts"),
    );
    expect(tsFiles).toContain(
      path.join(srcDir, "features/issues/issue-timeline-commands.ts"),
    );
  });
});
