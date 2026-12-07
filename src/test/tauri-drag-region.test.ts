import { describe, expect, it } from "vitest";

import {
  isTauriDragRegionPath,
  isTauriDragRegionTarget,
} from "./tauri-drag-region";

describe("tauri-drag-region helper", () => {
  it("区分裸属性仅自身命中与 deep 子树穿透", () => {
    document.body.innerHTML = `
      <header id="bare" data-tauri-drag-region>
        <span id="bare-child">标题</span>
      </header>
      <header id="true-attr" data-tauri-drag-region="true">
        <span id="true-child">标题</span>
      </header>
      <header id="deep" data-tauri-drag-region="deep">
        <span id="deep-child">标题</span>
        <svg id="deep-svg"><path id="deep-path"></path></svg>
      </header>
    `;

    expect(isTauriDragRegionTarget(document.getElementById("bare")!)).toBe(
      true,
    );
    expect(
      isTauriDragRegionTarget(document.getElementById("bare-child")!),
    ).toBe(false);
    expect(isTauriDragRegionTarget(document.getElementById("true-attr")!)).toBe(
      true,
    );
    expect(
      isTauriDragRegionTarget(document.getElementById("true-child")!),
    ).toBe(false);
    expect(isTauriDragRegionTarget(document.getElementById("deep")!)).toBe(
      true,
    );
    expect(
      isTauriDragRegionTarget(document.getElementById("deep-child")!),
    ).toBe(true);
    expect(isTauriDragRegionTarget(document.getElementById("deep-path")!)).toBe(
      true,
    );
  });

  it("交互元素、role、tabindex、contenteditable 与 data-tauri-drag-region='false' 均阻断拖拽", () => {
    document.body.innerHTML = `
      <header data-tauri-drag-region="deep">
        <button id="btn" type="button"><span id="btn-label">操作</span></button>
        <div id="tab" role="tab"><span id="tab-label">页签</span></div>
        <div id="focusable" tabindex="0"><span id="focusable-label">焦点</span></div>
        <div id="inert-tabindex" tabindex="-1"><span id="inert-label">非交互</span></div>
        <div id="editable" contenteditable="true"><span id="editable-label">编辑</span></div>
        <div id="non-editable" contenteditable="false"><span id="non-editable-label">只读</span></div>
        <div id="blocked" data-tauri-drag-region="false"><span id="blocked-child">禁用</span></div>
      </header>
      <div id="unknown" data-tauri-drag-region="custom"><span id="unknown-child">未知</span></div>
    `;

    expect(isTauriDragRegionTarget(document.getElementById("btn-label")!)).toBe(
      false,
    );
    expect(isTauriDragRegionTarget(document.getElementById("tab-label")!)).toBe(
      false,
    );
    expect(
      isTauriDragRegionTarget(document.getElementById("focusable-label")!),
    ).toBe(false);
    expect(
      isTauriDragRegionTarget(document.getElementById("inert-label")!),
    ).toBe(true);
    expect(
      isTauriDragRegionTarget(document.getElementById("editable-label")!),
    ).toBe(false);
    expect(
      isTauriDragRegionTarget(document.getElementById("non-editable-label")!),
    ).toBe(true);
    expect(
      isTauriDragRegionTarget(document.getElementById("blocked-child")!),
    ).toBe(false);
    expect(
      isTauriDragRegionTarget(document.getElementById("unknown-child")!),
    ).toBe(false);
    expect(isTauriDragRegionPath([document, window])).toBe(false);
  });
});
