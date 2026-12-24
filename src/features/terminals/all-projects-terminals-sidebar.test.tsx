import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { AllProjectsTerminalsSidebar } from "./all-projects-terminals-sidebar";
import { ProjectTerminalCard } from "./project-terminal-card";

describe("ProjectTerminalCard", () => {
  it("renders two-line layout with home shorthand, no left icon, and action buttons by default when allowActions is omitted", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onEdit = vi.fn();
    const onDelete = vi.fn();

    const { container } = render(
      <I18nProvider initialLocale="zh">
        <ProjectTerminalCard
          name="API"
          workingDir="/Users/yujianjia/workspace/kafka/redwhisk/apps/api"
          isActive={true}
          onSelect={onSelect}
          onEdit={onEdit}
          onDelete={onDelete}
        />
      </I18nProvider>,
    );

    const cardButton = screen.getByRole("button", { name: "API" });
    expect(cardButton).toHaveClass("project-terminals-card");
    expect(cardButton).toHaveAttribute("aria-pressed", "true");
    expect(cardButton.querySelector("svg")).toBeNull();
    expect(
      container.querySelector(".project-terminals-card__name"),
    ).toHaveTextContent("API");
    expect(
      container.querySelector(".project-terminals-card__meta"),
    ).toHaveTextContent("~/workspace/kafka/redwhisk/apps/api");

    const editButton = screen.getByRole("button", { name: "编辑终端「API」" });
    const deleteButton = screen.getByRole("button", {
      name: "删除终端「API」",
    });
    expect(editButton).toBeInTheDocument();
    expect(deleteButton).not.toBeDisabled();

    await user.click(cardButton);
    await user.click(editButton);
    await user.click(deleteButton);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("omits action buttons when allowActions is false and disables delete when closing is true", () => {
    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <ProjectTerminalCard
          name="#430 · 终端 1"
          workingDir="/tmp/worktree-430"
          isActive={false}
          allowActions={false}
          onSelect={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      container.querySelector(".project-terminals-card__actions"),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /编辑终端/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /删除终端/ }),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <ProjectTerminalCard
          name="API"
          workingDir="/tmp/api"
          isActive={false}
          closing={true}
          onSelect={vi.fn()}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("button", { name: "删除终端「API」" }),
    ).toBeDisabled();
  });
});

