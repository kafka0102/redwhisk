import { afterEach, describe, expect, it, vi } from "vitest";

import { installBlockDefaultContextMenu } from "./block-default-context-menu";

function dispatchContextMenu(
  target: EventTarget,
  init: MouseEventInit = {},
): MouseEvent {
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

function selectRange(range: Range): void {
  const selection = window.getSelection();
  if (selection === null) {
    throw new Error("Expected window.getSelection() to return a Selection");
  }
  selection.removeAllRanges();
  selection.addRange(range);
}

describe("installBlockDefaultContextMenu", () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("defaults to window when options are omitted and stops guarding after uninstall", () => {
    const blank = document.createElement("div");
    document.body.appendChild(blank);

    const uninstall = installBlockDefaultContextMenu();
    expect(dispatchContextMenu(blank).defaultPrevented).toBe(true);

    uninstall();
    expect(dispatchContextMenu(blank).defaultPrevented).toBe(false);
  });

  it("guards only the provided custom target when options.target is set", () => {
    const target = new EventTarget();
    const blank = document.createElement("div");
    document.body.appendChild(blank);

    const uninstall = installBlockDefaultContextMenu({ target });
    expect(dispatchContextMenu(target).defaultPrevented).toBe(true);
    expect(dispatchContextMenu(blank).defaultPrevented).toBe(false);

    uninstall();
    expect(dispatchContextMenu(target).defaultPrevented).toBe(false);
  });

  it("blocks non-Node targets and resolves Text nodes inside contenteditable to parentElement", () => {
    const target = new EventTarget();
    const uninstallTarget = installBlockDefaultContextMenu({ target });
    expect(dispatchContextMenu(target).defaultPrevented).toBe(true);
    uninstallTarget();

    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    const textNode = document.createTextNode("editable text");
    editable.appendChild(textNode);
    document.body.appendChild(editable);

    const uninstallWindow = installBlockDefaultContextMenu();
    expect(dispatchContextMenu(textNode).defaultPrevented).toBe(false);
    uninstallWindow();
  });

  it("allows text-editable controls and blocks non-text inputs and contenteditable=false", () => {
    const textarea = document.createElement("textarea");
    const textInput = document.createElement("input");
    textInput.type = "text";
    const checkboxInput = document.createElement("input");
    checkboxInput.type = "checkbox";
    const editableTrue = document.createElement("div");
    editableTrue.setAttribute("contenteditable", "true");
    const editableChild = document.createElement("span");
    editableTrue.appendChild(editableChild);
    const editableFalse = document.createElement("span");
    editableFalse.setAttribute("contenteditable", "false");
    editableTrue.appendChild(editableFalse);
    const editableEmpty = document.createElement("div");
    editableEmpty.setAttribute("contenteditable", "");
    const blank = document.createElement("div");

    document.body.append(
      textarea,
      textInput,
      checkboxInput,
      editableTrue,
      editableEmpty,
      blank,
    );

    const uninstall = installBlockDefaultContextMenu();

    expect(dispatchContextMenu(textarea).defaultPrevented).toBe(false);
    expect(dispatchContextMenu(textInput).defaultPrevented).toBe(false);
    expect(dispatchContextMenu(editableTrue).defaultPrevented).toBe(false);
    expect(dispatchContextMenu(editableChild).defaultPrevented).toBe(false);
    expect(dispatchContextMenu(editableEmpty).defaultPrevented).toBe(false);
    expect(dispatchContextMenu(checkboxInput).defaultPrevented).toBe(true);
    expect(dispatchContextMenu(editableFalse).defaultPrevented).toBe(true);
    expect(dispatchContextMenu(blank).defaultPrevented).toBe(true);

    uninstall();
  });

  it("always blocks contextmenu inside .xterm even for helper textarea or with active selection", () => {
    const externalText = document.createElement("p");
    externalText.textContent = "selected elsewhere";
    const terminal = document.createElement("div");
    terminal.className = "xterm";
    const helperTextarea = document.createElement("textarea");
    helperTextarea.className = "xterm-helper-textarea";
    const screen = document.createElement("div");
    screen.className = "xterm-screen";
    screen.textContent = "terminal output";
    terminal.append(helperTextarea, screen);
    document.body.append(externalText, terminal);

    const uninstall = installBlockDefaultContextMenu();

    expect(dispatchContextMenu(helperTextarea).defaultPrevented).toBe(true);

    const externalRange = document.createRange();
    externalRange.selectNodeContents(externalText);
    selectRange(externalRange);
    expect(dispatchContextMenu(screen).defaultPrevented).toBe(true);

    const internalRange = document.createRange();
    internalRange.selectNodeContents(screen);
    selectRange(internalRange);
    expect(dispatchContextMenu(screen).defaultPrevented).toBe(true);

    uninstall();
  });

  it("blocks when selection is null, empty, whitespace-only, or document-scoped", () => {
    const blank = document.createElement("div");
    blank.textContent = "   ";
    document.body.appendChild(blank);

    const uninstall = installBlockDefaultContextMenu();

    const selectionSpy = vi.spyOn(window, "getSelection").mockReturnValue(null);
    expect(dispatchContextMenu(blank).defaultPrevented).toBe(true);
    selectionSpy.mockRestore();

    window.getSelection()?.removeAllRanges();
    expect(dispatchContextMenu(blank).defaultPrevented).toBe(true);

    const whitespaceRange = document.createRange();
    whitespaceRange.selectNodeContents(blank);
    selectRange(whitespaceRange);
    expect(dispatchContextMenu(blank).defaultPrevented).toBe(true);

    const docText = document.createElement("p");
    docText.textContent = "document scoped selection";
    document.body.appendChild(docText);
    const docRange = document.createRange();
    docRange.setStart(document, 0);
    docRange.setEnd(document, document.childNodes.length);
    selectRange(docRange);
    expect(dispatchContextMenu(docText).defaultPrevented).toBe(true);

    uninstall();
  });

  it("respects range scope containment and node intersection for non-empty selections", () => {
    const outer = document.createElement("section");
    const wrapper = document.createElement("div");
    const first = document.createElement("p");
    first.textContent = "first paragraph";
    const second = document.createElement("p");
    second.textContent = "second paragraph";
    const unselectedSibling = document.createElement("p");
    unselectedSibling.textContent = "unselected sibling";
    wrapper.append(first, second, unselectedSibling);
    outer.appendChild(wrapper);
    document.body.appendChild(outer);

    const uninstall = installBlockDefaultContextMenu();

    // 单文本节点子串选区：commonAncestorContainer 为 Text 节点
    const singleTextRange = document.createRange();
    singleTextRange.setStart(first.firstChild!, 0);
    singleTextRange.setEnd(first.firstChild!, 5);
    selectRange(singleTextRange);
    expect(dispatchContextMenu(first).defaultPrevented).toBe(false);
    expect(dispatchContextMenu(outer).defaultPrevented).toBe(true);

    // 跨段落多节点选区：commonAncestorContainer 为 wrapper
    const crossParagraphRange = document.createRange();
    crossParagraphRange.setStart(first.firstChild!, 2);
    crossParagraphRange.setEnd(second.firstChild!, 6);
    selectRange(crossParagraphRange);
    expect(dispatchContextMenu(first).defaultPrevented).toBe(false);
    expect(dispatchContextMenu(second).defaultPrevented).toBe(false);
    expect(dispatchContextMenu(outer).defaultPrevented).toBe(true);
    expect(dispatchContextMenu(unselectedSibling).defaultPrevented).toBe(true);

    uninstall();
  });

  it("runs in bubble phase without interfering with component onContextMenu handlers", () => {
    const input = document.createElement("input");
    input.type = "text";
    document.body.appendChild(input);
    const handled: string[] = [];
    input.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      handled.push("component");
    });

    const uninstall = installBlockDefaultContextMenu();
    const event = dispatchContextMenu(input);

    expect(handled).toEqual(["component"]);
    expect(event.defaultPrevented).toBe(true);

    uninstall();
  });
});
