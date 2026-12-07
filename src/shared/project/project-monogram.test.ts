import { describe, expect, it } from "vitest";

import { deriveProjectMonogram } from "./project-monogram";

describe("deriveProjectMonogram", () => {
  it("空串、纯空白或纯标点回退为 PR 且非单字形", () => {
    expect(deriveProjectMonogram("")).toEqual({
      text: "PR",
      isSingleGlyph: false,
    });
    expect(deriveProjectMonogram("   \t\n  ")).toEqual({
      text: "PR",
      isSingleGlyph: false,
    });
    expect(deriveProjectMonogram("---")).toEqual({
      text: "PR",
      isSingleGlyph: false,
    });
    expect(deriveProjectMonogram("...///___")).toEqual({
      text: "PR",
      isSingleGlyph: false,
    });
  });

  it("汉字、假名或韩文开头返回单字形且 isSingleGlyph 为 true", () => {
    expect(deriveProjectMonogram("电子书工坊")).toEqual({
      text: "电",
      isSingleGlyph: true,
    });
    expect(deriveProjectMonogram("日本語アプリ")).toEqual({
      text: "日",
      isSingleGlyph: true,
    });
    expect(deriveProjectMonogram("カタカナ")).toEqual({
      text: "カ",
      isSingleGlyph: true,
    });
    expect(deriveProjectMonogram("한글프로젝트")).toEqual({
      text: "한",
      isSingleGlyph: true,
    });
    expect(deriveProjectMonogram("  - 电子书")).toEqual({
      text: "电",
      isSingleGlyph: true,
    });
  });

  it("首词含数字时取首字与首词首个数字", () => {
    expect(deriveProjectMonogram("t3code")).toEqual({
      text: "T3",
      isSingleGlyph: false,
    });
    expect(deriveProjectMonogram("v2-api")).toEqual({
      text: "V2",
      isSingleGlyph: false,
    });
  });

  it("多词名称按分隔符分词并取首尾词首字母", () => {
    expect(deriveProjectMonogram("super-poet")).toEqual({
      text: "SP",
      isSingleGlyph: false,
    });
    expect(deriveProjectMonogram("very-long-enterprise-platform-repo")).toEqual(
      {
        text: "VR",
        isSingleGlyph: false,
      },
    );
    expect(deriveProjectMonogram("acme_api")).toEqual({
      text: "AA",
      isSingleGlyph: false,
    });
    expect(deriveProjectMonogram("my.awesome app/service")).toEqual({
      text: "MS",
      isSingleGlyph: false,
    });
  });

  it("单词名称取首尾字母，单字符词重复自身", () => {
    expect(deriveProjectMonogram("redwhisk")).toEqual({
      text: "RK",
      isSingleGlyph: false,
    });
    expect(deriveProjectMonogram("itscm")).toEqual({
      text: "IM",
      isSingleGlyph: false,
    });
    expect(deriveProjectMonogram("x")).toEqual({
      text: "XX",
      isSingleGlyph: false,
    });
  });

  it("对 Unicode ßeta 首字母截断为单字素 S，并对全角字符执行 NFKC 归一", () => {
    expect(deriveProjectMonogram("ßeta")).toEqual({
      text: "SA",
      isSingleGlyph: false,
    });
    expect(deriveProjectMonogram("ß-api")).toEqual({
      text: "SA",
      isSingleGlyph: false,
    });
    expect(deriveProjectMonogram("ａｂｃ")).toEqual({
      text: "AC",
      isSingleGlyph: false,
    });
  });
});
