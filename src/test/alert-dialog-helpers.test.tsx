import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AlertDialog } from "@/components/ui/alert-dialog";
import { expectAlertDialog, expectNoAlertDialog } from "./alert-dialog-helpers";

describe("alert-dialog-helpers", () => {
  it("matches opened AlertDialog with default error type and optional acknowledgeLabel", async () => {
    render(
      <AlertDialog
        open
        type="error"
        acknowledgeLabel="知道了"
        message="操作失败：工作区冲突"
      />,
    );

    const dialog = await expectAlertDialog("操作失败：工作区冲突");
    expect(dialog).toBeInTheDocument();

    await expectAlertDialog("操作失败：工作区冲突", {
      acknowledgeLabel: "知道了",
    });
  });

  it("matches explicit AlertDialog type and passes expectNoAlertDialog when closed", async () => {
    const { rerender } = render(
      <AlertDialog
        open
        type="info"
        acknowledgeLabel="OK"
        message="Sync notice"
      />,
    );

    await expectAlertDialog("Sync notice", {
      type: "info",
      acknowledgeLabel: "OK",
    });

    await expect(
      expectAlertDialog("Sync notice", { type: "error" }),
    ).rejects.toThrow();
    expect(() => expectNoAlertDialog()).toThrow();

    rerender(
      <AlertDialog
        open={false}
        type="info"
        acknowledgeLabel="OK"
        message="Sync notice"
      />,
    );
    expectNoAlertDialog();
  });
});