describe("AllProjectsTerminalsSidebar", () => {
  it("renders cold-start empty state and custom create slots when groups is empty, and hides empty/hiddenInAll groups", () => {
    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <AllProjectsTerminalsSidebar
          groups={[]}
          activeProjectId={null}
          activeConfigId={null}
          renderGlobalCreateButton={() => (
            <button type="button">全局新建终端</button>
          )}
          onSelectTerminal={vi.fn()}
          onCreateTerminalInProject={vi.fn()}
          onEditTerminal={vi.fn()}
          onDeleteTerminal={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("button", { name: "全局新建终端" }),
    ).toBeInTheDocument();
    const emptyEl = container.querySelector(".project-terminals-all-empty");
    expect(emptyEl).not.toBeNull();
    expect(emptyEl?.children).toHaveLength(1);
    expect(emptyEl?.firstElementChild).toHaveClass(
      "project-terminals-all-empty__title",
    );
    expect(emptyEl?.firstElementChild).toHaveTextContent("当前无已激活终端");
    expect(
      container.querySelector(".project-terminals-all-empty__hint"),
    ).toBeNull();
    expect(
      container.querySelector(".project-terminals-all-empty__action"),
    ).toBeNull();
    expect(emptyEl?.querySelector("button")).toBeNull();
    expect(screen.queryByText(/所有项目模式下不显示 worktree 终端/)).toBeNull();

    // 传入 hiddenInAll=true 或 terminalCards=[] 的项目组也应被过滤并呈现空态，且省略可选插槽不崩溃
    rerender(
      <I18nProvider initialLocale="zh">
        <AllProjectsTerminalsSidebar
          groups={[
            {
              projectId: 10,
              projectName: "hidden-proj",
              hiddenInAll: true,
              terminalCards: [
                {
                  configId: 1001,
                  sessionId: -1,
                  name: "Hidden",
                  workingDir: "/tmp/h",
                  launchCommand: "/bin/zsh",
                },
              ],
            },
            {
              projectId: 11,
              projectName: "empty-proj",
              hiddenInAll: false,
              terminalCards: [],
            },
          ]}
          activeProjectId={null}
          activeConfigId={null}
          onSelectTerminal={vi.fn()}
          onCreateTerminalInProject={vi.fn()}
          onEditTerminal={vi.fn()}
          onDeleteTerminal={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.queryByText("hidden-proj")).not.toBeInTheDocument();
    expect(screen.queryByText("empty-proj")).not.toBeInTheDocument();
    const rerenderedEmpty = container.querySelector(
      ".project-terminals-all-empty",
    );
    expect(rerenderedEmpty).not.toBeNull();
    expect(rerenderedEmpty?.children).toHaveLength(1);
    expect(rerenderedEmpty?.firstElementChild).toHaveTextContent(
      "当前无已激活终端",
    );
    expect(
      container.querySelector(".project-terminals-all-empty__hint"),
    ).toBeNull();
    expect(
      container.querySelector(".project-terminals-all-empty__action"),
    ).toBeNull();
  });

  it("renders bordered collapse groups expanded by default, toggles --open class, isolates active/closing/creating states, and dispatches callbacks without session terminals", async () => {
    const user = userEvent.setup();
    const onSelectTerminal = vi.fn();
    const onCreateTerminalInProject = vi.fn();
    const onEditTerminal = vi.fn();
    const onDeleteTerminal = vi.fn();

    const { container } = render(
      <I18nProvider initialLocale="zh">
        <AllProjectsTerminalsSidebar
          groups={[
            {
              projectId: 2,
              projectName: "acme-api",
              dotColor: "#16a34a",
              terminalCards: [
                {
                  configId: 101,
                  sessionId: -201,
                  name: "API Server",
                  workingDir: "/Users/yujianjia/workspace/acme-api",
                  launchCommand: "pnpm dev",
                },
                {
                  configId: 202,
                  sessionId: -202,
                  name: "API Worker",
                  workingDir: "",
                  launchCommand: "pnpm worker",
                },
              ],
              projectPath: "/Users/yujianjia/workspace/acme-fallback",
            },
            {
              projectId: 1,
              projectName: "redwhisk",
              terminalCards: [
                {
                  configId: 101,
                  sessionId: -101,
                  name: "Web UI",
                  workingDir: "/tmp/redwhisk",
                  launchCommand: "pnpm web",
                },
                {
                  configId: 102,
                  sessionId: -102,
                  name: "No Path",
                  workingDir: "",
                  launchCommand: "pnpm noop",
                },
              ],
            },
          ]}
          activeProjectId={2}
          activeConfigId={101}
          closingConfigByProjectId={{ 2: 202 }}
          creatingProjectId={1}
          onSelectTerminal={onSelectTerminal}
          onCreateTerminalInProject={onCreateTerminalInProject}
          onEditTerminal={onEditTerminal}
          onDeleteTerminal={onDeleteTerminal}
        />
      </I18nProvider>,
    );

    const sections = Array.from(
      container.querySelectorAll(".project-terminals-collapse-section"),
    );
    expect(sections).toHaveLength(2);
    expect(sections[0]).toHaveClass("project-terminals-collapse-section--open");
    expect(sections[1]).toHaveClass("project-terminals-collapse-section--open");
    expect(screen.queryByText(/Session 终端/)).not.toBeInTheDocument();

    const acmeToggle = within(sections[0] as HTMLElement).getByRole("button", {
      name: /^acme-api\(/,
    });
    expect(acmeToggle).toHaveAttribute("aria-expanded", "true");
    expect(acmeToggle).toHaveTextContent("(2)");

    // 同 configId=101 在项目 2 激活、项目 1 不激活；项目 2 另一卡片 202 不激活（隔离 && 两边）
    expect(screen.getByRole("button", { name: "API Server" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "API Worker" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByRole("button", { name: "Web UI" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByText("~/workspace/acme-fallback")).toBeInTheDocument();

    // closingConfigByProjectId 与 creatingProjectId 隔离校验
    expect(
      screen.getByRole("button", { name: "删除终端「API Worker」" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "删除终端「API Server」" }),
    ).not.toBeDisabled();
    expect(
      screen.getByRole("button", { name: "redwhisk 终端更多操作" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "acme-api 终端更多操作" }),
    ).not.toBeDisabled();

    // 点击项目头 ... 菜单「添加终端」触发对应项目新建
    await user.click(
      within(sections[0] as HTMLElement).getByRole("button", {
        name: "acme-api 终端更多操作",
      }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "添加终端" }));
    expect(onCreateTerminalInProject).toHaveBeenCalledWith(2);

    // 折叠与重新展开更新 --open 类名
    await user.click(acmeToggle);
    expect(acmeToggle).toHaveAttribute("aria-expanded", "false");
    expect(sections[0]).not.toHaveClass(
      "project-terminals-collapse-section--open",
    );
    expect(
      screen.queryByRole("button", { name: "API Server" }),
    ).not.toBeInTheDocument();

    await user.click(acmeToggle);
    expect(sections[0]).toHaveClass("project-terminals-collapse-section--open");
    expect(screen.getByRole("button", { name: "API Server" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // 卡片选择、编辑与删除回调
    await user.click(screen.getByRole("button", { name: "Web UI" }));
    expect(onSelectTerminal).toHaveBeenCalledWith(1, 101);

    await user.click(
      screen.getByRole("button", { name: "编辑终端「API Server」" }),
    );
    expect(onEditTerminal).toHaveBeenCalledWith(
      2,
      expect.objectContaining({ configId: 101, name: "API Server" }),
    );

    await user.click(
      screen.getByRole("button", { name: "删除终端「API Server」" }),
    );
    expect(onDeleteTerminal).toHaveBeenCalledWith(2, 101);
  });

  it("keeps all project more buttons enabled and handles omitted optional props safely", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="zh">
        <AllProjectsTerminalsSidebar
          groups={[
            {
              projectId: 1,
              projectName: "redwhisk",
              terminalCards: [
                {
                  configId: 101,
                  sessionId: -101,
                  name: "Web UI",
                  workingDir: "/tmp/redwhisk",
                  launchCommand: "/bin/zsh",
                },
              ],
            },
            {
              projectId: 2,
              projectName: "acme-api",
              terminalCards: [
                {
                  configId: 201,
                  sessionId: -201,
                  name: "API Server",
                  workingDir: "/tmp/acme-api",
                  launchCommand: "/bin/zsh",
                },
              ],
            },
          ]}
          activeProjectId={1}
          activeConfigId={101}
          onSelectTerminal={vi.fn()}
          onCreateTerminalInProject={vi.fn()}
          onEditTerminal={vi.fn()}
          onDeleteTerminal={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("button", { name: "redwhisk 终端更多操作" }),
    ).not.toBeDisabled();
    expect(
      screen.getByRole("button", { name: "acme-api 终端更多操作" }),
    ).not.toBeDisabled();
    expect(
      screen.getByRole("button", { name: "删除终端「Web UI」" }),
    ).not.toBeDisabled();
    expect(
      screen.getByRole("button", { name: "删除终端「API Server」" }),
    ).not.toBeDisabled();

    await user.click(
      screen.getByRole("button", { name: "redwhisk 终端更多操作" }),
    );
    const omittedMenu = await screen.findByRole("menu");
    expect(
      within(omittedMenu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent?.trim()),
    ).toEqual(["添加终端", "重置终端", "移除终端", "清空终端"]);
    await user.click(
      within(omittedMenu).getByRole("menuitem", { name: "重置终端" }),
    );
    await user.click(
      screen.getByRole("button", { name: "redwhisk 终端更多操作" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "移除终端" }));
    await user.click(
      screen.getByRole("button", { name: "redwhisk 终端更多操作" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "清空终端" }));
  });

  it("isolates creatingProjectId and mutatingProjectId disabling and forwards add/reset/remove/clear callbacks per projectId", async () => {
    const user = userEvent.setup();
    const onCreateTerminalInProject = vi.fn();
    const onResetTerminalsInProject = vi.fn();
    const onRemoveTerminalsInProject = vi.fn();
    const onClearTerminalsInProject = vi.fn();
    const groups = [
      {
        projectId: 1,
        projectName: "redwhisk",
        terminalCards: [
          {
            configId: 101,
            sessionId: -101,
            name: "Web UI",
            workingDir: "/tmp/redwhisk",
            launchCommand: "/bin/zsh",
          },
        ],
      },
      {
        projectId: 2,
        projectName: "acme-api",
        terminalCards: [
          {
            configId: 201,
            sessionId: -201,
            name: "API Server",
            workingDir: "/tmp/acme-api",
            launchCommand: "/bin/zsh",
          },
        ],
      },
    ];

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <AllProjectsTerminalsSidebar
          groups={groups}
          activeProjectId={1}
          activeConfigId={101}
          creatingProjectId={1}
          onSelectTerminal={vi.fn()}
          onCreateTerminalInProject={onCreateTerminalInProject}
          onResetTerminalsInProject={onResetTerminalsInProject}
          onRemoveTerminalsInProject={onRemoveTerminalsInProject}
          onClearTerminalsInProject={onClearTerminalsInProject}
          onEditTerminal={vi.fn()}
          onDeleteTerminal={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("button", { name: "redwhisk 终端更多操作" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "acme-api 终端更多操作" }),
    ).not.toBeDisabled();

    rerender(
      <I18nProvider initialLocale="zh">
        <AllProjectsTerminalsSidebar
          groups={groups}
          activeProjectId={1}
          activeConfigId={101}
          mutatingProjectId={2}
          onSelectTerminal={vi.fn()}
          onCreateTerminalInProject={onCreateTerminalInProject}
          onResetTerminalsInProject={onResetTerminalsInProject}
          onRemoveTerminalsInProject={onRemoveTerminalsInProject}
          onClearTerminalsInProject={onClearTerminalsInProject}
          onEditTerminal={vi.fn()}
          onDeleteTerminal={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("button", { name: "redwhisk 终端更多操作" }),
    ).not.toBeDisabled();
    expect(
      screen.getByRole("button", { name: "acme-api 终端更多操作" }),
    ).toBeDisabled();

    await user.click(
      screen.getByRole("button", { name: "redwhisk 终端更多操作" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "添加终端" }));
    expect(onCreateTerminalInProject).toHaveBeenCalledWith(1);

    await user.click(
      screen.getByRole("button", { name: "redwhisk 终端更多操作" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "重置终端" }));
    expect(onResetTerminalsInProject).toHaveBeenCalledWith(1);

    await user.click(
      screen.getByRole("button", { name: "redwhisk 终端更多操作" }),
    );
    const menu = await screen.findByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent?.trim()),
    ).toEqual(["添加终端", "重置终端", "移除终端", "清空终端"]);
    await user.click(within(menu).getByRole("menuitem", { name: "移除终端" }));
    expect(onRemoveTerminalsInProject).toHaveBeenCalledWith(1);

    await user.click(
      screen.getByRole("button", { name: "redwhisk 终端更多操作" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "清空终端" }));
    expect(onClearTerminalsInProject).toHaveBeenCalledWith(1);
  });
});
