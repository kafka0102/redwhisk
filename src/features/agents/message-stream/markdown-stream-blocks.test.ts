import { describe, expect, it } from "vitest";

import { splitStreamingMarkdownBlocks } from "./markdown-stream-blocks";

describe("splitStreamingMarkdownBlocks", () => {
  it("空串与纯空白返回空数组，单段落返回单元素数组", () => {
    expect(splitStreamingMarkdownBlocks("")).toEqual([]);
    expect(splitStreamingMarkdownBlocks("   \n\n  ")).toEqual([]);
    expect(splitStreamingMarkdownBlocks("单行正文")).toEqual(["单行正文"]);
    expect(splitStreamingMarkdownBlocks("第一行\n第二行")).toEqual([
      "第一行\n第二行",
    ]);
  });

  it("多段落按空行切分，末尾尾随空行不改变已闭合前缀块字符串", () => {
    expect(splitStreamingMarkdownBlocks("第一段\n\n第二段")).toEqual([
      "第一段",
      "第二段",
    ]);
    expect(splitStreamingMarkdownBlocks("第一段\n\n第二段\n\n")).toEqual([
      "第一段",
      "第二段",
    ]);
    expect(
      splitStreamingMarkdownBlocks("第一段\n\n\n第二段\n\n第三段增量"),
    ).toEqual(["第一段", "第二段", "第三段增量"]);
  });

  it("未闭合反引号与波浪号围栏代码块跨空行不拆块，闭合后切分新段落", () => {
    const unclosedBacktick = "```ts\nconst a = 1;\n\nconst b = 2;";
    expect(splitStreamingMarkdownBlocks(unclosedBacktick)).toEqual([
      unclosedBacktick,
    ]);

    const unclosedTilde = "~~~bash\necho 1\n\necho 2";
    expect(splitStreamingMarkdownBlocks(unclosedTilde)).toEqual([
      unclosedTilde,
    ]);

    const closedThenPara = "```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n后文";
    expect(splitStreamingMarkdownBlocks(closedThenPara)).toEqual([
      "```ts\nconst a = 1;\n\nconst b = 2;\n```",
      "后文",
    ]);

    const closedTightThenPara = "~~~py\nprint(1)\n~~~\n紧跟段落";
    expect(splitStreamingMarkdownBlocks(closedTightThenPara)).toEqual([
      "~~~py\nprint(1)\n~~~",
      "紧跟段落",
    ]);
  });

  it("支持 4+ 标记符围栏、≤3 空格缩进围栏以及 info string 含反引号的排除规则", () => {
    const fourBackticks =
      "````md\n```ts\nconst nested = true;\n```\n\n内部空行\n````\n\n外部段落";
    expect(splitStreamingMarkdownBlocks(fourBackticks)).toEqual([
      "````md\n```ts\nconst nested = true;\n```\n\n内部空行\n````",
      "外部段落",
    ]);

    const fourTildes = "~~~~text\n~~~\n内部\n~~~~\n\n收尾";
    expect(splitStreamingMarkdownBlocks(fourTildes)).toEqual([
      "~~~~text\n~~~\n内部\n~~~~",
      "收尾",
    ]);

    const indentedFence =
      "   ```js\n   const x = 1;\n\n   const y = 2;\n   ```\n\n完";
    expect(splitStreamingMarkdownBlocks(indentedFence)).toEqual([
      "   ```js\n   const x = 1;\n\n   const y = 2;\n   ```",
      "完",
    ]);

    // 4+ 空格缩进的闭合标记不能闭合顶层围栏
    const fourSpaceCloseInsideFence = "```ts\n    ```\n```\n\n完";
    expect(splitStreamingMarkdownBlocks(fourSpaceCloseInsideFence)).toEqual([
      "```ts\n    ```\n```",
      "完",
    ]);

    // CommonMark 规定反引号围栏 info string 中若包含反引号，则只是行内代码段落
    const inlineTicksWithBlank = "```foo`bar\n\n下一段";
    expect(splitStreamingMarkdownBlocks(inlineTicksWithBlank)).toEqual([
      "```foo`bar",
      "下一段",
    ]);

    // 波浪号围栏的 info string 允许包含反引号，仍应完整识别为围栏
    const tildeInfoWithBacktick = "~~~foo`bar\n\n内部空行\n~~~\n\n外部";
    expect(splitStreamingMarkdownBlocks(tildeInfoWithBacktick)).toEqual([
      "~~~foo`bar\n\n内部空行\n~~~",
      "外部",
    ]);
  });

  it("GFM 表格连续行保持完整同块，遇空行或非表格新块边界后切出", () => {
    const tableWithFollowing = [
      "| 列 A | 列 B |",
      "| :--- | ---: |",
      "| #1 | - 第一行 |",
      "| 2 | 内容 |",
      "",
      "表格后正文",
    ].join("\n");
    expect(splitStreamingMarkdownBlocks(tableWithFollowing)).toEqual([
      "| 列 A | 列 B |\n| :--- | ---: |\n| #1 | - 第一行 |\n| 2 | 内容 |",
      "表格后正文",
    ]);

    const tableInterruptedByHeading =
      "| A | B |\n| --- | --- |\n| 1 | 2 |\n# 紧接标题";
    expect(splitStreamingMarkdownBlocks(tableInterruptedByHeading)).toEqual([
      "| A | B |\n| --- | --- |\n| 1 | 2 |",
      "# 紧接标题",
    ]);

    const tableInterruptedByPlainAndPipeLines = [
      "| A | B |",
      "| --- | --- |",
      "无竖线段落",
      "",
      "| A | B |",
      "| --- | --- |",
      "> | 引用打断",
      "",
      "| A | B |",
      "| --- | --- |",
      "# | 标题打断",
      "",
      "| A | B |",
      "| --- | --- |",
      "~~~pipe|",
      "code",
      "~~~",
    ].join("\n");
    expect(
      splitStreamingMarkdownBlocks(tableInterruptedByPlainAndPipeLines),
    ).toEqual([
      "| A | B |\n| --- | --- |",
      "无竖线段落",
      "| A | B |\n| --- | --- |",
      "> | 引用打断",
      "| A | B |\n| --- | --- |",
      "# | 标题打断",
      "| A | B |\n| --- | --- |",
      "~~~pipe|\ncode\n~~~",
    ]);
  });

  it("仅单行且包含竖线的段落才允许与分隔线合并为表格", () => {
    const multiLineParaBeforeDelimiter =
      "第一行 |\n第二行 |\n| --- | --- |\n普通行";
    expect(splitStreamingMarkdownBlocks(multiLineParaBeforeDelimiter)).toEqual([
      multiLineParaBeforeDelimiter,
    ]);

    const singleLineWithoutPipeBeforeDelimiter =
      "普通标题文本\n| --- | --- |\n普通行";
    expect(
      splitStreamingMarkdownBlocks(singleLineWithoutPipeBeforeDelimiter),
    ).toEqual([singleLineWithoutPipeBeforeDelimiter]);
  });

  it("有序/无序列表及其缩进续行、单空行后同缩进续行与嵌套围栏聚合为同块", () => {
    const tightAndLooseList = [
      "1. 第一项",
      "   续行说明",
      "",
      "   第一项第二段",
      "",
      "2. 第二项",
      "   - 嵌套子项",
      "",
      "列表后段落",
    ].join("\n");
    expect(splitStreamingMarkdownBlocks(tightAndLooseList)).toEqual([
      "1. 第一项\n   续行说明\n\n   第一项第二段\n\n2. 第二项\n   - 嵌套子项",
      "列表后段落",
    ]);

    const listWithNestedFence = [
      "- 列表项",
      "    ```ts",
      "    const insideList = 1;",
      "",
      "    const stillInside = 2;",
      "    ```",
      "- 下一项",
      "",
      "结尾",
    ].join("\n");
    expect(splitStreamingMarkdownBlocks(listWithNestedFence)).toEqual([
      "- 列表项\n    ```ts\n    const insideList = 1;\n\n    const stillInside = 2;\n    ```\n- 下一项",
      "结尾",
    ]);

    const listInterruptedByHeading = "- 条目一\n# 新章节";
    expect(splitStreamingMarkdownBlocks(listInterruptedByHeading)).toEqual([
      "- 条目一",
      "# 新章节",
    ]);

    const listInterruptedByTopLevelConstructs = [
      "- 条目一",
      "```ts",
      "const a = 1;",
      "```",
      "",
      "- 条目二",
      "> 引用打断",
      "",
      "- 条目三",
      "---",
      "",
      "- 条目四",
      "  ---",
    ].join("\n");
    expect(
      splitStreamingMarkdownBlocks(listInterruptedByTopLevelConstructs),
    ).toEqual([
      "- 条目一",
      "```ts\nconst a = 1;\n```",
      "- 条目二",
      "> 引用打断",
      "- 条目三",
      "---",
      "- 条目四\n  ---",
    ]);

    // 列表空行后遇到分隔线（- - -）不应误认作列表续行，且列表末尾空行应正常结算
    const listFollowedByThematicBreak = "- 条目一\n\n- - -\n\n段落";
    expect(splitStreamingMarkdownBlocks(listFollowedByThematicBreak)).toEqual([
      "- 条目一",
      "- - -",
      "段落",
    ]);
    expect(splitStreamingMarkdownBlocks("- 末尾列表\n\n")).toEqual([
      "- 末尾列表",
    ]);
  });

  it("引用块、ATX 标题、Setext 标题下划线与分隔线正确切分", () => {
    const blockquoteAndPara = "> 引用第一行\n续行\n> 引用第二行\n\n普通段落";
    expect(splitStreamingMarkdownBlocks(blockquoteAndPara)).toEqual([
      "> 引用第一行\n续行\n> 引用第二行",
      "普通段落",
    ]);

    const blockquoteBrokenByFence = "> 引用\n```ts\nconst x = 1;\n```";
    expect(splitStreamingMarkdownBlocks(blockquoteBrokenByFence)).toEqual([
      "> 引用",
      "```ts\nconst x = 1;\n```",
    ]);

    const blockquoteBrokenByOtherBlocks =
      "> 引用A\n# 标题打断\n\n> 引用B\n***\n\n> 引用C\n- 列表打断";
    expect(splitStreamingMarkdownBlocks(blockquoteBrokenByOtherBlocks)).toEqual(
      ["> 引用A", "# 标题打断", "> 引用B", "***", "> 引用C", "- 列表打断"],
    );

    const paraInterruptedByBlocks =
      "前导段落\n# 一级标题\n紧跟文本\n> 引用打断\n\n---\n\n末尾段落";
    expect(splitStreamingMarkdownBlocks(paraInterruptedByBlocks)).toEqual([
      "前导段落",
      "# 一级标题",
      "紧跟文本",
      "> 引用打断",
      "---",
      "末尾段落",
    ]);

    const setextHeading = "二级标题\n---\n\n后续正文";
    expect(splitStreamingMarkdownBlocks(setextHeading)).toEqual([
      "二级标题\n---",
      "后续正文",
    ]);

    const paraWithFenceAndList =
      "引子\n```ts\nconst f = 1;\n```\n\n引子二\n***\n\n引子三\n- 无序打断\n\n再起一段\n1. 有序打断";
    expect(splitStreamingMarkdownBlocks(paraWithFenceAndList)).toEqual([
      "引子",
      "```ts\nconst f = 1;\n```",
      "引子二",
      "***",
      "引子三",
      "- 无序打断",
      "再起一段",
      "1. 有序打断",
    ]);
  });

  it("非围栏区域存在链接引用定义或脚注定义时安全回退单块，围栏内同类文本不误回退", () => {
    const withRefDef = "参见 [官方文档][doc]。\n\n[doc]: https://example.com";
    expect(splitStreamingMarkdownBlocks(withRefDef)).toEqual([withRefDef]);

    const withFootnoteDef = "正文说明[^note]。\n\n[^note]: 脚注详细解释";
    expect(splitStreamingMarkdownBlocks(withFootnoteDef)).toEqual([
      withFootnoteDef,
    ]);

    const withEmptyFootnoteDef = "正文说明[^empty]。\n\n[^empty]:";
    expect(splitStreamingMarkdownBlocks(withEmptyFootnoteDef)).toEqual([
      withEmptyFootnoteDef,
    ]);

    const withFenceFakeRef = [
      "```markdown",
      "[doc]: https://example.com",
      "[^1]: fenced footnote",
      "```",
      "",
      "普通段落",
    ].join("\n");
    expect(splitStreamingMarkdownBlocks(withFenceFakeRef)).toEqual([
      "```markdown\n[doc]: https://example.com\n[^1]: fenced footnote\n```",
      "普通段落",
    ]);

    const tildeFenceFakeRef = "~~~\n[a]: https://example.com\n~~~\n\n第二块";
    expect(splitStreamingMarkdownBlocks(tildeFenceFakeRef)).toEqual([
      "~~~\n[a]: https://example.com\n~~~",
      "第二块",
    ]);
  });
});
