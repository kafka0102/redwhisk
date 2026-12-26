import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { useRef, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSkillRecord } from "../../../shared/agent-skills/agent-skill-commands";
import type { AgentType } from "../../../shared/agents/agent-type";
import type {
  AgentSlashCommand,
  AgentSlashCommandAvailability,
} from "../agent-slash-commands";
import { useComposerTriggerMenu } from "./use-composer-trigger-menu";

const { mockUseAgentSkills, mockUseAgentSlashCommands } = vi.hoisted(() => ({
  mockUseAgentSkills: vi.fn(),
  mockUseAgentSlashCommands: vi.fn(),
}));

vi.mock("../../../shared/agent-skills/use-agent-skills", () => ({
  useAgentSkills: mockUseAgentSkills,
}));

vi.mock("./use-agent-slash-commands", () => ({
  useAgentSlashCommands: mockUseAgentSlashCommands,
}));

function makeSkill(
  name: string,
  overrides: Partial<AgentSkillRecord> = {},
): AgentSkillRecord {
  return {
    name,
    path: `/repo/.agents/skills/${name}/SKILL.md`,
    agentType: "codex",
    scope: "project",
    projectId: 1,
    sourceRoot: "/repo/.agents/skills",
    description: `${name} description`,
    userInvocable: true,
    disableModelInvocation: false,
    overridesGlobal: false,
    ...overrides,
  };
}

function makeCommand(
  name: string,
  overrides: Partial<AgentSlashCommand> = {},
): AgentSlashCommand {
  return {
    name,
    description: `${name} command`,
    inputHint: null,
    source: "built_in",
    ...overrides,
  };
}

function Harness({
  initialValue = "",
  disabled,
  agentType = "codex",
  projectId = 1,
  sessionId,
  agentProfileId,
  workspacePath,
  onSubmit = vi.fn(),
}: {
  initialValue?: string;
  disabled?: boolean;
  agentType?: AgentType | null;
  projectId?: number | null;
  sessionId?: number | null;
  agentProfileId?: number | null;
  workspacePath?: string | null;
  onSubmit?: (value: string) => void;
}) {
  const [value, setValue] = useState(initialValue);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const triggerMenu = useComposerTriggerMenu({
    textareaRef,
    value,
    onChangeValue: setValue,
    disabled,
    agentType,
    projectId,
    sessionId,
    agentProfileId,
    workspacePath,
  });

  return (
    <div>
      <textarea
        ref={textareaRef}
        aria-label="composer-input"
        value={value}
        onChange={(event) => {
          triggerMenu.handleTextareaChange(
            event.target.value,
            event.target.selectionStart,
          );
        }}
        onClick={triggerMenu.syncCursorFromTextarea}
        onKeyUp={triggerMenu.syncCursorFromTextarea}
        onSelect={triggerMenu.syncCursorFromTextarea}
        onCompositionStart={triggerMenu.handleCompositionStart}
        onCompositionEnd={triggerMenu.handleCompositionEnd}
        onKeyDown={(event) => {
          if (triggerMenu.handleTextareaKeyDown(event)) {
            return;
          }
          if (triggerMenu.isImeEvent(event.nativeEvent)) {
            return;
          }
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            onSubmit(value);
          }
        }}
      />
      <div data-testid="state">
        {JSON.stringify({
          isOpen: triggerMenu.isOpen,
          kind: triggerMenu.menuProps.kind,
          highlightedIndex: triggerMenu.menuProps.highlightedIndex,
          skills: triggerMenu.menuProps.skills.map((s) => s.name),
          commands: triggerMenu.menuProps.commands.map((c) => c.name),
          availability: triggerMenu.menuProps.availability,
          value,
        })}
      </div>
      <button
        type="button"
        onClick={() => triggerMenu.menuProps.onRefreshSkills?.()}
      >
        refresh
      </button>
    </div>
  );
}

function readState() {
  return JSON.parse(screen.getByTestId("state").textContent ?? "{}") as {
    isOpen: boolean;
    kind: "skill" | "slash-command";
    highlightedIndex: number;
    skills: string[];
    commands: string[];
    availability: AgentSlashCommandAvailability;
    value: string;
  };
}

