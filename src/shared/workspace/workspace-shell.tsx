import { ArrowLeft, ChevronDown } from "lucide-react";
import type {
  CSSProperties,
  MouseEvent as ReactMouseEvent,
  ReactNode,
} from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui";
import { useI18n } from "../i18n/i18n";
import type { CodeWorkspaceRoot } from "./workspace-commands";

interface WorkspaceShellProps {
  ariaLabel: string;
  /** 分支下拉未选中时的占位文案（如 messages.agentsFeature.loadingCode）。 */
  loadingBranchText: string;
  roots: CodeWorkspaceRoot[];
  selectedRoot: CodeWorkspaceRoot | null;
  onSelectRoot: (root: CodeWorkspaceRoot) => void;
  sidebarWidth: number;
  onBeginResize: (event: ReactMouseEvent<HTMLDivElement>) => void;
  /** 侧栏分支下拉之外的内容（code: 文件树；changes: 变更面板）。 */
  sidebar: ReactNode;
  /** 主区内容（code: tabs+编辑器；changes: diff 查看器）。 */
  main: ReactNode;
  /**
   * 分支栏最右侧可选操作区（如代码 Activity 的内容搜索切换）。
   * 省略时不渲染，避免 Changes 等 surface 出现多余入口。
   */
  branchBarTrailing?: ReactNode;
  /** 可选项目名称前缀（如单窗口「所有项目」态展示 `${branchPrefix} / ${branch}`）。 */
  branchPrefix?: string;
  /** 可选项目色点颜色；省略时不渲染色点。 */
  branchPrefixDotColor?: string;
  /** 可选返回项目列表回调；传入时在分支栏左侧渲染返回按钮。 */
  onBackToProjectList?: () => void;
}

/**
 * 代码 / 变更两个 Activity 共享的无状态两栏布局：左侧分支下拉（可选 trailing）+ sidebar slot，
 * 右侧 main slot，中间可拖拽 splitter。复用既有 `code-workspace__*` CSS 类名。
 * 不持有任何跨 Activity 状态——roots / selectedRoot / onSelectRoot / sidebarWidth
 * 均由调用方（各自 Activity）传入。
 */
export function WorkspaceShell({
  ariaLabel,
  loadingBranchText,
  roots,
  selectedRoot,
  onSelectRoot,
  sidebarWidth,
  onBeginResize,
  sidebar,
  main,
  branchBarTrailing,
  branchPrefix,
  branchPrefixDotColor,
  onBackToProjectList,
}: WorkspaceShellProps) {
  const { t } = useI18n();
  const branchName = selectedRoot?.branch;
  const branchText = branchPrefix
    ? branchName
      ? `${branchPrefix} / ${branchName}`
      : branchPrefix
    : (branchName ?? loadingBranchText);

  return (
    <section
      className="code-workspace"
      aria-label={ariaLabel}
      style={{ "--code-sidebar-width": `${sidebarWidth}px` } as CSSProperties}
    >
      <aside className="code-workspace__sidebar">
        <div className="code-workspace__branch-bar">
          {onBackToProjectList ? (
            <button
              type="button"
              className="code-workspace__back-project"
              aria-label={t("agentsFeature.backToProjectList")}
              title={t("agentsFeature.backToProjectList")}
              onClick={onBackToProjectList}
            >
              <ArrowLeft aria-hidden="true" size={14} strokeWidth={1.8} />
            </button>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger className="code-workspace__branch">
              <span className="code-workspace__branch-label">
                {branchPrefixDotColor ? (
                  <span
                    aria-hidden="true"
                    className="code-workspace__branch-dot"
                    style={{ backgroundColor: branchPrefixDotColor }}
                  />
                ) : null}
                <span className="code-workspace__branch-text">
                  {branchText}
                </span>
              </span>
              <ChevronDown aria-hidden="true" size={14} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {roots.map((root) => (
                <DropdownMenuItem
                  key={root.path}
                  onClick={() => onSelectRoot(root)}
                >
                  {root.branch}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          {branchBarTrailing}
        </div>
        {sidebar}
      </aside>
      <div
        className="code-workspace__splitter"
        role="separator"
        aria-orientation="vertical"
        aria-valuemin={230}
        aria-valuemax={640}
        aria-valuenow={sidebarWidth}
        onMouseDown={onBeginResize}
      />
      <main className="code-workspace__main">{main}</main>
    </section>
  );
}
