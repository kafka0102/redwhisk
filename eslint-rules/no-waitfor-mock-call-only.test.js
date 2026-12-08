import { Linter } from "eslint";
import { describe, expect, it } from "vitest";

import rule from "./no-waitfor-mock-call-only.js";

const linter = new Linter({ configType: "flat" });

const config = [
  {
    plugins: {
      local: {
        rules: {
          "no-waitfor-mock-call-only": rule,
        },
      },
    },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
    },
    rules: {
      "local/no-waitfor-mock-call-only": "error",
    },
  },
];

function messagesFor(code) {
  return linter.verify(code, config);
}

describe("no-waitfor-mock-call-only rule", () => {
  it("allows waitFor with mock calls when no negative DOM/state assertion follows", () => {
    expect(
      messagesFor(`
        async function testCase() {
          await waitFor(() => expect(saveMock).toHaveBeenCalledWith("x"));
          expect(screen.getByText("Saved")).toBeInTheDocument();
        }
      `),
    ).toEqual([]);
  });

  it("allows waitFor when it also asserts DOM or store state inside callback", () => {
    expect(
      messagesFor(`
        async function testCase() {
          await waitFor(() => {
            expect(saveMock).toHaveBeenCalledTimes(1);
            expect(screen.getByText("Saved")).toBeInTheDocument();
          });
          expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        }
      `),
    ).toEqual([]);
  });

  it("allows negative assertions after an intermediate await or act phase boundary", () => {
    expect(
      messagesFor(`
        async function testCase() {
          await waitFor(() => expect(saveMock).toHaveBeenCalled());
          await act(async () => {});
          expect(screen.queryByRole("img")).toBeNull();

          await waitFor(() => expect(saveMock).toHaveBeenCalledTimes(2));
          fireEvent.click(closeButton);
          expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        }
      `),
    ).toEqual([]);
  });

  it("flags waitFor containing .not.toHaveBeenCalled* in arrow or block callbacks", () => {
    const messages = messagesFor(`
      async function testCase() {
        await waitFor(() => expect(unlistenMock).not.toHaveBeenCalled());
        await waitFor(function () {
          expect(listenMock).toHaveBeenCalled();
          expect(unlistenMock).not.toHaveBeenCalledTimes(1);
        });
      }
    `);
    expect(messages).toHaveLength(2);
    for (const msg of messages) {
      expect(msg.message).toContain(".not.toHaveBeenCalled*()");
    }
  });

  it("flags mock-call-only waitFor followed synchronously by negative DOM or length assertions", () => {
    const messages = messagesFor(`
      async function testCase() {
        await waitFor(() => expect(loadMock).toHaveBeenCalled());
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

        await waitFor(() => {
          expect(fetchMock).toHaveBeenCalledTimes(1);
          expect(fetchMock).toHaveBeenLastCalledWith({ id: 1 });
        });
        const expectedZero = 0;
        expect(fetchMock).toHaveBeenCalledWith({ id: expectedZero });
        expect(screen.queryByRole("status")).toBeNull();

        await waitFor(() => expect(listMock).toHaveBeenCalled());
        expect(screen.queryAllByRole("listitem")).toHaveLength(0);

        await waitFor(() => expect(paneMock).toHaveBeenCalled());
        expect(pane).not.toHaveAttribute("hidden");
      }
    `);
    expect(messages).toHaveLength(4);
    for (const msg of messages) {
      expect(msg.message).toContain("mock-call-only waitFor");
    }
  });
});