describe("useComposerTriggerMenu", () => {
  const refreshMock = vi.fn().mockResolvedValue([]);

  beforeEach(() => {
    vi.clearAllMocks();
    mockUseAgentSkills.mockReturnValue({
      skills: [makeSkill("alpha"), makeSkill("beta"), makeSkill("gamma")],
      globalStatus: "ready",
      projectStatus: "ready",
      isLoading: false,
      isRefreshing: false,
      error: null,
      refresh: refreshMock,
    });
    mockUseAgentSlashCommands.mockReturnValue({
      commands: [makeCommand("compact"), makeCommand("review")],
      availability: "ready",
      isLoading: false,
      error: null,
    });
  });

  it("省略可选参数时透传 undefined 交由底层 hooks 收口默认值", () => {
    render(<Harness agentType="codex" projectId={42} />);

    expect(mockUseAgentSkills).toHaveBeenCalledWith({
      agentType: "codex",
      projectId: 42,
      workspacePath: undefined,
      enabled: true,
    });
    expect(mockUseAgentSlashCommands).toHaveBeenCalledWith({
      projectId: 42,
      sessionId: undefined,
      agentProfileId: undefined,
      agentType: "codex",
      workspacePath: undefined,
      enabled: false,
    });
  });

  it("disabled 为 true 时禁用数据加载并强制关闭菜单", () => {
    render(<Harness initialValue="$al" disabled />);

    expect(mockUseAgentSkills).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false }),
    );
    expect(mockUseAgentSlashCommands).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false }),
    );
    expect(readState().isOpen).toBe(false);
  });

  it("支持 $ Skill 键盘上下循环导航、Enter 选词插入但不触发提交，且恢复焦点与光标", () => {
    const onSubmit = vi.fn();
    const rafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((cb) => {
        cb(0);
        return 1;
      });

    try {
      render(<Harness onSubmit={onSubmit} />);
      const textarea = screen.getByLabelText(
        "composer-input",
      ) as HTMLTextAreaElement;

      fireEvent.change(textarea, {
        target: { value: "run $", selectionStart: 5, selectionEnd: 5 },
      });

      expect(readState()).toMatchObject({
        isOpen: true,
        kind: "skill",
        highlightedIndex: 0,
        skills: ["alpha", "beta", "gamma"],
      });

      fireEvent.keyDown(textarea, { key: "ArrowUp" });
      expect(readState().highlightedIndex).toBe(2);

      fireEvent.keyDown(textarea, { key: "ArrowDown" });
      expect(readState().highlightedIndex).toBe(0);

      fireEvent.keyDown(textarea, { key: "ArrowDown" });
      expect(readState().highlightedIndex).toBe(1);

      const enterEvent = new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        textarea.dispatchEvent(enterEvent);
      });

      expect(enterEvent.defaultPrevented).toBe(true);
      expect(onSubmit).not.toHaveBeenCalled();
      expect(readState().value).toBe("run $beta ");
      expect(readState().isOpen).toBe(false);
      expect(textarea.selectionStart).toBe(10);
      expect(textarea.selectionEnd).toBe(10);
    } finally {
      rafSpy.mockRestore();
    }
  });

  it("支持 / 原生命令 Tab 选词，且当列表为空时 Enter 不阻塞常规提交", () => {
    const onSubmit = vi.fn();
    render(<Harness onSubmit={onSubmit} />);
    const textarea = screen.getByLabelText(
      "composer-input",
    ) as HTMLTextAreaElement;

    fireEvent.change(textarea, {
      target: { value: "/re", selectionStart: 3, selectionEnd: 3 },
    });
    expect(readState()).toMatchObject({
      isOpen: true,
      kind: "slash-command",
      commands: ["review"],
    });

    const tabEvent = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      textarea.dispatchEvent(tabEvent);
    });
    expect(tabEvent.defaultPrevented).toBe(true);
    expect(readState().value).toBe("/review ");
    expect(readState().isOpen).toBe(false);

    // Query with no matching command keeps menu open as empty state, Enter falls through to submit
    fireEvent.change(textarea, {
      target: { value: "/unknown", selectionStart: 8, selectionEnd: 8 },
    });
    expect(readState()).toMatchObject({
      isOpen: true,
      kind: "slash-command",
      commands: [],
    });

    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("/unknown");
  });

  it("Escape 仅关闭菜单并保留内容，光标停留同触发词不重开，移出后再回触发词重新打开", () => {
    render(<Harness />);
    const textarea = screen.getByLabelText(
      "composer-input",
    ) as HTMLTextAreaElement;

    fireEvent.change(textarea, {
      target: { value: "$al", selectionStart: 3, selectionEnd: 3 },
    });
    expect(readState().isOpen).toBe(true);

    const escEvent = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      textarea.dispatchEvent(escEvent);
    });
    expect(escEvent.defaultPrevented).toBe(true);
    expect(readState().isOpen).toBe(false);
    expect(readState().value).toBe("$al");

    // Still inside the same trigger rangeStart=0
    fireEvent.change(textarea, {
      target: { value: "$alp", selectionStart: 4, selectionEnd: 4 },
    });
    expect(readState().isOpen).toBe(false);

    // Move cursor out of trigger (after trailing space) -> resets dismissed state
    fireEvent.change(textarea, {
      target: { value: "$alp next", selectionStart: 9, selectionEnd: 9 },
    });
    expect(readState().isOpen).toBe(false);

    // Move cursor back into "$alp" -> opens again
    act(() => {
      textarea.setSelectionRange(4, 4);
      fireEvent.click(textarea);
    });
    expect(readState().isOpen).toBe(true);
  });

  it("切换 agentType / sessionId / agentProfileId 切走再切回时真正清空驳回态与高亮，不发生状态复活", () => {
    const { rerender } = render(
      <Harness agentType="codex" sessionId={10} agentProfileId={1} />,
    );
    const textarea = screen.getByLabelText(
      "composer-input",
    ) as HTMLTextAreaElement;

    // 1. agentType 往返 (codex -> claude -> codex)：高亮与 Esc 驳回态均不复活
    fireEvent.change(textarea, {
      target: { value: "$", selectionStart: 1, selectionEnd: 1 },
    });
    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    expect(readState().highlightedIndex).toBe(1);

    rerender(<Harness agentType="claude" sessionId={10} agentProfileId={1} />);
    expect(readState().isOpen).toBe(true);
    expect(readState().highlightedIndex).toBe(0);

    rerender(<Harness agentType="codex" sessionId={10} agentProfileId={1} />);
    expect(readState().isOpen).toBe(true);
    expect(readState().highlightedIndex).toBe(0);

    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(readState().isOpen).toBe(false);

    rerender(<Harness agentType="claude" sessionId={10} agentProfileId={1} />);
    expect(readState().isOpen).toBe(true);
    expect(readState().highlightedIndex).toBe(0);

    rerender(<Harness agentType="codex" sessionId={10} agentProfileId={1} />);
    expect(readState().isOpen).toBe(true);
    expect(readState().highlightedIndex).toBe(0);

    // 2. 独立修改 sessionId (10 -> 20 -> 10)
    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    expect(readState().highlightedIndex).toBe(1);
    rerender(<Harness agentType="codex" sessionId={20} agentProfileId={1} />);
    expect(readState().highlightedIndex).toBe(0);
    rerender(<Harness agentType="codex" sessionId={10} agentProfileId={1} />);
    expect(readState().highlightedIndex).toBe(0);

    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(readState().isOpen).toBe(false);
    rerender(<Harness agentType="codex" sessionId={20} agentProfileId={1} />);
    expect(readState().isOpen).toBe(true);
    rerender(<Harness agentType="codex" sessionId={10} agentProfileId={1} />);
    expect(readState().isOpen).toBe(true);

    // 3. 同 agentType 独立修改 agentProfileId (1 -> 2 -> 1)
    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    expect(readState().highlightedIndex).toBe(1);
    rerender(<Harness agentType="codex" sessionId={10} agentProfileId={2} />);
    expect(readState().highlightedIndex).toBe(0);
    rerender(<Harness agentType="codex" sessionId={10} agentProfileId={1} />);
    expect(readState().highlightedIndex).toBe(0);

    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(readState().isOpen).toBe(false);
    rerender(<Harness agentType="codex" sessionId={10} agentProfileId={2} />);
    expect(readState().isOpen).toBe(true);
    rerender(<Harness agentType="codex" sessionId={10} agentProfileId={1} />);
    expect(readState().isOpen).toBe(true);

    // 4. 同 contextKey 下 listKey 变化再切回（$ -> $a -> $）也不复活旧高亮
    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    expect(readState().highlightedIndex).toBe(1);
    fireEvent.change(textarea, {
      target: { value: "$a", selectionStart: 2, selectionEnd: 2 },
    });
    expect(readState().highlightedIndex).toBe(0);
    fireEvent.change(textarea, {
      target: { value: "$", selectionStart: 1, selectionEnd: 1 },
    });
    expect(readState().highlightedIndex).toBe(0);
  });

  it.each([
    { label: "ctrlKey", init: { ctrlKey: true } },
    { label: "metaKey", init: { metaKey: true } },
    { label: "altKey", init: { altKey: true } },
  ])(
    "菜单打开时 $label 组合键下的 ArrowDown 与 Enter 不被菜单消费或选词",
    ({ init }) => {
      const onSubmit = vi.fn();
      render(<Harness onSubmit={onSubmit} />);
      const textarea = screen.getByLabelText(
        "composer-input",
      ) as HTMLTextAreaElement;

      fireEvent.change(textarea, {
        target: { value: "$", selectionStart: 1, selectionEnd: 1 },
      });
      expect(readState()).toMatchObject({
        isOpen: true,
        highlightedIndex: 0,
      });

      const arrowDownEvent = new KeyboardEvent("keydown", {
        key: "ArrowDown",
        ...init,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        textarea.dispatchEvent(arrowDownEvent);
      });
      expect(arrowDownEvent.defaultPrevented).toBe(false);
      expect(readState().highlightedIndex).toBe(0);

      fireEvent.keyDown(textarea, { key: "Enter", ...init });
      expect(onSubmit).toHaveBeenCalledWith("$");
      expect(readState().value).toBe("$");
      expect(readState().isOpen).toBe(true);
    },
  );

  it("IME 合成期（compositionStart ~ compositionEnd 与 isImeKeyboardEvent）不激活菜单且不抢占方向键/Enter/Tab/Escape", () => {
    const onSubmit = vi.fn();
    render(<Harness onSubmit={onSubmit} />);
    const textarea = screen.getByLabelText(
      "composer-input",
    ) as HTMLTextAreaElement;

    fireEvent.compositionStart(textarea);
    fireEvent.change(textarea, {
      target: { value: "$a", selectionStart: 2, selectionEnd: 2 },
    });
    expect(readState().isOpen).toBe(false);

    for (const key of ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"]) {
      const ev = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        textarea.dispatchEvent(ev);
      });
      expect(ev.defaultPrevented).toBe(false);
    }
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.compositionEnd(textarea, {
      target: { value: "$a", selectionStart: 2, selectionEnd: 2 },
    });
    expect(readState().isOpen).toBe(true);

    // KeyDown with nativeEvent.isComposing / Process key should also not intercept
    const imeKeyDown = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(imeKeyDown, "isComposing", { value: true });
    act(() => {
      textarea.dispatchEvent(imeKeyDown);
    });
    expect(imeKeyDown.defaultPrevented).toBe(false);
    expect(readState().value).toBe("$a");
  });

  it("点击刷新按钮调用 useAgentSkills.refresh 且不关闭菜单", async () => {
    render(<Harness />);
    const textarea = screen.getByLabelText(
      "composer-input",
    ) as HTMLTextAreaElement;

    fireEvent.change(textarea, {
      target: { value: "$", selectionStart: 1, selectionEnd: 1 },
    });
    expect(readState().isOpen).toBe(true);

    await act(async () => {
      fireEvent.click(screen.getByText("refresh"));
    });

    expect(refreshMock).toHaveBeenCalledTimes(1);
    expect(readState().isOpen).toBe(true);
  });

  it("覆盖修饰键不拦截、无 rAF 同步聚焦回退、刷新失败静默兜底与各种驳回态复位路径", async () => {
    const onSubmit = vi.fn();
    const originalRaf = window.requestAnimationFrame;
    // 模拟缺失 requestAnimationFrame 的环境，验证同步焦点与选区回退
    Object.defineProperty(window, "requestAnimationFrame", {
      configurable: true,
      value: undefined,
    });

    try {
      render(<Harness agentType={null} projectId={null} onSubmit={onSubmit} />);
      const textarea = screen.getByLabelText(
        "composer-input",
      ) as HTMLTextAreaElement;

      // 未打开时按 Escape 不拦截
      const closedEsc = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        textarea.dispatchEvent(closedEsc);
      });
      expect(closedEsc.defaultPrevented).toBe(false);

      // 打开菜单后 Shift+Enter / Alt+ArrowDown / 非导航键不消费事件
      fireEvent.change(textarea, {
        target: { value: "$al", selectionStart: 3, selectionEnd: 3 },
      });
      expect(readState().isOpen).toBe(true);

      const shiftEnter = new KeyboardEvent("keydown", {
        key: "Enter",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        textarea.dispatchEvent(shiftEnter);
      });
      expect(shiftEnter.defaultPrevented).toBe(false);

      const otherKey = new KeyboardEvent("keydown", {
        key: "ArrowLeft",
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        textarea.dispatchEvent(otherKey);
      });
      expect(otherKey.defaultPrevented).toBe(false);

      // 无 rAF 时按 Enter 选词仍同步恢复选区
      fireEvent.keyDown(textarea, { key: "Enter" });
      expect(readState().value).toBe("$alpha ");
      expect(textarea.selectionStart).toBe(7);

      // Escape 驳回后替换为斜杠命令（同 rangeStart 不同 kind）自动复位驳回态
      fireEvent.change(textarea, {
        target: { value: "$al", selectionStart: 3, selectionEnd: 3 },
      });
      fireEvent.keyDown(textarea, { key: "Escape" });
      expect(readState().isOpen).toBe(false);

      fireEvent.change(textarea, {
        target: { value: "/re", selectionStart: 3, selectionEnd: 3 },
      });
      expect(readState().isOpen).toBe(true);
      expect(readState().kind).toBe("slash-command");

      // 再次 Escape 驳回 /re 后在左侧插入前缀使 rangeStart 改变，自动解除驳回
      fireEvent.keyDown(textarea, { key: "Escape" });
      expect(readState().isOpen).toBe(false);
      fireEvent.change(textarea, {
        target: { value: "hi $al", selectionStart: 6, selectionEnd: 6 },
      });
      expect(readState().isOpen).toBe(true);

      // 刷新失败时静默吞错不抛出未捕获拒绝
      refreshMock.mockRejectedValueOnce(new Error("refresh failed"));
      await act(async () => {
        fireEvent.click(screen.getByText("refresh"));
      });
      expect(refreshMock).toHaveBeenCalledTimes(1);

      // IME key=Unidentified 与 keyCode=229 均不消费也不提交
      for (const init of [
        { key: "Unidentified" },
        { key: "Enter", keyCode: 229 },
      ]) {
        const imeEv = new KeyboardEvent("keydown", {
          ...init,
          bubbles: true,
          cancelable: true,
        });
        act(() => {
          textarea.dispatchEvent(imeEv);
        });
        expect(imeEv.defaultPrevented).toBe(false);
      }
      expect(onSubmit).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, "requestAnimationFrame", {
        configurable: true,
        value: originalRaf,
      });
    }
  });

  it("直接调用 hook 覆盖省略 selectionStart、空 ref 保护与关闭/打开态回调", () => {
    const onChangeValue = vi.fn();
    const emptyRef = { current: null };

    const { result, rerender } = renderHook(
      ({ val }: { val: string }) =>
        useComposerTriggerMenu({
          textareaRef: emptyRef,
          value: val,
          onChangeValue,
          agentType: "codex",
          projectId: 1,
        }),
      { initialProps: { val: "" } },
    );

    act(() => {
      result.current.syncCursorFromTextarea();
      result.current.menuProps.onSelectSkill(makeSkill("alpha") as never);
      result.current.menuProps.onSelectCommand(makeCommand("review") as never);
      result.current.handleTextareaChange("$al");
    });
    expect(onChangeValue).toHaveBeenCalledWith("$al");

    // 处于打开态但 textareaRef.current 为 null 时安全插入且不抛错
    rerender({ val: "$al" });
    act(() => {
      result.current.menuProps.onHighlightIndex(99);
      result.current.menuProps.onSelectSkill(makeSkill("alpha") as never);
    });
    expect(onChangeValue).toHaveBeenCalledWith("$alpha ");

    rerender({ val: "/re" });
    act(() => {
      result.current.handleTextareaChange("/re");
      result.current.menuProps.onSelectCommand(makeCommand("review") as never);
    });
    expect(onChangeValue).toHaveBeenCalledWith("/review ");
  });
});
