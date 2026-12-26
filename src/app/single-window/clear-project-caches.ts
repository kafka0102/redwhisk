import { clearAgentModelsCacheForProject } from "../../features/agents/composer/agent-models-cache";
import { clearAgentSlashCommandsCacheForProject } from "../../features/agents/composer/agent-slash-commands-cache";
import { clearWorkspaceFileExistenceCacheForProject } from "../../features/agents/message-stream/use-workspace-file-existence";
import { clearSessionSkillReceiptsCacheForProject } from "../../features/agents/session-side-panel/session-skill-receipts-cache";
import { clearSessionWorkspaceCachesForProject } from "../../features/agents/session-workspace/session-workspace-cache-store";
import { clearSessionChangeRefreshStateForProject } from "../../features/agents/session-workspace/session-workspace-change-tab";
import { clearChangesCachesForProject } from "../../features/changes/changes-workspace-cache";
import { clearCodeCachesForProject } from "../../features/code/code-workspace-cache";
import { clearIssuePageStateCache } from "../../features/issues/issues-activity-cache";
import { invalidateIssueQueryCacheForProject } from "../../shared/issues/issue-query-commands";
import { clearActiveFileRefreshState } from "../../shared/workspace/use-active-file-refresh";
import { invalidateProjectWorkspaceCaches } from "../../shared/workspace/workspace-cache-invalidation";

/**
 * 项目被移除或从项目列表中消失时，统一清理全部跨模块轻量内存缓存与在途状态。
 *
 * 严格只导入纯缓存 Store 与轻量工具，禁止直接或传递引入 Monaco / xterm / Quill /
 * markdown / react-arborist / mermaid 等重依赖，以免污染主工作台入口打包预算。
 */
export function clearProjectCaches(projectId: number): void {
  invalidateProjectWorkspaceCaches(projectId);
  clearActiveFileRefreshState(projectId);
  clearSessionWorkspaceCachesForProject(projectId);
  clearSessionChangeRefreshStateForProject(projectId);
  clearWorkspaceFileExistenceCacheForProject(projectId);
  clearAgentModelsCacheForProject(projectId);
  clearAgentSlashCommandsCacheForProject(projectId);
  clearSessionSkillReceiptsCacheForProject(projectId);
  invalidateIssueQueryCacheForProject(projectId);
  clearChangesCachesForProject(projectId);
  clearCodeCachesForProject(projectId);
  clearIssuePageStateCache(projectId);
}
