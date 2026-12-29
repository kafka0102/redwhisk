import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import typescript from "typescript";
import { describe, expect, it } from "vitest";
import rustRaw from "./rust-dto-signatures.json";
import {
  extractAllTsSignatures,
  extractTsSignatures,
} from "./extract-ts-signatures";
import {
  formatWorkflowNodeRunTag,
  parseDirectiveRoundFromWorkflowNodeId,
  parseWorkflowRunId,
} from "../workflow-run-node-id";
import { rustToTsName, rustOnlyAllowlist } from "./name-mapping";

interface RustSig {
  structs: Record<string, { fields: Record<string, "required" | "optional"> }>;
  enums: Record<string, { rename: string; variants: string[] }>;
}

const rust = rustRaw as RustSig;
// 用 import.meta.url 解析 ESM 下的当前文件目录；tsconfig 已加入 "node" 类型。
// here = src/shared/commands/__parity__/；向上三级到 src/，再自动发现 *-commands.ts 与 *-events.ts。
const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(here, "../../..");
const EXPLICIT_NON_COMMAND_DTO_FILES: readonly string[] = [
  // 以下 2 个文件未被任何 *-commands.ts / *-events.ts 直接或传递导入，需显式登记纳入 parity 范围。
  "features/issues/issue-delete-input.ts",
  "features/issues/issue-completion/closeout-action.ts",
];

function isNonTestTsFile(filePath: string): boolean {
  return filePath.endsWith(".ts") && !/\.(test|spec|d)\.ts$/.test(filePath);
}

function resolveLocalTsModule(
  rootDir: string,
  fromFile: string,
  specifier: string,
): string | null {
  let basePath: string;
  if (specifier.startsWith("@/")) {
    basePath = path.resolve(rootDir, specifier.slice(2));
  } else if (specifier.startsWith("./") || specifier.startsWith("../")) {
    basePath = path.resolve(path.dirname(fromFile), specifier);
  } else {
    return null;
  }
  const normalizedRoot = path.resolve(rootDir) + path.sep;
  const candidates = [
    basePath,
    `${basePath}.ts`,
    path.join(basePath, "index.ts"),
  ];
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (!resolved.startsWith(normalizedRoot)) {
      continue;
    }
    if (
      isNonTestTsFile(resolved) &&
      fs.existsSync(resolved) &&
      fs.statSync(resolved).isFile()
    ) {
      return resolved;
    }
  }
  return null;
}

function collectTransitiveLocalImports(
  rootDir: string,
  filePath: string,
): string[] {
  const sourceText = fs.readFileSync(filePath, "utf8");
  const sourceFile = typescript.createSourceFile(
    filePath,
    sourceText,
    typescript.ScriptTarget.Latest,
    true,
  );
  const resolvedDeps: string[] = [];
  for (const stmt of sourceFile.statements) {
    if (
      typescript.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      typescript.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const target = resolveLocalTsModule(
        rootDir,
        filePath,
        stmt.moduleSpecifier.text,
      );
      if (target) {
        resolvedDeps.push(target);
      }
      continue;
    }
    if (
      typescript.isImportDeclaration(stmt) &&
      typescript.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const clause = stmt.importClause;
      const isTypeOnlyImport =
        clause?.isTypeOnly === true ||
        (clause?.namedBindings !== undefined &&
          typescript.isNamedImports(clause.namedBindings) &&
          clause.namedBindings.elements.some((el) => el.isTypeOnly));
      if (!isTypeOnlyImport) {
        continue;
      }
      const target = resolveLocalTsModule(
        rootDir,
        filePath,
        stmt.moduleSpecifier.text,
      );
      if (target) {
        resolvedDeps.push(target);
      }
    }
  }
  return resolvedDeps;
}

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
      (entry.name.endsWith("-commands.ts") ||
        entry.name.endsWith("-events.ts")) &&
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
    discovered.add(path.resolve(fullPath));
  }
  const queue = Array.from(discovered);
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) continue;
    for (const dep of collectTransitiveLocalImports(rootDir, current)) {
      if (!discovered.has(dep)) {
        discovered.add(dep);
        queue.push(dep);
      }
    }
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

