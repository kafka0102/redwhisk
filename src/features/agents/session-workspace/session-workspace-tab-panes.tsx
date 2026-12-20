import { memo, Suspense, type ComponentType, type ReactNode } from "react";

import type { MultiDiffViewState } from "../../../shared/workspace/multi-diff-types";
import { WorkspaceTabVisibilityProvider } from "./workspace-tab-visibility-provider";
import type {
  SessionWorkspaceChangeTab,
  SessionWorkspaceFileTab,
  SessionWorkspaceSingleFileChangeTab,
} from "./session-workspace-types";

interface StaticTabPaneProps {
  selected: boolean;
  content: ReactNode;
}

const StaticTabPane = memo(function StaticTabPane({
  selected,
  content,
}: StaticTabPaneProps) {
  return (
    <div className="session-workspace-tabs__pane" hidden={!selected}>
      {content}
    </div>
  );
});

/** 主会话与团队协作标签页的保活槽位。 */
export const PrimarySessionTabPane = StaticTabPane;
/** 团队成员只读会话的保活槽位。 */
export const MemberTabPane = StaticTabPane;
/** 子智能体会话的保活槽位。 */
export const SubagentTabPane = StaticTabPane;
/** 终端与浏览器工具的保活槽位（透传宿主与自身可见态以释放 WebGL/iframe）。 */
export const ToolTabPane = memo(function ToolTabPane({
  selected,
  isHostVisible = true,
  content,
}: StaticTabPaneProps & { isHostVisible?: boolean }) {
  return (
    <div className="session-workspace-tabs__pane" hidden={!selected}>
      <WorkspaceTabVisibilityProvider
        isHostVisible={isHostVisible}
        isTabVisible={isHostVisible && selected}
      >
        {content}
      </WorkspaceTabVisibilityProvider>
    </div>
  );
});

interface FileViewerTabPaneProps {
  selected: boolean;
  isHostVisible?: boolean;
  projectId: number;
  sessionId: number;
  fileTab: SessionWorkspaceFileTab;
  workspacePath: string | null;
  Viewer: ComponentType<{
    projectId: number;
    sessionId: number;
    tab: SessionWorkspaceFileTab;
    workspacePath?: string | null;
  }>;
}

/**
 * 文件查看器标签页的槽位：当前会话内切 Tab 保持隐藏挂载；
 * 宿主会话切到后台时卸载 Monaco 查看器释放内存与 GPU 资源，阅读位置由外部缓存保留。
 */
export const FileViewerTabPane = memo(function FileViewerTabPane({
  selected,
  isHostVisible = true,
  projectId,
  sessionId,
  fileTab,
  workspacePath,
  Viewer,
}: FileViewerTabPaneProps) {
  if (!isHostVisible) {
    return <div className="session-workspace-tabs__pane" hidden />;
  }
  return (
    <div className="session-workspace-tabs__pane" hidden={!selected}>
      <Suspense fallback={null}>
        <Viewer
          projectId={projectId}
          sessionId={sessionId}
          tab={fileTab}
          workspacePath={workspacePath}
        />
      </Suspense>
    </div>
  );
});

interface ChangeDiffTabPaneProps {
  selected: boolean;
  isHostVisible?: boolean;
  projectId: number;
  sessionId: number;
  changeTab: SessionWorkspaceChangeTab;
  workspacePath: string | null;
  MultiViewer: ComponentType<{ state: MultiDiffViewState | null }>;
  SingleViewer: ComponentType<{
    projectId: number;
    sessionId: number;
    tab: SessionWorkspaceSingleFileChangeTab;
    workspacePath?: string | null;
  }>;
}

/**
 * 变更 Diff 查看器标签页的槽位：当前会话内切 Tab 保持隐藏挂载；
 * 宿主会话切到后台时卸载 Monaco Diff / MultiDiff 查看器释放内存与 GPU 资源。
 */
export const ChangeDiffTabPane = memo(function ChangeDiffTabPane({
  selected,
  isHostVisible = true,
  projectId,
  sessionId,
  changeTab,
  workspacePath,
  MultiViewer,
  SingleViewer,
}: ChangeDiffTabPaneProps) {
  if (!isHostVisible) {
    return <div className="session-workspace-tabs__pane" hidden />;
  }
  return (
    <div className="session-workspace-tabs__pane" hidden={!selected}>
      <Suspense fallback={null}>
        {changeTab.mode === "multi" ? (
          <MultiViewer key={changeTab.commitHash} state={changeTab.multiDiff} />
        ) : (
          <SingleViewer
            key={`${changeTab.commitHash ?? "worktree"}:${changeTab.filePath}`}
            projectId={projectId}
            sessionId={sessionId}
            tab={changeTab}
            workspacePath={workspacePath}
          />
        )}
      </Suspense>
    </div>
  );
});
