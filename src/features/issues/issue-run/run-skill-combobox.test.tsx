import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { SavedAgentSkillRecord } from "../../../shared/agent-skills/managed-skill-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { RunSkillCombobox } from "./run-skill-combobox";

function makeSkill(
  overrides: Partial<SavedAgentSkillRecord> & { id: number; name: string },
): SavedAgentSkillRecord {
  return {
    scope: "project",
    projectId: 1,
    skillPaths: [],
    sourceKind: "managed",
    sourceOrigin: "workspace",
    sourceUrl: null,
    managedPath: null,
    contentSha256: null,
    summary: "",
    ...overrides,
  };
}

const TEST_SKILLS: SavedAgentSkillRecord[] = [
  makeSkill({ id: 1, name: "tdd", sourceKind: "local" }),
  makeSkill({ id: 2, name: "Code-Review", sourceKind: "managed" }),
  makeSkill({ id: 3, name: "debug", sourceKind: "local" }),
];

function renderCombobox({
  value = null,
  disabled = false,
  recommendedSkillIds = [1],
  skills = TEST_SKILLS,
  onSelect = vi.fn(),
  onParentKeyDown,
}: {
  value?: number | null;
  disabled?: boolean;
  recommendedSkillIds?: readonly number[];
  skills?: readonly SavedAgentSkillRecord[];
  onSelect?: (skillId: number | null) => void;
  onParentKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
} = {}) {
  const result = render(
    <I18nProvider fixedLocale="zh">
      <div onKeyDown={onParentKeyDown}>
        <RunSkillCombobox
          id="run-direct-skill"
          skills={skills}
          recommendedSkillIds={recommendedSkillIds}
          value={value}
          disabled={disabled}
          onSelect={onSelect}
        />
      </div>
    </I18nProvider>,
  );
  return { ...result, onSelect };
}