describe("discoverTsCommandFiles（自动发现 *-commands.ts 与 *-events.ts）", () => {
  it("递归收集 *-commands.ts 与 *-events.ts、合并显式补充并排除测试与普通模块", () => {
    const tmpRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "redwhisk-dto-parity-"),
    );
    try {
      const deepDir = path.join(tmpRoot, "features/deep/sub");
      const extraDir = path.join(tmpRoot, "shared/types");
      fs.mkdirSync(deepDir, { recursive: true });
      fs.mkdirSync(extraDir, { recursive: true });

      const discoveredCmd = path.join(deepDir, "alpha-commands.ts");
      const discoveredEvents = path.join(deepDir, "alpha-events.ts");
      const testCmd = path.join(deepDir, "alpha-commands.test.ts");
      const testEvents = path.join(deepDir, "alpha-events.test.ts");
      const specCmd = path.join(deepDir, "alpha-commands.spec.ts");
      const specEvents = path.join(deepDir, "alpha-events.spec.ts");
      const dtsCmd = path.join(deepDir, "alpha-commands.d.ts");
      const dtsEvents = path.join(deepDir, "alpha-events.d.ts");
      const plainModule = path.join(deepDir, "helpers.ts");
      const explicitFile = path.join(extraDir, "custom-dto.ts");

      for (const f of [
        discoveredCmd,
        discoveredEvents,
        testCmd,
        testEvents,
        specCmd,
        specEvents,
        dtsCmd,
        dtsEvents,
        plainModule,
        explicitFile,
      ]) {
        fs.writeFileSync(f, "export {};\n", "utf8");
      }

      const result = discoverTsCommandFiles(tmpRoot, [
        "shared/types/custom-dto.ts",
      ]);

      expect(result).toEqual(
        [discoveredCmd, discoveredEvents, explicitFile].sort(),
      );
      expect(() =>
        discoverTsCommandFiles(tmpRoot, ["shared/types/missing-dto.ts"]),
      ).toThrow(/missing-dto\.ts/);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("多跳传递发现 import type / export type / @/ 别名且处理循环引用与外部包", () => {
    const tmpRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "redwhisk-dto-parity-transitive-"),
    );
    try {
      const cmdDir = path.join(tmpRoot, "features/sample");
      const sharedDir = path.join(tmpRoot, "shared");
      fs.mkdirSync(cmdDir, { recursive: true });
      fs.mkdirSync(sharedDir, { recursive: true });

      const cmdFile = path.join(cmdDir, "sample-commands.ts");
      const typeA = path.join(sharedDir, "a.ts");
      const typeB = path.join(sharedDir, "b.ts");
      const testFile = path.join(sharedDir, "ignored.test.ts");

      fs.writeFileSync(
        cmdFile,
        'import type { A } from "@/shared/a";\nimport { something } from "external-pkg";\nimport type { T } from "../shared/ignored.test";\nexport type Out = A;\nvoid something;\nexport type { T };\n',
        "utf8",
      );
      fs.writeFileSync(
        typeA,
        'export type { B } from "./b";\nexport interface A { id: string }\n',
        "utf8",
      );
      fs.writeFileSync(
        typeB,
        'import type { A } from "./a";\nexport interface B { ref?: A }\n',
        "utf8",
      );
      fs.writeFileSync(testFile, "export type T = string;\n", "utf8");

      const result = discoverTsCommandFiles(tmpRoot, []);
      expect(result).toEqual([cmdFile, typeA, typeB].sort());
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("真实 src 目录扫描包含核心 commands 与传递引用的 DTO 文件", () => {
    expect(tsFiles).toContain(
      path.join(srcDir, "shared/commands/user-profile-commands.ts"),
    );
    expect(tsFiles).toContain(
      path.join(srcDir, "shared/commands/standalone-agent-session-commands.ts"),
    );
    expect(tsFiles).toContain(
      path.join(srcDir, "features/issues/issue-timeline-commands.ts"),
    );
    expect(tsFiles).toContain(
      path.join(srcDir, "shared/issues/remote-close-types.ts"),
    );
    expect(tsFiles).toContain(
      path.join(srcDir, "features/agents/agent-stream-types.ts"),
    );
    expect(tsFiles).toContain(
      path.join(srcDir, "features/agents/agent-control-events.ts"),
    );
  });
});

describe("extractAllTsSignatures / extractTsSignatures", () => {
  it("空文件列表返回空签名，缺失文件抛出错误，单文件委托正常提取", () => {
    expect(extractAllTsSignatures([])).toEqual({ structs: {}, enums: {} });
    expect(() =>
      extractAllTsSignatures(["/nonexistent/redwhisk-missing-dto.ts"]),
    ).toThrow(/无法从 program 获取 source file/);

    const tmpRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "redwhisk-dto-extract-"),
    );
    try {
      const sampleFile = path.join(tmpRoot, "sample.ts");
      fs.writeFileSync(
        sampleFile,
        "export interface Sample { id: number; note?: string }\n",
        "utf8",
      );
      expect(extractTsSignatures(sampleFile)).toEqual({
        structs: { Sample: { fields: { id: "required", note: "optional" } } },
        enums: {},
      });
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("判别 union 混合内联字面量、命名 interface、type alias 与交叉类型并排除缺 type 字面量的 union", () => {
    const tmpRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "redwhisk-dto-discriminated-"),
    );
    try {
      const sampleFile = path.join(tmpRoot, "events.ts");
      fs.writeFileSync(
        sampleFile,
        [
          "interface BasePayload { seq: number }",
          'export interface NamedEvent { type: "named_event"; id: string }',
          'export type AliasEvent = { type: "alias_event"; count: number };',
          'export type MixedEvent = { type: "inline_event" } | NamedEvent | AliasEvent | (BasePayload & { type: "intersect_event" });',
          "interface MissingTag { id: string }",
          "interface NonLiteralTag { type: string }",
          'interface OptionalTag { type?: "optional_event" }',
          'export type MissingTagUnion = { type: "ok" } | MissingTag;',
          'export type NonLiteralTagUnion = { type: "ok" } | NonLiteralTag;',
          'export type OptionalTagUnion = { type: "ok" } | OptionalTag;',
        ].join("\n"),
        "utf8",
      );
      const sig = extractTsSignatures(sampleFile);
      expect(sig.enums.MixedEvent).toEqual({
        variants: [
          "inline_event",
          "named_event",
          "alias_event",
          "intersect_event",
        ],
      });
      expect(sig.enums.MissingTagUnion).toBeUndefined();
      expect(sig.enums.NonLiteralTagUnion).toBeUndefined();
      expect(sig.enums.OptionalTagUnion).toBeUndefined();
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("workflow_run_node_id 跨端编码协议 parity", () => {
  it("与 Rust dispatch.rs / directive_service.rs / directive_tools_handler.rs 编码模板严格对齐", () => {
    const tauriEngineDir = path.resolve(
      srcDir,
      "../src-tauri/src/features/workflow/engine",
    );
    const dispatchSrc = fs.readFileSync(
      path.join(tauriEngineDir, "dispatch.rs"),
      "utf8",
    );
    const directiveServiceSrc = fs.readFileSync(
      path.join(tauriEngineDir, "directive_service.rs"),
      "utf8",
    );
    const directiveToolsSrc = fs.readFileSync(
      path.join(tauriEngineDir, "directive_tools_handler.rs"),
      "utf8",
    );

    expect(dispatchSrc).toContain('"run:{}:node:{}:attempt:{}"');
    expect(directiveServiceSrc).toContain('"run:{}:directive:{}:round:{}"');
    expect(directiveToolsSrc).toContain('parts[0] == "run"');
    expect(directiveToolsSrc).toContain('parts[2] == "directive"');
    expect(directiveToolsSrc).toContain('parts[4] == "round"');

    const nodeTag = formatWorkflowNodeRunTag(19, "nd-plan", 3);
    expect(nodeTag).toBe("run:19:node:nd-plan:attempt:3");
    expect(parseWorkflowRunId(nodeTag)).toBe(19);

    const directiveTag = "run:19:directive:5:round:2";
    expect(parseWorkflowRunId(directiveTag)).toBe(19);
    expect(parseDirectiveRoundFromWorkflowNodeId(directiveTag)).toBe(2);
    expect(
      parseDirectiveRoundFromWorkflowNodeId("run:19:member:5:round:2"),
    ).toBeNull();
  });
});
