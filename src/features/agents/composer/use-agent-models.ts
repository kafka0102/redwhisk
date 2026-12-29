// 加载并管理当前 session 可用模型列表的 hook。
//
// 选中模型的数据源是父组件下传的 `currentModelId`（来自 message-stream
// state.model）。进入 session 时由 timeline hydrate 恢复本 session 最后一次
// `model_changed`；之后用户点选只发 `setAgentModel`，后端再经事件回传。
// 不把 `list_agent_models` 的 isDefault（本机 config.toml 当前值）当成
// 已启动 session 的选中模型，避免被终端 Codex 改写全局配置带跑。
// 这与 agent-development-rules.md L213「前端只发 command」一致。
//
// 当 `currentModelId` 为 null（日志里没有 session 模型）时，才从模型列表
// 派生默认值（isDefault 优先，否则首个），纯渲染期计算无 setState。
//
// UI 能力（canShowModel / Think / modes 等）由 list_agent_models 一并返回，
// 前端不再维护 agent-capabilities 静态双表。
//
// 沿用项目既有范式：卸载与竞态序号保护，await 期间若已卸载或被新请求取代则丢弃结果。

import { useCallback, useEffect, useRef, useState } from "react";

import {
  listAgentProfileModels,
  setAgentModel,
} from "../agent-session-commands";
import {
  fetchAgentModelsCached,
  primeAgentModelsCache,
} from "./agent-models-cache";
import { deriveDefaultModelId } from "../agent-model-utils";
import type { AgentModel, AgentUiCapabilities } from "../agent-stream-types";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";

/** 加载失败或尚未返回时的安全占位，避免 composer 控件崩溃。 */
export const SAFE_DEFAULT_CAPABILITIES: AgentUiCapabilities = {
  modelTypeLabel: "",
  canShowModel: false,
  supportsModelSwitching: false,
  supportsReasoningEffort: false,
  supportsModes: false,
  supportsTuiResume: false,
};

interface UseAgentModelsArgs {
  projectId: number;
  sessionId: number;
  agentProfileId?: number | null;
  currentModelId?: string | null;
  enabled: boolean;
  onBeforeSelectModel?: () => Promise<void>;
}

export interface UseAgentModelsResult {
  models: AgentModel[];
  selectedModelId: string | null;
  isLoading: boolean;
  error: string | null;
  isReadOnly: boolean;
  /** Provider UI 能力（来自 list_agent_models）。 */
  capabilities: AgentUiCapabilities;
  /** 切换模型：调 setAgentModel；后端经事件回传后选择器自动跟随。 */
  selectModel: (modelId: string) => Promise<void>;
  /** 手动刷新模型目录（有 agentProfileId 时走 forceRefresh，否则重拉会话模型目录）。 */
  refreshModels: () => Promise<void>;
}

export function useAgentModels({
  projectId,
  sessionId,
  agentProfileId,
  currentModelId,
  enabled,
  onBeforeSelectModel,
}: UseAgentModelsArgs): UseAgentModelsResult {
  const { t } = useI18n();
  const [models, setModels] = useState<AgentModel[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isReadOnly, setIsReadOnly] = useState(false);
  const [capabilities, setCapabilities] = useState<AgentUiCapabilities>(
    SAFE_DEFAULT_CAPABILITIES,
  );
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 拉取模型列表与 UI 能力。sessionId 切换时重新加载。
  useEffect(() => {
    let isDisposed = false;
    const seq = ++requestSeqRef.current;

    async function loadModels() {
      if (!enabled) {
        setModels([]);
        setError(null);
        setIsLoading(false);
        setIsReadOnly(true);
        setCapabilities(SAFE_DEFAULT_CAPABILITIES);
        return;
      }
      setIsLoading(true);
      setError(null);
      setIsReadOnly(false);
      try {
        const {
          models: nextModels,
          isReadOnly: serverReadOnly,
          capabilities: nextCapabilities,
        } = await fetchAgentModelsCached({
          projectId,
          sessionId,
        });
        if (
          isDisposed ||
          !mountedRef.current ||
          requestSeqRef.current !== seq
        ) {
          return;
        }
        setModels(nextModels);
        // 后端按第三方接口判定只读（Claude 配置了 base_url/auth_token 时为 true）。
        setIsReadOnly(serverReadOnly === true);
        setCapabilities(nextCapabilities ?? SAFE_DEFAULT_CAPABILITIES);
      } catch (loadError) {
        if (
          isDisposed ||
          !mountedRef.current ||
          requestSeqRef.current !== seq
        ) {
          return;
        }
        setError(getCommandErrorMessage(loadError, t));
        setCapabilities(SAFE_DEFAULT_CAPABILITIES);
      } finally {
        if (
          !isDisposed &&
          mountedRef.current &&
          requestSeqRef.current === seq
        ) {
          setIsLoading(false);
        }
      }
    }

    void loadModels();

    return () => {
      isDisposed = true;
    };
  }, [enabled, projectId, sessionId, t]);

  // 选中值优先级：数据源 currentModelId > 列表默认。纯渲染期派生，无 setState。
  const selectedModelId = currentModelId ?? deriveDefaultModelId(models);

  const refreshModels = useCallback(async () => {
    if (!enabled) {
      return;
    }
    const seq = ++requestSeqRef.current;
    setIsLoading(true);
    setError(null);
    try {
      let result =
        agentProfileId != null && typeof listAgentProfileModels === "function"
          ? await listAgentProfileModels({
              projectId,
              agentProfileId,
              forceRefresh: true,
            })
          : undefined;
      if (!result || !Array.isArray(result.models)) {
        result = await fetchAgentModelsCached(
          { projectId, sessionId },
          { forceRefresh: true },
        );
      } else if (mountedRef.current && requestSeqRef.current === seq) {
        primeAgentModelsCache({ projectId, sessionId }, result);
      }
      if (!mountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      setModels(result.models);
      setIsReadOnly(result.isReadOnly === true);
      setCapabilities(result.capabilities ?? SAFE_DEFAULT_CAPABILITIES);
    } catch (refreshError) {
      if (!mountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      setError(getCommandErrorMessage(refreshError, t));
    } finally {
      if (mountedRef.current && requestSeqRef.current === seq) {
        setIsLoading(false);
      }
    }
  }, [agentProfileId, enabled, projectId, sessionId, t]);

  const selectModel = useCallback(
    async (modelId: string) => {
      setError(null);
      try {
        await onBeforeSelectModel?.();
        await setAgentModel({ projectId, sessionId, modelId });
        // 后端经 model_changed 事件回传 currentModelId，选择器自动跟随。
        // 非阻塞刷新活跃目录，获取新模型的 supportsReasoningEffort 与 supportedReasoningEfforts。
        void refreshModels();
      } catch (selectError) {
        setError(getCommandErrorMessage(selectError, t));
      }
    },
    [onBeforeSelectModel, projectId, refreshModels, sessionId, t],
  );

  return {
    models,
    selectedModelId,
    isLoading,
    error,
    isReadOnly,
    capabilities,
    selectModel,
    refreshModels,
  };
}