describe("RunSkillCombobox", () => {
  it("渲染 combobox 触发器、回显当前选中项并在 disabled 时禁用", () => {
    const { rerender } = renderCombobox({ value: null, disabled: false });
    const trigger = screen.getByRole("combobox", { name: "执行技能" });
    expect(trigger).toHaveAttribute("id", "run-direct-skill");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveTextContent("不使用技能");
    expect(trigger).toBeEnabled();

    rerender(
      <I18nProvider fixedLocale="zh">
        <div>
          <RunSkillCombobox
            id="run-direct-skill"
            skills={TEST_SKILLS}
            recommendedSkillIds={[1]}
            value={2}
            disabled={true}
            onSelect={vi.fn()}
          />
        </div>
      </I18nProvider>,
    );
    expect(trigger).toHaveTextContent("Code-Review");
    expect(trigger).toBeDisabled();

    rerender(
      <I18nProvider fixedLocale="zh">
        <div>
          <RunSkillCombobox
            id="run-direct-skill"
            skills={TEST_SKILLS}
            recommendedSkillIds={[1]}
            value={999}
            disabled={false}
            onSelect={vi.fn()}
          />
        </div>
      </I18nProvider>,
    );
    expect(trigger).toHaveTextContent("不使用技能");
  });

  it("打开时自动聚焦搜索框、固定向下可滚动、置顶不使用技能并保留标签推荐/本机/托管徽标", async () => {
    const user = userEvent.setup();
    renderCombobox({ value: 2, recommendedSkillIds: [1] });

    const trigger = screen.getByRole("combobox", { name: "执行技能" });
    await user.click(trigger);

    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const searchbox = await screen.findByRole("searchbox");
    await waitFor(() => {
      expect(searchbox).toHaveFocus();
    });

    const popup = searchbox.closest("[data-slot='popover-content']");
    expect(popup).toHaveAttribute("data-side", "bottom");
    expect(popup).toHaveClass(
      "w-[var(--anchor-width)]",
      "max-h-[min(16rem,var(--available-height))]",
      "overflow-hidden",
    );

    const listbox = screen.getByRole("listbox", { name: "执行技能" });
    expect(listbox).toHaveClass(
      "min-h-0",
      "flex-1",
      "overflow-y-auto",
      "overscroll-contain",
    );

    const options = within(listbox).getAllByRole("option");
    expect(options).toHaveLength(4);
    expect(options[0]).toHaveTextContent("不使用技能");
    expect(options[0]).toHaveAttribute("aria-selected", "false");
    expect(options[0].querySelector("svg")).toHaveClass("opacity-0");

    expect(options[1]).toHaveTextContent("tdd");
    expect(options[1]).toHaveTextContent("标签推荐");
    expect(options[1]).toHaveAttribute("aria-selected", "false");
    expect(options[1]).not.toHaveClass("font-medium");

    expect(options[2]).toHaveTextContent("Code-Review");
    expect(options[2]).toHaveTextContent("托管");
    expect(options[2]).toHaveAttribute("aria-selected", "true");
    expect(options[2]).toHaveClass("font-medium");
    expect(options[2].querySelector("svg")).toHaveClass("opacity-100");

    expect(options[3]).toHaveTextContent("debug");
    expect(options[3]).toHaveTextContent("本机");
    expect(options[3]).toHaveAttribute("aria-selected", "false");
  });

  it("支持大小写不敏感按技能名与不使用技能过滤，无匹配时显示空态，关闭后清空关键词", async () => {
    const user = userEvent.setup();
    renderCombobox();

    const trigger = screen.getByRole("combobox", { name: "执行技能" });
    await user.click(trigger);

    const searchbox = await screen.findByRole("searchbox");
    await user.type(searchbox, "REV");

    const listbox = screen.getByRole("listbox", { name: "执行技能" });
    let options = within(listbox).getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent("Code-Review");

    await user.clear(searchbox);
    await user.type(searchbox, "不使用");
    options = within(listbox).getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent("不使用技能");

    await user.clear(searchbox);
    await user.type(searchbox, "zzz-no-match");
    expect(within(listbox).queryAllByRole("option")).toHaveLength(0);
    expect(within(listbox).getByText("没有匹配的技能")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(trigger).toHaveAttribute("aria-expanded", "false");
    });

    await user.click(trigger);
    const reopenedSearch = await screen.findByRole("searchbox");
    expect(reopenedSearch).toHaveValue("");
    expect(
      within(screen.getByRole("listbox", { name: "执行技能" })).getAllByRole(
        "option",
      ),
    ).toHaveLength(4);
  });

  it("点击技能项与不使用技能分别触发 onSelect 并关闭弹层", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    renderCombobox({ value: null, onSelect });

    const trigger = screen.getByRole("combobox", { name: "执行技能" });
    await user.click(trigger);

    const listbox = await screen.findByRole("listbox", { name: "执行技能" });
    await user.click(within(listbox).getByRole("option", { name: /debug/ }));
    expect(onSelect).toHaveBeenLastCalledWith(3);
    await waitFor(() => {
      expect(trigger).toHaveAttribute("aria-expanded", "false");
    });

    await user.click(trigger);
    const reopened = await screen.findByRole("listbox", { name: "执行技能" });
    await user.click(
      within(reopened).getByRole("option", { name: "不使用技能" }),
    );
    expect(onSelect).toHaveBeenLastCalledWith(null);
    await waitFor(() => {
      expect(trigger).toHaveAttribute("aria-expanded", "false");
    });
  });

  it("支持 ArrowDown/ArrowUp 循环高亮、Enter 选中并关闭、Escape 关闭且阻止冒泡", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onParentKeyDown = vi.fn();
    renderCombobox({ onSelect, onParentKeyDown });

    const trigger = screen.getByRole("combobox", { name: "执行技能" });
    await user.click(trigger);
    const searchbox = await screen.findByRole("searchbox");
    await waitFor(() => {
      expect(searchbox).toHaveFocus();
    });

    const getOptions = () =>
      within(screen.getByRole("listbox", { name: "执行技能" })).getAllByRole(
        "option",
      );

    expect(getOptions()[0]).toHaveAttribute("data-highlighted", "");
    expect(getOptions()[0]).toHaveClass("bg-muted");
    expect(getOptions()[1]).not.toHaveClass("bg-muted");
    expect(searchbox).toHaveAttribute(
      "aria-activedescendant",
      getOptions()[0].id,
    );

    // ArrowUp wraps from 0 to last (index 3: debug)
    await user.keyboard("{ArrowUp}");
    expect(getOptions()[3]).toHaveAttribute("data-highlighted", "");
    expect(searchbox).toHaveAttribute(
      "aria-activedescendant",
      getOptions()[3].id,
    );

    // ArrowDown wraps from last (index 3) back to 0
    await user.keyboard("{ArrowDown}");
    expect(getOptions()[0]).toHaveAttribute("data-highlighted", "");

    // ArrowDown twice moves to index 2 (Code-Review), Enter selects it
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(2);
    await waitFor(() => {
      expect(trigger).toHaveAttribute("aria-expanded", "false");
    });

    // Reopen, move highlight down, search resets highlight to 0
    await user.click(trigger);
    const searchbox2 = await screen.findByRole("searchbox");
    await waitFor(() => {
      expect(searchbox2).toHaveFocus();
    });
    await user.keyboard("{ArrowDown}{ArrowDown}");
    await user.type(searchbox2, "debug");
    expect(getOptions()).toHaveLength(1);
    expect(getOptions()[0]).toHaveAttribute("data-highlighted", "");

    // Unmatched query: ArrowDown/ArrowUp/Enter are safe no-ops
    await user.clear(searchbox2);
    await user.type(searchbox2, "missing");
    expect(searchbox2).not.toHaveAttribute("aria-activedescendant");
    await user.keyboard("{ArrowDown}{ArrowUp}{Enter}");
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(trigger).toHaveAttribute("aria-expanded", "true");

    // Escape closes popover and does not bubble to parent
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(trigger).toHaveAttribute("aria-expanded", "false");
    });
    expect(onParentKeyDown).not.toHaveBeenCalledWith(
      expect.objectContaining({ key: "Escape" }),
    );
  });
});
