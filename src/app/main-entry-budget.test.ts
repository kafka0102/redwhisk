import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("main entry startup budget", () => {
  it("does not eagerly import monaco-editor on the app entry path", () => {
    const mainSource = readFileSync(
      resolve(process.cwd(), "src/main.tsx"),
      "utf8",
    );
    expect(mainSource).not.toMatch(/monaco-editor-setup/);
    expect(mainSource).not.toMatch(/monaco-editor/);
    expect(mainSource).not.toMatch(/configureMonacoEditor/);
  });

  it("keeps non-default views behind dynamic import() on the single-window entry path", () => {
    const workspaceProjectViewSource = readFileSync(
      resolve(
        process.cwd(),
        "src/app/single-window/single-window-workspace-project-view.tsx",
      ),
      "utf8",
    );
    expect(workspaceProjectViewSource).toMatch(/lazy\(/);
    expect(workspaceProjectViewSource).toMatch(
      /import\("\.\.\/\.\.\/features\/code\/code-activity"\)/,
    );
    expect(workspaceProjectViewSource).toMatch(
      /import\("\.\.\/\.\.\/features\/changes\/changes-activity"\)/,
    );

    const terminalHostPaneSource = readFileSync(
      resolve(
        process.cwd(),
        "src/app/single-window/single-window-terminal-host-pane.tsx",
      ),
      "utf8",
    );
    expect(terminalHostPaneSource).toMatch(/lazy\(/);
    expect(terminalHostPaneSource).toMatch(
      /import\("\.\.\/\.\.\/features\/terminals\/project-terminals-activity"\)/,
    );

    const workbenchAppSource = readFileSync(
      resolve(
        process.cwd(),
        "src/app/single-window/single-window-workbench-app.tsx",
      ),
      "utf8",
    );
    expect(workbenchAppSource).toMatch(/lazy\(/);
    expect(workbenchAppSource).toMatch(
      /import\("\.\.\/\.\.\/features\/settings\/unified-settings-activity"\)/,
    );
    // Issues 是默认首屏视图，保持同步 import 以便首屏立即可用。
    expect(workbenchAppSource).toMatch(
      /import \{ SingleWindowIssuesView \} from "\.\/single-window-issues-view"/,
    );
  });

  it("keeps issue detail pages behind dynamic import() on the issues activity path", () => {
    const activitySource = readFileSync(
      resolve(process.cwd(), "src/features/issues/issues-activity.tsx"),
      "utf8",
    );
    const readonlySlotSource = readFileSync(
      resolve(
        process.cwd(),
        "src/features/issues/issues-activity-readonly-slot.tsx",
      ),
      "utf8",
    );
    expect(activitySource).toMatch(/lazy\(/);
    expect(activitySource).toMatch(
      /import\("\.\/issue-detail\/issue-editable-page"\)/,
    );
    expect(readonlySlotSource).toMatch(
      /import\("\.\/issue-detail\/issue-read-only-page"\)/,
    );
    // 看板首屏不得同步拉起 Quill / react-markdown 所在详情页。
    expect(activitySource).not.toMatch(
      /import \{ IssueEditablePage \} from "\.\/issue-detail\/issue-editable-page"/,
    );
    expect(activitySource).not.toMatch(
      /import \{ IssueReadOnlyPage \} from "\.\/issue-detail\/issue-read-only-page"/,
    );
    expect(readonlySlotSource).not.toMatch(
      /import \{ IssueReadOnlyPage \} from "\.\/issue-detail\/issue-read-only-page"/,
    );
  });
});
