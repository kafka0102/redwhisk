import { screen, within } from "@testing-library/react";
import { expect } from "vitest";

import type { AlertDialogType } from "@/components/ui/alert-dialog";

export interface ExpectAlertDialogOptions {
  type?: AlertDialogType;
  acknowledgeLabel?: string;
}

/**
 * 断言全局 AlertDialog 已弹出且文案与图标类型匹配。
 * Base UI Dialog 底层使用 `role="dialog"` + `[data-slot="alert-dialog-icon"]`，
 * 不渲染原生 `role="alertdialog"`。
 */
export async function expectAlertDialog(
  expectedMessage: string,
  options: ExpectAlertDialogOptions = {},
): Promise<HTMLElement> {
  const { type = "error", acknowledgeLabel } = options;
  const dialog = await screen.findByRole("dialog", { name: expectedMessage });
  expect(dialog).toHaveTextContent(expectedMessage);
  expect(
    dialog.querySelector('[data-slot="alert-dialog-icon"]'),
  ).toHaveAttribute("data-type", type);
  if (acknowledgeLabel !== undefined) {
    expect(
      within(dialog).getByRole("button", { name: acknowledgeLabel }),
    ).toBeInTheDocument();
  }
  return dialog;
}

/** 断言当前页面未弹出任何 AlertDialog（避免 `queryByRole("alertdialog")` 假绿）。 */
export function expectNoAlertDialog(): void {
  expect(
    document.querySelector('[data-slot="alert-dialog-icon"]'),
  ).not.toBeInTheDocument();
}
