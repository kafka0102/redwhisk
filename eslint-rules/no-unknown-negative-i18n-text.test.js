import { Linter } from "eslint";
import { describe, expect, it } from "vitest";

import rule from "./no-unknown-negative-i18n-text.js";

const linter = new Linter({ configType: "flat" });

function verify(code, options = []) {
  return linter.verify(code, [
    {
      plugins: {
        local: {
          rules: {
            "no-unknown-negative-i18n-text": rule,
          },
        },
      },
      languageOptions: {
        ecmaVersion: 2022,
        sourceType: "module",
        parserOptions: {
          ecmaFeatures: { jsx: true },
        },
      },
      rules: {
        "local/no-unknown-negative-i18n-text": ["error", ...options],
      },
    },
  ]);
}

describe("no-unknown-negative-i18n-text rule", () => {
  const sampleLocale = [
    {
      localeValues: [
        "提交中...",
        "已同步 {{count}} 条",
        "{{name}}",
        "关闭窗口",
      ],
    },
  ];

  it("allows exact zh.json matches and template matches with CJK static parts", () => {
    const messages = verify(
      `
        expect(screen.queryByText("提交中...")).not.toBeInTheDocument();
        expect(screen.queryByText("已同步 3 条")).toBeNull();
        expect(screen.queryByRole("button", { name: "关闭窗口" })).toBeNull();
      `,
      sampleLocale,
    );
    expect(messages).toEqual([]);
  });

  it("allows Chinese literals defined in the same test file fixtures or composed titles", () => {
    const messages = verify(
      `
        const item = { title: "示例卡片标题", heading: "原标题" };
        const view = <div>自定义弹窗标题</div>;
        expect(screen.queryByText("示例卡片标题")).not.toBeInTheDocument();
        expect(screen.queryByText("自定义弹窗标题")).toBeNull();
        expect(screen.queryByRole("heading", { name: "#12 · 原标题" })).toBeNull();
      `,
      sampleLocale,
    );
    expect(messages).toEqual([]);
  });

  it("does not allow unknown literals solely from test descriptions or truncated locale strings", () => {
    const messages = verify(
      `
        it("检查未知中文状态", () => {
          expect(screen.queryByText("检查未知中文状态")).not.toBeInTheDocument();
          expect(screen.queryByText("提交中")).not.toBeInTheDocument();
        });
        describe.skip("描述里的标题", () => {
          test.each([1])("测试用例 %s", () => {
            expect(screen.queryByText("描述里的标题")).toBeNull();
          });
        });
      `,
      sampleLocale,
    );
    expect(messages).toHaveLength(3);
  });

  it("ignores positive assertions and non-Chinese literals", () => {
    const messages = verify(
      `
        expect(screen.getByText("完全不存在的中文")).toBeInTheDocument();
        expect(screen.queryByText("Missing English label")).not.toBeInTheDocument();
        expect(screen.queryByText("未知占位").toString()).toBe("x");
      `,
      sampleLocale,
    );
    expect(messages).toEqual([]);
  });

  it("flags unknown Chinese literals even when pure placeholder templates like {{name}} exist", () => {
    const messages = verify(
      `
        expect(screen.queryByText("提交中")).not.toBeInTheDocument();
        expect(screen.queryByText("未知中文状态")).toBeNull();
        expect(screen.queryAllByText("不存在条目")).toHaveLength(0);
        expect(screen.queryByRole("button", { name: "不存在按钮" })).toBeNull();
        expect(within(dialog).queryByLabelText("不存在标签")).toBeNull();
      `,
      sampleLocale,
    );
    expect(messages).toHaveLength(5);
    for (const msg of messages) {
      expect(msg.message).toContain("永远假绿");
    }
  });
});
